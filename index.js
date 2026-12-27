import { promises as fsp } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { prepareCut, commandSeq, pendingInbox, userError } from './rewind.js';
import { planRewind, applyRewind } from './files.js';

/**
 * Transport: the Host serves the three RPC endpoints as exact `/api` Fetch
 * routes instead of one custom prefix route. The `/api` carrier authenticates
 * the caller and buffers the body (`requestBody: 'buffered'`), so the handler
 * receives a real Fetch `Request` and never reads a Node request stream itself.
 */
const ROUTE_PREFIX = '/api/message-rewind';
const ENDPOINTS = ['inspect', 'execute', 'purge'];
/** Keep the old per-request budget even though the `/api` carrier allows more. */
const MAX_BODY_BYTES = 1024 * 1024;
const DIFF_TIMEOUT = 30_000;
const PURGE_TTL = 60_000;

/**
 * Resolve the Harness home the same way `dsh-home-paths` does: an explicit
 * `$DSH_HOME` beats `~/.dsh`, blank values count as unset, and a leading `~`
 * is expanded before the path is resolved.
 * @param configured - raw `$DSH_HOME` value.
 * @param home - operating-system home directory.
 * @returns the absolute Harness home directory.
 */
export function resolveDshHome(configured = process.env.DSH_HOME, home = homedir()) {
  const selected = typeof configured === 'string' && configured.trim() !== '' ? configured : join(home, '.dsh');
  const expanded = selected === '~'
    ? home
    : selected.startsWith('~/') || selected.startsWith('~\\') ? join(home, selected.slice(2)) : selected;
  return resolve(expanded);
}

const SESSIONS_ROOT = join(resolveDshHome(), 'sessions');
/** The harness mints `session-<uuid>`; refuse anything that could address a path. */
const SESSION_ID = /^session-[0-9a-zA-Z]+(?:-[0-9a-zA-Z]+)*$/;

export const inject = ['sessionController', 'sessionQuery', 'workspaceChanges', 'workspaceController', 'connection', 'webServer'];

const text = (error) => (error instanceof Error ? error.message : String(error));

function diffTimeout() {
  return AbortSignal.timeout(DIFF_TIMEOUT);
}

/** Whether a value is a session id this plugin may address on disk. */
export function validSessionId(sessionId) {
  return typeof sessionId === 'string' && SESSION_ID.test(sessionId);
}

/**
 * Locate one session's on-disk directory. A workspace session lives under its
 * cwd slug; a session without a cwd sits directly in the sessions root.
 *
 * The id is validated and the resolved path is confined to the root, so a
 * crafted id can never make `purge` delete a directory outside the sessions
 * tree.
 * @param root - sessions root directory.
 * @param sessionId - durable session identity.
 * @returns the real directory, or undefined when it is absent or outside the root.
 */
