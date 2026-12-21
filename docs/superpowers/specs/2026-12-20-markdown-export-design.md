# Markdown export, with trustworthy timestamps and titles

Date: 2026-12-20. Status: implemented (plan: docs/superpowers/plans/2026-12-20-markdown-export.md).

Context: `docs/ANARLOG_BORROW_PLAN.md`, phases 0 and 1. Epsilon stores every
session in SQLite. The only way out today is the copy button in the listen
window, which copies whichever view is showing (`src/ui/listen/ListenView.js:220`).
This spec adds a Markdown export of the whole session and fixes the two data
problems that would make that export wrong: transcript timestamps and session
titles.

Implementation plan: `docs/superpowers/plans/2026-12-20-markdown-export.md`.

## Goal

1. A session can leave the app as one Markdown file: copied to the clipboard,
   written into a folder on demand, or written there automatically when a
   listen session ends. The folder is one the user chose, for example an
   Obsidian vault.
2. Transcript rows carry the time the turn started and ended, in milliseconds,
   so offsets in the export are within about a second of the speech.
3. A listen session gets a real title when it closes.
4. No new window, no new dependency, no change to what is sent to any model.

## What the code does today (verified 2026-12-20)

| Fact | Where |
|---|---|
| `transcripts.start_at` is the insert time in whole seconds; `end_at` is never written. A turn is inserted 2 s after its last STT chunk (`COMPLETION_DEBOUNCE_MS`). | `src/features/listen/stt/repositories/sqlite.repository.js:7`, `sttService.js:6` |
| Transcripts are read `ORDER BY start_at ASC`, so turns saved in the same second have no defined order. | same file, `getAllTranscriptsBySessionId` |
| `closeSessions()` clears both debounce timers and both buffers without flushing. A turn spoken in the 2 s before Stop, or an interim result that never became final, is never saved. | `sttService.js:675`, `:701` |
| Sessions are created with the title `Session @ <local time>`. `updateTitle` exists and has no caller. | `src/features/common/repositories/session/sqlite.repository.js:15` |
| One session holds both Ask messages and transcript turns: Ask reuses the active session and a listen request promotes it. | same file, `getOrCreateActive` |
| The stored summary is a rolling analysis of the last 30 turns. `tldr` is up to 5 overview points, newest first. `bullet_json` is up to 3 topic bullets. The topic name lives only inside `text` as `**Key Topic: X**`. | `summaryService.js:71`, `:198` |
| `action_json` is not action items. It holds suggested follow-up questions prefixed `❓`, plus two fixed prompts. | `summaryService.js:271`, `:277` |
| `ai_messages.model` is always `'unknown'`: neither call passes a model. | `askService.js:393`, `:646` |
| `closeSession()` runs on Stop, on capture failure, and inside the `before-quit` handler. | `listenService.js:69`, `:151`, `src/index.js:265` |
| The palette closes itself, then runs the action, so an action has no place to report a result. | `src/ui/palette/PaletteView.js:111` |
| Every row in `ACTIONS` must have a `Cmd+`/`Ctrl+` default, and defaults must be unique. | `test/shortcutActions.test.mjs:7`, `:21` |
| Overlay windows sit at the `screen-saver` always-on-top level on macOS. | `src/window/windowManager.js:330` |

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Export renders what is stored. The summary section is labelled as a rolling summary and there is no action-items section. | The data does not support more (see table above). A final "meeting notes" pass is its own spec; the renderer reads rows, so it improves for free when that lands. |
| D2 | The renderer is a pure function with no Electron or filesystem import. | Same pattern as `promptBuilder.js`: testable under plain vitest. |
| D3 | Export commands are palette-only: a new `PALETTE_COMMANDS` list beside `ACTIONS`, with no accelerator. | Epsilon's shortcuts are global and take the key from every other app. Keeping them out of `ACTIONS` leaves its invariants and tests untouched. |
| D4 | Both commands report their result inside the palette before it closes. | The overlay has no toast, and a system notification would show on a shared screen. The user is already looking at the palette. |
| D5 | No save dialog. "Export session to folder" writes into the chosen export folder. | A dialog would open beneath windows at the `screen-saver` level and takes focus from the meeting. One folder also keeps manual and automatic exports in the same place. |
| D6 | Auto-export is off by default and is awaited inside `closeSession()`, with a 3 s cap. | It writes a transcript to a folder that may sync. Awaiting it means a quit cannot beat the write, which is the race anarlog's benchmark found in its own app. |
| D7 | No index of exported files. The target path is found by name, and a file is recognised as ours by the session id in its front matter. | Stateless, survives a deleted settings file, and never scans the vault. |
| D8 | Export never overwrites a file the user edited, and never creates the export folder. | An edited note is the user's. A missing folder means an unmounted disk or a moved vault, not a request to write somewhere new. |
| D9 | New columns `started_at_ms` and `ended_at_ms` on `transcripts`; `start_at` keeps its unit. | `schema.js` adds nullable columns automatically. Nothing that reads `start_at` in seconds breaks. |
| D10 | Palette commands act on the live listen session, or else the most recently started listen session. Ask-only sessions are not exported in this version. | Predictable without a session picker. The palette message names the session it used. |
| D11 | Turn order in the export is by turn start, not by insert time. | A long turn from one speaker can be inserted after a short reply that began later. |
| D12 | A document is dated, named and timed from when listening began, kept in new `sessions.listen_started_at_ms`. Ask messages from before that moment are left out. | An Ask opens a session and listening later reuses it, so `started_at` would date a meeting from a question asked hours earlier and print the first turn at `[5:00:12]`. What was asked before the meeting is another conversation, and Ask-only sessions are not exported (D10). |
| D13 | A session has one export file for as long as the app runs: an export under a new title removes the session's previous export, unless someone changed it. | The file name follows the title, and the title follows the live summary until the session closes. Without this an export during the meeting and the one at Stop leave two files. |

