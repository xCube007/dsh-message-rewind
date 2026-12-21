/**
 * File-rewind self-check against a real temporary directory. The recorded
 * diffs are handcrafted to match what `dsh-workspace-changes` produces: it diffs
 * newline-terminated text with jsdiff but hands back every hunk line without its
 * newline — an empty body is one blank line — and a deletion is
 * `before: true, after: false`.
 */
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planRewind, applyRewind, invert } from './files.js';

let passed = 0;
const check = (label, fn) => fn().then(() => { passed += 1; }, (error) => { throw new Error(`${label}: ${error.message}`); });

const workspace = await fsp.mkdtemp(join(tmpdir(), 'dmr-files-'));
const recordsFor = (entries) => entries.map(({ seq, files }) => ({
  seq,
  summary: { turn: 1, cwd: workspace, files, total: files.length, added: 0, deleted: 0 },
}));
const readDiffFrom = (table) => async (seq, index) => {
  const found = table[`${seq}:${index}`];
  if (!found) throw new Error(`no recorded diff for ${seq}:${index}`);
  return found;
};
const abs = (name) => join(workspace, name);
const textDiff = (path, before, after, hunks) => ({ kind: 'text', path, display: path, before, after, hunks, coarse: false });

// --- a turn that deleted a file is restorable ------------------------------
const deletedName = 'deleted.txt';
const deletedBefore = 'one\ntwo\n';
const deletedDiff = textDiff(deletedName, true, false, [{ oldStart: 1, oldLines: 2, newStart: 0, newLines: 0, lines: ['-one\n', '-two\n'] }]);
await check('deleted file is recreated', async () => {
  assert.deepEqual(await readExists(deletedName), null);
  const targets = await planRewind(readDiffFrom({ '1:0': deletedDiff }), recordsFor([{ seq: 1, files: [{ path: deletedName, display: deletedName }] }]));
  assert.deepEqual([...targets.values()][0].original, { exists: true, text: deletedBefore });
  await applyRewind(targets);
  assert.equal(await fsp.readFile(abs(deletedName), 'utf8'), deletedBefore);
});

// --- a turn that created a file is undone by removing it --------------------
const createdName = 'created.txt';
const createdDiff = textDiff(createdName, false, true, [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+abc'] }]);
await check('created file is removed', async () => {
  await fsp.writeFile(abs(createdName), 'abc', 'utf8');
  const targets = await planRewind(readDiffFrom({ '2:0': createdDiff }), recordsFor([{ seq: 2, files: [{ path: createdName, display: createdName }] }]));
  assert.deepEqual([...targets.values()][0].original, { exists: false, text: null });
  await applyRewind(targets);
  await assert.rejects(() => fsp.stat(abs(createdName)));
});

// --- the recorder's hunk lines carry no newline; a blank line is one line ---
const blankCreatedName = 'blank-created.txt';
const blankCreatedDiff = textDiff(blankCreatedName, false, true, [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 3, lines: ['+a', '+', '+b'] }]);
await check('created file with a blank line is removed', async () => {
  await fsp.writeFile(abs(blankCreatedName), 'a\n\nb\n', 'utf8');
  const targets = await planRewind(readDiffFrom({ '13:0': blankCreatedDiff }), recordsFor([{ seq: 13, files: [{ path: blankCreatedName, display: blankCreatedName }] }]));
  assert.deepEqual([...targets.values()][0].original, { exists: false, text: null });
  await applyRewind(targets);
  await assert.rejects(() => fsp.stat(abs(blankCreatedName)));
});

const blankEditedName = 'blank-edited.txt';
const blankEditedDiff = textDiff(blankEditedName, true, true, [{ oldStart: 1, oldLines: 4, newStart: 1, newLines: 4, lines: [' a', ' ', '-b', '+B', ' c'] }]);
await check('blank context line still inverts a modification', async () => {
  await fsp.writeFile(abs(blankEditedName), 'a\n\nB\nc\n', 'utf8');
  const targets = await planRewind(readDiffFrom({ '14:0': blankEditedDiff }), recordsFor([{ seq: 14, files: [{ path: blankEditedName, display: blankEditedName }] }]));
  await applyRewind(targets);
  assert.equal(await fsp.readFile(abs(blankEditedName), 'utf8'), 'a\n\nb\nc\n');
});

// --- a turn that modified a file is reverted -------------------------------
const editedName = 'edited.txt';
const editedDiff = textDiff(editedName, true, true, [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' zero\n', ' one\n', '-two\n', '+TWO\n'] }]);
await check('modified file is reverted', async () => {
  await fsp.writeFile(abs(editedName), 'zero\none\nTWO\n', 'utf8');
  const targets = await planRewind(readDiffFrom({ '3:0': editedDiff }), recordsFor([{ seq: 3, files: [{ path: editedName, display: editedName }] }]));
  await applyRewind(targets);
  assert.equal(await fsp.readFile(abs(editedName), 'utf8'), 'zero\none\ntwo\n');
});

