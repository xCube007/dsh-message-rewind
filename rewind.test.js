import assert from 'node:assert/strict';
import { prepareCut, commandSeq, inversePatch, textSide, terminated } from './rewind.js';

// Real session order: a turn opens, then the user message lands inside it.
const base = [
  { seq: 0, type: 'turn/start' },
  { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'first' }] } },
  { seq: 2, type: 'turn/end' },
  { seq: 3, type: 'turn/start' },
  { seq: 4, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'second' }] } },
];
const events = [...base, { seq: 5, type: 'workspace/changes' }];
assert.deepEqual(prepareCut(events, 1), { content: [{ type: 'text', text: 'first' }], boundary: undefined, hasOpenTurn: true, records: [5], command: false });
assert.deepEqual(prepareCut(events, 4), { content: [{ type: 'text', text: 'second' }], boundary: 2, hasOpenTurn: true, records: [5], command: false });
const closed = [...base, { seq: 5, type: 'turn/end' }, { seq: 6, type: 'workspace/changes' }];
assert.equal(prepareCut(closed, 4).hasOpenTurn, false);
assert.deepEqual(prepareCut(closed, 4).records, [6]);

// A prompt queued during the previous turn sits between that turn and this one;
// the cut must not hand the branch a still-pending queue item.
const queued = [
  { seq: 0, type: 'turn/start' },
  { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'first' }] } },
  { seq: 2, type: 'turn/end' },
  { seq: 3, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [{ content: [{ type: 'text', text: 'queued' }] }] } },
  { seq: 4, type: 'turn/start' },
  { seq: 5, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'queued' }] } },
  { seq: 6, type: 'turn/end' },
];
assert.equal(prepareCut(queued, 5).boundary, 2);
const doubleQueued = [
  { seq: 0, type: 'turn/start' },
  { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'first' }] } },
  { seq: 2, type: 'turn/end' },
  { seq: 3, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [{}] } },
  { seq: 4, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [{}] } },
  { seq: 5, type: 'turn/start' },
  { seq: 6, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'x' }] } },
];
assert.equal(prepareCut(doubleQueued, 6).boundary, 2);
assert.throws(() => prepareCut(events, 2));
assert.throws(() => prepareCut(events, 0));
assert.throws(() => prepareCut(events, 99));

// A compacted session starts above seq 0; the cut must follow `seq`, not the array index.
const offset = [
  { seq: 40, type: 'turn/start' },
  { seq: 41, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'later' }] } },
  { seq: 42, type: 'turn/end' },
  { seq: 43, type: 'turn/start' },
  { seq: 44, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'last' }] } },
  { seq: 45, type: 'turn/end' },
];
assert.deepEqual(prepareCut(offset, 44), { content: [{ type: 'text', text: 'last' }], boundary: 42, hasOpenTurn: false, records: [], command: false });
assert.deepEqual(prepareCut(offset, 41), { content: [{ type: 'text', text: 'later' }], boundary: undefined, hasOpenTurn: false, records: [], command: false });

// One turn can record `workspace/changes` more than once — the recorder reads
// when the turn stops and again at `turn/end` for a tool result that settled in
// between — and a later record supersedes the earlier ones. Only the last record
// of each turn may be replayed, or the same diff is inverted twice.
const repeated = [
  { seq: 0, type: 'turn/start' },
  { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] } },
  { seq: 2, type: 'workspace/changes', data: { turn: 1 } },
  { seq: 3, type: 'workspace/changes', data: { turn: 1 } },
  { seq: 4, type: 'turn/end' },
  { seq: 5, type: 'turn/start' },
  { seq: 6, type: 'workspace/changes', data: { turn: 2 } },
  { seq: 7, type: 'workspace/changes', data: { turn: 2 } },
  { seq: 8, type: 'turn/end' },
];
assert.deepEqual(prepareCut(repeated, 1).records, [3, 7]);
// A record without a turn number cannot be grouped with a later one, so it stays.
assert.deepEqual(prepareCut([...repeated, { seq: 9, type: 'workspace/changes' }], 1).records, [3, 7, 9]);