## Architecture

```
palette ── shortcut:runAction ──▶ shortcutsService.runAction(id)
                                        │ copySessionMarkdown | exportSession
                                        ▼
listenService.closeSession() ──▶ exportService ──▶ repositories (session, stt, ask, summary)
   (Stop, capture failure, quit)        │
                                        ├─▶ sessionMarkdown.js   pure: rows -> string, file name
                                        ├─▶ exportFiles.js       fs only: pick path, atomic write
                                        └─▶ clipboard            Electron
```

## Part A: timestamps and titles

### `src/features/listen/stt/turnClock.js` (new, pure)

Tracks when the current turn of each speaker began and when it last produced
text.

```js
class TurnClock {
    note(speaker, nowMs)   // first call of a turn sets start; every call sets last
    take(speaker, nowMs)   // -> { startedAtMs, endedAtMs }, then clears that speaker
    forget(speaker)        // drops a turn whose text was taken back before it was saved
}
```

`take` on a speaker with no `note` returns `nowMs` for both. Speakers are the
strings `sttService` already uses, `'Me'` and `'Them'`.

### `sttService.js`

- New method `publishSttUpdate(payload)`: calls `this.turnClock.note(payload.speaker, Date.now())`, then `this.sendToRenderer('stt-update', payload)`. The existing `this.sendToRenderer('stt-update', …)` calls inside the provider message handlers become `this.publishSttUpdate(…)`.
- `debounceMyCompletion` and `debounceTheirCompletion` call `this.turnClock.note(…)` as well. A final result that a handler only buffers (a Deepgram final, an OpenAI `completed` event) is never sent as an `stt-update`, and a short utterance can arrive as a final with no partial before it. Between the two, every partial and final result is noted.
- New `retractMyPartial()` and `retractTheirPartial()`, called when a provider's final for an utterance is empty: a Deepgram `is_final` with no transcript, an OpenAI `completed` event with no transcript. The handlers used to ignore that result, which left the partial for the next utterance to overwrite. The words were never saved, but the clock would keep their time and stamp the speaker's next turn with it. The partial is now cleared. With nothing else buffered the clock forgets the turn; with finals buffered, the debounce the partial had stopped is started again.
- `flushMyCompletion` and `flushTheirCompletion` call `this.turnClock.take(…)` once they know there is text to save, and pass it on: `this.onTranscriptionComplete('Me', finalText, timing)`. The final `stt-update` these two methods send afterwards stays on `sendToRenderer`, so it does not open a new turn. Both methods join buffered finals and a partial still in progress with a space. They used to run only after a final, when there was no partial; at close there can be one.
- `closeSessions()` calls both flush methods after it has cleared the debounce timers and before it closes the provider sessions. The last thing said before Stop is saved instead of dropped. Once the sessions have closed it clears the debounce timers again and starts a fresh clock, so a result that arrived during the close cannot fire into, or date a turn of, the next session.
- The OpenAI handlers no longer add a delta that carries the provider's audio marker (`vq_lbr_audio_`) to the utterance in progress. Such a delta was never shown, and nothing used to save an utterance in progress; the flush at close would have saved it.

The start is the first STT result of the turn, so it trails the speech by the
provider's latency. The export labels nothing as exact.

### `listenService.js`

- `handleTranscriptionComplete(speaker, text, timing)` and `saveConversationTurn(speaker, text, timing)` pass `timing` through to `sttRepository.addTranscript`.
- `saveConversationTurn` reads the session id once, before its first write. A turn whose save is still running when the session ends is stored with the session it was said in.
- The `onTranscriptionComplete` callback keeps a promise, `turnSaves`, that settles, with no value, once every completed turn so far has been saved.
- `closeSession()` awaits `turnSaves` right after `sttService.closeSessions()`, which is what gets the flushed turn into the database while the session id is still set. It keeps the session id in a local, ends the session, resets its state, and then calls `await this.finishSession(id)`.
- New `finishSession(id)`. Never throws. In order:
  1. Title: if `isPlaceholderTitle(session.title)` (empty, or matching `/^Session @ /`), read the summary row and set the title to `topicFromSummaryText(summary.text)` when that is non-empty.
  2. `await exportService.autoExport(id)` raced against a 3 s timer.

### `summary/summaryService.js`

The title and the exported summary come from the session's summary row, so the row must belong to the right meeting.

- `makeOutlineAndRequests` keeps the session id and the previous analysis it started with. The model's answer is saved to that session, whichever session is live when it arrives, and the save is awaited, so a refused save is logged instead of lost.
- If another session is live by then, the answer goes no further: it is not kept as context for the next analysis and not sent to the listen window.
- An answer that arrives after its session ended, with no other begun, is handled as before.

### `stt/repositories/sqlite.repository.js`

- `addTranscript({ sessionId, speaker, text, startedAtMs, endedAtMs })` writes `started_at_ms`, `ended_at_ms`, `start_at = floor(startedAtMs / 1000)` and `end_at = floor(endedAtMs / 1000)`. Missing timing falls back to now. `created_at` stays the insert time.
- `getAllTranscriptsBySessionId` orders by `COALESCE(started_at_ms, start_at * 1000) ASC, rowid ASC`.

### `schema.js`

`transcripts` gains `{ name: 'started_at_ms', type: 'INTEGER' }` and `{ name: 'ended_at_ms', type: 'INTEGER' }`. Rows written before this change keep `NULL` and fall back to `start_at`.

`sessions` gains `{ name: 'listen_started_at_ms', type: 'INTEGER' }`: when listening began in the session, in milliseconds (D12). Sessions from before this change keep `NULL` and fall back to `started_at`.