export async function sessionDirectory(root, sessionId) {
  if (!validSessionId(sessionId)) return undefined;
  let realRoot;
  try {
    realRoot = await fsp.realpath(root);
  } catch {
    return undefined;
  }
  let entries;
  try {
    entries = await fsp.readdir(realRoot, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const candidates = [join(realRoot, sessionId)];
  for (const entry of entries) {
    if (entry.isDirectory()) candidates.push(join(realRoot, entry.name, sessionId));
  }
  for (const candidate of candidates) {
    let real;
    try {
      real = await fsp.realpath(candidate);
    } catch {
      continue;
    }
    if (basename(real) !== sessionId) continue;
    const relativePath = relative(realRoot, real);
    if (relativePath === '' || relativePath.startsWith('..') || isAbsolute(relativePath)) continue;
    const parts = relativePath.split(sep);
    if (parts.length > 2) continue;
    return real;
  }
  return undefined;
}

const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

/**
 * Whether a directory sits inside a Git work tree. The change recorder reaches
 * shell-command effects through Git; outside a repository it records only the
 * files DSH's own write/edit tools touched.
 * @param cwd - absolute session working directory.
 * @returns true when some ancestor holds a `.git` entry.
 */
async function insideGitWorkTree(cwd) {
  let current = join(cwd);
  for (;;) {
    try {
      await fsp.stat(join(current, '.git'));
      return true;
    } catch {
      /* keep walking up */
    }
    // `dirname` reaches a fixed point (`.` or the filesystem root) even for a
    // relative cwd, where joining `..` would never end the walk.
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

export function apply(ctx) {
  const chains = new Map();
  const tickets = new Map();
  // Reserve all keys together. A later operation can replace a tail while
  // this one is running; only the last waiter releases that key.
  const ordered = (keys, operation) => {
    const result = Promise.all(keys.map((key) => chains.get(key))).then(operation);
    const tail = result.catch(() => {});
    for (const key of keys) chains.set(key, tail);
    tail.then(() => {
      for (const key of keys) if (chains.get(key) === tail) chains.delete(key);
    });
    return result;
  };

  async function readDiff(sessionId, seq, index) {
    const diff = await ctx.workspaceChanges.diff(sessionId, seq, index, diffTimeout());
    if (!diff) throw userError('snapshot-missing', '文件改动快照已不可用，未回滚任何文件。');
    // Oversized text is refused by the recorder before it can be compared; it
    // is not binary, so report the size limit instead of the encoding.
    if (diff.kind === 'oversized') throw userError('oversized-file', `文件超过回滚大小上限：${diff.display}`);
    if (diff.kind !== 'text') throw userError('binary-file', `只能回滚文本文件：${diff.display}`);
    if (diff.coarse) throw userError('coarse-diff', `改动过大，无法安全回滚：${diff.display}`);
    return diff;
  }

  /**
   * Read one session's recorded events and creation metadata without activating
   * it. DSH 0.2.2 replaced `sessionController.inspect` with the cold-safe
   * `sessionQuery.readSession`, whose `session` field is the Session header.
   * @param sessionId - session whose durable log is read.
   * @returns the full event log and the metadata the cut needs.
   */
  async function readInspection(sessionId) {
    let read;
    try {
      read = await ctx.sessionQuery.readSession(sessionId);
    } catch (error) {
      if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') throw userError('missing-session', '找不到这个会话，它可能已被删除。');
      throw error;
    }
    return { id: read.session.id, events: read.events, meta: { cwd: read.session.cwd, agentPreset: read.session.agentPreset } };
  }

  /**
   * Read the cut described by one Client request. A message names its `seq`; a
   * built-in command bubble only carries the command id its run recorded.
   * @param sessionId - session whose durable log is cut.
   * @param request - `{ seq }` for a message, `{ commandId }` for a command.
   * @returns the inspection, the prepared cut, and the file records it spans.
   */
  async function load(sessionId, request) {
    const inspection = await readInspection(sessionId);
    const seq = request?.commandId === undefined
      ? request?.seq
      : commandSeq(inspection.events, request.commandId);
    const cut = prepareCut(inspection.events, seq);
    const records = cut.records.map((recordSeq) => ({
      seq: recordSeq,
      summary: ctx.workspaceChanges.summary(sessionId, recordSeq),
    }));
    return { inspection, cut, records };
  }

  function describe(records) {
    const files = new Map();
    let incomplete = false;
    for (const { summary } of records) {
      if (!summary) {
        incomplete = true;
        continue;
      }
      // The recorder caps `files` at its maxFiles budget while `total` counts
      // every changed file; the surplus cannot be read back, so the snapshot is
      // not complete and rolling files back would silently leave some changed.
      if (summary.total > summary.files.length) incomplete = true;
      // A path outside the session working directory is stored absolute; the
      // rewind plan refuses it, so the dialog must not offer a file rollback.
      if (summary.files.some((file) => isAbsolute(file.path))) incomplete = true;
      for (const file of summary.files) files.set(`${summary.cwd}\0${file.path}`, file.display);
    }
    return { files: [...files.values()], incomplete };
  }

  /** Read every recorded diff and compute the pre-cut content without touching disk. */
  const plan = (sessionId, records) => planRewind((seq, index) => readDiff(sessionId, seq, index), records);

  /** The workspace owning one session, when the registry is available. */
  function workspaceFor(sessionId) {
    const registry = ctx.get('workspaceRegistry');
    if (registry === undefined) return undefined;
    return registry.list().find((workspace) => workspace.sessionIds.includes(sessionId));
  }

  /**
   * Move a source pin to the replacement branch. The registry pin set is keyed
   * by session id, so a fork starts unpinned; `pinSession` prepends, which puts
   * the replacement at the front of the pinned rows. Best effort on purpose: a
   * rejected pin must never fail the rewind itself.
   * @param sessionId - the cut source, still pinned at this point.
   * @param childId - the replacement that receives the pin.
   */
  async function carryPin(sessionId, childId) {
    const pinned = ctx.get('workspaceRegistry')?.pinnedSessionIds;
    if (!Array.isArray(pinned) || !pinned.includes(sessionId)) return;
    try {
      await ctx.workspaceController.pinSession({ sessionId: childId });
    } catch {
      /* the branch is live and attached; an unexpected pin refusal leaves it unpinned */
    }
  }

  async function forkOrCreate(sessionId, boundary, meta) {
    const replacementId = (id) => {
      if (!validSessionId(id) || id === sessionId) throw userError('invalid-session', '未取得有效的新会话。');
      return id;
    };
    let childId;
    let inherited = [];
    if (boundary !== undefined) {
      const forked = await ctx.sessionController.fork({ sessionId, atSeq: boundary });
      childId = replacementId(forked.sessionId);
      // A fork copies the source prefix as-is. When a prompt was queued during
      // the turn before the cut, its insertion precedes `turn/end` while its
      // later claim-removal sits after the next `turn/start`; the child would
      // inherit the still-pending item and run it ahead of our new prompt.
      // Replay the prefix and remove every inherited pending item before the
      // child is used. A removal is a normal durable queue splice.
      inherited = pendingInbox(meta.events, boundary);
      for (const message of inherited) {
        if (typeof message?.id !== 'string' || message.id === '') {
          await purge(childId).catch(() => {});
          throw userError('queue-clear-failed', '排队消息状态无效，未执行回滚。');
        }
        try {
          await ctx.sessionController.updateQueue({
            sessionId: childId,
            itemId: message.id,
            action: { kind: 'remove' },
          });
        } catch (error) {
          await purge(childId).catch(() => {});
          throw userError('queue-clear-failed', `无法清除分支继承的排队消息：${text(error)}`);
        }
      }
    } else {
      // The first-message cut has no boundary to fork at, so it creates a fresh
      // session. A bare `cwd` is not attached to any workspace, while the fork
      // path is: reuse the source workspace so the conversation stays in its group.
      const request = {};
      const workspace = workspaceFor(sessionId);
      if (workspace !== undefined) request.workspaceId = workspace.id;
      else if (meta.cwd !== undefined) request.cwd = meta.cwd;
      if (meta.agentPreset !== undefined) request.agentPreset = meta.agentPreset;
      const created = await ctx.sessionController.create(request);
      childId = replacementId(created.sessionId);
    }
    // Pin the replacement before the client can open it and before `purge`
    // retires the source; the sidebar then shows it straight away.
    await carryPin(sessionId, childId);
    return childId;
  }

  async function inspect(sessionId, request) {
    const { inspection, cut, records } = await load(sessionId, request);
    const { files, incomplete } = describe(records);
    const cwd = inspection.meta.cwd;
    const git = cwd === undefined ? true : await insideGitWorkTree(cwd);
    return { files, incomplete, unfinished: cut.hasOpenTurn, queued: pendingInbox(inspection.events).length, git, lastSeq: inspection.events.at(-1).seq };
  }

  function checkVersion(events, lastSeq) {
    if (!Number.isSafeInteger(lastSeq) || events.at(-1)?.seq !== lastSeq) {
      throw userError('stale-preview', '会话已变化，请重新检查并确认回滚范围。');
    }
  }

  async function execute(request) {
    const sessionId = String(request?.sessionId ?? '');
    const action = request?.action;
    if (action !== 'delete' && action !== 'edit') throw userError('bad-action', '操作类型无效。');
    const withFiles = request?.rewindFiles === true;
    const { inspection, cut, records } = await load(sessionId, request);
    if (cut.hasOpenTurn) throw userError('open-turn', '请先停止当前运行，再编辑或回滚消息。');
    checkVersion(inspection.events, request.lastSeq);
    // A command cannot be re-sent as a prompt: the Client sends no edit for it,
    // and a stale request must not turn `/goal ...` into a model-visible message.
    if (action === 'edit' && cut.command) throw userError('command-not-editable', '内置指令消息只能回滚，不能编辑重发。');
    if (action === 'edit' && cut.content.some((block) => block.type !== 'text')) throw userError('attachments', '含附件的消息暂时只能回滚，不能编辑。');
    let content = cut.content;
    if (action === 'edit') {
      const replacement = typeof request?.text === 'string' ? request.text.trim() : '';
      if (replacement === '') throw userError('empty-message', '消息不能为空。');
      content = [{ type: 'text', text: replacement }];
    }
    if (withFiles && describe(records).incomplete) throw userError('incomplete-snapshot', '部分文件改动快照不可用或记录不完整，只能回滚消息。');
    const commit = (applied) => createReplacement(request, sessionId, inspection, cut, content, applied);
    if (!withFiles || !records.length) return commit();
    if (!inspection.meta.cwd) throw userError('no-workspace', '这个会话没有工作区，只能回滚消息。');
    const paths = new Set();
    for (const { summary } of records) {
      for (const file of summary.files) {
        const path = resolve(summary.cwd, file.path);
        paths.add(`file:${process.platform === 'win32' ? path.toLowerCase() : path}`);
      }
    }
    // Hold the file reservations through prompt acceptance or compensation.
    return ordered([...paths], async () => {
      const targets = await plan(sessionId, records);
      checkVersion((await readInspection(sessionId)).events, request.lastSeq);
      return commit(await applyRewind(targets));
    });
  }

  async function createReplacement(request, sessionId, inspection, cut, content, applied) {
    let childId;
    try {
      if (applied) checkVersion((await readInspection(sessionId)).events, request.lastSeq);
      childId = await forkOrCreate(sessionId, cut.boundary, { ...inspection.meta, events: inspection.events });
      if (request.action === 'edit') {
        await ctx.sessionController.prompt({
          requestId: randomUUID(),
          sessionId: childId,
          mode: 'queue',
          content,
          ...(typeof request?.clientTimeZone === 'string' ? { clientTimeZone: request.clientTimeZone } : {}),
        }, new AbortController().signal);
      }
    } catch (error) {
      // The files may already be rolled back. Undo first, and keep the undo
      // failure's stable code so the Client warns that files need manual
      // checking instead of collapsing it into the generic `unknown` text.
      let failure = error;
      if (applied) {
        try {
          await applied.undo();
        } catch (undoError) {
          failure = userError('file-restore-failed', `${text(error)}；${text(undoError)}`, undoError.files);
        }
      }
      // A rejected prompt leaves a branch nobody asked for; retire it so the
      // sidebar still holds one conversation. Best effort: the failure wins.
      if (childId !== undefined) await purge(childId).catch(() => {});
      throw failure;
    }
    const purgeToken = randomUUID();
    const timer = setTimeout(() => tickets.delete(purgeToken), PURGE_TTL);
    timer.unref();
    tickets.set(purgeToken, { sessionId, childId, lastSeq: request.lastSeq, expires: Date.now() + PURGE_TTL, timer });
    return { sessionId: childId, restored: applied?.written ?? 0, sourceSessionId: sessionId, purgeToken };
  }

  async function checkPurge(ticket) {
    const child = await readInspection(ticket.childId);
    const source = await readInspection(ticket.sessionId);
    if (child.id !== ticket.childId || source.id !== ticket.sessionId || Date.now() >= ticket.expires) {
      throw userError('invalid-purge', '无法确认替换会话或凭证已过期，原会话已保留。');
    }
    // The log is append-only and was closed at execute. Any new work,
    // including a queued prompt or an already completed turn, advances it.
    checkVersion(source.events, ticket.lastSeq);
  }

  /**
   * Detach one live source Session. The store's disposal event closes its
   * persistence writer and makes the harness publish `api-session/removed`, so
   * the log can be deleted after the write handle is gone.
   * @param sessionId - session to detach.
   * @param ticket - required for a source, absent for an abandoned child.
   * @returns true when a live session was detached, false when it was cold.
   * @throws when a live session is still attached afterwards.
   */
  async function detachSession(sessionId, ticket) {
    const sessions = ctx.get('sessions');
    const live = sessions?.get?.(sessionId);
    if (live === undefined) return false;
    if (ticket) {
      // Do not stop a source that another window may have resumed. Recheck
      // after flushing, then compare the live log offset without yielding.
      await sessions.flush(live);
      await checkPurge(ticket);
      if (sessions.get(sessionId) !== live || live.seq !== ticket.lastSeq + 1) {
        throw userError('stale-preview', '原会话已变化，已保留。');
      }
    } else {
      // 0.4.0-rc.1 reads sessionIds; older supported hosts still read sessionId.
      try { await ctx.parallel?.('workspace/session-stop', { sessionId, sessionIds: [sessionId] }); } catch { /* abandoned child */ }
      try { await sessions.flush?.(live); } catch { /* abandoned child */ }
    }
    try {
      const entry = sessions.liveEntryFor?.(live);
      if (entry !== undefined) sessions.detachEntered?.(entry);
    } catch (error) {
      throw userError('detach-failed', `会话仍在本进程中运行，无法移除：${text(error)}`);
    }
    if (sessions.get?.(sessionId) !== undefined) throw userError('detach-failed', '会话仍在本进程中运行，无法移除。');
    return true;
  }

  /**
   * Drop the traces a deleted source session leaves outside its log: the
   * archived/pinned registry flags, workspace accounting, and projection cache.
   * @param sessionId - deleted session.
   * @param detachedLive - whether {@link detachSession} already published its removal.
   */
  async function cleanupSession(sessionId, detachedLive) {
    if (!detachedLive) {
      try { ctx.emit?.('api-session/removed', sessionId); } catch { /* client refresh is the fallback */ }
    }
    const registry = ctx.get('workspaceRegistry');
    try {
      if (registry?.archivedSessionIds?.includes?.(sessionId) === true) {
        await ctx.workspaceController.unarchiveSession({ sessionId });
      }
    } catch {
      /* a stale archive id is cleaned up by the harness/archive surfaces */
    }
    try {
      if (registry?.pinnedSessionIds?.includes?.(sessionId) === true) {
        await ctx.workspaceController.unpinSession({ sessionId });
      }
    } catch {
      /* a stale pin never renders a row without a session */
    }
    try {
      const table = ctx.get('sessionProjectionCache')?.requireTable?.();
      if (table !== undefined) await table.delete(sessionId);
    } catch {
      /* the projection cache is a fold shortcut, not an authority */
    }
    try {
      for (const workspace of registry?.list?.() ?? []) {
        if (typeof workspace.detachSession === 'function') await workspace.detachSession(sessionId);
      }
    } catch {
      /* stale accounting never shows a row without a live or persisted session */
    }
  }

  /**
   * Remove a rolled-back source session for good. The harness keeps session logs
   * append-only and offers no delete API, so this retires the artifact itself:
   * detach the live Session, delete its directory, and drop its archive flag /
   * workspace accounting / projection cache. The normal path never archives, so
   * repeated rewinds cannot fill the archive with copies of one conversation.
   */
  async function purge(sessionId, ticket) {
    const directory = await sessionDirectory(SESSIONS_ROOT, sessionId);
    if (ticket) await checkPurge(ticket);
    let detachedLive = false;
    if (directory === undefined) {
      // A missing directory may also mean an unavailable storage root.
      if (!ticket) {
        detachedLive = await detachSession(sessionId);
        await cleanupSession(sessionId, detachedLive);
      }
      return { removed: false, archivedOnly: false, message: '未找到会话日志目录，未删除任何内容。' };
    }
    if (ctx.get('sessions')?.get?.(sessionId) !== undefined) {
      try {
        detachedLive = await detachSession(sessionId, ticket);
      } catch (error) {
        if (error?.rewindCode !== 'detach-failed') throw error;
        // Leaving a live session with its log is better than deleting the log
        // out from under it; hide the row with the old archive fallback.
        try {
          await ctx.workspaceController.archiveSession({ sessionId, stopActivity: !ticket });
          return { removed: false, archivedOnly: true, message: `${text(error)}，已移出侧边栏` };
        } catch (archiveError) {
          return { removed: false, archivedOnly: false, message: `${text(error)}；${text(archiveError)}` };
        }
      }
    }
    let failure;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (ticket && (ctx.get('sessions')?.get?.(sessionId) !== undefined || Date.now() >= ticket.expires)) {
        throw userError('invalid-purge', '原会话已重新打开或清理凭证已过期。');
      }
      try {
        await fsp.rm(directory, { recursive: true, force: true });
        failure = undefined;
        break;
      } catch (error) {
        failure = error;
        await delay(250);
      }
    }
    if (failure !== undefined) {
      // Keep the old fallback only when the bytes could not be removed.
      try {
        await ctx.workspaceController.archiveSession({ sessionId, stopActivity: !ticket });
        return { removed: false, archivedOnly: true, message: `日志目录无法删除，已移出侧边栏：${text(failure)}` };
      } catch (archiveError) {
        return { removed: false, archivedOnly: false, message: `日志目录无法删除，且未能移出侧边栏：${text(failure)}；${text(archiveError)}` };
      }
    }
    await cleanupSession(sessionId, detachedLive);
    return { removed: true, archivedOnly: false };
  }

  async function dispatch(endpoint, payload) {
    const sessionId = String(payload?.sessionId ?? '');
    if (!validSessionId(sessionId)) throw userError('invalid-session', '会话标识无效。');
    if (endpoint === 'inspect') {
      return ordered([sessionId], () => inspect(sessionId, payload));
    }
    if (endpoint === 'execute') {
      return ordered([sessionId], () => execute(payload));
    }
    if (endpoint === 'purge') {
      const ticket = tickets.get(payload.purgeToken);
      if (!ticket || ticket.sessionId !== sessionId || ticket.childId !== payload.childId || sessionId === ticket.childId) {
        throw userError('invalid-purge', '清理凭证无效或已过期，原会话已保留。');
      }
      tickets.delete(payload.purgeToken);
      clearTimeout(ticket.timer);
      return ordered([sessionId, ticket.childId], () => purge(sessionId, ticket));
    }
    throw userError('unknown-endpoint', `未知接口：${endpoint}`);
  }


  function json(body) {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  function tooLarge() {
    return json({ ok: false, error: { code: 'message-rewind/failed', message: '请求体过大。', details: { rewindCode: 'request-too-large' } } });
  }

  /**
   * Serve one endpoint as a Fetch route. The `/api` carrier has already
   * authenticated the caller and buffered the body, so this only parses it;
   * the failure shape stays the one the browser half translates
   * (`{ ok: false, error: { message, details.rewindCode } }`).
   * @param endpoint - one of `inspect`, `execute`, `purge`.
   * @param request - Fetch request carrying the JSON payload.
   * @returns the JSON reply the browser half expects.
   */
  async function serveEndpoint(endpoint, request) {
    // The carrier buffers up to its own limit (hundreds of MiB by default), so
    // refuse an oversized payload from its declared length before turning the
    // whole body into one utf8 string.
    const declared = Number(request.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return tooLarge();
    let payload;
    try {
      const raw = await request.text();
      if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return tooLarge();
      payload = raw === '' ? undefined : JSON.parse(raw);
    } catch {
      payload = undefined;
    }
    try {
      return json({ ok: true, value: await dispatch(endpoint, payload) });
    } catch (error) {
      const rewindCode = typeof error?.rewindCode === 'string' ? error.rewindCode : 'unknown';
      return json({ ok: false, error: { code: 'message-rewind/failed', message: text(error), details: { rewindCode, files: error?.files } } });
    }
  }

  function registerRoutes() {
    // Registrations belong to this plugin's fiber: unloading the plugin removes
    // them (verified on 0.2.2-rc.5 and 0.2.3-alpha.4), and registering the same
    // path twice while it is still mounted is a hard configuration error.
    const disposers = ENDPOINTS.map((endpoint) => ctx.connection.fetch.register({
      path: `${ROUTE_PREFIX}/${endpoint}`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: (request) => serveEndpoint(endpoint, request),
    }));
    return () => {
      for (const dispose of disposers) dispose();
      for (const ticket of tickets.values()) clearTimeout(ticket.timer);
      tickets.clear();
    };
  }

  ctx.effect(registerRoutes, 'message-rewind: api fetch routes');
}
