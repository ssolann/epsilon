# Anarlog Borrow Plan

Date: 2026-12-20. Compared `fastrepl/anarlog` (HEAD, shallow clone) against `epsilon` v0.2.4 working tree.

## 1. Verdict

| anarlog feature | Borrow? | Form in Epsilon |
|---|---|---|
| Markdown export | **Yes, first** | Pure renderer over rows we already store. Copy, export to file, and opt-in auto-export to a folder (Obsidian vault). |
| Notes in SQLite | **Yes, reshaped** | One-keystroke "marks" plus a memo column. No editor: Epsilon is an overlay, not a notepad. |
| Recordings as local files | **Yes, opt-in** | The Swift sidecar writes crash-safe audio per session, encoded to AAC on stop, with a retention setting. |
| Live transcript in SQLite | Already have it | Fix the timestamps so export, marks and playback can use them. |
| Native Rust UI on GPUI | **No** | A rewrite of the whole app for a prize about a quarter the size of theirs. Cheaper route in section 7. |

Everything borrowed is design, not code: their stack is Rust, ours is JS and Swift. Licence is fine either way (anarlog is MIT outside `enterprise/**`, Epsilon is GPL-3.0). Nothing comes from `enterprise/`.

## 2. What anarlog does (read from source)

- **Scale.** Desktop app is 423K lines of Rust, 144 workspace crates, 99 SQLite migrations.
- **Storage.** sqlx + SQLite. Core tables (`crates/db-app/migrations/20260710223922_canonical_data_model.sql`): `sessions`, `session_documents` (memo and summaries, ProseMirror JSON), `transcripts` (`words_json`, `speaker_hints_json`, `audio_attachment_id`), `session_attachments` (`relative_path`, `content_type`, `size_bytes`), `action_items`, `session_participants`, `tags`. Soft deletes everywhere.
- **Live transcript.** STT deltas (`new_words`, `replaced_ids`) are coalesced in memory and written to one row per transcript (`crates/transcript/src/live_materialize.rs`).
- **Recording.** `crates/listener-core/src/actors/recorder/disk.rs` appends float WAV to `sessions/<folder>/<session-uuid>/audio.wav`, fsyncs the file and its directory at create, repairs an invalid WAV on resume, then encodes `audio.mp3`. "Keep recordings" (don't save, 1 day, 3 days, 1 week, 1 month, forever) is a sweeper with per-session audio locks (`apps/desktop/src/meeting/retention.rs`).
- **Export.** A modal with format (PDF, Markdown) and three checkboxes (memo, summary, transcript), choices remembered (`apps/desktop/src/workspace/open_note/export_modal.rs`). An automation writes `{date} {title}.md` into a folder and replaces only a file whose header carries the same meeting ID (`apps/desktop/src/workspace/automation_runner.rs:1922`).
- **Native UI.** GPUI from a pinned fork of Zed. Their numbers against their own Tauri build, on a 5,000-note fixture: cold launch 4,405 ms to 249 ms, idle memory 985 MiB to 52 MiB (`apps/web/content/articles/rebuilding-anarlog-in-gpui.mdx`).
- **A lesson from their benchmark harness.** The Tauri build lost debounced edits on quit (0 of 5 survived) because exit beat the SQLite flush. Any debounced write we add must flush on `before-quit`.

## 3. What Epsilon has today

- 10.8K lines of Lit UI, 13.5K lines of features, 715 lines of Swift sidecar.
- SQLite already holds `sessions`, `transcripts` (one row per final utterance), `ai_messages`, `summaries`. `schema.js` auto-creates tables and columns.
- **Gaps:** no notes, no audio on disk, no export, no history view.
- **Two data problems that block all three features:**
  - `transcripts.start_at` is the insert time in whole seconds and `end_at` is never written (`src/features/listen/stt/repositories/sqlite.repository.js:7`). It marks when STT finalised a turn, not when it was said.
  - Session titles are the placeholder `Session @ <time>` and nothing renames them.
- Perf: hidden idle 292 MB after lazy windows (was 551), cold start about 600 ms. The Chromium floor is about 310 MB with one window.

## 4. Ideation (ADHD run: 5 frames x 6 ideas)

Frames: 3am on-call, logistics, $0 and one hour, remove the load-bearing assumption, speedrunner. Chips are novelty, viability, fit.

### Cluster A: the sidecar owns the recording
- Sidecar writes the audio itself; stdout becomes a live tap, not the only copy `[N6 V9 F9]`
- Append a container that needs no closing step, encode with macOS `afconvert` on stop `[N7 V9 F9]`
- Recovery is a launch scan for raw audio with no encoded file `[N6 V9 F8]`
- Disk-budget governor: check free space at start, degrade, never stop silently `[N7 V7 F7]`
- Per-utterance clips keyed to transcript rows, row-level retention `[N9 V5 F7]`

### Cluster B: files are the library
- On session end write `YYYY-MM-DD Title.md` into one folder from settings `[N5 V9 F9]`
- Session folder with notes, transcript and audio; Finder and Spotlight are the history screen `[N7 V8 F9]`
- Export is a pure function, written to a temp file and renamed, replace by session id `[N6 V9 F8]`
- "Copy session as Markdown" to the clipboard `[N4 V10 F8]`
- Export outbox drained on idle so nothing renders during a call `[N6 V7 F7]`
- History as a view inside the existing overlay, not a new window `[N5 V7 F6]`

### Cluster C: notes are stamps, not an editor
- "Flag this moment" hotkey writes a timestamp row; after the call, stamps become notes linked to the transcript `[N8 V8 F9]`
- Plain memo field bound to a column, debounced save `[N3 V9 F7]`
- Notes live in the user's vault file; Epsilon only appends `[N8 V6 F7]`

### Cluster D: durability
- `manifest.json` per session folder, sealed on clean stop; unsealed means recover `[N7 V8 F8]`
- Boot-time recovery list with one-click finalise `[N6 V8 F8]`
- Append-only JSONL transcript journal replayed into SQLite `[N7 V6 F7]`

### Cluster E: native only where it is always on
- Swift status item owns idle and the hotkeys; Electron starts on demand `[N9 V5 F7]`
- Port only the overlay to native, keep the rest as lazy web windows `[N7 V4 F6]`

### Traps (attractive, don't do)
- **Full GPUI port.** Section 7.
- **Encode later, on demand.** Raw audio is 173 MB per hour per track; disks fill before anyone opens the session.
- **Tee the stdout frames to disk in Node.** A main-process crash at minute 50 loses the audio, which is the case recording exists for.
- **SQL view named `markdown` as the export.** Formatting logic in SQL, and the user needs the `sqlite3` CLI.
- **WKWebView library hosted by the sidecar.** A second UI runtime with no access to our preload or IPC.
- **SQLite as a disposable index rebuilt from files.** Two sources of truth before there is one export.
- **Per-utterance audio clips.** Store an offset into one track per source instead.

## 5. Converge

1. **Markdown export with auto-export to a folder.** Uses only data we already store, needs no schema change, and makes the folder the history screen.
2. ★ **Marks as notes.** The non-obvious pick. A notepad is the wrong shape for an overlay; a keystroke that stamps the moment fits live use and feeds both the summary and the export.
3. **Sidecar-owned recording.** Highest risk and the only one with a consent question, so it goes last and stays off by default.

## 6. Focus: the three deepened branches

### 6.1 Markdown export (`src/features/export/`)

**Sketch.** `renderSessionMarkdown(session, parts, options)` is a pure function with no Electron imports. Output order: YAML front matter (`epsilon_session` id, title, date, duration, models, exported_at), `# Title`, `## Live summary` (TL;DR, then bullets from `bullet_json`; it is a rolling summary of the last 30 turns, not a recap of the whole call), `## Suggested follow-ups` from `action_json` (which holds suggested questions, not action items), `## My notes` (marks, once 6.2 lands), `## Ask` (question and answer pairs), `## Transcript` (`**Me** [12:03]: text`). Empty sections are omitted. A thin `exportService.js` loads rows through the existing repositories and writes `name.md.tmp` then renames.

Three callers:
- Palette: "Copy session as Markdown".
- Palette: "Export session to folder" (the folder chosen in preferences; no save dialog, which would open beneath the overlay).
- Opt-in auto-export in `closeSession()` (`listenService.js:310`), awaited with a 3 s cap so a quit cannot beat the write, into a folder chosen in preferences. The summary upserts during the call, so the row at close is the latest rolling summary. Full design: `docs/superpowers/specs/2026-12-20-markdown-export-design.md`.

**Filename.** `YYYY-MM-DD Title.md`. Title falls back from a real title, to the summary's key topic, to `Meeting HH.mm`; the `Session @ …` placeholder counts as empty. Strip `/ \ : * ? " < > |`, cap at 80 chars.

**Replace rule (from anarlog).** No index: a file is recognised as ours by the session id in its front matter. A re-export overwrites its own file only. If the file was edited after `exported_at`, write `Title (2).md` and leave the edit alone.

**Risk.** Silently overwriting a note the user edited in their vault. The mtime check above is the guard, and auto-export fires once per session, never on a timer.

**First step.** `test/renderSessionMarkdown.test.mjs` with a fixture of 3 turns, 1 Ask pair and a summary row; assert front matter, section order, omitted empties and offset formatting. Then the renderer. Runs under plain vitest, same style as `test/promptBuilder.test.mjs`.

**Children.**
- "Ask across my meetings": grep the export folder and feed the top matches into Ask.
- Templates: `full`, `notes-only`, `obsidian` (wikilinks, Dataview-friendly keys).
- A running `Epsilon Actions.md` that collects action items, deduped by session id.

### 6.2 Marks (`src/features/listen/marks/`)

**Sketch.** New action `markMoment` on `Cmd+Shift+M` (free today; `Cmd+M` is click-through). One row added to `ACTIONS` in `src/features/shortcuts/actions.js` registers the shortcut and the palette entry; one `case` in `shortcutsService.js` calls `marksService.createMark()`. The handler inserts the row first, so the stamp is durable before any UI appears, then the overlay shows a chip ("Marked 12:41") that fades after 3 seconds. Pressing Tab while the chip is up opens a one-line field; Enter saves text onto the mark, Escape dismisses. The meeting app keeps focus unless the user asks for the field.

**Table.** `marks(id, session_id, marked_at ms, offset_ms, transcript_id, transcript_id_after, ai_message_id, text, created_at)`, plus `sessions.memo` for people who want to type more.

**Tying a mark to speech.** STT lags by seconds, so the row that exists at press time is the wrong one. Store `marked_at` in ms, and back-fill `transcript_id_after` on the next `handleTranscriptionComplete` (`listenService.js:178`). That row is usually what was being said.

**Where marks go.**
- Summary: append a `USER-FLAGGED MOMENTS` block to the conversation text in `summaryService.js` before the template substitution. No template change needed.
- Export: `## My notes`, each mark with the transcript lines around it.
- Recording: `offset_ms` becomes the seek position once 6.3 lands.

**Risk.** Focus. An always-on-top window that takes the keyboard mid-call deactivates the meeting app. The text field must be the second keypress, never the default.

**First step.** Pure functions with tests in `test/marks.test.mjs`: `resolveMarkContext(marks, transcripts, {before, after})` and `formatMarksForPrompt(...)`. Then schema, repository, and the shortcut wiring.

**Children.**
- Mark kinds (action, decision): user-confirmed items, not model guesses. They need their own storage; `action_json` holds suggested follow-up questions and cannot carry them.
- "Mark the last 30 seconds" for when the user reacts late.
- Thumbs marks on an AI answer, giving a local eval set for prompt tuning.
- Recent marks passed into the Ask prompt as "things the user cares about".

### 6.3 Sidecar-owned recording (`native/capture/` + `src/features/listen/recording/`)

**Sketch.** `Resampler` is already the single choke point per source (`Resampler.swift:69` and `:80`), so a `RecordingWriter` hangs off it next to the stdout write. A new `record` command carries the session folder; the sidecar answers with a `recording` event holding its start time. Each source appends 24 kHz Int16 mono to its own file, `mic.caf` and `system.caf`, in `userData/sessions/<session-id>/`.

- **Two mono files, not one stereo.** The sources run on separate queues and the mic rebuilds itself on a device change. Interleaving would need a jitter buffer and would couple the two failure modes.
- **Container.** CAF with a data chunk of unknown size (68-byte header, then raw samples). **Verified on this machine:** such a file, including one cut off mid-sample, reads correctly in `afinfo` and encodes with `afconvert -f m4af -d aac -b 32000` with no repair step.
- **Gaps.** On the first buffer of every segment (start, and after each mic or ScreenCaptureKit restart) the writer zero-pads to where the clock says it should be, so both tracks share one timeline.
- **Writes.** Handed to a serial queue, fsync about once a second. Never fsync on the audio thread.
- **Encode.** Node spawns `afconvert` after stop, checks the duration, deletes the `.caf`, seals `manifest.json`. One path serves both a clean stop and crash recovery, and the sidecar never blocks its 2-second exit deadline.
- **Recovery.** At launch, any folder with an unsealed manifest gets encoded and sealed.
- **Retention.** `off | 1d | 7d | 30d | forever`, **default off**. A sweeper at launch and every 6 hours skips active and unsealed sessions.
- **Size.** Raw is 173 MB per hour per track; AAC at 32 kbps is about 14 MB per hour per track.

**Index.** `recordings(id, session_id, track, path, t0_wall, duration_ms, bytes, state)`. The manifest is the crash-safe truth; the table is the index.

**Risk.** Timeline alignment. Frames carry no timestamps today and a mic restart (device change, or the voice-processing fallback) leaves a gap of unknown length, so padding by host time can be off by hundreds of milliseconds, and transcript offsets inherit the STT lag from section 3. Log each segment's start sample and wall time in the manifest so drift can be measured, not guessed.

**Also needs a decision.** Storing other people's call audio. `docs/IMPROVEMENT_PLAN.md` Phase 4 already lists consent, a visible recording indicator and retention as needing a legal or security call. Recording ships opt-in with an indicator.

**First step.** Two spikes before any wiring. (1) `recordingStore.js` (create folder, seal manifest, find unsealed, sweep) with vitest against a temp dir. (2) A standalone `RecordingWriter.swift` that writes 3 seconds of tone with a 1-second gap, gets killed, and still encodes to a 4-second file.

**Children.**
- Click-to-seek transcript in the listen view.
- Re-transcribe from the recording with a slower, better model; this also replaces the laggy live timestamps with true offsets.
- "Delete audio, keep notes" per session, sharing the sweeper's delete path.
- A rolling 60-second in-memory ring dumped on an STT stall, for bug reports without enabling recording.

## 7. GPUI: why not, and the cheaper route

- **The prize is smaller here.** anarlog saved 933 MiB and 4.2 s against a Tauri build with a 5,000-note list. Epsilon idles at 292 MB and starts in 600 ms, so the ceiling is about 240 MB and 350 ms.
- **The cost is the whole app.** GPUI has no web view. The Lit UI (10.8K lines), streaming Markdown rendering, liquid glass and the provider SDKs in the main process would all be rewritten in Rust, and `better-sqlite3` replaced. anarlog's version is 423K lines and pins its own fork of Zed.
- **It stalls the product.** Nothing in sections 6.1 to 6.3 gets closer while it happens.

**Cheaper route to the same feeling, in order:**
1. Keep doing what already worked: lazy windows took hidden idle from 551 to 292 MB.
2. Spike a native idle shell (section 9). It attacks the Chromium floor without porting a view.

## 8. Sequenced plan

Each phase is its own spec and plan under `docs/superpowers/`. Durations are rough estimates for one developer.

### Phase 0: timestamps and titles (about 1 day)
- Add `transcripts.started_at_ms` and `ended_at_ms` (turn start and end, epoch ms) and write `end_at`.
- Derive a real session title from the summary topic at close.
- Add `sessionRepository.getLatestListen` (`getById` already exists).

### Phase 1: Markdown export (about 3 days)
- Renderer and filename logic with tests, then `exportService.js`.
- Two palette actions, an Export section in preferences, auto-export hook in `closeSession()`.

### Phase 2: marks and memo (about 4 days)
- `marks` table, `markMoment` action, chip and optional field in the overlay.
- Marks in the summary prompt and in the export.

### Phase 3: recording (about 1.5 weeks, after the consent decision)
- The two spikes from 6.3, then the `record` command, encode, recovery, sweeper, preference and indicator.

### Phase 4: history without a window (about 2 days)
- Palette "Recent sessions": copy as Markdown, re-export, reveal folder in Finder.
- Click-to-seek if Phase 3 shipped.

## 9. Provocation

**What if Electron is the thing that launches on demand?** The sidecar is already a native process with a framed protocol. Promote it to the parent: a Swift status item that owns the global hotkeys and the capture, and starts Electron only when the overlay is summoned. Idle would drop from 292 MB to tens of MB without porting a single view. The cost is a 600 ms first-summon and moving hotkey ownership out of Electron. Worth one measurement spike before anyone says "GPUI" again: how long from hotkey to first paint with Electron cold?