### Session repository

New `getLatestListen()`: the newest row with `session_type = 'listen'` for the current user, by `started_at`. Exposed through the adapter in `index.js`.

`getOrCreateActive(uid, 'listen')` records the listen start, for a session it creates and for an Ask session it promotes. The query is `UPDATE sessions SET listen_started_at_ms = ? WHERE id = ? AND listen_started_at_ms IS NULL`, so a session keeps its first. A request for an Ask session never sets it.

## Part B: export

### `src/features/export/sessionMarkdown.js` (new, pure)

```js
renderSessionMarkdown(parts, options) -> string
//  parts:   { session, transcripts, aiMessages, summary }   rows as the repositories return them
//  options: { now: Date, utcOffsetMinutes: number, includeTranscript: boolean }

displayTitle(session, summary, options) -> string
exportFileName(session, summary, options) -> string     // 'YYYY-MM-DD Title.md'
sanitizeFileName(text) -> string
topicFromSummaryText(text) -> string                    // 'X' from '**Key Topic: X**', else ''
isPlaceholderTitle(title) -> boolean                    // empty, or 'Session @ …'
readExportHeader(text) -> { sessionId, exportedAtMs } | null
formatOffset(ms) -> string                              // 'mm:ss', or 'h:mm:ss' from one hour
sessionStartMs(session) -> number                       // listen_started_at_ms, else started_at * 1000
hasExportContent(parts, options) -> boolean             // false when the document would hold its header and title only
```

`utcOffsetMinutes` is minutes east of UTC (`-300` for UTC-5) and applies to
every local time in the document and the file name. The caller passes
`-new Date(sessionStartMs(session)).getTimezoneOffset()`; tests pass a fixed
value.

`topicFromSummaryText` returns `''` for a topic that is one bracketed
placeholder, such as `[Topic Name]`: that is the example in the analysis
prompt, and a small model can copy it. A topic that merely begins and ends
with a bracket, such as `[Q3] Planning [draft]`, is kept. A long topic is cut
the way a file-name title is, because it becomes the session's title.

**Document.** Sections appear in this order and an empty section is left out
with its heading.

```markdown
---
epsilon_session: "3f6c1e0a-…"
title: "Pricing changes"
date: "2026-12-20T14:02:11-05:00"
duration_minutes: 47
exported_at: "2026-12-20T14:50:03-05:00"
---

# Pricing changes

## Live summary

_Rolling summary, weighted to the end of the call._

- Overview point
- Overview point

### Pricing changes

- Topic bullet

## Suggested follow-ups

- What is the rollout date for the new tiers?

## Ask

**[12:03] What did they say about pricing?**

> The answer, quoted line by line.

## Transcript

- **Me** [00:12]: Thanks for joining.
- **Them** [00:15]: Happy to be here.
```

Rules:

- Front matter values are written with `JSON.stringify`, which is valid YAML for strings and numbers, so a title containing `:` or `"` cannot break the block.
- `date` is the session start in local time with its offset. `duration_minutes` is `max(1, round((lastActivity - start) / 60000))`, where `lastActivity` is the latest turn end (or turn start, for rows without `ended_at_ms`) or Ask message that is in the document (D12). It does not use `sessions.ended_at`, which is set at the next launch for a session that died with the app.
- Live summary: one bullet per line of `summaries.tldr`, in stored order. A line that starts like a heading, quote, list item or rule gets a backslash in front of that marker, so it stays text inside its bullet; the same goes for `bullet_json` entries and follow-ups. Bold at the start of a line is left alone. Then the topic as a `###` heading with `bullet_json` under it; the heading is `### Current topic` when the summary text names no topic. The italic line is always present when the section is.
- Suggested follow-ups: entries of `action_json` that start with `❓`, with the prefix removed. The two fixed prompts are dropped.
- Ask: rows in `sent_at` order. Each `user` row is paired with the next `assistant` row. The answer is quoted with `> ` on every line so headings inside an answer cannot change the outline. A question with no answer gets `> (no answer recorded)`. The question is printed in bold, so a `*`, a `\` and an underscore at the edge of a word are escaped; otherwise they would end the bold early or start emphasis. A code span in the question is left as it was typed, and so is an underscore inside a word (`snake_case`). A pair whose question was sent before the second in which listening began is left out, with its answer (D12); a question with no time stored is kept. The repository returns rows by `sent_at, rowid`: `sent_at` is in whole seconds, and a question and a quick answer can share one.
- Transcript: one list item per turn, ordered by `started_at_ms ?? start_at * 1000`, ties kept in input order. Newlines inside a turn become spaces. Left out when `includeTranscript` is false.
- Offsets are measured from `sessionStartMs(session)`, the start of listening (D12), and clamped at zero.
- The output ends with exactly one newline.

**Title.** `displayTitle` returns the stored title unless it is empty or matches
`/^Session @ /`; then the summary topic; then `Meeting HH.mm` from the local
start time.

**File name.** `YYYY-MM-DD <title>.md`, date from the local start of the meeting (D12).
`sanitizeFileName` normalises to NFC, turns `/ \ : * ? " < > | # ^ [ ]` and
control characters into spaces (the last four keep Obsidian wikilinks working),
collapses whitespace, strips leading dots and trailing dots or spaces, and
returns `Meeting` if nothing is left. It also drops the zero-width space, the
byte-order mark and the bidirectional override characters, which can make a
name look empty or read backwards. The title is cut to at most 80 characters
as a reader counts them (an emoji or an accented letter is one, and is never
split) and at most 200 UTF-8 bytes, at a word boundary when the part that fits
has one. 200 bytes leaves room for the date, ` (99)`, `.md` and a temp-file
affix inside the 255 bytes most volumes allow for a file name.

