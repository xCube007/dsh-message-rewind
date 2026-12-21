/**
 * Pure history math for message rewind: where to cut, what the cut removed,
 * and how to undo a recorded file diff. Kept free of Cordis so it can be tested.
 */

/**
 * Attach a stable code to a user-facing failure so the Client can localize it
 * while the Host keeps a readable fallback message.
 * @param code - stable identifier the Client maps to a dictionary entry.
 * @param message - human-readable fallback text.
 * @param files - affected display paths, preserved across translation.
 * @returns the tagged error.
 */
export function userError(code, message, files) {
  return Object.assign(new Error(message), { rewindCode: code, files });
}

/**
 * Resolve the durable `command/run` behind one built-in command bubble.
 * The Client's command bubble carries the command id but not its log position,
 * so the Host looks the run up instead of trusting a Client-supplied sequence.
 * @param events - a session's event log, ordered by `seq`.
 * @param commandId - the command pairing id (`cmd-...`) the run recorded.
 * @returns the exact `seq` of that run.
 */
export function commandSeq(events, commandId) {
  if (typeof commandId !== 'string' || commandId === '') throw userError('invalid-message', '指令位置无效。');
  let seq;
  for (const event of events) {
    if (event.type === 'command/run' && event.data?.commandId === commandId) seq = event.seq;
  }
  if (seq === undefined) throw userError('stale-message', '这条指令已不在当前对话记录里，请刷新后重试。');
  return seq;
}

/**
 * Replay durable inbox splices into the messages still waiting for a turn.
 * A fork copies the source prefix as-is, so these are also the items a child
 * would inherit when the branch point is `throughSeq`.
 * @param events - a session's event log, ordered by `seq`.
 * @param throughSeq - highest sequence to include; defaults to the whole log.
 * @returns pending messages in their queue order (next-turn before next-step).
 */
export function pendingInbox(events, throughSeq = Infinity) {
  const queues = { 'next-turn': [], 'next-step': [] };
  for (const event of events) {
    if (event.seq > throughSeq) continue;
    if (event.type !== 'agent/inbox/spliced') continue;
    const splice = event.data;
    const queue = queues[splice?.target];
    if (queue === undefined || !Array.isArray(splice.inserted)) continue;
    const start = Number.isSafeInteger(splice.start) ? splice.start : queue.length;
    const removed = Number.isSafeInteger(splice.removedCount) ? splice.removedCount : 0;
    if (start < 0 || start > queue.length || removed < 0 || start + removed > queue.length) continue;
    queue.splice(start, removed, ...splice.inserted);
  }
  return [...queues['next-turn'], ...queues['next-step']];
}

/**
 * Locate one user message or built-in command and the branch point before its turn.
 * @param events - a session's event prefix, ordered by `seq`.
 * @param seq - the exact `seq` of the message or command to cut at.
 * @returns the message content (empty for a command), the fork boundary (undefined
 *   when nothing precedes the cut), whether the cut spans an open turn, each cut
 *   turn's last `workspace/changes` sequence, and whether the target is a command.
 */
export function prepareCut(events, seq) {
  if (!Number.isSafeInteger(seq) || seq < 0) throw userError('invalid-message', '消息位置无效。');
  const index = new Map(events.map((event, position) => [event.seq, position]));
  const position = index.get(seq);
  const target = position === undefined ? undefined : events[position];
  if (target === undefined) throw userError('stale-message', '这条消息已不在当前对话记录里，请刷新后重试。');
  // A built-in command is a log-only `command/run` with no turn of its own; the
  // durable command bubble projects that event, so it cuts like a message.
  const command = target.type === 'command/run' && target.data?.source?.kind === 'user';
  if (!command && (target.type !== 'user/message' || target.data?.source?.kind !== 'user')) {
    throw userError('not-user-message', '只能编辑或回滚你发送的消息。');
  }
  const content = command ? [] : structuredClone(target.data.content ?? []);
  // Cut before the turn holding the target. A command between turns has no turn
  // of its own, so the cut lands on the command itself.
  let cut = position;
  for (let cursor = position - 1; cursor >= 0; cursor--) {
    if (events[cursor].type === 'turn/start') { cut = cursor; break; }
    if (events[cursor].type === 'turn/end') break;
  }
  let boundary = cut > 0 ? events[cut - 1].seq : undefined;
  // A prompt queued while the previous turn ran is a bookkeeping event that sits
  // between that turn and this one. Ending the cut there would hand the branch a
  // still-pending queue item, so step back over those trailing splices.
  while (boundary !== undefined) {
    const previous = index.get(boundary);
    if (previous === undefined || events[previous].type !== 'agent/inbox/spliced') break;
    boundary = previous > 0 ? events[previous - 1].seq : undefined;
  }
  let hasOpenTurn = false;
  for (const event of events) {
    if (event.type === 'turn/start') hasOpenTurn = true;
    else if (event.type === 'turn/end') hasOpenTurn = false;
  }
  // One turn can append several `workspace/changes` records: the recorder reads
  // once when the turn stops and again at `turn/end` when a tool result settled
  // in between, and a later record supersedes the earlier ones. Only a turn's
  // last record describes its net change, so replaying the others would invert
  // the same diff twice.
  const records = [];
  const turns = new Set();
  const turnStarts = new Map();
  for (let cursor = 0; cursor < events.length; cursor += 1) {
    const event = events[cursor];
    if (event.type === 'turn/start' && Number.isSafeInteger(event.data?.turn)) turnStarts.set(event.data.turn, cursor);
  }
  for (let cursor = events.length - 1; cursor >= cut; cursor--) {
    const event = events[cursor];
    if (event.type !== 'workspace/changes') continue;
    const turn = event.data?.turn;
    if (Number.isSafeInteger(turn)) {
      // A recorder may append an older turn's late record after a newer turn
      // has started. A record belongs to this cut only when its own turn starts
      // at or after the cut; array position alone is not enough.
      const turnStart = turnStarts.get(turn);
      if (turnStart !== undefined && turnStart < cut) continue;
      if (turns.has(turn)) continue;
      turns.add(turn);
    }
    records.unshift(event.seq);
  }
  return { content, boundary, hasOpenTurn, records, command };
}