// --- a file stored without a final newline still matches the diff ----------
const bareName = 'bare.txt';
const bareDiff = textDiff(bareName, true, true, [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [' x\n', '+y'] }]);
await check('unterminated file is reverted', async () => {
  await fsp.writeFile(abs(bareName), 'x\ny', 'utf8');
  const targets = await planRewind(readDiffFrom({ '4:0': bareDiff }), recordsFor([{ seq: 4, files: [{ path: bareName, display: bareName }] }]));
  await applyRewind(targets);
  assert.equal(await fsp.readFile(abs(bareName), 'utf8'), 'x\n');
});

// --- a UTF-8 BOM survives the round trip -----------------------------------
const bomName = 'bom.txt';
const bomDiff = textDiff(bomName, true, true, [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' \uFEFFone\n', '-two\n', '+TWO\n'] }]);
await check('utf-8 BOM file is reverted without losing the BOM', async () => {
  const bom = Buffer.from([0xEF, 0xBB, 0xBF]);
  await fsp.writeFile(abs(bomName), Buffer.concat([bom, Buffer.from('one\nTWO\n', 'utf8')]));
  const targets = await planRewind(readDiffFrom({ '10:0': bomDiff }), recordsFor([{ seq: 10, files: [{ path: bomName, display: bomName }] }]));
  await applyRewind(targets);
  const bytes = await fsp.readFile(abs(bomName));
  assert.deepEqual([...bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
  assert.equal(bytes.toString('utf8'), '\uFEFFone\ntwo\n');
});

// --- a created file edited after its turn is refused, not deleted ----------
const createdLaterName = 'created-later.txt';
const createdLaterDiff = textDiff(createdLaterName, false, true, [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+original\n'] }]);
await check('created file edited later is refused', async () => {
  await fsp.writeFile(abs(createdLaterName), 'original\nplus a manual edit\n', 'utf8');
  await assert.rejects(
    () => planRewind(readDiffFrom({ '11:0': createdLaterDiff }), recordsFor([{ seq: 11, files: [{ path: createdLaterName, display: createdLaterName }] }])),
    /created-later\.txt：.*在记录之后又被修改过/,
  );
  await fsp.writeFile(abs(createdLaterName), 'original\n', 'utf8');
  const targets = await planRewind(readDiffFrom({ '12:0': createdLaterDiff }), recordsFor([{ seq: 12, files: [{ path: createdLaterName, display: createdLaterName }] }]));
  await applyRewind(targets);
  await assert.rejects(() => fsp.stat(abs(createdLaterName)));
});

// --- a file changed after that turn refuses instead of guessing -------------
await check('conflicting later edit is refused', async () => {
  await fsp.writeFile(abs(editedName), 'zero\none\nTHREE\n', 'utf8');
  await assert.rejects(
    () => planRewind(readDiffFrom({ '5:0': editedDiff }), recordsFor([{ seq: 5, files: [{ path: editedName, display: editedName }] }])),
    /edited\.txt：.*(在记录之后又被修改过|文件版本已改变)/,
  );
});

// --- a hunk-less record is a rename, a chmod, or a newline-only edit --------
// The recorder terminates both sides before diffing, so a pure `git mv` (and
// a chmod-only change) lists the file with no hunks, under its NEW path only;
// writing that path back can never restore the old one.
const hunklessName = 'hunkless.txt';
const hunklessDiff = textDiff(hunklessName, true, true, []);
await check('a hunk-less modification is refused instead of rewritten', async () => {
  await fsp.writeFile(abs(hunklessName), 'same\n', 'utf8');
  await assert.rejects(
    () => planRewind(readDiffFrom({ '15:0': hunklessDiff }), recordsFor([{ seq: 15, files: [{ path: hunklessName, display: hunklessName }] }])),
    /没有可回滚的文本行/,
  );
});

// --- several turns on one path unwind newest first -------------------------
const chainedName = 'chained.txt';
const chainedCreated = textDiff(chainedName, false, true, [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+abc'] }]);
const chainedEdited = textDiff(chainedName, true, true, [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [' abc\n', '+def\n'] }]);
await check('multi-turn path unwinds to absent', async () => {
  await fsp.writeFile(abs(chainedName), 'abc\ndef\n', 'utf8');
  const targets = await planRewind(
    readDiffFrom({ '6:0': chainedCreated, '7:0': chainedEdited }),
    recordsFor([
      { seq: 6, files: [{ path: chainedName, display: chainedName }] },
      { seq: 7, files: [{ path: chainedName, display: chainedName }] },
    ]),
  );
  await applyRewind(targets);
  await assert.rejects(() => fsp.stat(abs(chainedName)));
});

// --- undo restores exactly what the rewind replaced --------------------------
await check('undo restores the pre-rewind state', async () => {
  await fsp.writeFile(abs(editedName), 'zero\none\nTWO\n', 'utf8');
  const targets = await planRewind(readDiffFrom({ '8:0': editedDiff }), recordsFor([{ seq: 8, files: [{ path: editedName, display: editedName }] }]));
  const applied = await applyRewind(targets);
  assert.equal(await fsp.readFile(abs(editedName), 'utf8'), 'zero\none\ntwo\n');
  await applied.undo();
  assert.equal(await fsp.readFile(abs(editedName), 'utf8'), 'zero\none\nTWO\n');
});

// A save during planning or after a successful rewind must survive both directions.
for (const [kind, diff, initial] of [
  ['modify', editedDiff, 'zero\none\nTWO\n'], ['remove', createdDiff, 'abc'], ['recreate', deletedDiff, null],
]) {
  const name = `race-${kind}.txt`;
  const makePlan = async () => {
    if (initial === null) await fsp.rm(abs(name), { force: true });
    else await fsp.writeFile(abs(name), initial);
    return planRewind(async () => diff, recordsFor([{ seq: 30, files: [{ path: name, display: name }] }]));
  };
  await check(`${kind} refuses a save after planning`, async () => {
    const targets = await makePlan();
    await fsp.writeFile(abs(name), 'manual save');
    await assert.rejects(applyRewind(targets), { rewindCode: 'file-changed', files: [name] });
    assert.equal(await readExists(name), 'manual save');
  });
  await check(`undo of ${kind} preserves a later save`, async () => {
    const applied = await applyRewind(await makePlan());
    await fsp.writeFile(abs(name), 'manual save');
    await assert.rejects(applied.undo(), { rewindCode: 'file-restore-failed', files: [name] });
    assert.equal(await readExists(name), 'manual save');
  });
}

// --- a write failure while preparing the replacement leaves the target intact --
await check('a failed atomic replacement restores earlier targets and leaves the current one intact', async () => {
  const firstName = 'atomic-a.txt';
  const secondName = 'atomic-b.txt';
  await fsp.writeFile(abs(firstName), 'A after\n', 'utf8');
  await fsp.writeFile(abs(secondName), 'B after\n', 'utf8');
  const firstDiff = textDiff(firstName, true, true, [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-A before', '+A after'] }]);
  const secondDiff = textDiff(secondName, true, true, [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-B before', '+B after'] }]);
  const targets = await planRewind(
    readDiffFrom({ '20:0': firstDiff, '21:0': secondDiff }),
    recordsFor([
      { seq: 20, files: [{ path: firstName, display: firstName }] },
      { seq: 21, files: [{ path: secondName, display: secondName }] },
    ]),
  );
  const realWriteFile = fsp.writeFile;
  let injected = false;
  fsp.writeFile = async function (file, value, ...rest) {
    if (!injected && String(file).includes(`.${secondName}.`) && String(file).endsWith('.tmp')) {
      injected = true;
      await realWriteFile.call(this, file, 'partial');
      throw Object.assign(new Error('injected disk full'), { code: 'ENOSPC' });
    }
    return realWriteFile.call(this, file, value, ...rest);
  };
  try {
    await assert.rejects(() => applyRewind(targets), /injected disk full/);
  } finally {
    fsp.writeFile = realWriteFile;
  }
  assert.equal(await fsp.readFile(abs(firstName), 'utf8'), 'A after\n', 'the already-rewritten first file was restored');
  assert.equal(await fsp.readFile(abs(secondName), 'utf8'), 'B after\n', 'the current target was never truncated');
  assert.deepEqual((await fsp.readdir(workspace)).filter((name) => name.endsWith('.tmp')), [], 'no temp file is left behind');
});

// --- a path outside the recorded workspace is refused ----------------------
await check('path outside the workspace is refused', async () => {
  await assert.rejects(
    () => planRewind(readDiffFrom({}), recordsFor([{ seq: 9, files: [{ path: '../escape.txt', display: '../escape.txt' }] }])),
    /不在该轮工作区内/,
  );
});

// --- a directory link inside the workspace cannot redirect writes outside ----
await check('a directory link cannot escape the workspace', async () => {
  const outside = await fsp.mkdtemp(join(tmpdir(), 'dmr-files-outside-'));
  const linked = join(workspace, 'linked-dir');
  await fsp.writeFile(join(outside, 'outside.txt'), 'outside\n', 'utf8');
  try {
    await fsp.symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(
      () => planRewind(
        readDiffFrom({}),
        recordsFor([{ seq: 22, files: [{ path: 'linked-dir/outside.txt', display: 'linked-dir/outside.txt' }] }]),
      ),
      /经链接指向该轮工作区外/,
    );
    assert.equal(await fsp.readFile(join(outside, 'outside.txt'), 'utf8'), 'outside\n');
  } catch (error) {
    if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error;
  } finally {
    await fsp.rm(linked, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(outside, { recursive: true, force: true }).catch(() => {});
  }
});

// --- invert is a pure total function on absence ----------------------------
assert.deepEqual(invert({ exists: false, text: null }, deletedDiff), { exists: true, text: deletedBefore });
assert.deepEqual(invert({ exists: true, text: 'abc' }, createdDiff), { exists: false, text: null });
assert.throws(() => invert({ exists: true, text: 'abc changed' }, createdDiff), /在记录之后又被修改过/);
assert.throws(() => invert({ exists: true, text: 'same\n' }, textDiff('rename.txt', true, true, [])), /没有可回滚的文本行/);

async function readExists(name) {
  try {
    return await fsp.readFile(abs(name), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

await fsp.rm(workspace, { recursive: true, force: true });
console.log(`files self-check passed (${passed} scenarios)`);