### `src/features/export/exportFiles.js` (new; Node's `fs/promises`, `path` and `crypto` only)

```js
pickTargetPath(dir, fileName, sessionId) -> Promise<string>
writeExport(dir, fileName, markdown, sessionId) -> Promise<{ path }>
probeFolder(dir) -> Promise<void>   // writes and removes a temp file; rejects if it cannot
within(ms, work) -> Promise<T>      // `work`'s outcome, or a rejection with code ETIMEDOUT after `ms`
failureText(error) -> string        // a failure as a few words, by the code on the error
```

The first three are async, so a slow or hung volume cannot block the main
process and the 3 s cap in `finishSession` can take effect. Work on a dead
volume never settles and cannot be cancelled, so each caller bounds its wait
with `within`: the manual export for 5 s, the automatic one for 10 s, the folder picker's probe for 30 s.
`failureText` is the one place a failure is put into words, for the palette
and for the preferences page. It never returns a system error's own message,
which holds the full path of the user's folder.

The module remembers, for as long as the app runs, the file each session's
last export wrote (D13). It reads and sets that inside the folder's turn, so
two exports of one session that are queued together still end as one file.
Once the new file is in place, `writeExport` removes the remembered file when
it is in the same folder, is not the file just written, and is still ours and
untouched: the test that allows a file to be replaced in place. The test is
made before the write and again just before the removal, because a write
takes as long as the volume likes and the user may save the earlier file
meanwhile. A file the user edited stays, and so does anything that cannot be
read.

"Not the file just written" is decided by the file, not by its name. A Mac's
volumes ignore case by default, so a title that changes only in its capitals
names the same file a second way: it is replaced in place, and removing "the
earlier one" would remove the export. Two paths are one file when their
device and inode numbers match. Two names that differ only in their capitals
are also taken for one file, whatever the numbers say: some network shares
make up a file's number from its name, and a wrong guess this way leaves a
file behind where the other way would remove the export.

`writeExport` and `probeFolder` take turns per folder: work on a folder starts
when earlier work on it has ended. Without that, two exports at once (the
auto-export at close and a manual one, or two sessions with the same title)
see the same name as free and write through each other. Work that has waited
2 s for its turn fails with `folder_busy` and touches no file. A volume that
has stopped answering therefore holds one of the four threads Node has for
file access, and not all of them. Other folders are not held up.

`pickTargetPath` tries `name.md`, then `name (2).md` up to `name (99).md`, and
returns the first candidate that either does not exist, or is ours and
untouched. "Ours" means the first 64 KB hold front matter with the same
`epsilon_session`. That is room for a long title and for properties a notes app adds.
"Untouched" means the file's modified time is within 2 s of its own
`exported_at`, earlier or later. `writeExport` sets the modified time of each
file it writes to that file's `exported_at`, so the comparison depends neither
on how long the write took nor on the clock of a file server; the 2 s cover
volumes that keep times coarsely. After 99 candidates it throws
`too_many_collisions`.

A name is free only when nothing is there (`ENOENT` from `lstat`). Any other
error is thrown, because failing to look does not make a name free. Only a
regular file is opened: a folder or a link, dangling or not, is stepped past
and left in place, and a pipe would never answer.

`writeExport` throws `folder_missing` when `dir` does not exist or is not a
folder (it never creates it); trouble reaching the folder other than that,
such as a denied permission, is thrown as Node raised it. It refuses a
`fileName` that holds a folder (`bad_file_name`), so a write cannot land
outside `dir`. It writes to `.epsilon-export-<random>.tmp` in the same folder,
sets the modified time, renames into place, and removes the temp file on
failure. Each write has a temp file of its own. The temp name starts with a
dot so a watching notes app ignores it. The target is therefore either whole
or absent.

### `src/features/export/exportService.js` (new)

| Function | Behaviour | Returns |
|---|---|---|
| `resolveSessionId(liveSessionId)` | `liveSessionId` when set, else `sessionRepository.getLatestListen()?.id` | id or `null` |
| `loadParts(id)` | session, transcripts, Ask messages and summary through the existing repositories | parts or `null` |
| `copyCurrentSession(liveSessionId)` | renders with the transcript setting applied and calls `clipboard.writeText` | `{ success, message }` |
| `exportCurrentSession(liveSessionId)` | renders and calls `writeExport` into the export folder, and waits at most 5 s for the write | `{ success, message, path }`, or `{ success: false, message }` |
| `autoExport(id)` | no-op unless the setting is on and a folder is set; then the same write as above, waiting at most 10 s for it; records the outcome | `{ success, path }`, or `{ success: false, error }` where `error` is `'off'`, `'empty'` or the failure text |

All three skip a session whose document would hold nothing under its title
(`hasExportContent`): no turns and no Ask messages from the meeting, or a
transcript that is all there is while the transcript is switched off. None of them
throws: the two palette functions turn a failure into a `message`.

`exportService` does not import `listenService`, because `listenService`
imports it for `finishSession`. The caller passes the live session id.

`writeExport` keeps a session to one file (D13). What it remembers is gone
after a restart: an export then leaves the earlier file where it is.

Messages returned to the palette:

- `Copied: 2026-12-20 Pricing changes`
- `Saved: 2026-12-20 Pricing changes.md`
- `No session to export yet`
- `Nothing to export: this session is empty`
- `Nothing to export: the transcript is switched off in Preferences`
- `Choose an export folder in Preferences first`
- `Export failed: folder not found`
- `Export failed: too many files with this name`
- `Export failed: the folder is still busy`
- `Export failed: the folder is not answering`
- `Export failed: no permission to write to the folder`
- `Export failed: the folder is read-only`
- `Export failed: the disk is full`
- `Export failed: the file name is too long`
- `Export failed: the disk reported an error`
- `Export failed: the system reported <CODE>` for any other system error. Its own message is never shown: it holds the full path of the export folder.
- `Export failed: <first line of the error's message, at most 120 characters>` for anything else
- `Copy failed: <reason>`

