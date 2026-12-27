<p align="center">
  <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/cover-v1.3.1.png" alt="dsh-message-rewind: sent it wrong? fix it and resend — edit a sent message, roll back everything after it, or roll the recorded file changes back" width="100%">
</p>

<div align="center">

# dsh-message-rewind

**Sent it wrong? Fix it and resend.**

[简体中文](README.md) · [English](README.en.md)

[Features](#what-it-does) · [Screenshots](#screenshots) · [Install](#install) · [File rollback](#file-rollback-what-can-and-cannot-be-restored) · [FAQ](#faq)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![npm package](https://img.shields.io/npm/v/dsh-message-rewind.svg?label=npm%20package&color=brightgreen)](https://www.npmjs.com/package/dsh-message-rewind)
[![npm downloads](https://img.shields.io/npm/dt/dsh-message-rewind.svg?label=npm%20downloads&color=orange)](https://www.npmjs.com/package/dsh-message-rewind)
[![DSH Web Plugin](https://img.shields.io/badge/DSH%20Web-Plugin-0f766e.svg)](#install)
[![DSH up to 0.4.0-rc.1](https://img.shields.io/badge/DSH-up%20to%200.4.0--rc.1-2563eb.svg)](#install)

</div>

Edit or roll back your own messages in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

- Typo in a sent prompt? Fix it, and the conversation continues from the edited text — no need to start over.
- Said something you regret? Roll back that message, and every turn after it disappears with it.
- Files changed during that turn? Optionally roll them back to the state before the message.

---

## What it does

| You want to | What the plugin does |
| --- | --- |
| Change a sent message | Click the pencil under your bubble, edit the text, then click **Save and resend**. Everything after that message is truncated and the conversation restarts from your edited text. |
| Roll back an out-of-line message | Click the rollback icon (the undo arrow) and confirm. The conversation returns to before that message, and every following turn is discarded. |
| Fix it before resending | A rollback puts that message's text and images back into the composer below, so you can edit and send it again without retyping. |
| Restore files too | When rolling back or editing, if that turn recorded file changes and the record is complete, the popover shows a **Restore file changes** checkbox, ticked by default; clear it to roll back the conversation only. |
| Stay out of a running task | The action is refused while a turn is still running, so it never races the agent's writes. |

Only your regular messages have the edit and rollback buttons; steering rows injected during a running turn offer neither. The **Copy** button is still there, in the same position.

A built-in command bubble (such as `/goal`) is a different node and offers the rollback button only: a command is not a message, so it cannot be resent as a prompt. Rolling it back discards the command and every following turn, and puts the command line back into the composer so you can change it and send it again.

## Screenshots

Your own messages get **edit / rollback / copy** buttons under the bubble:

<img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/message-actions-v1.3.0.png" alt="Edit, rollback and copy buttons under a user message" width="760">

The popover opens right under the button you clicked and points at it with a small arrow; click outside or press Esc to dismiss it. The editor reads the file changes recorded after that message as soon as it opens — collapsed into one **N file changes recorded** line unless you expand it. When the record is complete, a **Restore file changes** checkbox sits below the list, ticked by default; when it is incomplete the checkbox is not offered, so only a messages-only rollback is possible:

| Edit popover: restore ticked by default | Rollback confirmation: the same tick |
| :---: | :---: |
| <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/edit-dialog-v1.7.0.png" alt="Edit popover: file changes listed above a ticked Restore file changes checkbox" width="360"> | <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/rollback-dialog-v1.7.0.png" alt="Rollback confirmation with the same ticked Restore file changes checkbox" width="360"> |

Clear the tick and the restore hint disappears with it, leaving a conversation-only rollback:

<img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/restore-files-unchecked-v1.7.0.png" alt="Restore file changes cleared: the hint is gone and only the conversation rolls back" width="360">

The popover follows its button: it flips above when there is no room below, narrows to the screen width on small viewports, and keeps the same layering in the light theme:

| Flips above near the bottom | Narrow screen (390px) | Light theme |
| :---: | :---: | :---: |
| <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/popover-flip-v1.3.0.png" alt="Popover flipped above the button, arrow pointing down at it" width="240"> | <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/popover-narrow-v1.3.0.png" alt="Popover narrowed to a 390px viewport" width="240"> | <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/popover-light-v1.3.0.png" alt="Rollback popover in the light theme" width="240"> |

When file changes were recorded, snapshot and Git-worktree limits are shown in the popover itself, not after a failed operation.

## Install

Requires DSH 0.2.2-rc.1 or newer (0.2.x–0.4.x) and Node.js ≥ 20; tested end to end on 0.2.2-rc.1 and 0.2.2-rc.3, the `/api` Fetch-route transport was re-checked against 0.2.2-rc.5 and 0.2.3-alpha.4, and every surface this plugin uses was re-checked against 0.3.0-rc.1 through 0.3.0-rc.4 and 0.4.0-rc.1 (from 0.3.0-rc.4 to 0.4.0-rc.1, the only applicable upgrade-guide item is the `workspace/session-stop` request switching to `sessionIds`, now handled for both old and new hosts; the other checks found no breaking change; composer refill after a rollback is also restored in this version). DSH validates `engines.dsh` at startup and refuses to load the plugin on an older host.

### From npm (recommended)

Published on npm as [dsh-message-rewind](https://www.npmjs.com/package/dsh-message-rewind), and listed in the [plugin market](https://awesome-dsh-plugin.com/p/xCube007/dsh-message-rewind/).

One command:

```bash
dsh plugin --profile web add dsh-message-rewind
```

Or install from inside DSH: **Settings → Plugins → search `dsh-message-rewind`**.

If you prefer editing the profile yourself, the manual route is the same three steps:

1. Add the dependency to your profile's `package.json` (`~/.dsh/profiles/<profile>/package.json`):

   ```json
   {
     "dependencies": {
       "dsh-message-rewind": "^1.7.0"
     }
   }
   ```

2. Register the plugin in the same profile's `cordis.patch.yml`:

   ```yaml
   - insert:
       - id: message-rewind
         name: 'dsh-message-rewind'
   ```

3. Run `pnpm install` in that profile directory, then restart DSH (or enable it under **Settings → Plugins**).

### From source (if you want to change the code)

```bash
git clone https://github.com/xCube007/dsh-message-rewind.git D:/Code/dsh-message-rewind
```

Use a link dependency; the remaining steps are the same:

```json
"dsh-message-rewind": "link:D:/Code/dsh-message-rewind"
```

### After installing

The DSH startup log lists `message-rewind` as active. Refresh the page and your own message bubbles get **edit / rollback / copy** buttons.

## Usage

1. Click the pencil → a popover opens under the button; change the text and click **Save and resend**.
2. Click the rollback icon (the undo arrow) → click **Roll back** to return to before that message; every following turn is discarded. The rolled-back message's text and images are put back into the composer below for editing and resending (images use DSH's stored normalized copy; other file attachments do not return yet).
3. The popover reads the file changes recorded after that message as soon as it opens and keeps them collapsed into one line; when files changed and their record is complete it also shows a **Restore file changes** checkbox, ticked by default:
   - ticked (default) — restore files to their content before that message;
   - cleared — leave files untouched and roll back the conversation only;
   - then click **Save and resend** or **Roll back**.

Lost or truncated snapshots, queued prompts, and non-Git workspaces are called out in one-line notes inside the popover.

If inspection fails or the conversation changes before confirmation, click **Check again**. This only refreshes the preview. Review the updated files before confirming again. Your draft and checkbox choice are preserved.

## File rollback: what can and cannot be restored

**Can be restored:** creating, modifying, and deleting text files — including combinations within one turn, such as "create then delete".

**When it cannot, the plugin fails loudly instead of skipping silently:**

| Situation | Result |
| --- | --- |
| Binary file | Cannot be restored (only text diffs are recorded) |
| A file exceeds the recorder's text size limit | No content was kept to compare, so it cannot be restored |
| Renamed file | The recorder only keeps the new path, so the old path cannot be restored: a pure rename is refused, while a rename with edits only rolls back the new path's content |
| Workspace is not a Git repository and the file was changed by a shell command | Not recorded, so it cannot be restored. Run `git init` in that directory to record everything. |
| A turn changed more files than the record cap (500 by default) | The record is truncated, so the snapshot counts as incomplete and only messages can be rolled back |
| Session restarted or released, so earlier snapshots expired | You are told the snapshot is unavailable or the record was truncated; messages-only rollback still works |
| A later edit conflicts with the recorded diff, or the file changes after planning | The plugin refuses to overwrite it and shows its path. If undo also encounters conflicts, it lists the files to check manually. |
| The conversation has no workspace | Messages-only rollback |

One plugin instance serializes rollbacks that share file paths. It rechecks content before writing, deleting, or undoing changes, but cannot lock out external editors. Avoid saving files during rollback. Restoring deleted files requires hard-link support. The recorder compares newline-terminated text, so a restored file that had no final newline gains one.

## FAQ

**Q: Does the sidebar get an extra conversation after a rollback?**
Normally only one remains. DSH logs are append-only, so the plugin creates a truncated replacement and opens it before removing the original. The session ID changes. The title normally carries over, except that rolling back the first message may leave a default title.

If navigation fails, the original log changes, or the cleanup ticket expires, the original is kept. If you see **Rollback complete**, refresh the conversation list to find the replacement instead of rolling back or resending again.

The pin follows the replacement (it moves to the front of the pinned rows); the **manual sort position** is stored in the browser, which the plugin cannot read, so the row lands at the end of its group — drag it back manually.

**Q: Can the original record be recovered?**
Normally it is deleted outright and never reaches the archive. Only when the live session cannot be detached, or its log directory is still held open and cannot be removed, does the plugin fall back to archiving it; the log is not silently lost.

**Q: Why can't messages with attachments be edited?**
Attachments are stored as part of the message content, and editing only supports plain-text messages. Messages with attachments can still be rolled back.

**Q: The edit and rollback buttons are greyed out with a "turn is still running" note?**
Stop the running task first; the buttons stay disabled until the turn ends. Also note that queued prompts are discarded together with the rolled-back record — the popover warns you about this.

**Q: I don't see the buttons.**
Check that the plugin is enabled under **Settings → Plugins** and that you refreshed the page. Only messages you sent have these buttons.

## Uninstall

Remove the `dsh-message-rewind` dependency from your profile's `package.json`, delete the matching `insert` entry from `cordis.patch.yml`, run `pnpm install`, and restart DSH.

## Feedback

Found a bug or want a feature? Open an [issue](https://github.com/xCube007/dsh-message-rewind/issues).

## Development

To change the code or cut a release, see [CONTRIBUTING.md](https://github.com/xCube007/dsh-message-rewind/blob/main/CONTRIBUTING.md) (in Chinese).

## License

MIT