/**
 * A side's text with its final line terminated. The recorder diffs terminated
 * text, so a file stored without a trailing newline is compared with one.
 */
export function terminated(text) {
  if (text === '') return '';
  return text.endsWith('\n') ? text : `${text}\n`;
}

/**
 * One hunk line's body with its terminating newline. The recorder's jsdiff
 * output drops the newline from every hunk line, so an empty body means one
 * blank line rather than no line; older fixtures keep the newline. Both shapes
 * must read as exactly one line ending.
 * @param body - the text after the leading marker.
 * @returns the body with one terminating newline.
 */
function lineText(body) {
  if (body === '') return '\n';
  return body.endsWith('\n') ? body : `${body}\n`;
}

/**
 * Undo one recorded diff against the current text.
 * A hunk carries only changed and context lines; unrelated trailing lines are retained.
 * @param current - the file's current text.
 * @param hunks - the recorded hunks, in file order.
 * @returns the text as it was before the recorded change.
 */
export function inversePatch(current, hunks) {
  const source = terminated(current);
  const lines = source === '' ? [] : source.slice(0, -1).split('\n').map((line) => `${line}\n`);
  const output = [];
  let cursor = 0;
  for (const hunk of hunks) {
    const start = hunk.newStart === 0 ? 0 : hunk.newStart - 1;
    if (!Number.isSafeInteger(start) || start < cursor || start > lines.length) throw userError('file-changed', '文件版本已改变，未回滚任何文件。');
    output.push(...lines.slice(cursor, start));
    cursor = start;
    for (const line of hunk.lines) {
      const marker = line[0];
      const body = lineText(line.slice(1));
      if (marker === '\\') throw userError('unsupported-diff', '无结尾换行的文件差异暂不支持，未回滚任何文件。');
      if (marker === '+') {
        if (lines[cursor] !== body) throw userError('file-changed', '文件版本已改变，未回滚任何文件。');
        cursor++;
      } else if (marker === '-') {
        output.push(body);
      } else if (marker === ' ') {
        if (lines[cursor] !== body) throw userError('file-changed', '文件版本已改变，未回滚任何文件。');
        output.push(lines[cursor++]);
      } else {
        throw userError('unsupported-diff', '文件差异无法验证，未回滚任何文件。');
      }
    }
  }
  output.push(...lines.slice(cursor));
  return output.join('');
}

/**
 * Rebuild one side of a diff from its hunk lines alone.
 * @param exists - whether that side existed at all.
 * @param hunks - the recorded hunks.
 * @param after - true for the post-change side, false for the pre-change side.
 * @returns that side's text, or null when the file did not exist.
 */
export function textSide(exists, hunks, after) {
  const lines = [];
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      const wanted = after ? line[0] !== '-' : line[0] !== '+';
      if (wanted && line[0] !== '\\') lines.push(lineText(line.slice(1)));
    }
  }
  if (!exists) {
    if (lines.length !== 0) throw userError('unsupported-diff', '文件差异与文件是否存在不一致。');
    return null;
  }
  return lines.join('');
}