`autoExport` stores its outcome as `exportLastResult`, `{ ok, path, error, at }`,
in the same per-user settings object. An outcome is recorded only once there
is something to write, so a session that was skipped as empty, or a database
error while loading the session, leaves the last result alone. If the outcome
cannot be saved, the export still reports the file it wrote. When an older
export ends late (its volume hung) after a newer one has started writing, the
older one does not record. It never throws.

An automatic export records "the export did not finish" before it starts
writing, and replaces that with how the write ended. If the app quits while
the folder is not answering, that first record is what the preferences page
shows at the next launch, and not the last success. With no answer from the
folder within 10 s the record becomes "the folder is not answering". The
write is not cancelled. If the folder answers after all and no newer export
has started, the success replaces that record. Nothing is recorded about a
folder that is no longer the export folder: choosing a folder clears the
line, and a late result must not bring it back.

### Palette

`src/features/shortcuts/actions.js`:

```js
/** Commands that exist only in the palette: no accelerator, not in the shortcut editor. */
const PALETTE_COMMANDS = [
    { id: 'copySessionMarkdown', label: 'Copy session as Markdown', feedback: true },
    { id: 'exportSession',       label: 'Export session to folder', feedback: true },
];
```

- `paletteItems()` appends them after the `ACTIONS` rows as `{ id, label, accelerator: '', feedback }`. `defaultKeybinds` and `shortcutRows` do not see them.
- New `shortcutsService.getCommandHandler(id)` holds the two handlers. Each requires `exportService` and `listenService` inside the handler, as the `toggleAutoHide` case does with `settingsService`, and passes `listenService.currentSessionId`.
- The handlers are not cases of `getActionHandler`. `registerShortcuts` registers a global shortcut for every stored keybind whose id `getActionHandler` knows, and a keybind stored under a command's id (a hand edit, another version of the app) must not become one: it would take the key from every other app and have no row in the shortcut editor.
- `runAction` looks in `getActionHandler`, then in `getCommandHandler`, and forwards what the handler returned: `{ success, message, error }`. Handlers that return nothing still produce `{ success: true }`.
- `PaletteView._run(item)`: when `item.feedback` is true, it awaits `runAction`, replaces the list with the returned `message` or `error` for 1200 ms, then closes. A key closes it sooner: Escape at once, any other key after the first 250 ms (so the second Enter of a double press cannot hide the line unread), and never a modifier or an auto-repeat. A second Enter while the command runs is ignored. Closing the palette while a command runs stops the wait: the answer is dropped when it arrives, and the next command can start. Closing also puts the palette back to an empty search before its window hides. Other items behave as today.
- `PaletteView._onShortcutsUpdated` leaves an item that carries `feedback` as it is, so a keybind stored under a command's id is never drawn as its key (`applyKeybinds`).
- The line shown comes from `feedbackText(result)` in new `src/features/shortcuts/paletteFeedback.js`, a pure helper the renderer bundle and the tests both load. `createRunTracker()` in the same file keeps track of the one command the palette is waiting for, so a command that never answers cannot keep the palette busy past a close, and a late answer is never shown as the result of a newer command. `dismissesNotice(event, shownForMs)` and `applyKeybinds(items, keybinds)` hold the two rules above, so both are tested.

### Settings and preferences

Three keys in the per-user settings object (`settingsService.getDefaultSettings`):

| Key | Default |
|---|---|
| `exportAutoEnabled` | `false` |
| `exportFolder` | `''` |
| `exportIncludeTranscript` | `true` |

`exportLastResult` lives beside them and has no default.

IPC, registered in `src/bridge/featureBridge.js` and exposed under
`window.api.preferences` in `src/preload.js`:

| Channel | Does |
|---|---|
| `settings:get-export` | returns the three keys plus `exportLastResult`, each with its type whatever the settings file holds (`exportLastResult` is `{ ok, path, error, at }` or `null`) |
| `settings:set-export` | saves `exportAutoEnabled` and `exportIncludeTranscript` from a partial, ignores any other key (the folder too: only the picker sets it), saves nothing when the partial holds neither, and returns all the export settings as stored |
| `settings:choose-export-folder` | `dialog.showOpenDialog` on the preferences window with `openDirectory` and `createDirectory`, then `probeFolder`, waiting at most 30 s for it (macOS can hold the write while it asks for access). Saves the folder, clears `exportLastResult` (how the last export ended belongs to the old folder) and returns `{ folder }`. When no folder was set before, it also stores `exportAutoEnabled: false`: an "on" left in the settings by hand or by an older build must not start writing transcripts the moment a folder is picked. It returns `null` when cancelled and `{ error }`, saving nothing, when the probe fails or the folder cannot be saved. The error says why, in the words of `failureText`: "Epsilon cannot use that folder: the folder is still busy". |

The probe is there so that any macOS folder-permission prompt appears while
the user is in preferences, not at the end of a call.

`src/ui/preferences/GeneralPage.js` gets an "Export" section under
"Preferences":

