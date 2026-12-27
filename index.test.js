/**
 * Self-check for the Host half's disk and RPC surface.
 *
 * `sessionDirectory` is the only place that maps a session id onto disk, so it
 * must never return a path outside the sessions root — a bad id previously
 * resolved to `$DSH_HOME` or a parent directory before `purge` recursively
 * removed it. The route check drives the registered `/api` Fetch routes with a
 * stub context so body parsing, error codes, and the purge guard stay covered
 * without a running Harness.
 */
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// `SESSIONS_ROOT` is fixed when the module loads, so point it at a throwaway
// home before importing; the purge checks below create and remove real paths.
const testHome = await fsp.mkdtemp(join(tmpdir(), 'dmr-home-'));
process.env.DSH_HOME = testHome;
const { apply, sessionDirectory, validSessionId, resolveDshHome } = await import('./index.js');
const sessionsRoot = join(testHome, 'sessions');
await fsp.mkdir(sessionsRoot, { recursive: true });

let passed = 0;
const check = async (label, fn) => {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    throw new Error(`${label}: ${error.message}`);
  }
};

const root = await fsp.mkdtemp(join(tmpdir(), 'dmr-sessions-'));
const realRoot = await fsp.realpath(root);
const nested = 'session-11111111-2222-3333-4444-555555555555';
const flat = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

await check('nested project directory is found', async () => {
  await fsp.mkdir(join(realRoot, '--workspace--', nested), { recursive: true });
  assert.equal(await sessionDirectory(realRoot, nested), join(realRoot, '--workspace--', nested));
});

await check('root-level session directory is found', async () => {
  await fsp.mkdir(join(realRoot, flat), { recursive: true });
  assert.equal(await sessionDirectory(realRoot, flat), join(realRoot, flat));
});

await check('path traversal ids are rejected', async () => {
  for (const id of ['..', '../..', '../../..', 'session-..', 'session-../..', 'a/b', 'C:\\Windows', '', 'session-']) {
    assert.equal(await sessionDirectory(realRoot, id), undefined, `accepted ${JSON.stringify(id)}`);
  }
});

await check('id validation matches the harness format', async () => {
  assert.equal(validSessionId(nested), true);
  assert.equal(validSessionId('session-123'), true);
  assert.equal(validSessionId('..'), false);
  assert.equal(validSessionId('session-..'), false);
  assert.equal(validSessionId('session-1/../..'), false);
  assert.equal(validSessionId(42), false);
});

await check('DSH_HOME supports the same blank fallback and tilde expansion as the harness', async () => {
  assert.equal(resolveDshHome(), testHome, 'an explicit absolute home is resolved as-is');
  assert.equal(resolveDshHome('~/custom-dsh'), join(homedir(), 'custom-dsh'));
  assert.equal(resolveDshHome('   '), join(homedir(), '.dsh'));
});

