/**
 * File rewind: turn one recorded change list back into the pre-cut file state.
 *
 * The recorder compares each file at turn start and turn end, so a deletion is
 * representable — `before: true, after: false` — and restoring it means writing
 * the pre-turn text back. This module keeps that math independent of Cordis so
 * it can be tested against a real directory.
 */
import { promises as fsp } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { inversePatch, terminated, textSide, userError } from './rewind.js';

const MAX_TEXT_BYTES = 4 * 1024 * 1024;

const text = (error) => (error instanceof Error ? error.message : String(error));

export function insideRoot(root, path) {
  const prefix = root.endsWith(sep) ? root : root + sep;
  return path !== root && path.startsWith(prefix);
}

function isWithin(root, path) {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function realpathOrNearest(path) {
  let current = path;
  for (;;) {
    try {
      return await fsp.realpath(current);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

/**
 * Prove a target and its parent directory still resolve inside the recorded
 * workspace. Lexical prefix checks alone are not enough: a directory junction
 * inside the workspace can redirect reads and writes elsewhere, and a dangling
 * symlink at the target would otherwise look like an absent file.
 * @param root - recorded workspace directory.
 * @param path - resolved target path under that root.
 * @param display - user-facing path for errors.
 */
export async function assertPathConfined(root, path, display) {
  let realRoot;
  let realParent;
  try {
    realRoot = await fsp.realpath(root);
    realParent = await realpathOrNearest(dirname(path));
  } catch (error) {
    throw userError('path-escape', `${display} 不在该轮工作区内，或所在目录无法验证，未回滚任何文件。`);
  }
  if (!isWithin(realRoot, realParent)) {
    throw userError('path-escape', `${display} 经链接指向该轮工作区外，未回滚任何文件。`);
  }
  try {
    const info = await fsp.lstat(path);
    if (info.isSymbolicLink()) throw userError('path-escape', `${display} 是符号链接，未回滚任何文件。`);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

async function checkState({ root, path, display }, expected) {
  await assertPathConfined(root, path, display);
  const current = await readFileState(path, display);
  if (current.exists !== expected.exists || current.text !== expected.text) {
    throw userError('file-changed', `${display} 在回滚期间发生变化，已停止覆盖。`);
  }
}

/** Apply and compensation share the same conflict check, in opposite directions. */
async function replaceState(target, expected, next) {
  const { path, root, display } = target;
  if (!next.exists) {
    await checkState(target, expected);
    await fsp.rm(path);
    return;
  }
  await assertPathConfined(root, path, display);
  await fsp.mkdir(dirname(path), { recursive: true });
  await assertPathConfined(root, path, display);
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  let mode;
  try {
    mode = (await fsp.stat(path)).mode & 0o777;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  try {
    await fsp.writeFile(temporary, next.text, {
      encoding: 'utf8',
      flag: 'wx',
      ...(mode === undefined ? {} : { mode }),
    });
    if (mode !== undefined) await fsp.chmod(temporary, mode).catch(() => {});
    // Check after staging, not before a potentially slow write. A new file
    // must never replace a file that appeared even after this final check.
    await checkState(target, expected);
    if (expected.exists) await fsp.rename(temporary, path);
    else await fsp.link(temporary, path);
  } finally {
    await fsp.rm(temporary, { force: true }).catch(() => {});
  }
}

/** Read one file as UTF-8 text, reporting absence instead of failing. */
export async function readFileState(path, display) {
  let info;
  try {
    info = await fsp.lstat(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, text: null };
    throw userError('file-unreadable', `无法读取 ${display}：${text(error)}`);
  }
  if (info.isSymbolicLink() || !info.isFile()) throw userError('file-unreadable', `${display} 不是普通文件，未回滚任何文件。`);
  if (info.size > MAX_TEXT_BYTES) throw userError('file-too-large', `${display} 超过文本回滚上限，未回滚任何文件。`);
  const bytes = await fsp.readFile(path);
  try {
    // The recorder reads text with `readFile(…, 'utf8')`, which keeps a BOM.
    // TextDecoder strips it by default, so keep it here or every context line
    // of a BOM file compares unequal and a silent rewrite drops the bytes.
    return { exists: true, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    throw userError('file-binary', `${display} 不是 UTF-8 文本，未回滚任何文件。`);
  }
}

/**
 * Apply one recorded diff backwards: current state in, the state before that turn out.
 * @param state - what is on disk now.
 * @param diff - the recorded text comparison.
 * @returns the state this turn started from.
 */
export function invert(state, diff) {
  if (state.exists !== diff.after) throw userError('file-changed', `${diff.display} 在记录之后又被修改过，已停止回滚。`);
  // A rename, a permission-only change, or a trailing-newline edit compares
  // equal after the recorder terminates both sides: both files exist but the
  // diff has no hunks. The recorder lists a rename only under its NEW path,
  // so writing that path back can never restore the old one; refuse instead
  // of reporting a silent success.
  if (diff.before && diff.after && (diff.hunks?.length ?? 0) === 0) {
    throw userError('unsupported-diff', `${diff.display} 没有可回滚的文本行，可能是重命名或权限变更。`);
  }
  // A file this turn created has nothing to invert: the pre-turn state is absence.
  // Its current content is still compared, so a later edit is refused instead of
  // being deleted silently.
  if (!diff.before) {
    const expected = textSide(true, diff.hunks, true) ?? '';
    if (terminated(state.text ?? '') !== expected) throw userError('file-changed', `${diff.display} 在记录之后又被修改过，已停止回滚。`);
    return { exists: false, text: null };
  }
  // A file this turn deleted restores from the removed lines alone.
  if (!diff.after) return { exists: true, text: textSide(true, diff.hunks, false) };
  return { exists: true, text: inversePatch(state.text ?? '', diff.hunks) };
}

async function pruneEmptyParents(path, root) {
  let parent = dirname(path);
  while (insideRoot(root, parent)) {
    try {
      const entries = await fsp.readdir(parent);
      if (entries.length > 0) return;
      await fsp.rmdir(parent);
    } catch {
      return;
    }
    parent = dirname(parent);
  }
}

/**
 * Resolve every touched file to its pre-cut content without touching disk.
 * @param readDiff - reads one recorded comparison; throws when it is unavailable.
 * @param records - `workspace/changes` records in ascending sequence order.
 * @returns per-path plan carrying the current state and the target state.
 */
export async function planRewind(readDiff, records) {
  const targets = new Map();
  for (const { seq, summary } of records) {
    if (!summary) continue;
    const root = resolve(summary.cwd);
    for (let index = 0; index < summary.files.length; index += 1) {
      const file = summary.files[index];
      const path = resolve(root, file.path);
      if (!insideRoot(root, path)) throw userError('path-escape', `${file.display} 不在该轮工作区内，未回滚任何文件。`, [file.display]);
      if (!targets.has(path)) targets.set(path, { path, display: file.display, root, steps: [] });
      targets.get(path).steps.push({ seq, index });
    }
  }
  for (const target of targets.values()) {
    try {
      await assertPathConfined(target.root, target.path, target.display);
      target.actual = await readFileState(target.path, target.display);
      let state = { ...target.actual };
      // Newest change first: each diff expects the file as that turn left it.
      for (let index = target.steps.length - 1; index >= 0; index -= 1) {
        const step = target.steps[index];
        state = invert(state, await readDiff(step.seq, step.index));
      }
      target.original = state;
    } catch (error) {
      throw userError(error?.rewindCode ?? 'file-rewind', `${target.display}：${text(error)}`, [target.display]);
    }
  }
  return targets;
}

async function restoreTargets(done) {
  const failures = [];
  for (const target of [...done].reverse()) {
    try {
      await replaceState(target, target.original, target.actual);
    } catch (restoreError) {
      failures.push({ file: target.display, reason: text(restoreError) });
    }
  }
  if (failures.length) {
    const reasons = failures.map(({ file, reason }) => `${file}：${reason}`).join('；');
    throw userError('file-restore-failed', `文件未能恢复原状，请人工检查：${reasons}`, failures.map(({ file }) => file));
  }
}

/**
 * Write every planned pre-cut content and return an undo restoring the current state.
 * @param targets - the plan from {@link planRewind}.
 * @returns the number of files written and the undo, or throws after undoing a partial write.
 */
export async function applyRewind(targets) {
  const done = [];
  for (const target of targets.values()) {
    if (!target.original.exists && !target.actual.exists) continue;
    try {
      await replaceState(target, target.actual, target.original);
      done.push(target);
    } catch (error) {
      await restoreTargets(done);
      throw userError(error?.rewindCode ?? 'file-rewind', text(error), [target.display]);
    }
  }
  for (const target of done) if (!target.original.exists) await pruneEmptyParents(target.path, target.root);
  return { written: done.length, undo: () => restoreTargets(done) };
}