- Row: the folder path, with a "Choose…" button. From the click until the answer the button is disabled and reads "Choosing…": the write check behind the picker can take 30 s, and the page cannot tell the picker from the check.
- Toggle: "Save a Markdown copy when a session ends". It is on only when a copy will really be saved. With no folder it is off and disabled, whatever is stored, and the row reads "Choose an export folder first".
- Toggle: "Include the transcript".
- One status line from `exportLastResult`, shown only while the auto-export toggle is on: "Last export: <file name>, 14:50" or "Last export failed: folder not found, 14:50". The time has the day in front when it is not today ("Dec 19 at 14:50"), and the year when it is not this year. Turning the toggle off, or choosing a folder, removes the line.
- These rules are `autoExportRow(state)`, `exportStatusCopy(last)` and `timeLabel(ms, now)` in new `src/features/settings/exportCopy.js`, a pure helper like `updateCopy.js`, because the page has no test of its own. The page already reloads on `settings-updated`, so the line refreshes after an automatic export.

## Error handling

| Case | Result |
|---|---|
| No listen session exists | Palette shows "No session to export yet". Nothing is written. |
| Session has no turns and no Ask messages from the meeting | Palette shows "Nothing to export: this session is empty". Auto-export skips it without recording a failure. |
| The transcript is all the session holds, and it is switched off | Palette shows "Nothing to export: the transcript is switched off in Preferences". Auto-export skips it without recording a failure. |
| Listening starts in a session an Ask opened earlier | The document is dated, named and timed from the start of listening. The earlier questions are not in it. |
| The title changed between two exports of one session | The new file is written under the new name and the earlier one is removed. Both stay when the user changed the earlier one, or when the app was restarted in between. |
| The earlier file is saved by the user while the new one is being written | It stays. It is looked at again just before it would be removed. |
| The title changed only in its capitals | On a volume that ignores case the file is replaced in place and keeps the capitals it had; nothing is removed. On one that does not, it is a new name like any other. |
| No export folder chosen | "Export session to folder" shows "Choose an export folder in Preferences first". Copy still works. |
| Export folder deleted or disk unmounted | `folder_missing`: shown in the palette for the manual command, recorded in `exportLastResult` for auto-export. The session still closes. |
| Target file exists and belongs to another note | Next free ` (n)` name. |
| Target file is ours but was edited | Left alone; next free ` (n)` name. |
| Write fails midway | Temp file removed, target untouched, failure reported. |
| Two exports into one folder at once | They run one after the other. The same session ends as one file with the later text, also when its title changed between the two; two sessions that share a name get a file each. |
| Export folder has stopped answering (sleeping network share, iCloud file not downloaded) | The export in flight waits on the volume. Later exports and folder probes for that folder fail after 2 s with "the folder is still busy" and touch no file. A slow but working folder gives the same message to an export that waited 2 s behind another. Other folders, and the rest of the app, carry on. |
| Export folder may not be opened or written (macOS privacy permission, read-only volume, full disk) | Reported in words: "no permission to write to the folder", "the folder is read-only", "the disk is full". |
| Auto-export takes longer than 3 s | `finishSession` stops waiting; the session close and the quit continue. If the app quits before the write has ended, `exportLastResult` reads "the export did not finish" at the next launch. |
| Auto-export gets no answer from the folder within 10 s | `exportLastResult` records "the folder is not answering". The write is not cancelled: if the volume comes back, the file is written and the record becomes that success, unless a newer export has started or another folder has been chosen since. |
| "Export session to folder" gets no answer from the folder within 5 s | The palette shows "Export failed: the folder is not answering". The write is not cancelled: if the volume comes back, the file is written. |
| Stop pressed within 2 s of the last words | The pending turn is flushed and saved before the session ends, so it is in the transcript and in the export. |
| Summary row missing (short call) | Summary sections are left out; title falls back to `Meeting HH.mm`. |
| Rows written before this change | Offsets come from `start_at` in whole seconds. |

## Open risks

- **Providers without partial results.** The turn start is stamped at the first result the provider sends. For a provider that sends only finals, the start trails the speech by the length of the first chunk. Measure each configured provider in the manual check below before trusting offsets for playback later.
- **First write into a protected folder.** macOS may ask for permission the first time the app writes into Documents, Desktop or iCloud Drive. `probeFolder` is meant to move that prompt into preferences; confirm it does on a clean user account.
- **Summary still in flight at Stop.** The title and the automatic export use the summary stored when the session closes. An analysis the model answers later is saved to its own session, never to the next one, but the file already written lacks it and a placeholder title stays. The turn flushed at close can itself start one, when it is a fifth turn. Running "Export session to folder" again, while that session is still the latest, replaces the file, under the summary's topic once there is one (D13). This spec does not wait for the answer, because that would add the model's latency to Stop and to quit.
- **Questions asked before the meeting.** A question asked before listening began is not in the meeting's document, and an Ask-only session is not exported at all (D10, D12). If Ask is used to prepare for a meeting and that preparation belongs in the notes, this is the rule to revisit.
- **One file per session ends with the run.** The path of a session's last export is kept in memory (D13). Export a session, restart the app, and export it again under a new title: both files stay.
- **Sync clients that change mtime.** If a sync client rewrites a file's modified time, the next export treats the file as edited and writes ` (2)`. That errs toward keeping the user's file; check it against the real vault in the manual check.

## Changes to existing code