await check('a junction cannot escape the sessions root', async () => {
  const outsideParent = await fsp.mkdtemp(join(tmpdir(), 'dmr-outside-'));
  const linked = 'session-99999999-8888-7777-6666-555555555555';
  const outside = join(outsideParent, linked);
  const linkedPath = join(realRoot, '--workspace--', linked);
  await fsp.mkdir(outside, { recursive: true });
  try {
    await fsp.symlink(outside, linkedPath, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    await fsp.rm(outsideParent, { recursive: true, force: true });
    if (error?.code === 'EPERM' || error?.code === 'EACCES') return;
    throw error;
  }
  try {
    assert.equal(await sessionDirectory(realRoot, linked), undefined);
  } finally {
    // A junction is removed like a file, but only when `recursive` is set on
    // Windows; a bare rm leaves the reparse point behind and the root cleanup
    // below then fails with ENOTEMPTY.
    await fsp.rm(linkedPath, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(outsideParent, { recursive: true, force: true });
  }
});

await fsp.rm(realRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

// --- route surface ---------------------------------------------------------
const routeCalls = [];
const promptCalls = [];
const registrations = [];
const makeContext = (overrides = {}) => ({
  effect: (factory) => factory(),
  get: (name) => (name === 'workspaceRegistry'
    ? { list: () => [{ id: 'ws-1', sessionIds: ['session-source'] }] }
    : name === 'sessions'
      ? { get: () => undefined }
      : undefined),
  connection: {
    fetch: {
      register: (route) => { registrations.push(route); return () => {}; },
    },
  },
  workspaceController: {
    archiveSession: async ({ sessionId }) => { routeCalls.push(['archive', sessionId]); },
  },
  workspaceChanges: { summary: () => undefined, diff: async () => undefined },
  sessionQuery: {
    readSession: async () => ({
      session: { id: 'session-source', cwd: 'D:/tmp', agentPreset: 'preset-a' },
      events: [
        { seq: 0, type: 'turn/start', data: { turn: 1 } },
        { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } },
        { seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      ],
    }),
  },
  sessionController: {
    fork: async () => ({ sessionId: 'session-child' }),
    create: async (request) => { routeCalls.push(['create', request]); return { sessionId: 'session-child' }; },
    prompt: async (request) => { promptCalls.push(request); return { accepted: true }; },
  },
  ...overrides,
});

// The Host registers one Fetch route per endpoint; the `/api` carrier hands
// the handler a buffered Fetch Request, so the harness posts a real Request and
// reads the JSON reply. `envelope.result` keeps the assertions below reading
// like the former RPC envelope.
const rpc = async (endpoint, payload) => {
  const route = registrations.filter((candidate) => candidate.path === `/api/message-rewind/${endpoint}`).at(-1);
  if (route === undefined) throw new Error(`no route registered for ${endpoint}`);
  const request = new Request(`http://dsh/api/message-rewind/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const response = await route.fetch(request);
  return { status: response.status, envelope: { result: await response.json() } };
};

await check('the endpoints are registered as buffered /api Fetch routes', async () => {
  apply(makeContext());
  assert.deepEqual(registrations.map((route) => route.path).sort(), [
    '/api/message-rewind/execute',
    '/api/message-rewind/inspect',
    '/api/message-rewind/purge',
  ]);
  for (const route of registrations) {
    assert.equal(route.kind, undefined, 'a Fetch route is not a WebServer route');
    assert.deepEqual(route.methods, ['POST']);
    assert.equal(route.requestBody, 'buffered');
    assert.equal(typeof route.fetch, 'function');
  }
});

await check('a traversal id never reaches the filesystem', async () => {
  apply(makeContext());
  for (const bad of ['..', '../../..', 'session-..', 'session-1/../..']) {
    const { envelope } = await rpc('purge', { sessionId: bad });
    assert.equal(envelope.result.ok, false, `purge accepted ${JSON.stringify(bad)}`);
    assert.equal(envelope.result.error.details.rewindCode, 'invalid-session');
  }
  assert.equal(routeCalls.some((call) => call[0] === 'archive'), false, 'purge archived before validating');
});

await check('a malformed body is answered with a shaped code', async () => {
  apply(makeContext());
  const route = registrations.find((candidate) => candidate.path === '/api/message-rewind/purge');
  const response = await route.fetch(new Request('http://dsh/api/message-rewind/purge', { method: 'POST', body: 'not json' }));
  const envelope = await response.json();
  assert.equal(response.status, 200);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.details.rewindCode, 'invalid-session');
});

// The `/api` carrier buffers up to its own (much larger) limit, so the plugin
// keeps its 1 MiB budget: declared length first, actual bytes after reading.
await check('an oversized payload is refused by its declared length', async () => {
  apply(makeContext());
  const route = registrations.find((candidate) => candidate.path === '/api/message-rewind/inspect');
  const response = await route.fetch(new Request('http://dsh/api/message-rewind/inspect', {
    method: 'POST',
    headers: { 'content-length': String(2 * 1024 * 1024) },
  }));
  const envelope = await response.json();
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.details.rewindCode, 'request-too-large');
});

await check('an oversized body without a declared length is still refused', async () => {
  apply(makeContext());
  const route = registrations.find((candidate) => candidate.path === '/api/message-rewind/inspect');
  const response = await route.fetch(new Request('http://dsh/api/message-rewind/inspect', {
    method: 'POST',
    body: 'x'.repeat(1024 * 1024 + 1),
  }));
  const envelope = await response.json();
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.details.rewindCode, 'request-too-large');
});

await check('execute binds the replacement to the source workspace', async () => {
  const { envelope } = await rpc('execute', { sessionId: 'session-source', seq: 1, lastSeq: 2, action: 'edit', text: 'edited', rewindFiles: false, clientTimeZone: 'Asia/Tokyo' });
  assert.equal(envelope.result.ok, true);
  const { purgeToken, ...result } = envelope.result.value;
  assert.ok(purgeToken);
  assert.deepEqual(result, { sessionId: 'session-child', restored: 0, sourceSessionId: 'session-source' });
  assert.deepEqual(routeCalls.filter((call) => call[0] === 'create').at(-1)[1], { workspaceId: 'ws-1', agentPreset: 'preset-a' });
  assert.equal(promptCalls.at(-1).clientTimeZone, 'Asia/Tokyo', 'the resent prompt keeps the browser time zone');
  assert.equal(promptCalls.at(-1).sessionId, 'session-child', 'the prompt goes to the branch, not the source');
});

// A follow-up queued during the preceding turn is inserted before its turn/end
// and claimed after the next turn/start. The fork keeps the insert but not the
// later claim, so the Host must remove the inherited queue item before resending
// the edit; otherwise the rolled-back prompt runs first in the child.
await check('execute clears the fork-inherited inbox before prompting the replacement', async () => {
  const order = [];
  const queueEvents = [
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'first' }] } },
    { seq: 2, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [{ id: 'queued-1' }] } },
    { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { seq: 4, type: 'turn/start', data: { turn: 2 } },
    { seq: 5, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
    { seq: 6, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'queued' }] } },
    { seq: 7, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
    { seq: 8, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [{ id: 'queued-2' }] } },
  ];
  const clearCalls = [];
  const context = makeContext({
    sessionQuery: {
      readSession: async () => ({ session: { id: 'session-source', cwd: 'D:/tmp' }, events: queueEvents }),
    },
    sessionController: {
      fork: async () => { order.push('fork'); return { sessionId: 'session-child' }; },
      create: async () => ({ sessionId: 'session-child' }),
      updateQueue: async (request) => { order.push('clear'); clearCalls.push(request); return { accepted: true }; },
      prompt: async () => { order.push('prompt'); return { accepted: true }; },
    },
  });
  apply(context);
  const inspected = await rpc('inspect', { sessionId: 'session-source', seq: 6 });
  assert.equal(inspected.envelope.result.value.queued, 1, 'the still-pending follow-up is reported');
  const { envelope } = await rpc('execute', { sessionId: 'session-source', seq: 6, lastSeq: inspected.envelope.result.value.lastSeq, action: 'edit', text: 'edited', rewindFiles: false });
  assert.equal(envelope.result.ok, true);
  assert.deepEqual(clearCalls, [{ sessionId: 'session-child', itemId: 'queued-1', action: { kind: 'remove' } }]);
  assert.deepEqual(order, ['fork', 'clear', 'prompt'], 'inherited work is removed before the replacement is queued');
});

// Pins are keyed by session id, so a new branch would start unpinned and the
// conversation would silently lose its pin. The replacement must inherit it.
await check('a pinned source carries its pin to the replacement', async () => {
  const pinned = [];
  const context = makeContext({
    get: (name) => (name === 'workspaceRegistry'
      ? { pinnedSessionIds: ['session-source'], list: () => [{ id: 'ws-1', sessionIds: ['session-source'] }] }
      : undefined),
    workspaceController: {
      archiveSession: async () => {},
      pinSession: async ({ sessionId }) => { pinned.push(sessionId); },
    },
  });
  apply(context);
  const { envelope } = await rpc('execute', { sessionId: 'session-source', seq: 1, lastSeq: 2, action: 'delete', rewindFiles: false });
  assert.equal(envelope.result.ok, true);
  assert.deepEqual(pinned, ['session-child'], 'the replacement carries the source pin');
});

await check('an unpinned source leaves the replacement unpinned', async () => {
  const pinned = [];
  const context = makeContext({
    workspaceController: {
      archiveSession: async () => {},
      pinSession: async ({ sessionId }) => { pinned.push(sessionId); },
    },
  });
  apply(context);
  const { envelope } = await rpc('execute', { sessionId: 'session-source', seq: 1, lastSeq: 2, action: 'delete', rewindFiles: false });
  assert.equal(envelope.result.ok, true);
  assert.deepEqual(pinned, [], 'no pin is invented for an unpinned source');
});

// A file rollback is offered only while every recorded change can be read back
// and reverted. The recorder truncates `files` at maxFiles while `total` keeps
// the real count, and stores a file outside the session cwd as an absolute path
// that the rewind plan refuses; both must show up as `incomplete` before the
// user can confirm a file rollback.
const summaryEvents = [
  { seq: 0, type: 'turn/start', data: { turn: 1 } },
  { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } },
  { seq: 2, type: 'workspace/changes', data: { turn: 1 } },
  { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
];
const contextWithSummary = (summary) => makeContext({
  workspaceChanges: { summary: () => summary, diff: async () => undefined },
  sessionQuery: {
    readSession: async () => ({ session: { id: 'session-source', cwd: tmpdir() }, events: summaryEvents }),
  },
});
const incompleteSummaries = [
  ['a maxFiles-truncated summary', { turn: 1, cwd: tmpdir(), files: [{ path: 'a.txt', display: 'a.txt' }], total: 2, added: 0, deleted: 0 }, ['a.txt']],
  ['a change outside the session cwd', { turn: 1, cwd: tmpdir(), files: [{ path: join(tmpdir(), 'outside.txt'), display: '../outside.txt' }], total: 1, added: 1, deleted: 0 }, ['../outside.txt']],
];
for (const [label, summary, files] of incompleteSummaries) {
  await check(`${label} is reported as incomplete`, async () => {
    apply(contextWithSummary(summary));
    const inspected = await rpc('inspect', { sessionId: 'session-source', seq: 1 });
    assert.deepEqual(inspected.envelope.result.value.files, files);
    assert.equal(inspected.envelope.result.value.incomplete, true);
    const refused = await rpc('execute', { sessionId: 'session-source', seq: 1, lastSeq: inspected.envelope.result.value.lastSeq, action: 'delete', rewindFiles: true });
    assert.equal(refused.envelope.result.ok, false);
    assert.equal(refused.envelope.result.error.details.rewindCode, 'incomplete-snapshot');
  });
}

await check("only a turn's last recorded summary is loaded", async () => {
  const summaries = [];
  const context = makeContext({
    workspaceChanges: {
      summary: (sessionId, seq) => {
        summaries.push(seq);
        return { turn: 1, cwd: 'D:/tmp', files: [], total: 0, added: 0, deleted: 0 };
      },
      diff: async () => undefined,
    },
    sessionQuery: {
      readSession: async () => ({
        session: { id: 'session-source', cwd: 'D:/tmp' },
        events: [
          { seq: 0, type: 'turn/start', data: { turn: 1 } },
          { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } },
          { seq: 2, type: 'workspace/changes', data: { turn: 1 } },
          { seq: 3, type: 'workspace/changes', data: { turn: 1 } },
          { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
        ],
      }),
    },
  });
  apply(context);
  const { envelope } = await rpc('inspect', { sessionId: 'session-source', seq: 1 });
  assert.equal(envelope.result.ok, true);
  assert.deepEqual(summaries, [3]);
});

await check('an oversized text comparison is reported as its own code', async () => {
  const summary = { turn: 1, cwd: tmpdir(), files: [{ path: 'big.txt', display: 'big.txt' }], total: 1, added: 1, deleted: 0 };
  const context = makeContext({
    workspaceChanges: {
      summary: () => summary,
      diff: async () => ({ kind: 'oversized', path: 'big.txt', display: 'big.txt' }),
    },
    sessionQuery: {
      readSession: async () => ({ session: { id: 'session-source', cwd: tmpdir() }, events: summaryEvents }),
    },
  });
  apply(context);
  const { envelope } = await rpc('execute', { sessionId: 'session-source', seq: 1, lastSeq: 3, action: 'delete', rewindFiles: true });
  assert.equal(envelope.result.ok, false);
  assert.equal(envelope.result.error.details.rewindCode, 'oversized-file');
  assert.deepEqual(envelope.result.error.details.files, ['big.txt']);
});

await check('an open turn is refused with a localizable code', async () => {
  const context = makeContext({
    sessionQuery: {
      readSession: async () => ({
        session: { id: 'session-source', cwd: 'D:/tmp' },
        events: [
          { seq: 0, type: 'turn/start', data: { turn: 1 } },
          { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } },
        ],
      }),
    },
  });
  apply(context);
  const { envelope } = await rpc('execute', { sessionId: 'session-source', seq: 1, action: 'delete', rewindFiles: false });
  assert.equal(envelope.result.error.details.rewindCode, 'open-turn');
});

// A built-in command (`/goal`) has no `user/message`: its bubble projects the
// durable `command/run` and only knows the command id, so the Host resolves the
// cut from the run itself and rolls back the command plus everything it caused.
const commandEvents = [
  { seq: 0, type: 'turn/start', data: { turn: 1 } },
  { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } },
  { seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  { seq: 3, type: 'command/run', data: { commandId: 'cmd-goal-1', name: 'goal', args: ' ship it', source: { kind: 'user' } } },
  { seq: 4, type: 'goal/change', data: { kind: 'goal/change' } },
  { seq: 5, type: 'command/done', data: { commandId: 'cmd-goal-1', kind: 'success' } },
  { seq: 6, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [{}] } },
  { seq: 7, type: 'turn/start', data: { turn: 2 } },
  { seq: 8, type: 'user/message', data: { source: { kind: 'goal', goalId: 'g', revision: 1, round: 1 }, content: [] } },
  { seq: 9, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
];
const makeCommandContext = (extra = {}) => makeContext({
  sessionQuery: {
    readSession: async () => ({ session: { id: 'session-source', cwd: 'D:/tmp' }, events: commandEvents }),
  },
  ...extra,
});

await check('a built-in command bubble cuts at its durable run', async () => {
  apply(makeCommandContext());
  const inspected = await rpc('inspect', { sessionId: 'session-source', commandId: 'cmd-goal-1' });
  assert.equal(inspected.envelope.result.ok, true);
  assert.equal(inspected.envelope.result.value.unfinished, false, 'the finished turns leave no open turn');
  const { envelope } = await rpc('execute', { sessionId: 'session-source', commandId: 'cmd-goal-1', lastSeq: inspected.envelope.result.value.lastSeq, action: 'delete', rewindFiles: false });
  assert.equal(envelope.result.ok, true);
  assert.equal(envelope.result.value.sessionId, 'session-child');
  assert.ok(envelope.result.value.purgeToken);
});

await check('a command cut refuses edit before forking', async () => {
  let forks = 0;
  const context = makeCommandContext({
    sessionController: {
      fork: async () => { forks += 1; return { sessionId: 'session-child' }; },
      create: async () => ({ sessionId: 'session-child' }),
      prompt: async () => ({ accepted: true }),
    },
  });
  apply(context);
  const { envelope } = await rpc('execute', { sessionId: 'session-source', commandId: 'cmd-goal-1', lastSeq: 9, action: 'edit', text: '/goal other', rewindFiles: false });
  assert.equal(envelope.result.ok, false);
  assert.equal(envelope.result.error.details.rewindCode, 'command-not-editable');
  assert.equal(forks, 0, 'the refused edit created no branch');
});

await check('an unknown command id is reported as stale', async () => {
  apply(makeCommandContext());
  const { envelope } = await rpc('inspect', { sessionId: 'session-source', commandId: 'cmd-gone' });
  assert.equal(envelope.result.ok, false);
  assert.equal(envelope.result.error.details.rewindCode, 'stale-message');
});

await check('a deleted session is reported with a localizable code', async () => {
  const context = makeContext({
    sessionQuery: {
      readSession: async () => {
        throw Object.assign(new Error('session "session-source" not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' });
      },
    },
  });
  apply(context);
  const { envelope } = await rpc('inspect', { sessionId: 'session-source', seq: 1 });
  assert.equal(envelope.result.ok, false);
  assert.equal(envelope.result.error.details.rewindCode, 'missing-session');
});

// A rejected prompt leaves the forked branch with no turn. Retiring it keeps
// the sidebar at one conversation; the original failure is still what the
// Client reports (the cleanup is best effort).
await check('a rejected edit retires the branch it created', async () => {
  let live = { id: 'session-child' };
  const detached = [];
  const stops = [];
  const context = makeContext({
    get: (name) => {
      if (name === 'sessions') {
        return {
          get: (id) => (id === 'session-child' ? live : undefined),
          flush: async () => {},
          liveEntryFor: () => live,
          detachEntered: () => { detached.push('session-child'); live = undefined; },
        };
      }
      if (name === 'workspaceRegistry') return { list: () => [] };
      return undefined;
    },
    sessionController: {
      fork: async () => ({ sessionId: 'session-child' }),
      create: async () => ({ sessionId: 'session-child' }),
      prompt: async () => { throw new Error('prompt rejected'); },
    },
    parallel: async (event, payload) => { stops.push([event, payload]); },
  });
  apply(context);
  const { envelope } = await rpc('execute', { sessionId: 'session-source', seq: 1, lastSeq: 2, action: 'edit', text: 'edited', rewindFiles: false });
  assert.equal(envelope.result.ok, false);
  assert.match(envelope.result.error.message, /prompt rejected/);
  assert.deepEqual(detached, ['session-child'], 'the rejected branch was retired');
  assert.deepEqual(stops, [['workspace/session-stop', { sessionId: 'session-child', sessionIds: ['session-child'] }]],
    'the abandoned branch is stopped for both old and 0.4+ hosts');
});

// A failed undo must not collapse into the generic `unknown` code: the Client
// has to warn that files need manual checking. The fake create sabotages the
// target path while the fork fails, so restoring the pre-rewind content fails.
await check('a failed undo keeps the file-restore-failed code', async () => {
  const workspace = await fsp.mkdtemp(join(tmpdir(), 'dmr-undo-'));
  const file = join(workspace, 'undo.txt');
  await fsp.writeFile(file, 'after\n', 'utf8');
  const summary = { turn: 1, cwd: workspace, files: [{ path: 'undo.txt', display: 'undo.txt' }], total: 1, added: 1, deleted: 1 };
  const diff = {
    kind: 'text', path: 'undo.txt', display: 'undo.txt', before: true, after: true, coarse: false,
    hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-before', '+after'] }],
  };
  const context = makeContext({
    workspaceChanges: { summary: () => summary, diff: async () => diff },
    sessionQuery: {
      readSession: async () => ({
        session: { id: 'session-source', cwd: workspace },
        events: [
          { seq: 0, type: 'turn/start', data: { turn: 1 } },
          { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } },
          { seq: 2, type: 'workspace/changes', data: { turn: 1 } },
          { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
        ],
      }),
    },
    sessionController: {
      fork: async () => ({ sessionId: 'session-child' }),
      create: async () => {
        await fsp.rm(file, { force: true });
        await fsp.mkdir(file);
        throw new Error('fork failed');
      },
      prompt: async () => ({ accepted: true }),
    },
  });
  apply(context);
  try {
    const { envelope } = await rpc('execute', { sessionId: 'session-source', seq: 1, lastSeq: 3, action: 'delete', rewindFiles: true });
    assert.equal(envelope.result.ok, false);
    assert.equal(envelope.result.error.details.rewindCode, 'file-restore-failed');
    assert.deepEqual(envelope.result.error.details.files, ['undo.txt']);
    assert.match(envelope.result.error.message, /fork failed/);
    assert.match(envelope.result.error.message, /人工检查/);
  } finally {
    await fsp.rm(workspace, { recursive: true, force: true });
  }
});

const makePurgeContext = (sessionId, calls, options = {}) => {
  let live = options.live === false ? undefined : { id: sessionId, seq: 3 };
  const registry = {
    archivedSessionIds: options.archived === true ? [sessionId] : [],
    list: () => [{
      id: 'ws-1',
      sessionIds: [sessionId],
      detachSession: async (id) => { calls.push(['workspace', id]); },
    }],
  };
  return makeContext({
    sessionQuery: {
      readSession: async (id) => {
        if (id === 'session-child' && options.missingChild) throw Object.assign(new Error('missing'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' });
        const events = id === sessionId ? summaryEvents.slice(0, 2).concat({ type: 'turn/end', seq: 2 }, options.extra ?? []) : [];
        return { session: { id }, events };
      },
    },
    get: (name) => {
      if (name === 'sessions') {
        return {
          get: (id) => (id === sessionId ? live : undefined),
          flush: async () => { calls.push('flush'); if (options.resumeDuringFlush) live.seq++; },
          liveEntryFor: () => live,
          detachEntered: () => {
            calls.push('detach');
            if (options.failDetach === true) throw new Error('session is still live');
            live = undefined;
          },
        };
      }
      if (name === 'workspaceRegistry') return registry;
      if (name === 'sessionProjectionCache') {
        return { requireTable: () => ({ delete: async (id) => { calls.push(['cache', id]); } }) };
      }
      return undefined;
    },
    workspaceController: {
      archiveSession: async () => { calls.push('archive'); },
      unarchiveSession: async () => { calls.push('unarchive'); },
    },
    parallel: async (event) => { calls.push(['parallel', event]); },
    emit: (event, id) => { calls.push(['emit', event, id]); },
  });
};

const makeSessionDir = async (sessionId) => {
  const directory = join(sessionsRoot, '--D-Code-test--', sessionId);
  await fsp.mkdir(directory, { recursive: true });
  await fsp.writeFile(join(directory, 'session.v4.jsonl.zstd'), 'log');
  return directory;
};

const authorizePurge = async (sessionId) => {
  const { envelope } = await rpc('execute', { sessionId, seq: 1, lastSeq: 2, action: 'delete' });
  assert.equal(envelope.result.ok, true);
  const { sessionId: childId, purgeToken } = envelope.result.value;
  return { sessionId, childId, purgeToken };
};

await check('a missing or stale preview cannot roll back a newly completed turn', async () => {
  const options = {};
  const request = { sessionId: 'session-preview', seq: 1, action: 'delete', rewindFiles: true };
  apply(makePurgeContext(request.sessionId, [], options));
  const { lastSeq } = (await rpc('inspect', request)).envelope.result.value;
  assert.equal(lastSeq, 2);
  options.extra = [{ seq: 3, type: 'turn/start' }, { seq: 4, type: 'workspace/changes' }, { seq: 5, type: 'turn/end' }];
  for (const value of [undefined, lastSeq]) {
    const { envelope } = await rpc('execute', { ...request, lastSeq: value });
    assert.equal(envelope.result.error.details.rewindCode, 'stale-preview');
  }
});

await check('purge requires a fresh ticket bound to both sessions', async () => {
  const sessionId = 'session-guard';
  const directory = await makeSessionDir(sessionId);
  const calls = [];
  apply(makePurgeContext(sessionId, calls));
  const request = await authorizePurge(sessionId);
  for (const change of [{ purgeToken: undefined }, { purgeToken: 'invalid' }, { sessionId: 'session-other' }, { childId: 'session-other' }]) {
    const { envelope } = await rpc('purge', { ...request, ...change });
    assert.equal(envelope.result.error.details.rewindCode, 'invalid-purge');
  }
  const now = Date.now;
  try {
    Date.now = () => now() + 120_000;
    assert.equal((await rpc('purge', request)).envelope.result.error.details.rewindCode, 'invalid-purge');
  } finally { Date.now = now; }
  assert.deepEqual(calls, []);
  assert.ok(await fsp.stat(directory));
});

for (const [reason, change, code] of [
  ['new work', { extra: [{ seq: 3, type: 'turn/start' }] }, 'stale-preview'],
  ['new completed turn', { extra: [{ seq: 3, type: 'turn/start' }, { seq: 4, type: 'turn/end' }] }, 'stale-preview'],
  ['lost child', { missingChild: true }, 'missing-session'],
  ['live append during flush', { resumeDuringFlush: true }, 'stale-preview'],
]) {
  await check(`purge preserves the source on ${reason}`, async () => {
    const sessionId = 'session-preserve';
    const directory = await makeSessionDir(sessionId);
    const calls = [];
    const options = {};
    apply(makePurgeContext(sessionId, calls, options));
    const request = await authorizePurge(sessionId);
    Object.assign(options, change);
    assert.equal((await rpc('purge', request)).envelope.result.error.details.rewindCode, code);
    assert.ok(await fsp.stat(directory));
    assert.ok(calls.every((call) => call === 'flush'));
    assert.equal((await rpc('purge', request)).envelope.result.error.details.rewindCode, 'invalid-purge');
  });
}

await check('a session change while writing files triggers compensation before forking', async () => {
  const file = join(testHome, 'during-write.txt');
  await fsp.writeFile(file, 'after\n');
  const context = contextWithSummary({ cwd: testHome, files: [{ path: 'during-write.txt', display: 'during-write.txt' }], total: 1 });
  context.workspaceChanges.diff = async () => ({ kind: 'text', before: true, after: true, hunks: [{ newStart: 1, lines: ['-before', '+after'] }] });
  const read = context.sessionQuery.readSession;
  context.sessionQuery.readSession = async () => {
    const snapshot = await read();
    if (await fsp.readFile(file, 'utf8') === 'before\n') {
      snapshot.events = [...snapshot.events, { seq: 4, type: 'turn/start' }];
    }
    return snapshot;
  };
  apply(context);
  const { envelope } = await rpc('execute', { sessionId: 'session-source', seq: 1, lastSeq: 3, action: 'delete', rewindFiles: true });
  assert.equal(envelope.result.error.details.rewindCode, 'stale-preview');
  assert.equal(await fsp.readFile(file, 'utf8'), 'after\n');
});

await check('file reservations span a failed fork and its undo across sessions', async () => {
  const path = join(testHome, 'shared.txt');
  await fsp.writeFile(path, 'after\n');
  const context = contextWithSummary({ cwd: testHome, files: [{ path: 'shared.txt', display: 'shared.txt' }], total: 1 });
  const order = [];
  context.workspaceChanges.diff = async (id) => {
    order.push(id);
    return { kind: 'text', before: true, after: true, hunks: [{ newStart: 1, lines: ['-before', '+after'] }] };
  };
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  context.sessionController.create = async () => {
    if (order[0] === 'session-first' && order.length === 1) {
      entered();
      await wait;
      order.push('failed');
      throw new Error('fork failed');
    }
    return { sessionId: 'session-replacement' };
  };
  apply(context);
  const run = (sessionId) => rpc('execute', { sessionId, seq: 1, lastSeq: 3, action: 'delete', rewindFiles: true });
  const first = run('session-first');
  await Promise.race([started, first.then(() => assert.fail('first fork did not start'))]);
  const second = run('session-second');
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.equal((await first).envelope.result.ok, false);
  assert.equal((await second).envelope.result.ok, true);
  assert.deepEqual(order, ['session-first', 'failed', 'session-second']);
  assert.equal(await fsp.readFile(path, 'utf8'), 'before\n');
});

await check('purge deletes a live source session directly, without archiving', async () => {
  const sessionId = 'session-11111111-1111-1111-1111-111111111111';
  const directory = await makeSessionDir(sessionId);
  const calls = [];
  apply(makePurgeContext(sessionId, calls));
  const request = await authorizePurge(sessionId);
  const { envelope } = await rpc('purge', request);
  assert.equal(envelope.result.ok, true);
  assert.equal(envelope.result.value.removed, true);
  assert.equal((await rpc('purge', request)).envelope.result.error.details.rewindCode, 'invalid-purge');
  assert.equal(await fsp.stat(directory).catch(() => undefined), undefined);
  assert.ok(calls.includes('flush'), 'the live session was flushed before deletion');
  assert.ok(calls.includes('detach'), 'the live session was detached');
  assert.ok(!calls.some((call) => call[0] === 'parallel'), 'source cleanup never stops new work');
  assert.ok(calls.some((call) => call[0] === 'workspace' && call[1] === sessionId), 'workspace accounting was dropped');
  assert.ok(calls.some((call) => call[0] === 'cache' && call[1] === sessionId), 'the projection cache was dropped');
  assert.equal(calls.includes('archive'), false, 'the source was not archived');
});

await check('purge keeps the log and archives when a live session cannot be detached', async () => {
  const sessionId = 'session-33333333-3333-3333-3333-333333333333';
  const directory = await makeSessionDir(sessionId);
  const calls = [];
  apply(makePurgeContext(sessionId, calls, { failDetach: true }));
  const { envelope } = await rpc('purge', await authorizePurge(sessionId));
  assert.equal(envelope.result.value.removed, false);
  assert.equal(envelope.result.value.archivedOnly, true);
  assert.ok(calls.includes('archive'), 'the undetachable session was archived instead');
  assert.ok(await fsp.stat(directory), 'the log was left in place');
});

await check('purge removes a cold session row and its archived flag', async () => {
  const sessionId = 'session-22222222-2222-2222-2222-222222222222';
  const directory = await makeSessionDir(sessionId);
  const calls = [];
  apply(makePurgeContext(sessionId, calls, { live: false, archived: true }));
  const { envelope } = await rpc('purge', await authorizePurge(sessionId));
  assert.equal(envelope.result.value.removed, true);
  assert.equal(await fsp.stat(directory).catch(() => undefined), undefined);
  assert.ok(calls.some((call) => call[0] === 'emit' && call[1] === 'api-session/removed'), 'the client row was removed');
  assert.ok(calls.includes('unarchive'), 'an archive flag left by an older version was dropped');
});

await check('purge reports a missing log directory honestly', async () => {
  const id = 'session-11111111-2222-3333-4444-555555555555';
  apply(makePurgeContext(id, []));
  const { envelope } = await rpc('purge', await authorizePurge(id));
  assert.equal(envelope.result.value.removed, false);
  assert.equal(envelope.result.value.archivedOnly, false);
  assert.equal(routeCalls.some((call) => call[0] === 'archive'), false, 'a missing log was not archived');
});

await fsp.rm(testHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

console.log(`index self-check passed (${passed} scenarios)`);