// A built-in command (`/goal`, `/goal edit`, …) is a log-only `command/run`
// with no turn of its own. Its durable bubble projects that run, so the cut lands
// just before it and removes the command plus every effect that followed.
const commandLog = [
  { seq: 0, type: 'permission/preset' },
  { seq: 1, type: 'command/run', data: { commandId: 'cmd-1', name: 'goal', args: ' ship it', source: { kind: 'user' } } },
  { seq: 2, type: 'goal/change', data: { kind: 'goal/change' } },
  { seq: 3, type: 'command/done', data: { commandId: 'cmd-1', kind: 'success' } },
  { seq: 4, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [{}] } },
  { seq: 5, type: 'turn/start', data: { turn: 1 } },
  { seq: 6, type: 'user/message', data: { source: { kind: 'goal', goalId: 'g', revision: 1, round: 1 }, content: [] } },
  { seq: 7, type: 'workspace/changes', data: { turn: 1 } },
  { seq: 8, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
];
assert.deepEqual(prepareCut(commandLog, 1), { content: [], boundary: 0, hasOpenTurn: false, records: [7], command: true });
assert.equal(commandSeq(commandLog, 'cmd-1'), 1);
assert.throws(() => commandSeq(commandLog, 'cmd-2'));
assert.throws(() => commandSeq(commandLog, ''));
// A command run inside an open turn cuts before that turn, exactly like a message:
// the branch inherits the turn start, never a turn whose command is gone.
const commandInsideTurn = [
  { seq: 0, type: 'turn/start', data: { turn: 1 } },
  { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] } },
  { seq: 2, type: 'workspace/changes', data: { turn: 1 } },
  { seq: 3, type: 'command/run', data: { commandId: 'cmd-3', name: 'goal', args: ' mid', source: { kind: 'user' } } },
  { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  { seq: 5, type: 'command/run', data: { commandId: 'cmd-4', name: 'goal', args: ' after', source: { kind: 'user' } } },
];
assert.deepEqual(prepareCut(commandInsideTurn, 3), { content: [], boundary: undefined, hasOpenTurn: false, records: [2], command: true });
assert.deepEqual(prepareCut(commandInsideTurn, 5), { content: [], boundary: 4, hasOpenTurn: false, records: [], command: true });
// A host-issued command run is not a user message the plugin may cut.
assert.throws(() => prepareCut([{ seq: 0, type: 'command/run', data: { commandId: 'cmd-9', name: 'permission' } }], 0));

const current = 'zero\none\ntwo\nthree\nfour\n';
const diff = { before: true, after: true, hunks: [{ oldStart: 2, oldLines: 2, newStart: 2, newLines: 3, lines: [' one\n', '-two\n', '+TWO\n', '+two again\n', ' three\n'] }] };
assert.equal(textSide(true, diff.hunks, true), 'one\nTWO\ntwo again\nthree\n');
assert.equal(textSide(true, diff.hunks, false), 'one\ntwo\nthree\n');
assert.equal(inversePatch('zero\none\nTWO\ntwo again\nthree\nfour\n', diff.hunks), current);
const created = { before: false, after: true, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+new\n'] }] };
assert.equal(textSide(created.before, created.hunks, false), null);
assert.equal(inversePatch('new\n', created.hunks), '');
assert.throws(() => inversePatch('zero\none\nTWO\nthree\nfour\n', diff.hunks));

// The recorder diffs terminated text, so a file stored without a final newline
// must still invert instead of reading as "the file version changed".
assert.equal(terminated('a'), 'a\n');
assert.equal(terminated('a\n'), 'a\n');
assert.equal(terminated(''), '');
assert.equal(inversePatch('abc', [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+abc'] }]), '');
const unterminated = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [' x\n', '+y'] }];
assert.equal(inversePatch('x\ny', unterminated), 'x\n');
// The recorder's jsdiff output strips the newline from every hunk line, and an
// empty body is one blank line rather than no line; both shapes must invert.
const stripped = [{ oldStart: 1, oldLines: 4, newStart: 1, newLines: 4, lines: [' a', ' ', '-b', '+B', ' c'] }];
assert.equal(textSide(true, stripped, true), 'a\n\nB\nc\n');
assert.equal(textSide(true, stripped, false), 'a\n\nb\nc\n');
assert.equal(inversePatch('a\n\nB\nc\n', stripped), 'a\n\nb\nc\n');
const insertedBlank = [{ oldStart: 1, oldLines: 4, newStart: 1, newLines: 5, lines: [' a', ' ', ' b', '+', ' c'] }];
assert.equal(textSide(true, insertedBlank, true), 'a\n\nb\n\nc\n');
assert.equal(inversePatch('a\n\nb\n\nc\n', insertedBlank), 'a\n\nb\nc\n');
const createdBlank = [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 3, lines: ['+a', '+', '+b'] }];
assert.equal(textSide(true, createdBlank, true), 'a\n\nb\n');
assert.equal(textSide(false, createdBlank, false), null);

console.log('rewind self-check passed');