| File | Change |
|---|---|
| `src/features/listen/stt/turnClock.js` | new |
| `src/features/listen/stt/sttService.js` | `turnClock` field, `publishSttUpdate`, provider-handler call sites, timing passed from both flush methods, flush at close, an empty final takes back its partial, the audio marker kept out of the utterance in progress |
| `src/features/listen/listenService.js` | timing passed through; a turn is saved to the session it was said in; `closeSession` waits for turn saves and calls new `finishSession` |
| `src/features/listen/summary/summaryService.js` | a summary is saved to the session its analysis started for and the save is awaited; an answer for a session that is no longer live goes no further |
| `src/features/listen/stt/repositories/sqlite.repository.js` | `addTranscript` writes four time columns; read order |
| `src/features/common/config/schema.js` | two columns on `transcripts`, one on `sessions` |
| `src/features/common/repositories/session/sqlite.repository.js`, `index.js` | `getLatestListen`; `getOrCreateActive` records the listen start |
| `src/features/ask/repositories/sqlite.repository.js` | `getAllAiMessagesBySessionId` orders by `sent_at, rowid` |
| `src/features/export/sessionMarkdown.js` | new |
| `src/features/export/exportFiles.js` | new |
| `src/features/export/exportService.js` | new |
| `src/features/shortcuts/actions.js` | `PALETTE_COMMANDS`, `paletteItems` |
| `src/features/shortcuts/shortcutsService.js` | new `getCommandHandler` with the two handlers; `runAction` looks there too and forwards the handler result |
| `src/features/shortcuts/paletteFeedback.js` | new |
| `src/ui/palette/PaletteView.js` | feedback line for `feedback` items |
| `src/features/settings/settingsService.js` | three defaults; get, set and choose-folder functions |
| `src/features/settings/exportCopy.js` | new |
| `src/bridge/featureBridge.js`, `src/preload.js` | three channels |
| `src/ui/preferences/GeneralPage.js` | Export section |

`actions.js`, `shortcutsService.js` and `test/shortcutActions.test.mjs` have
uncommitted edits in the working tree (`resumeChat`). This change is additive
to all three and must be staged apart from them.

## Testing

All under `test/`, vitest, same `createRequire` style as the existing files.

| File | Cases |
|---|---|
| `turnClock.test.mjs` | first `note` sets start and later ones only move the end; `take` clears one speaker and leaves the other; `take` with no `note` returns now for both; `forget` drops a turn, so the next `note` starts a new one |
| `sttTurnTiming.test.mjs` (stubbed `electron` and provider factory, fake timers) | every update still reaches the listen window; a turn runs from its first update to its last, not to the debounce; a final result with no partial before it still starts the turn, and a final moves its end; the update a flush sends does not start the next turn; closing saves a turn still waiting on the debounce and an interim result that never became final; closing with nothing buffered saves nothing. Then through the real Deepgram and OpenAI handlers, both speakers: a turn runs from its first partial to its final; an empty final takes back its partial without dating the next turn, and finals already buffered are still saved; closing joins buffered finals and a partial with a space; a result that arrives during the close does not reach the next session An OpenAI delta that carries the audio marker is not saved at close. |
| `exportRepositories.test.mjs` (recording fake database) | the two columns on `transcripts` and the one on `sessions` are in the schema; `getOrCreateActive` records the listen start for a new listen session and for a promoted Ask session, only where none is recorded, and never for an Ask; `addTranscript` stores milliseconds and whole seconds, falls back to the insert time, and never stores an end before the start; turns are read by turn start; `getLatestListen` asks for the newest listen session of the current user; Ask messages are read by `sent_at, rowid`. The same SQL is run once against a real in-memory SQLite, by hand, with Electron as Node. |
| `sessionMarkdown.test.mjs` | full fixture (3 turns, 1 Ask pair, summary row) matches an exact expected string; each empty section is omitted with its heading; `includeTranscript: false` drops the transcript; turns order by `started_at_ms` and fall back to `start_at`; offsets switch to `h:mm:ss` at one hour and clamp at zero; a title with `:` and `"` round-trips through `readExportHeader`; the two fixed prompts never appear under follow-ups; an unanswered question renders the placeholder; an answer containing `## x` stays inside the quote; a summary line or follow-up that starts like a heading, quote, list or rule stays inside its bullet; a question with `*` or a trailing `\` stays bold; time zones that are not whole hours; 200,000 turns do not overflow the stack; a header saved with CRLF is read A meeting is dated, named and timed from the listen start when there is one; a question from before it is left out with its answer, and one from the same second is kept; `hasExportContent` is false for a document that would hold only its title; a code span in a question is left as typed, and underscores are escaped only at the edge of a word; the prompt's own `[Topic Name]` is no topic, and a long topic is cut. |
| `sessionMarkdown.test.mjs` (names) | placeholder title falls back to topic, then to `Meeting HH.mm`; every forbidden character becomes a space; 80-character cut lands on a word boundary and never inside a character; the title stays within 200 bytes; zero-width and bidirectional override characters are dropped; empty input returns `Meeting` |
| `exportFiles.test.mjs` (temp dir) | new file is written and no `.tmp` file remains; a foreign file with the same name yields ` (2)`; our own untouched file is overwritten in place; our own edited file is kept and ` (2)` is written; a missing folder throws `folder_missing` and creates nothing; a write that fails midway leaves neither a temp file nor a target; our own export is still recognised when its front matter runs past 2 KB; an export's modified time is its export time; a modified time 2000 ms away from it counts as untouched and 2001 ms as edited, both ways; a link is stepped past and left in place; two exports at once of one session end as one whole file, and of two sessions as a whole file each; the folder is usable after a failed export; after a call that never returns, the next export and probe fail with `folder_busy` after 2 s without touching the folder, and another folder still works; an error other than "not found" does not make a name free; a half-written temp file is removed; a denied folder is not reported as missing; a name that holds a folder is refused; `within` hands on the work's outcome and leaves no timer, stops waiting when the time is up and drops a failure that comes later; `failureText` puts codes into words and never shows a system error's own message After a title change: the earlier file goes once the new one is written, each session's by itself and also for two exports queued at once; it stays when the user changed it before or during the write, when it is another session's, not an export, a link, in another folder, unreadable or not removable, and when the new file cannot be written; the same name is replaced in place; a name that differs only in its capitals leaves one file whatever file numbers the volume reports, and a second name of the file being replaced (a hard link) is never removed. |
| `shortcutActions.test.mjs` | palette commands appear in `paletteItems` after every action, with an empty accelerator even when a keybind is stored under their id; they are absent from `defaultKeybinds` and `shortcutRows`; ids are unique across both lists |
| `shortcutsRunAction.test.mjs` | each command calls the export service with the live session id (or `null`) and `runAction` returns its result; a handler that returns nothing, or something that is not a result, still yields `{ success: true }`; a failure that an action reports is handed back; an unknown id and a throwing handler yield `{ success: false, error }`; a command has no action handler, and a keybind stored under its id is not registered as a global shortcut |
| `paletteFeedback.test.mjs`, `exportCopy.test.mjs` | the palette line and the "Last export" line for success, failure and missing data (no path, no time, a path on a failure); the time alone for today, with the day for another day, with the year for another year; the auto-export row off and locked with no folder whatever is stored, following the stored switch with one, showing the last export only while on; the palette is free again after a close even if the command never answers, and an answer that arrives after a close or after a newer command is dropped; Escape closes the result line at once, another key only after 250 ms, a held key never; a stored keybind is drawn on an action and never on a command |
| `exportService.test.mjs` (stubbed `electron` and repositories) | no listen session returns the "no session" message; an empty session returns the "empty" message; no folder returns the "choose a folder" message; `autoExport` is a no-op when the setting is off; a write failure is recorded in `exportLastResult` and does not throw; a denied folder, a read-only folder, a full disk, a disk error, a folder that does not answer and a busy folder are each put into words; a system error's path is never shown; other failures are cut to one short line; a clipboard that refuses is reported; a failure before any write is not recorded; the file is reported even when the result cannot be saved; an older export that ends late does not replace a newer result; a manual export stops waiting after 5 s and says the folder is not answering, and a failure that arrives after that is dropped With a second, later session in the fixture: the live session is copied and exported, not the latest; the latest when none is live; the closed session is auto-exported. The date and the file name use the machine's zone offset at the meeting's start. A title that changes between a manual and an automatic export leaves one file, also when only its capitals changed; an edited earlier file and another session's file stay. Auto-export honours the transcript switch, skips a session whose transcript is all there is and is off, and records "the export did not finish" as it begins, "the folder is not answering" after 10 s, then the file if it arrives. A late success does not replace the result of an export that started after it, and nothing is recorded about a folder that is no longer the export folder. |
| `exportSettings.test.mjs` (in-memory store, stubbed dialog, real temporary folders) | defaults; one switch saved at a time; other keys ignored, the folder too; nothing saved for an empty or non-object patch; a failed save is reported; every stored value is given its type; a writable folder is saved; a cancelled picker saves nothing; a folder that can be opened but not written to (read-only) is reported with the reason and the old one kept; a missing folder says so; the probe is given up after 30 s; a folder that cannot be saved is reported; the last export's outcome is cleared when a folder is chosen and kept when the choice is cancelled or fails; the picker opens at the folder in use and is attached to the window that asked unless it is gone The first folder chosen leaves auto-export off whatever was stored. |
| `summaryLateResult.test.mjs` (stubbed model and repositories) | a summary that arrives after the next session began is saved to its own session and leaves the new session's analysis state alone; one that arrives after its session ended, with no other begun, is kept; a summary in time is saved to the live session; the save is awaited and a refused save is logged |
| `listenServiceFinish.test.mjs` | a turn is saved with the times the STT service reports; a turn whose save outlasts its session is stored with that session; the turn flushed while the STT service closes is saved before the session ends; closing ends the session, titles it, then exports it; it waits for every turn still being saved; an existing title is kept; `closeSession` still resolves when titling and the export fail, and when the export hangs past 3 s |

Manual check, once, in the dev build: run a listen session with a speaker on
each side, press Stop, and confirm the file in the export folder opens in a
Markdown viewer with turns in spoken order and offsets that match a stopwatch
to within two seconds.

## Acceptance criteria

1. With auto-export on and a folder set, pressing Stop on a session with at least one turn produces exactly one `YYYY-MM-DD <title>.md` in that folder, and no `.tmp` file remains.
2. Quitting the app during a session produces the same file.
3. With auto-export off (the default), closing a session writes nothing outside `userData`.
4. "Copy session as Markdown" puts a document on the clipboard whose `epsilon_session` equals the session id, and the palette shows the `Copied: …` line before it closes.
5. Running "Export session to folder" twice for one session leaves one file, also when the session's title changed in between (within one run of the app). Editing that file and running it again leaves the edit intact and adds a ` (2)` file.
6. A transcript row written after this change has non-null `started_at_ms` and `ended_at_ms` with `started_at_ms <= ended_at_ms`.
7. A listen session that produced a summary has a title that does not start with `Session @` after it closes.
8. `npm test` passes, including every existing case in `shortcutActions`, `shortcutParity` and `shortcutEditor` unchanged.
9. A sentence finished less than two seconds before Stop is in the stored transcript and in the export.
10. A meeting that starts in a session an Ask opened earlier is exported under the date and time listening began, with offsets from that moment and without the earlier questions.

## Effort (rough, one developer)

| Part | Estimate |
|---|---|
| Turn clock, STT and repository changes, title on close | 1 day |
| Renderer and file-name logic with tests | 1 day |
| File writer, export service, close hook | 0.5 day |
| Palette commands and feedback line | 0.5 day |
| Settings, IPC and preferences section | 0.5 day |

## Out of scope

- A final "meeting notes" pass at session end (real summary, decisions, action items, a better title). Next spec.
- Marks and the memo field, recording, a recent-sessions picker: later phases of the borrow plan.
- Exporting Ask-only sessions, a save dialog, PDF, templates.
- Re-exporting sessions recorded before this change in bulk.
- Storing the Ask model on `ai_messages`.
