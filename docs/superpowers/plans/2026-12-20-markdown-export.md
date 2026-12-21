# Markdown export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A listen session can leave Epsilon as one Markdown file (copied to the clipboard, written to an export folder on demand, or written there automatically when the session ends), with transcript turns stamped at the time they were spoken and a real session title.

**Architecture:** A `TurnClock` inside `sttService` records when each speaker's turn started and ended, and two new columns on `transcripts` store those times in milliseconds. A third new column, on `sessions`, records when listening began: an Ask can open a session long before the meeting starts, and the document is dated and timed from the meeting. A pure renderer (`sessionMarkdown.js`) turns stored rows into a Markdown document and a file name; `exportFiles.js` writes it atomically and never replaces a note the user edited; `exportService.js` connects both to the clipboard, to two palette-only commands, and to an auto-export that `listenService.closeSession()` awaits for at most 3 seconds. Settings are three keys in the existing per-user settings object, edited from a new Export section on the General preferences page.

**Tech Stack:** Node 20 / Electron 30 (CommonJS main process), better-sqlite3, Lit renderers bundled by esbuild (`node build.js`), vitest.

**Spec:** `docs/superpowers/specs/2026-12-20-markdown-export-design.md`. Read it first.

**Rehearsed:** On 2026-12-20 every task below was run in order on a copy of the working tree. Each test failed as stated before its change and passed after it; the full suite then passed (42 files, 499 tests) and the renderer built. The "Expected" lines are from that run. If you see something else, the tree has changed since: read before you continue.

**Conventions for this repo:**
- Tests are `test/*.test.mjs`, run with `npx vitest run <file>`. They load CommonJS modules with `createRequire` and replace a module by seeding `require.cache` before requiring the module under test (the pattern is in `test/listenServiceCapture.test.mjs`). Vitest runs each file in its own process, so a seeded cache never leaks. Real `electron` and real `better-sqlite3` cannot load under vitest (`better-sqlite3` here is built for Electron's ABI), so tests stub both.
- Main-process code is CommonJS under `src/features`. Renderer code under `src/ui` is ES modules bundled by `node build.js`; it can `import { x } from '…/file.js'` from a plain CommonJS helper, as `GeneralPage.js` already does with `updateCopy.js`. The bundle in `public/build` is ignored by git.
- Changes to existing files are given as a **Find** block and a **Replace with** block. Each Find occurs exactly once in the file at that point of the plan, indentation included. If it does not match exactly once, stop and read the file. Do not adapt the edit by guesswork.
- Never pipe the app's stdout (`| head`): it throws EPIPE and the app shows a crash dialog. Launch it to a log file and read the log.
- Commit messages are `Area: sentence`, with the trailer `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Every commit step gives the full command.
- **The working tree holds the user's own uncommitted work. Never run `git stash`, `git add -A`, `git add .`, `git commit -a`, `git checkout -- <file>` or `git restore`.** Stage only the files a task names.
- Three files this plan edits already carry uncommitted edits by the user (the `resumeChat` shortcut): `src/features/shortcuts/actions.js`, `src/features/shortcuts/shortcutsService.js` and `test/shortcutActions.test.mjs`. Tasks 8 and 9 stage only this plan's lines in them, with a snapshot recipe written out in those tasks. Before any other task first edits an existing file, run `git status --short -- <file>`. No output means `git add` is safe at the commit step. A line of output means the user has started editing that file since this plan was written: use the snapshot recipe from Task 8 for it.
- Work in the main checkout: Tasks 8 and 9 apply on top of the user's uncommitted edits, which exist only there. Agree with the user which branch to commit on before Task 0 (the previous plan was committed straight to `main`). Do not push.

---

## File structure

Created:

| path | responsibility |
|---|---|
| `src/features/listen/stt/turnClock.js` | When each speaker's current turn started and when it last produced text. Pure. |
| `src/features/export/sessionMarkdown.js` | Stored rows to a Markdown document, a display title and a file name; reads the front matter of a file it wrote. Pure: no Electron, no filesystem, no clock of its own. |
| `src/features/export/exportFiles.js` | Chooses the target path, writes atomically, probes a folder, one piece of work per folder at a time. Keeps a session to one file when its title changes between two exports. Node's `fs`, `path` and `crypto` only. |
| `src/features/export/exportService.js` | Loads a session's rows, renders them, and copies, writes or auto-exports the result. A manual export waits at most 5 seconds for the folder; an automatic one records a failure after 10. Records the last automatic export, from "did not finish" as it begins to how it ended. |
| `src/features/shortcuts/paletteFeedback.js` | The line the palette shows after a command that reports back. Pure; loaded by the renderer bundle and by tests. |
| `src/features/settings/exportCopy.js` | What the auto-export row on the General page shows: the switch, the "Last export" line and its time. Pure; loaded by the renderer bundle and by tests. |
| `test/turnClock.test.mjs`, `test/sttTurnTiming.test.mjs`, `test/exportRepositories.test.mjs`, `test/sessionMarkdown.test.mjs`, `test/exportFiles.test.mjs`, `test/exportService.test.mjs`, `test/listenServiceFinish.test.mjs`, `test/summaryLateResult.test.mjs`, `test/shortcutsRunAction.test.mjs`, `test/paletteFeedback.test.mjs`, `test/exportSettings.test.mjs`, `test/exportCopy.test.mjs` | One test file per unit above, plus the changed behaviour of `sttService`, the repositories, `listenService`, `summaryService`, `shortcutsService` and `settingsService`. |

Modified:

| path | change |
|---|---|
| `src/features/listen/stt/sttService.js` | Owns a `TurnClock`; every result shown in the listen window goes through new `publishSttUpdate` and every buffered final through the debounce methods, and both tell the clock; both flush methods pass the turn's times on; `closeSessions` flushes a pending turn instead of dropping it; an empty final result takes back the partial shown before it. A delta that carries the provider's audio marker is not kept, so close cannot save it. |
| `src/features/common/config/schema.js` | `transcripts` gains `started_at_ms` and `ended_at_ms`; `sessions` gains `listen_started_at_ms`. |
| `src/features/listen/stt/repositories/sqlite.repository.js`, `index.js` | `addTranscript` stores the turn times; turns are read back by turn start. |
| `src/features/common/repositories/session/sqlite.repository.js`, `index.js` | New `getLatestListen`; `getOrCreateActive` records when listening began in a session, once. |
| `src/features/ask/repositories/sqlite.repository.js` | Ask messages come back in the order they were saved when two share a second. |
| `src/features/listen/listenService.js` | Passes turn times to the repository; a turn is saved to the session it was said in; `closeSession` waits for pending turn saves, then titles and auto-exports the session in new `finishSession`. |
| `src/features/listen/summary/summaryService.js` | A summary is saved to the session its analysis was started for, and the save is awaited; a summary that arrives after another session began goes no further. |
| `src/features/shortcuts/actions.js` | New `PALETTE_COMMANDS`; `paletteItems` lists them after the actions. |
| `src/features/shortcuts/shortcutsService.js` | Handlers for the two commands in new `getCommandHandler`, apart from the handlers that get global shortcuts; `runAction` returns what a handler reports. |
| `src/ui/palette/PaletteView.js` | Shows a command's result for 1.2 s before closing. |
| `src/features/settings/settingsService.js` | Three export defaults; `getExportSettings`, `setExportSettings`, `chooseExportFolder`. |
| `src/bridge/featureBridge.js`, `src/preload.js` | Three IPC channels under `window.api.preferences`. |
| `src/ui/preferences/GeneralPage.js` | Export section. |
| `test/shortcutActions.test.mjs` | One appended `describe` for the palette-only commands. |

Order matters: Task 6 needs the modules from Tasks 3 to 5, Task 7 needs Tasks 2, 4 and 6, Task 9 needs Tasks 6 and 7, Task 11 needs Task 5, and Task 12 needs Task 11.

---

### Task 0: Record the baseline and commit the design documents

**Files:**
- Commit: `docs/ANARLOG_BORROW_PLAN.md`, `docs/superpowers/specs/2026-12-20-markdown-export-design.md`, `docs/superpowers/plans/2026-12-20-markdown-export.md`

- [ ] **Step 1: Run the suite and write down the totals**

Run: `npx vitest run`
Expected: every file passes. On 2026-12-20 the totals were `Test Files  30 passed (30)` and `Tests  259 passed (259)`, which includes the user's uncommitted tests. Note your two numbers: Task 13 expects 12 more files and 193 more tests.

- [ ] **Step 2: Confirm what is uncommitted under `docs/`**

Run: `git status --short docs/`
Expected: the three files above as `??`, and ` M docs/superpowers/specs/2026-11-30-preferences-window-design.md`. That last one is the user's. Leave it alone.

- [ ] **Step 3: Commit the three documents**

```bash
git add docs/ANARLOG_BORROW_PLAN.md docs/superpowers/specs/2026-12-20-markdown-export-design.md docs/superpowers/plans/2026-12-20-markdown-export.md
git commit -m "Docs: anarlog borrow plan, Markdown export spec and plan" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 1: Turn clock (`turnClock.js`)

**Files:**
- Create: `src/features/listen/stt/turnClock.js`
- Test: `test/turnClock.test.mjs`

- [ ] **Step 1: Write the failing test**

```js
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { TurnClock } = require('../src/features/listen/stt/turnClock');

describe('TurnClock', () => {
    it('starts a turn at the first note and only moves the end after that', () => {
        const clock = new TurnClock();
        clock.note('Me', 1000);
        clock.note('Me', 1400);
        clock.note('Me', 2100);
        expect(clock.take('Me', 5000)).toEqual({ startedAtMs: 1000, endedAtMs: 2100 });
    });

    it('take closes the turn, so the next note starts a new one', () => {
        const clock = new TurnClock();
        clock.note('Me', 1000);
        clock.take('Me', 3000);
        clock.note('Me', 9000);
        expect(clock.take('Me', 9500)).toEqual({ startedAtMs: 9000, endedAtMs: 9000 });
    });

    it('keeps the two speakers apart', () => {
        const clock = new TurnClock();
        clock.note('Me', 1000);
        clock.note('Them', 1200);
        expect(clock.take('Me', 4000)).toEqual({ startedAtMs: 1000, endedAtMs: 1000 });
        clock.note('Them', 1800);
        expect(clock.take('Them', 4000)).toEqual({ startedAtMs: 1200, endedAtMs: 1800 });
    });

    it('forget drops a turn that came to nothing, so the next note starts a new one', () => {
        const clock = new TurnClock();
        clock.note('Me', 1000);
        clock.note('Them', 1100);
        clock.forget('Me');
        clock.note('Me', 60000);
        expect(clock.take('Me', 61000)).toEqual({ startedAtMs: 60000, endedAtMs: 60000 });
        expect(clock.take('Them', 61000)).toEqual({ startedAtMs: 1100, endedAtMs: 1100 });
    });

    it('returns now for both when nothing was noted', () => {
        expect(new TurnClock().take('Me', 7000)).toEqual({ startedAtMs: 7000, endedAtMs: 7000 });
    });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/turnClock.test.mjs`
Expected: FAIL with `Error: Cannot find module '../src/features/listen/stt/turnClock'`

- [ ] **Step 3: Write the implementation**

```js
/**
 * When each speaker's current turn began and when it last produced text.
 *
 * Pure: the caller supplies the clock. A turn opens at the first `note` and
 * closes at `take`, which is what the completion debounce calls when it
 * decides the speaker has finished. `forget` drops a turn whose text was
 * taken back before it could be saved.
 */
class TurnClock {
    constructor() {
        this.turns = new Map();
    }

    /** `speaker` produced text at `nowMs`. The first call of a turn sets its start. */
    note(speaker, nowMs) {
        const turn = this.turns.get(speaker);
        if (turn) turn.endedAtMs = nowMs;
        else this.turns.set(speaker, { startedAtMs: nowMs, endedAtMs: nowMs });
    }

    /** Close `speaker`'s turn and return its times. With nothing noted, both are `nowMs`. */
    take(speaker, nowMs) {
        const turn = this.turns.get(speaker);
        this.turns.delete(speaker);
        return turn ? { ...turn } : { startedAtMs: nowMs, endedAtMs: nowMs };
    }

    /** `speaker`'s turn came to nothing. Drop it, so the next `note` starts a new one. */
    forget(speaker) {
        this.turns.delete(speaker);
    }
}

module.exports = { TurnClock };
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run test/turnClock.test.mjs`
Expected: PASS, `Tests  5 passed (5)`

- [ ] **Step 5: Commit**

```bash
git add src/features/listen/stt/turnClock.js test/turnClock.test.mjs
git commit -m "Listen: a clock for when each speaker's turn started and ended" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 2: `sttService` stamps turns and saves the last one at close

**Files:**
- Modify: `src/features/listen/stt/sttService.js`
- Test: `test/sttTurnTiming.test.mjs`

How it works today: the provider message handlers inside `initializeSttSessions` send an `stt-update` to the listen window for every partial and final result. Two seconds after a speaker's last result (`COMPLETION_DEBOUNCE_MS`), `flushMyCompletion` or `flushTheirCompletion` hands the whole turn to `onTranscriptionComplete`, and `listenService` saves it. Two problems follow. The saved time is the flush time, two seconds late and in whole seconds. And `closeSessions()` clears the debounce timers and the buffers without flushing, so whatever was said in the two seconds before Stop is never saved.

Text enters a turn by two doors, and the clock has to stand at both. A partial result is shown with an `stt-update` (Step 6 routes those through `publishSttUpdate`). A final result is appended by `debounceMyCompletion` or `debounceTheirCompletion`, and for Deepgram finals and OpenAI `completed` events that is the only thing that happens: no `stt-update` is sent. A short utterance can arrive as a final with no partial before it, so the debounce methods note the clock too (Step 4).

A provider can also take text back. Deepgram sends interim results and then a final for the same stretch of audio, and that final can be empty. OpenAI can send deltas and then a `completed` event with no transcript. The handlers ignore the empty result, which leaves the partial where the next utterance overwrites it. The words are never saved, but the clock would keep the time they arrived, and the speaker's next turn would be stamped with it, however much later it began. Step 7 makes the empty final take the partial back: with nothing else buffered the clock forgets the turn, and finals already buffered get their debounce back, which the partial had stopped.

Stop can land mid-sentence, with finals in the buffer and a partial still in progress. The flush methods glue the two together with no space between them. That never showed while a flush could only follow a final. Step 5 joins them as words.

- [ ] **Step 1: Write the failing test**

```js
// test/sttTurnTiming.test.mjs
// sttService loads electron, the provider factory and the model-state store
// at require time and looks up the listen window when it sends, so all four
// are seeded into the CJS cache first. Vitest runs each file in its own
// forked process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const listenWindow = { isDestroyed: () => false, webContents: { send: vi.fn() } };
// The model the store reports, the options of each provider session the
// service opens, and what a session does when it is closed.
let sttModel = null;
let opened = [];
let onClose = () => {};
stub('electron', { BrowserWindow: { getAllWindows: () => [] } });
stub('../src/features/common/services/modelStateService', { getCurrentModelInfo: async () => sttModel });
stub('../src/window/windowManager', { windowPool: new Map([['listen', listenWindow]]) });
stub('../src/features/common/ai/factory', {
    createSTT: async (provider, options) => {
        opened.push(options);
        return { close: async () => onClose(options) };
    },
});

const SttService = require('../src/features/listen/stt/sttService');

describe('SttService turn timing', () => {
    let stt;
    let completed;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        listenWindow.webContents.send.mockClear();
        stt = new SttService();
        stt.modelInfo = { provider: 'deepgram', model: 'nova-3' };
        completed = vi.fn();
        stt.setCallbacks({ onTranscriptionComplete: completed, onStatusUpdate: () => {} });
    });

    afterEach(() => { vi.useRealTimers(); });

    it('still sends every update to the listen window', () => {
        stt.publishSttUpdate({ speaker: 'Me', text: 'hel', isPartial: true });
        expect(listenWindow.webContents.send).toHaveBeenCalledWith('stt-update', { speaker: 'Me', text: 'hel', isPartial: true });
    });

    it('reports a turn from its first update to its last, not to the debounce', () => {
        stt.publishSttUpdate({ speaker: 'Me', text: 'hel', isPartial: true });
        vi.setSystemTime(1_000_800);
        stt.publishSttUpdate({ speaker: 'Me', text: 'hello', isPartial: true });
        stt.debounceMyCompletion('hello');
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledTimes(1);
        expect(completed).toHaveBeenCalledWith('Me', 'hello', { startedAtMs: 1_000_000, endedAtMs: 1_000_800 });
    });

    it('a final result with no partial before it still starts the turn', () => {
        stt.debounceMyCompletion('yes');       // Deepgram sends some finals with no interim result first
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledWith('Me', 'yes', { startedAtMs: 1_000_000, endedAtMs: 1_000_000 });
    });

    it('a final result moves the end of the turn', () => {
        stt.publishSttUpdate({ speaker: 'Them', text: 'so', isPartial: true });
        vi.setSystemTime(1_001_500);
        stt.debounceTheirCompletion('so it goes');
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledWith('Them', 'so it goes', { startedAtMs: 1_000_000, endedAtMs: 1_001_500 });
    });

    it('the final update a flush sends does not start the next turn', () => {
        stt.publishSttUpdate({ speaker: 'Them', text: 'one', isPartial: true });
        stt.debounceTheirCompletion('one');
        vi.advanceTimersByTime(2000);          // flush at 1_002_000
        vi.setSystemTime(1_010_000);
        stt.publishSttUpdate({ speaker: 'Them', text: 'two', isPartial: true });
        stt.debounceTheirCompletion('two');
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenNthCalledWith(2, 'Them', 'two', { startedAtMs: 1_010_000, endedAtMs: 1_010_000 });
    });

    it('times the two speakers separately', () => {
        stt.publishSttUpdate({ speaker: 'Me', text: 'a', isPartial: true });
        stt.debounceMyCompletion('a');
        vi.setSystemTime(1_000_300);
        stt.publishSttUpdate({ speaker: 'Them', text: 'b', isPartial: true });
        stt.debounceTheirCompletion('b');
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledWith('Me', 'a', { startedAtMs: 1_000_000, endedAtMs: 1_000_000 });
        expect(completed).toHaveBeenCalledWith('Them', 'b', { startedAtMs: 1_000_300, endedAtMs: 1_000_300 });
    });

    it('closing saves a turn that was still waiting on the debounce', async () => {
        stt.publishSttUpdate({ speaker: 'Me', text: 'last words', isPartial: true });
        stt.debounceMyCompletion('last words');
        await stt.closeSessions();
        expect(completed).toHaveBeenCalledWith('Me', 'last words', { startedAtMs: 1_000_000, endedAtMs: 1_000_000 });
        vi.advanceTimersByTime(5000);
        expect(completed).toHaveBeenCalledTimes(1);
    });

    it('closing saves an interim result that never became final', async () => {
        stt.publishSttUpdate({ speaker: 'Them', text: 'and so', isPartial: true });
        stt.theirCurrentUtterance = 'and so';
        await stt.closeSessions();
        expect(completed).toHaveBeenCalledWith('Them', 'and so', { startedAtMs: 1_000_000, endedAtMs: 1_000_000 });
    });

    it('closing with nothing buffered saves nothing', async () => {
        await stt.closeSessions();
        expect(completed).not.toHaveBeenCalled();
    });
});

// The same clock, driven through the real provider handlers: these are the
// call sites that decide what the clock hears about.
describe('SttService provider results', () => {
    let stt;
    let completed;

    // Open both sessions for a provider and return what feeds each speaker's handler a result.
    const start = async provider => {
        sttModel = { provider, model: 'test-model', apiKey: 'test-key' };
        opened = [];
        await stt.initializeSttSessions('en');
        const handler = type => opened.find(options => options.sessionType === type).callbacks.onmessage;
        return { Me: handler('my'), Them: handler('their') };
    };
    const deepgram = (transcript, isFinal) => ({ channel: { alternatives: [{ transcript }] }, is_final: isFinal });
    const delta = text => ({ type: 'conversation.item.input_audio_transcription.delta', delta: text });
    const done = text => ({ type: 'conversation.item.input_audio_transcription.completed', transcript: text });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        onClose = () => {};
        stt = new SttService();
        completed = vi.fn();
        stt.setCallbacks({ onTranscriptionComplete: completed, onStatusUpdate: () => {} });
    });

    afterEach(() => { vi.useRealTimers(); });

    for (const speaker of ['Me', 'Them']) {
        it(`Deepgram, ${speaker}: a turn runs from its first interim result to its last final`, async () => {
            const feed = await start('deepgram');
            feed[speaker](deepgram('hel', false));
            vi.setSystemTime(1_000_800);
            feed[speaker](deepgram('hello', true));
            vi.advanceTimersByTime(2000);
            expect(completed).toHaveBeenCalledTimes(1);
            expect(completed).toHaveBeenCalledWith(speaker, 'hello', { startedAtMs: 1_000_000, endedAtMs: 1_000_800 });
        });

        it(`OpenAI, ${speaker}: a turn runs from its first delta to its completed transcript`, async () => {
            const feed = await start('openai');
            feed[speaker](delta('Hel'));
            vi.setSystemTime(1_000_300);
            feed[speaker](delta('lo'));
            vi.setSystemTime(1_000_900);
            feed[speaker](done('Hello'));
            vi.advanceTimersByTime(2000);
            expect(completed).toHaveBeenCalledTimes(1);
            expect(completed).toHaveBeenCalledWith(speaker, 'Hello', { startedAtMs: 1_000_000, endedAtMs: 1_000_900 });
        });
    }

    it('Deepgram: an interim result its final takes back does not date the next turn', async () => {
        const feed = await start('deepgram');
        feed.Me(deepgram('uh', false));
        vi.setSystemTime(1_000_500);
        feed.Me(deepgram('', true));
        vi.advanceTimersByTime(5000);
        expect(completed).not.toHaveBeenCalled();
        vi.setSystemTime(1_060_000);
        feed.Me(deepgram('so it goes', true));
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledTimes(1);
        expect(completed).toHaveBeenCalledWith('Me', 'so it goes', { startedAtMs: 1_060_000, endedAtMs: 1_060_000 });
    });

    it('Deepgram: finals already buffered are still saved after an interim result is taken back', async () => {
        const feed = await start('deepgram');
        feed.Them(deepgram('hello', true));
        vi.setSystemTime(1_001_000);
        feed.Them(deepgram('uh', false));      // an interim result stops the debounce
        vi.setSystemTime(1_001_500);
        feed.Them(deepgram('', true));
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledTimes(1);
        // The end stays where the withdrawn result put it: a sound was made then.
        expect(completed).toHaveBeenCalledWith('Them', 'hello', { startedAtMs: 1_000_000, endedAtMs: 1_001_000 });
    });

    it('OpenAI: an empty completed transcript takes back its deltas', async () => {
        const feed = await start('openai');
        feed.Me(delta(' '));
        vi.setSystemTime(1_000_400);
        feed.Me(done(''));
        vi.setSystemTime(1_030_000);
        feed.Me(done('Next point'));
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledTimes(1);
        expect(completed).toHaveBeenCalledWith('Me', 'Next point', { startedAtMs: 1_030_000, endedAtMs: 1_030_000 });
    });

    it('OpenAI: a delta that carries the audio marker is not saved at close', async () => {
        const feed = await start('openai');
        feed.Me(delta('hello'));
        feed.Me(delta('vq_lbr_audio_0123'));
        feed.Them(delta('vq_lbr_audio_4567'));
        await stt.closeSessions();
        expect(completed).toHaveBeenCalledTimes(1);
        expect(completed.mock.calls[0].slice(0, 2)).toEqual(['Me', 'hello']);
    });

    it('closing joins finals already buffered and a result still in progress with a space', async () => {
        const feed = await start('deepgram');
        feed.Them(deepgram('I think we should', true));
        feed.Them(deepgram('ship it', false));
        await stt.closeSessions();
        expect(completed).toHaveBeenCalledWith('Them', 'I think we should ship it', { startedAtMs: 1_000_000, endedAtMs: 1_000_000 });
    });

    it('a result that arrives while the sessions are closing does not reach the next session', async () => {
        let feed = await start('deepgram');
        onClose = options => { if (options.sessionType === 'my') feed.Me(deepgram('too late', true)); };
        await stt.closeSessions();
        vi.advanceTimersByTime(5000);
        expect(completed).not.toHaveBeenCalled();

        onClose = () => {};
        vi.setSystemTime(1_100_000);
        feed = await start('deepgram');
        feed.Me(deepgram('hello', true));
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledTimes(1);
        expect(completed).toHaveBeenCalledWith('Me', 'hello', { startedAtMs: 1_100_000, endedAtMs: 1_100_000 });
    });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/sttTurnTiming.test.mjs`
Expected: FAIL, `Tests  18 failed | 1 passed (19)`. The first group fails with `TypeError: stt.publishSttUpdate is not a function`, the provider group on its expectations.

- [ ] **Step 3: Add the clock, `publishSttUpdate` and the two retract methods**

In `src/features/listen/stt/sttService.js`, find:

```js
const { toBuffer } = require('../../common/utils/pcm');
```

Replace with:

```js
const { toBuffer } = require('../../common/utils/pcm');
const { TurnClock } = require('./turnClock');
```

In `src/features/listen/stt/sttService.js`, find:

```js
        // macOS capture sidecar routing (null while not attached)
```

Replace with:

```js
        // When each speaker's current turn started and last produced text
        this.turnClock = new TurnClock();

        // macOS capture sidecar routing (null while not attached)
```

In `src/features/listen/stt/sttService.js`, find:

```js
    flushMyCompletion() {
```

Replace with:

```js
    /**
     * Every result a provider handler shows in the listen window goes through
     * here, so the turn clock sees it. Final text that is buffered without
     * being shown is noted in the two debounce methods.
     */
    publishSttUpdate(payload) {
        this.turnClock.note(payload.speaker, Date.now());
        this.sendToRenderer('stt-update', payload);
    }

    /**
     * A provider's final result for an utterance came back empty, which takes
     * back the partial it showed. Finals already buffered go on to be saved.
     * With none, the turn never happened, and its start must not be carried
     * into the speaker's next turn.
     */
    retractMyPartial() {
        this.myCurrentUtterance = '';
        if (!this.myCompletionBuffer) {
            this.turnClock.forget('Me');
        } else if (!this.myCompletionTimer) {
            // The partial stopped the debounce. Start it again.
            this.myCompletionTimer = setTimeout(() => this.flushMyCompletion(), COMPLETION_DEBOUNCE_MS);
        }
    }

    retractTheirPartial() {
        this.theirCurrentUtterance = '';
        if (!this.theirCompletionBuffer) {
            this.turnClock.forget('Them');
        } else if (!this.theirCompletionTimer) {
            // The partial stopped the debounce. Start it again.
            this.theirCompletionTimer = setTimeout(() => this.flushTheirCompletion(), COMPLETION_DEBOUNCE_MS);
        }
    }

    flushMyCompletion() {
```

- [ ] **Step 4: Count a buffered final result toward the turn**

In `src/features/listen/stt/sttService.js`, find:

```js
    debounceMyCompletion(text) {
```

Replace with:

```js
    debounceMyCompletion(text) {
        // A final result counts toward the turn's times even when no partial came before it.
        this.turnClock.note('Me', Date.now());
```

In `src/features/listen/stt/sttService.js`, find:

```js
    debounceTheirCompletion(text) {
```

Replace with:

```js
    debounceTheirCompletion(text) {
        // A final result counts toward the turn's times even when no partial came before it.
        this.turnClock.note('Them', Date.now());
```

- [ ] **Step 5: Join the pending text as words, and pass the turn's times from both flush methods**

The `take` call goes after the early return, so a flush with nothing to say does not close a turn.

In `src/features/listen/stt/sttService.js`, find:

```js
        const finalText = (this.myCompletionBuffer + this.myCurrentUtterance).trim();
        if (!this.modelInfo || !finalText) return;
```

Replace with:

```js
        // Finals already buffered and a result still in progress are separate words.
        const finalText = [this.myCompletionBuffer.trim(), this.myCurrentUtterance.trim()].filter(Boolean).join(' ');
        if (!this.modelInfo || !finalText) return;
        const timing = this.turnClock.take('Me', Date.now());
```

In `src/features/listen/stt/sttService.js`, find:

```js
            this.onTranscriptionComplete('Me', finalText);
```

Replace with:

```js
            this.onTranscriptionComplete('Me', finalText, timing);
```

In `src/features/listen/stt/sttService.js`, find:

```js
        const finalText = (this.theirCompletionBuffer + this.theirCurrentUtterance).trim();
        if (!this.modelInfo || !finalText) return;
```

Replace with:

```js
        // Finals already buffered and a result still in progress are separate words.
        const finalText = [this.theirCompletionBuffer.trim(), this.theirCurrentUtterance.trim()].filter(Boolean).join(' ');
        if (!this.modelInfo || !finalText) return;
        const timing = this.turnClock.take('Them', Date.now());
```

In `src/features/listen/stt/sttService.js`, find:

```js
            this.onTranscriptionComplete('Them', finalText);
```

Replace with:

```js
            this.onTranscriptionComplete('Them', finalText, timing);
```

- [ ] **Step 6: Send every result shown in the listen window through `publishSttUpdate`**

Inside `initializeSttSessions` there are 8 calls that start `this.sendToRenderer('stt-update', {`. Each becomes `this.publishSttUpdate({`. The two `stt-update` sends inside the flush methods stay as they are: they announce the finished turn and must not start the next one. Run this from the repository root. It rewrites exactly those 8 and stops if it counts a different number:

```bash
node - <<'EOF'
const fs = require('fs');
const file = 'src/features/listen/stt/sttService.js';
const source = fs.readFileSync(file, 'utf8');
const at = source.indexOf('    async initializeSttSessions(');
const needle = "this.sendToRenderer('stt-update', {";
const tail = source.slice(at);
const count = tail.split(needle).length - 1;
if (at < 0 || count !== 8) throw new Error(`expected 8 call sites inside initializeSttSessions, found ${count}`);
fs.writeFileSync(file, source.slice(0, at) + tail.split(needle).join('this.publishSttUpdate({'));
console.log('rewrote 8 call sites');
EOF
```

Expected: `rewrote 8 call sites`

Then check both counts:

```bash
grep -c "this.publishSttUpdate({" src/features/listen/stt/sttService.js
grep -c "this.sendToRenderer('stt-update'" src/features/listen/stt/sttService.js
```

Expected: `8`, then `3` (the one inside `publishSttUpdate` and the two in the flush methods).

- [ ] **Step 7: Let an empty final take back its partial**

Both Deepgram handlers return early on an empty transcript. The line is identical in the two handlers, so a script rewrites both. It stops unless it finds the line exactly once in each. Run it from the repository root:

```bash
node - <<'EOF'
const fs = require('fs');
const file = 'src/features/listen/stt/sttService.js';
const source = fs.readFileSync(file, 'utf8');
const needle = '                if (!text || text.trim().length === 0) return;\n';
const parts = source.split(needle);
const onePerHandler = parts.length === 3
    && parts[0].includes('const handleMyMessage = ') && !parts[0].includes('const handleTheirMessage = ')
    && parts[1].includes('const handleTheirMessage = ');
if (!onePerHandler) throw new Error('expected the Deepgram empty-result check once in each handler, found ' + (parts.length - 1));
const check = retract => [
    '                if (!text || text.trim().length === 0) {',
    '                    // An empty final takes back the interim result shown before it.',
    '                    if (message.is_final) this.' + retract + '();',
    '                    return;',
    '                }',
    '',
].join('\n');
fs.writeFileSync(file, parts[0] + check('retractMyPartial') + parts[1] + check('retractTheirPartial') + parts[2]);
console.log('rewrote 2 empty-result checks');
EOF
```

Expected: `rewrote 2 empty-result checks`

The OpenAI branch of each handler ignores a `completed` event with no transcript. Give each an `else`:

In `src/features/listen/stt/sttService.js`, find:

```js
                        this.debounceMyCompletion(finalUtteranceText);
                    }
```

Replace with:

```js
                        this.debounceMyCompletion(finalUtteranceText);
                    } else {
                        // An empty transcript takes back the deltas shown for this item.
                        this.retractMyPartial();
                    }
```

In `src/features/listen/stt/sttService.js`, find:

```js
                        this.debounceTheirCompletion(finalUtteranceText);
                    }
```

Replace with:

```js
                        this.debounceTheirCompletion(finalUtteranceText);
                    } else {
                        // An empty transcript takes back the deltas shown for this item.
                        this.retractTheirPartial();
                    }
```

Then check:

```bash
grep -c "Partial();" src/features/listen/stt/sttService.js
```

Expected: `4` (two Deepgram, two OpenAI).

- [ ] **Step 8: Flush pending turns when the sessions close, and leave nothing for the next session**

`closeSessions()` has already cleared both debounce timers by this point, so nothing fires twice.

In `src/features/listen/stt/sttService.js`, find:

```js
        const closePromises = [];
```

Replace with:

```js
        // A turn still waiting on the debounce, or an interim result that never
        // became final, is the end of the conversation. Save it instead of
        // dropping it with the buffers below.
        this.flushMyCompletion();
        this.flushTheirCompletion();

        const closePromises = [];
```

A provider can deliver one more result while its session is closing, and the handlers still accept it. That would start a debounce that fires after the close and a turn whose start the next session inherits. Clear both once the sessions have closed:

In `src/features/listen/stt/sttService.js`, find:

```js
        // Reset state
```

Replace with:

```js
        // Reset state. A result that arrived while the sessions were closing may
        // have started a debounce and a turn. Neither belongs to the next session.
        if (this.myCompletionTimer) clearTimeout(this.myCompletionTimer);
        if (this.theirCompletionTimer) clearTimeout(this.theirCompletionTimer);
        this.myCompletionTimer = null;
        this.theirCompletionTimer = null;
        this.turnClock = new TurnClock();
```

The OpenAI handlers add every delta to the utterance in progress, including a delta that carries the provider's audio marker (`vq_lbr_audio_`). Such a delta is never shown, and until now nothing saved an utterance in progress, so it did no harm. The flush above saves it. Keep the marker out of the utterance, for both speakers:

In `src/features/listen/stt/sttService.js`, find:

```js
                    this.myCurrentUtterance += text;
```

Replace with:

```js
                    // A delta that carries this marker is not speech. It is never shown, so it must not be kept for close to save.
                    if (!text.includes('vq_lbr_audio_')) this.myCurrentUtterance += text;
```

In `src/features/listen/stt/sttService.js`, find:

```js
                    this.theirCurrentUtterance += text;
```

Replace with:

```js
                    // As for "Me": the marker is not speech.
                    if (!text.includes('vq_lbr_audio_')) this.theirCurrentUtterance += text;
```

- [ ] **Step 9: Run the test to verify it passes**

Run: `npx vitest run test/sttTurnTiming.test.mjs`
Expected: PASS, `Tests  19 passed (19)`

- [ ] **Step 10: Commit**

```bash
git add src/features/listen/stt/sttService.js test/sttTurnTiming.test.mjs
git commit -m "Listen: time each turn from its first result to its last, and save a turn still pending at close" -m "Closing the STT sessions cleared the debounce timers and buffers, so the last thing said before Stop was never saved." -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 3: Schema and repositories

**Files:**
- Modify: `src/features/common/config/schema.js`
- Modify: `src/features/listen/stt/repositories/sqlite.repository.js` (whole file)
- Modify: `src/features/listen/stt/repositories/index.js`
- Modify: `src/features/common/repositories/session/sqlite.repository.js`
- Modify: `src/features/common/repositories/session/index.js`
- Modify: `src/features/ask/repositories/sqlite.repository.js`
- Test: `test/exportRepositories.test.mjs`

There is no migration to write. At startup `sqliteClient.synchronizeSchema()` compares each table with `schema.js` and adds any missing column, so the three new columns appear on the next launch and old rows hold `NULL` in them. The unit test puts a recording fake behind `sqliteClient`; Step 9 then runs the same SQL against a real SQLite.

- [ ] **Step 1: Write the failing test**

```js
// test/exportRepositories.test.mjs
// better-sqlite3 in node_modules is built for Electron, so it cannot load
// under vitest. These tests put a recording fake behind sqliteClient and
// check what the repositories send to it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const calls = [];
// What the fake answers a `get` with. A test that needs a row, or none, sets it.
const found = { row: { changes: 1 } };
const record = (sql, method) => (...params) => {
    calls.push({ sql, method, params });
    if (method === 'all') return [];
    return method === 'get' ? found.row : { changes: 1 };
};
const db = { prepare: sql => ({ run: record(sql, 'run'), all: record(sql, 'all'), get: record(sql, 'get') }) };

stub('../src/features/common/services/sqliteClient', { getDb: () => db });
stub('../src/features/common/services/authService', { getCurrentUserId: () => 'u1' });

const sttRepository = require('../src/features/listen/stt/repositories');
const sessionRepository = require('../src/features/common/repositories/session');
const askRepository = require('../src/features/ask/repositories');
const LATEST_SCHEMA = require('../src/features/common/config/schema');

/** Column name -> bound value for the last INSERT. */
function insertedRow() {
    const { sql, params } = calls.at(-1);
    const columns = /\(([^)]+)\)\s+VALUES/.exec(sql)[1].split(',').map(c => c.trim());
    return Object.fromEntries(columns.map((column, i) => [column, params[i]]));
}

beforeEach(() => { calls.length = 0; found.row = { changes: 1 }; });
afterEach(() => { vi.useRealTimers(); });

describe('transcripts schema', () => {
    it('has the two millisecond columns', () => {
        const columns = LATEST_SCHEMA.transcripts.columns.map(c => c.name);
        expect(columns).toContain('started_at_ms');
        expect(columns).toContain('ended_at_ms');
    });
});

describe('sttRepository.addTranscript', () => {
    it('stores the turn start and end in milliseconds and in whole seconds', () => {
        sttRepository.addTranscript({ sessionId: 's1', speaker: 'Me', text: 'hi', startedAtMs: 1_797_793_343_250, endedAtMs: 1_797_793_345_900 });
        expect(insertedRow()).toMatchObject({
            session_id: 's1', speaker: 'Me', text: 'hi',
            started_at_ms: 1_797_793_343_250, ended_at_ms: 1_797_793_345_900,
            start_at: 1_797_793_343, end_at: 1_797_793_345,
        });
    });

    it('uses the insert time when the caller has no timing', () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_797_793_400_500);
        sttRepository.addTranscript({ sessionId: 's1', speaker: 'Them', text: 'hello' });
        expect(insertedRow()).toMatchObject({
            started_at_ms: 1_797_793_400_500, ended_at_ms: 1_797_793_400_500,
            start_at: 1_797_793_400, end_at: 1_797_793_400, created_at: 1_797_793_400,
        });
    });

    it('never stores an end before the start', () => {
        sttRepository.addTranscript({ sessionId: 's1', speaker: 'Me', text: 'x', startedAtMs: 5000, endedAtMs: 4000 });
        expect(insertedRow()).toMatchObject({ started_at_ms: 5000, ended_at_ms: 5000 });
    });
});

describe('sttRepository.getAllTranscriptsBySessionId', () => {
    it('reads turns back by turn start, oldest rows falling back to start_at', () => {
        sttRepository.getAllTranscriptsBySessionId('s1');
        expect(calls.at(-1).params).toEqual(['s1']);
        expect(calls.at(-1).sql).toMatch(/ORDER BY COALESCE\(started_at_ms, start_at \* 1000\) ASC, rowid ASC/);
    });
});

describe('sessionRepository.getLatestListen', () => {
    it('asks for the newest listen session of the current user', () => {
        sessionRepository.getLatestListen();
        const { sql, method, params } = calls.at(-1);
        expect(method).toBe('get');
        expect(params).toEqual(['default_user']);
        expect(sql).toMatch(/session_type = 'listen'/);
        expect(sql).toMatch(/ORDER BY started_at DESC, rowid DESC\s+LIMIT 1/);
    });
});

describe('sessions schema', () => {
    it('has a column for when listening began', () => {
        expect(LATEST_SCHEMA.sessions.columns).toContainEqual({ name: 'listen_started_at_ms', type: 'INTEGER' });
    });
});

describe('sessionRepository.getOrCreateActive', () => {
    const listenStarts = () => calls.filter(call => /SET listen_started_at_ms = \?/.test(call.sql));

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(1_797_793_400_500);
        vi.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('records when listening began in a new listen session', () => {
        found.row = undefined;
        const id = sessionRepository.getOrCreateActive('listen');
        expect(listenStarts().map(call => call.params)).toEqual([[1_797_793_400_500, id]]);
    });

    it('records it when an Ask session becomes a listen session, hours after the Ask opened it', () => {
        found.row = { id: 'a1', session_type: 'ask' };
        expect(sessionRepository.getOrCreateActive('listen')).toBe('a1');
        expect(listenStarts().map(call => call.params)).toEqual([[1_797_793_400_500, 'a1']]);
    });

    it('writes it only where none is recorded, so a session keeps its first', () => {
        found.row = { id: 'l1', session_type: 'listen' };
        sessionRepository.getOrCreateActive('listen');
        expect(listenStarts()).toHaveLength(1);
        expect(listenStarts()[0].sql).toMatch(/WHERE id = \? AND listen_started_at_ms IS NULL/);
    });

    it('leaves it alone when an Ask opens or joins a session', () => {
        found.row = undefined;
        sessionRepository.getOrCreateActive('ask');
        found.row = { id: 'l1', session_type: 'listen' };
        sessionRepository.getOrCreateActive('ask');
        expect(listenStarts()).toEqual([]);
    });
});

describe('askRepository.getAllAiMessagesBySessionId', () => {
    it('reads messages back in the order they were saved when two share a second', () => {
        askRepository.getAllAiMessagesBySessionId('s1');
        expect(calls.at(-1).params).toEqual(['s1']);
        expect(calls.at(-1).sql).toMatch(/ORDER BY sent_at ASC, rowid ASC/);
    });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/exportRepositories.test.mjs`
Expected: FAIL, `Tests  11 failed | 1 passed (12)`. The errors include `expected [ Array(9) ] to include 'started_at_ms'` and `sessionRepository.getLatestListen is not a function`. `leaves it alone when an Ask opens or joins a session` passes already: nothing records a listen start yet. It is there to fail if an Ask ever does.

- [ ] **Step 3: Add the three columns to the schema**

Two on `transcripts`:

In `src/features/common/config/schema.js`, find:

```js
            { name: 'end_at', type: 'INTEGER' },
            { name: 'speaker', type: 'TEXT' },
```

Replace with:

```js
            { name: 'end_at', type: 'INTEGER' },
            { name: 'started_at_ms', type: 'INTEGER' },
            { name: 'ended_at_ms', type: 'INTEGER' },
            { name: 'speaker', type: 'TEXT' },
```

One on `sessions`. `started_at` there is when the session was opened, and an Ask opens one: `getOrCreateActive('listen')` then reuses that session and only changes its type. A meeting that starts five hours after a question would be dated, named and timed from the question. The new column holds when listening began, in milliseconds like the turn times:

In `src/features/common/config/schema.js`, find:

```js
            { name: 'started_at', type: 'INTEGER' },
            { name: 'ended_at', type: 'INTEGER' },
```

Replace with:

```js
            { name: 'started_at', type: 'INTEGER' },
            { name: 'listen_started_at_ms', type: 'INTEGER' },
            { name: 'ended_at', type: 'INTEGER' },
```

- [ ] **Step 4: Store and read the turn times**

Replace the whole of `src/features/listen/stt/repositories/sqlite.repository.js` with:

```js
const sqliteClient = require('../../../common/services/sqliteClient');

function addTranscript({ uid, sessionId, speaker, text, startedAtMs, endedAtMs }) {
    // uid is ignored in the SQLite implementation
    const db = sqliteClient.getDb();
    const transcriptId = require('crypto').randomUUID();
    const nowMs = Date.now();
    // Turn times come from the STT turn clock. A caller without them gets the
    // insert time for both, which is what start_at used to hold.
    const startMs = Number.isFinite(startedAtMs) ? startedAtMs : nowMs;
    const endMs = Number.isFinite(endedAtMs) ? Math.max(endedAtMs, startMs) : startMs;
    const query = `INSERT INTO transcripts (id, session_id, start_at, end_at, started_at_ms, ended_at_ms, speaker, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    try {
        db.prepare(query).run(
            transcriptId, sessionId,
            Math.floor(startMs / 1000), Math.floor(endMs / 1000),
            startMs, endMs,
            speaker, text,
            Math.floor(nowMs / 1000),
        );
        return { id: transcriptId };
    } catch (err) {
        console.error('Error adding transcript:', err);
        throw err;
    }
}

function getAllTranscriptsBySessionId(sessionId) {
    const db = sqliteClient.getDb();
    // By turn start, not by insert: a long turn is saved after a short reply
    // that began later. Rows from before the ms columns fall back to start_at.
    const query = "SELECT * FROM transcripts WHERE session_id = ? ORDER BY COALESCE(started_at_ms, start_at * 1000) ASC, rowid ASC";
    return db.prepare(query).all(sessionId);
}

module.exports = {
    addTranscript,
    getAllTranscriptsBySessionId,
};
```

- [ ] **Step 5: Pass the turn times through the adapter**

In `src/features/listen/stt/repositories/index.js`, find:

```js
    addTranscript: ({ sessionId, speaker, text }) =>
        sqliteRepository.addTranscript({ uid: uid(), sessionId, speaker, text }),
```

Replace with:

```js
    addTranscript: ({ sessionId, speaker, text, startedAtMs, endedAtMs }) =>
        sqliteRepository.addTranscript({ uid: uid(), sessionId, speaker, text, startedAtMs, endedAtMs }),
```

- [ ] **Step 6: Add `getLatestListen` to the session repository**

In `src/features/common/repositories/session/sqlite.repository.js`, find:

```js
function create(uid, type = 'ask') {
```

Replace with:

```js
/** The most recently started listen session for a user, or undefined. */
function getLatestListen(uid) {
    const db = sqliteClient.getDb();
    const query = "SELECT * FROM sessions WHERE uid = ? AND session_type = 'listen' ORDER BY started_at DESC, rowid DESC LIMIT 1";
    return db.prepare(query).get(uid);
}

function create(uid, type = 'ask') {
```

In `src/features/common/repositories/session/sqlite.repository.js`, find:

```js
module.exports = {
    getById,
```

Replace with:

```js
module.exports = {
    getById,
    getLatestListen,
```

In `src/features/common/repositories/session/index.js`, find:

```js
    getById: (id) => sqliteRepository.getById(id),
```

Replace with:

```js
    getById: (id) => sqliteRepository.getById(id),
    getLatestListen: () => sqliteRepository.getLatestListen(uid()),
```

Then record when listening begins. `getOrCreateActive` is the one place a listen session comes from (`listenService.initializeNewSession` calls it), whether it creates the session or promotes an Ask session. The `IS NULL` in the query keeps the first value, so a session that is listened to twice keeps its first start:

In `src/features/common/repositories/session/sqlite.repository.js`, find:

```js
function getOrCreateActive(uid, requestedType = 'ask') {
```

Replace with:

```js
/**
 * Records when listening began in a session, in milliseconds, where none is
 * recorded yet. An Ask can open a session hours before the meeting starts, so
 * `started_at` cannot stand in for it.
 */
function markListenStart(id) {
    const db = sqliteClient.getDb();
    const query = 'UPDATE sessions SET listen_started_at_ms = ? WHERE id = ? AND listen_started_at_ms IS NULL';
    const result = db.prepare(query).run(Date.now(), id);
    return { changes: result.changes };
}

function getOrCreateActive(uid, requestedType = 'ask') {
```

In `src/features/common/repositories/session/sqlite.repository.js`, find:

```js
        // 3. Touch the session and return its ID.
        touch(activeSession.id);
        return activeSession.id;
    } else {
        // 4. No active session found, create a new one.
        console.log(`[Repo] No active session for user ${uid}. Creating new '${requestedType}' session.`);
        return create(uid, requestedType);
    }
}
```

Replace with:

```js
        // 3. Touch the session and return its ID.
        touch(activeSession.id);
        if (requestedType === 'listen') markListenStart(activeSession.id);
        return activeSession.id;
    } else {
        // 4. No active session found, create a new one.
        console.log(`[Repo] No active session for user ${uid}. Creating new '${requestedType}' session.`);
        const sessionId = create(uid, requestedType);
        if (requestedType === 'listen') markListenStart(sessionId);
        return sessionId;
    }
}
```

- [ ] **Step 7: Read Ask messages back in the order they were saved**

`ai_messages.sent_at` is in whole seconds, and the query orders by it alone. A question and a quick answer can share a second, and the export pairs each question with the answer that follows it, so their order must not be left to chance.

In `src/features/ask/repositories/sqlite.repository.js`, find:

```js
    const query = "SELECT * FROM ai_messages WHERE session_id = ? ORDER BY sent_at ASC";
```

Replace with:

```js
    // sent_at is in whole seconds. rowid keeps a question ahead of an answer saved in the same second.
    const query = "SELECT * FROM ai_messages WHERE session_id = ? ORDER BY sent_at ASC, rowid ASC";
```

- [ ] **Step 8: Run the test to verify it passes**

Run: `npx vitest run test/exportRepositories.test.mjs`
Expected: PASS, `Tests  12 passed (12)`

- [ ] **Step 9: Check the SQL against a real SQLite**

This uses Electron as a plain Node runtime, because `better-sqlite3` in this repository is built for Electron. It creates an in-memory database, so it reads and writes nothing of the user's. Run from the repository root:

```bash
cat > "${TMPDIR:-/tmp}/check-transcript-sql.js" <<'EOF'
// One-off check of the repository SQL against a real in-memory SQLite.
// Run from the repository root with Electron as Node (better-sqlite3 here is
// built for Electron, not for the system Node).
const path = require('path');
const root = process.cwd();
const Database = require(path.join(root, 'node_modules/better-sqlite3'));
const db = new Database(':memory:');

db.exec(`CREATE TABLE transcripts (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, start_at INTEGER, end_at INTEGER, speaker TEXT, text TEXT, lang TEXT, created_at INTEGER, sync_state TEXT DEFAULT 'clean')`);
db.prepare(`INSERT INTO transcripts (id, session_id, start_at, speaker, text, created_at) VALUES ('old', 's1', 100, 'Me', 'row from before the ms columns', 100)`).run();
db.exec('ALTER TABLE transcripts ADD COLUMN started_at_ms INTEGER');
db.exec('ALTER TABLE transcripts ADD COLUMN ended_at_ms INTEGER');
db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, uid TEXT NOT NULL, title TEXT, session_type TEXT DEFAULT 'ask', started_at INTEGER, ended_at INTEGER, sync_state TEXT DEFAULT 'clean', updated_at INTEGER)`);
db.exec('ALTER TABLE sessions ADD COLUMN listen_started_at_ms INTEGER');
db.prepare(`INSERT INTO sessions (id, uid, title, session_type, started_at) VALUES ('a', 'u1', 'ask one', 'ask', 300), ('l1', 'u1', 'older listen', 'listen', 100), ('l2', 'u1', 'newer listen', 'listen', 200), ('x', 'u2', 'someone else', 'listen', 900)`).run();

const clientId = require.resolve(path.join(root, 'src/features/common/services/sqliteClient'));
require.cache[clientId] = { id: clientId, filename: clientId, loaded: true, exports: { getDb: () => db } };
const stt = require(path.join(root, 'src/features/listen/stt/repositories/sqlite.repository'));
const sessions = require(path.join(root, 'src/features/common/repositories/session/sqlite.repository'));

stt.addTranscript({ sessionId: 's1', speaker: 'Them', text: 'short reply, began later, saved first', startedAtMs: 105500, endedAtMs: 106000 });
stt.addTranscript({ sessionId: 's1', speaker: 'Me', text: 'long turn, began earlier, saved second', startedAtMs: 101200, endedAtMs: 108000 });
stt.addTranscript({ sessionId: 's1', speaker: 'Me', text: 'epoch-sized times', startedAtMs: 1797793343250, endedAtMs: 1797793345900 });

for (const row of stt.getAllTranscriptsBySessionId('s1')) {
    console.log(JSON.stringify([row.text, row.start_at, row.end_at, row.started_at_ms, row.ended_at_ms]));
}
console.log('storage class:', db.prepare(`SELECT typeof(started_at_ms) AS t FROM transcripts WHERE text = 'epoch-sized times'`).get().t);
console.log('latest listen for u1:', sessions.getLatestListen('u1').id);
console.log('latest listen for nobody:', sessions.getLatestListen('nobody'));

// An Ask opened session p for u3. Listening promotes it and records when listening began, once.
db.prepare(`INSERT INTO sessions (id, uid, title, session_type, started_at) VALUES ('p', 'u3', 'opened by an Ask', 'ask', 400)`).run();
const listenRow = id => db.prepare('SELECT session_type, started_at, listen_started_at_ms FROM sessions WHERE id = ?').get(id);
const say = console.log;
console.log = () => {};   // the repository logs each step
const promoted = sessions.getOrCreateActive('u3', 'listen');
const first = listenRow('p');
db.prepare(`UPDATE sessions SET listen_started_at_ms = 5 WHERE id = 'p'`).run();
sessions.getOrCreateActive('u3', 'listen');
const created = sessions.getOrCreateActive('u4', 'listen');
console.log = say;
console.log(`promoted ${promoted} to ${first.session_type}, opened at ${first.started_at}, listen start recorded:`, first.listen_started_at_ms > 1e12);
console.log('a second listen keeps the first start:', listenRow('p').listen_started_at_ms === 5);
console.log('a new listen session has a listen start:', listenRow(created).listen_started_at_ms > 1e12);
EOF
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron "${TMPDIR:-/tmp}/check-transcript-sql.js"
```

Expected, exactly:

```
["row from before the ms columns",100,null,null,null]
["long turn, began earlier, saved second",101,108,101200,108000]
["short reply, began later, saved first",105,106,105500,106000]
["epoch-sized times",1797793343,1797793345,1797793343250,1797793345900]
storage class: integer
latest listen for u1: l2
latest listen for nobody: undefined
promoted p to listen, opened at 400, listen start recorded: true
a second listen keeps the first start: true
a new listen session has a listen start: true
```

Line 1 is a row from before the change: it sorts by its `start_at`. Lines 2 and 3 come back in spoken order although they were saved in the other order. Line 4 shows an epoch time in milliseconds stored and read back whole. The last three lines are the listen start: set when an Ask session is promoted (its `started_at` stays 400), kept on a second call, and set for a session created as a listen session.

- [ ] **Step 10: Commit**

```bash
git add src/features/common/config/schema.js src/features/listen/stt/repositories/sqlite.repository.js src/features/listen/stt/repositories/index.js src/features/common/repositories/session/sqlite.repository.js src/features/common/repositories/session/index.js src/features/ask/repositories/sqlite.repository.js test/exportRepositories.test.mjs
git commit -m "Transcripts: store each turn's start and end in milliseconds and read turns in spoken order" -m "Also adds sessionRepository.getLatestListen, which the export commands use when no session is live, and records when listening began in a session: an Ask can open one long before the meeting." -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 4: The Markdown renderer (`sessionMarkdown.js`)

**Files:**
- Create: `src/features/export/sessionMarkdown.js`
- Test: `test/sessionMarkdown.test.mjs`

The stored summary is a rolling analysis of the last 30 turns, not meeting notes, and `action_json` holds suggested follow-up questions, not action items. The document says so: the section is called "Live summary" and there is no action-items section. The spec's "Document" and "Rules" sections define the output; the first test pins it character for character.

- [ ] **Step 1: Write the failing test**

```js
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
    renderSessionMarkdown, displayTitle, exportFileName, sanitizeFileName,
    topicFromSummaryText, isPlaceholderTitle, readExportHeader, formatOffset, hasExportContent,
} = require('../src/features/export/sessionMarkdown');

// 2026-12-20 14:02:11 at UTC-5.
const START = Date.UTC(2026, 11, 20, 19, 2, 11) / 1000;
const START_MS = START * 1000;
const OPTIONS = { now: new Date(Date.UTC(2026, 11, 20, 19, 50, 3)), utcOffsetMinutes: -300 };

const session = (over = {}) => ({ id: '3f6c1e0a-0000-4000-8000-000000000001', title: 'Session @ 2:02:11 PM', started_at: START, ...over });
const turn = (speaker, text, startSec, endSec = startSec) => ({
    speaker, text, start_at: START + startSec, started_at_ms: START_MS + startSec * 1000, ended_at_ms: START_MS + endSec * 1000,
});
const summary = (over = {}) => ({
    text: '**Summary Overview**\n- New tiers launch in March\n\n**Key Topic: Pricing changes**\n- Three tiers replace two.',
    tldr: 'New tiers launch in March\nEnterprise keeps its current price',
    bullet_json: JSON.stringify(['Three tiers replace two.']),
    action_json: JSON.stringify(['❓ What is the rollout date for the new tiers?', '✨ What should I say next?', '💬 Suggest follow-up questions']),
    ...over,
});
const fullParts = () => ({
    session: session(),
    transcripts: [
        turn('Me', 'Thanks for joining.', 12, 14),
        turn('Them', 'Happy to be here.', 15, 17),
        turn('Them', 'Let us wrap up.', 46 * 60 + 30, 47 * 60),
    ],
    aiMessages: [
        { role: 'user', content: 'What did they say about pricing?', sent_at: START + 723 },
        { role: 'assistant', content: 'Three tiers.\n\n- Starter\n- Team', sent_at: START + 725 },
    ],
    summary: summary(),
});

const EXPECTED = `---
epsilon_session: "3f6c1e0a-0000-4000-8000-000000000001"
title: "Pricing changes"
date: "2026-12-20T14:02:11-05:00"
duration_minutes: 47
exported_at: "2026-12-20T14:50:03-05:00"
---

# Pricing changes

## Live summary

_Rolling summary, weighted to the end of the call._

- New tiers launch in March
- Enterprise keeps its current price

### Pricing changes

- Three tiers replace two.

## Suggested follow-ups

- What is the rollout date for the new tiers?

## Ask

**[12:03] What did they say about pricing?**

> Three tiers.
>
> - Starter
> - Team

## Transcript

- **Me** [00:12]: Thanks for joining.
- **Them** [00:15]: Happy to be here.
- **Them** [46:30]: Let us wrap up.
`;

describe('renderSessionMarkdown', () => {
    it('renders a full session exactly', () => {
        expect(renderSessionMarkdown(fullParts(), OPTIONS)).toBe(EXPECTED);
    });

    it('leaves out each empty section together with its heading', () => {
        const bare = renderSessionMarkdown({ session: session(), transcripts: [turn('Me', 'Hello there.', 5)], aiMessages: [], summary: null }, OPTIONS);
        expect(bare).not.toContain('## Live summary');
        expect(bare).not.toContain('## Suggested follow-ups');
        expect(bare).not.toContain('## Ask');
        expect(bare).toContain('## Transcript');

        const askOnly = renderSessionMarkdown({ ...fullParts(), transcripts: [], summary: null }, OPTIONS);
        expect(askOnly).toContain('## Ask');
        expect(askOnly).not.toContain('## Transcript');
    });

    it('ends with exactly one newline and has no blank runs', () => {
        const out = renderSessionMarkdown(fullParts(), OPTIONS);
        expect(out.endsWith('\n')).toBe(true);
        expect(out.endsWith('\n\n')).toBe(false);
        expect(out).not.toMatch(/\n{3,}/);
    });

    it('drops the transcript when includeTranscript is false', () => {
        const out = renderSessionMarkdown(fullParts(), { ...OPTIONS, includeTranscript: false });
        expect(out).not.toContain('## Transcript');
        expect(out).toContain('## Ask');
    });

    it('orders turns by when they started, not by the order they were saved', () => {
        const parts = { session: session(), transcripts: [turn('Them', 'Second.', 20), turn('Me', 'First.', 10)] };
        const out = renderSessionMarkdown(parts, OPTIONS);
        expect(out.indexOf('First.')).toBeLessThan(out.indexOf('Second.'));
    });

    it('falls back to start_at in seconds for rows saved before the ms columns, keeping ties in input order', () => {
        const old = (speaker, text, sec) => ({ speaker, text, start_at: START + sec });
        const out = renderSessionMarkdown({ session: session(), transcripts: [old('Me', 'One.', 30), old('Them', 'Two.', 30)] }, OPTIONS);
        expect(out).toContain('- **Me** [00:30]: One.\n- **Them** [00:30]: Two.');
    });

    it('puts a turn on one line whatever whitespace it holds', () => {
        const out = renderSessionMarkdown({ session: session(), transcripts: [turn('Me', 'line one\nline  two', 1)] }, OPTIONS);
        expect(out).toContain('- **Me** [00:01]: line one line two\n');
    });

    it('never lists the two fixed prompts as follow-ups', () => {
        const out = renderSessionMarkdown(fullParts(), OPTIONS);
        expect(out).not.toContain('What should I say next?');
        expect(out).not.toContain('Suggest follow-up questions');
        const none = renderSessionMarkdown({ ...fullParts(), summary: summary({ action_json: JSON.stringify(['✨ What should I say next?']) }) }, OPTIONS);
        expect(none).not.toContain('## Suggested follow-ups');
    });

    it('names the topic section "Current topic" when the analysis text has no topic line', () => {
        const out = renderSessionMarkdown({ ...fullParts(), session: session({ title: 'Weekly sync' }), summary: summary({ text: '' }) }, OPTIONS);
        expect(out).toContain('### Current topic\n\n- Three tiers replace two.');
    });

    it('survives summary columns that are not valid JSON', () => {
        const out = renderSessionMarkdown({ ...fullParts(), summary: summary({ bullet_json: 'oops', action_json: null }) }, OPTIONS);
        expect(out).toContain('## Live summary');
        expect(out).not.toContain('## Suggested follow-ups');
    });

    it('marks a question that never got an answer', () => {
        const parts = { session: session(), aiMessages: [{ role: 'user', content: 'Still there?', sent_at: START + 5 }] };
        expect(renderSessionMarkdown(parts, OPTIONS)).toContain('**[00:05] Still there?**\n\n> (no answer recorded)');
    });

    it('keeps a heading inside an answer inside the quote', () => {
        const parts = {
            session: session(),
            aiMessages: [
                { role: 'user', content: 'Outline it', sent_at: START + 1 },
                { role: 'assistant', content: '## Plan\nStep one', sent_at: START + 2 },
            ],
        };
        const out = renderSessionMarkdown(parts, OPTIONS);
        expect(out).toContain('> ## Plan\n> Step one');
        expect(out).not.toMatch(/^## Plan/m);
    });

    it('measures duration to the last activity, with a floor of one minute', () => {
        const short = renderSessionMarkdown({ session: session(), transcripts: [turn('Me', 'Hi.', 3, 4)] }, OPTIONS);
        expect(short).toContain('duration_minutes: 1\n');
        const askLate = renderSessionMarkdown({ session: session(), aiMessages: [{ role: 'user', content: 'q', sent_at: START + 600 }] }, OPTIONS);
        expect(askLate).toContain('duration_minutes: 10\n');
    });

    it('keeps the front matter readable when the title holds a colon and quotes', () => {
        const out = renderSessionMarkdown({ session: session({ title: 'He said: "go"' }), transcripts: [turn('Me', 'Hi.', 1)] }, OPTIONS);
        expect(out).toContain('title: "He said: \\"go\\""');
        expect(readExportHeader(out)).toEqual({
            sessionId: '3f6c1e0a-0000-4000-8000-000000000001',
            exportedAtMs: Date.UTC(2026, 11, 20, 19, 50, 3),
        });
    });
});

describe('formatOffset', () => {
    it('prints mm:ss, switches to h:mm:ss at one hour, and clamps below zero', () => {
        expect(formatOffset(0)).toBe('00:00');
        expect(formatOffset(59_999)).toBe('00:59');
        expect(formatOffset(3_599_000)).toBe('59:59');
        expect(formatOffset(3_600_000)).toBe('1:00:00');
        expect(formatOffset(3_723_000)).toBe('1:02:03');
        expect(formatOffset(-5000)).toBe('00:00');
    });
});

describe('titles', () => {
    it('recognises the placeholder a new session is created with', () => {
        expect(isPlaceholderTitle('Session @ 2:02:11 PM')).toBe(true);
        expect(isPlaceholderTitle('')).toBe(true);
        expect(isPlaceholderTitle(null)).toBe(true);
        expect(isPlaceholderTitle('Pricing changes')).toBe(false);
    });

    it('reads the topic out of the analysis text', () => {
        expect(topicFromSummaryText('**Key Topic: Pricing changes**\n- a')).toBe('Pricing changes');
        expect(topicFromSummaryText('**Key Topic:   Hiring plan:**')).toBe('Hiring plan');
        expect(topicFromSummaryText('no topic here')).toBe('');
        expect(topicFromSummaryText(null)).toBe('');
    });

    it('uses the stored title, then the topic, then the local start time', () => {
        expect(displayTitle(session({ title: 'Weekly sync' }), summary(), OPTIONS)).toBe('Weekly sync');
        expect(displayTitle(session(), summary(), OPTIONS)).toBe('Pricing changes');
        expect(displayTitle(session(), null, OPTIONS)).toBe('Meeting 14.02');
        expect(displayTitle(session({ title: '' }), summary({ text: '' }), OPTIONS)).toBe('Meeting 14.02');
    });

    it('does not take the example in the prompt for a topic, and cuts a very long one', () => {
        expect(topicFromSummaryText('**Key Topic: [Topic Name]**')).toBe('');
        expect(topicFromSummaryText('**Key Topic: [WIP] Pricing**')).toBe('[WIP] Pricing');
        expect(topicFromSummaryText('**Key Topic: [Q3] Planning [draft]**')).toBe('[Q3] Planning [draft]');
        expect(displayTitle(session(), { text: '**Key Topic: [Topic Name]**' }, OPTIONS)).toBe('Meeting 14.02');
        const long = topicFromSummaryText(`**Key Topic: ${'word '.repeat(60).trim()}**`);
        expect(long).toHaveLength(79);
        expect(long.endsWith(' word')).toBe(true);
    });
});

describe('file names', () => {
    it('dates the file by the local start and uses the display title', () => {
        expect(exportFileName(session(), summary(), OPTIONS)).toBe('2026-12-20 Pricing changes.md');
        expect(exportFileName(session(), null, OPTIONS)).toBe('2026-12-20 Meeting 14.02.md');
        // 02:30 UTC on the 21st is still the 20th at UTC-5.
        const late = session({ started_at: Date.UTC(2026, 11, 21, 2, 30, 0) / 1000 });
        expect(exportFileName(late, summary(), OPTIONS)).toBe('2026-12-20 Pricing changes.md');
    });

    it('turns every forbidden character into a space', () => {
        expect(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j#k^l[m]n')).toBe('a b c d e f g h i j k l m n');
        expect(sanitizeFileName('tab\tand\nnewline')).toBe('tab and newline');
    });

    it('strips leading dots and trailing dots or spaces', () => {
        expect(sanitizeFileName('..hidden')).toBe('hidden');
        expect(sanitizeFileName('  Q4 plan. ')).toBe('Q4 plan');
    });

    it('cuts a long title at a word boundary within 80 characters', () => {
        const long = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau';
        const out = sanitizeFileName(long);
        expect(out.length).toBeLessThanOrEqual(80);
        expect(long.startsWith(out)).toBe(true);
        expect(long[out.length]).toBe(' ');
        expect(sanitizeFileName('x'.repeat(200))).toBe('x'.repeat(80));
    });

    it('never returns an empty name', () => {
        expect(sanitizeFileName('')).toBe('Meeting');
        expect(sanitizeFileName('///')).toBe('Meeting');
        expect(sanitizeFileName(null)).toBe('Meeting');
    });
});

describe('readExportHeader', () => {
    it('returns null for text that is not an Epsilon export', () => {
        expect(readExportHeader('# Just a note')).toBeNull();
        expect(readExportHeader('---\ntitle: "x"\n---\n')).toBeNull();
        expect(readExportHeader('')).toBeNull();
    });

    it('still recognises a header whose quotes a notes app removed', () => {
        const text = '---\nepsilon_session: abc-123\nexported_at: 2026-12-20T14:50:03-05:00\ntags: [a, b]\n---\n\n# x\n';
        expect(readExportHeader(text)).toEqual({ sessionId: 'abc-123', exportedAtMs: Date.UTC(2026, 11, 20, 19, 50, 3) });
    });

    it('reports a missing export time as null', () => {
        expect(readExportHeader('---\nepsilon_session: "abc"\n---\n')).toEqual({ sessionId: 'abc', exportedAtMs: null });
    });
});

describe('text that could break the document', () => {
    const render = parts => renderSessionMarkdown({ session: session(), ...parts }, OPTIONS);

    it('keeps a summary line that starts like a heading, quote, list or rule inside its bullet', () => {
        const markdown = render({ summary: summary({ tldr: '# head\n- item\n> quote\n1. first\n---\n**Bold** stays', bullet_json: '[]', action_json: '[]' }) });
        expect(markdown).toContain('- \\# head\n- \\- item\n- \\> quote\n- 1\\. first\n- \\---\n- **Bold** stays\n');
    });

    it('keeps a follow-up that starts with a list marker inside its bullet', () => {
        const markdown = render({ summary: summary({ action_json: JSON.stringify(['❓ - is this a list?']) }) });
        expect(markdown).toContain('## Suggested follow-ups\n\n- \\- is this a list?\n');
    });

    it('keeps a question bold when it holds stars or ends in a backslash', () => {
        const markdown = render({ aiMessages: [{ role: 'user', content: 'what does **kwargs do in C:\\', sent_at: START + 5 }] });
        expect(markdown).toContain('**[00:05] what does \\*\\*kwargs do in C:\\\\**\n');
    });

    it('leaves a code span in a question as it was typed', () => {
        const ask = content => render({ aiMessages: [{ role: 'user', content, sent_at: START + 5 }] });
        expect(ask('what do `a*b` and `C:\\` mean in **kwargs')).toContain('**[00:05] what do `a*b` and `C:\\` mean in \\*\\*kwargs**\n');
        expect(ask('is ``a`*`b`` the same as a * b')).toContain('**[00:05] is ``a`*`b`` the same as a \\* b**\n');
        // A backtick with no partner is not a code span.
        expect(ask('5 ` 3 * 2')).toContain('**[00:05] 5 ` 3 \\* 2**\n');
    });

    it('keeps the underscores of a name like __init__ in a question, and leaves snake_case alone', () => {
        const markdown = render({ aiMessages: [{ role: 'user', content: 'is __init__ like snake_case or _x', sent_at: START + 5 }] });
        expect(markdown).toContain('**[00:05] is \\_\\_init\\_\\_ like snake_case or \\_x**\n');
    });

    it('prints time zones that are not whole hours', () => {
        expect(renderSessionMarkdown({ session: session() }, { ...OPTIONS, utcOffsetMinutes: 330 })).toContain('date: "2026-12-21T00:32:11+05:30"');
        expect(renderSessionMarkdown({ session: session() }, { ...OPTIONS, utcOffsetMinutes: -570 })).toContain('date: "2026-12-20T09:32:11-09:30"');
    });

    it('measures a very long session without running out of stack', () => {
        const transcripts = Array.from({ length: 200_000 }, (_, i) => turn('Me', 'x', i));
        expect(() => renderSessionMarkdown({ session: session(), transcripts }, { ...OPTIONS, includeTranscript: false })).not.toThrow();
    });
});

describe('a meeting that began after its session was opened', () => {
    it('dates, names and times a meeting from when listening began, not from an Ask that opened the session', () => {
        // The Ask opened the session at 14:02:11. Listening began five hours later.
        const listenStartMs = START_MS + 5 * 3600 * 1000 + 250;
        const parts = {
            session: session({ listen_started_at_ms: listenStartMs }),
            transcripts: [{ speaker: 'Me', text: 'hello', start_at: START + 5 * 3600 + 12, started_at_ms: listenStartMs + 12_000, ended_at_ms: listenStartMs + 14_000 }],
        };
        const markdown = renderSessionMarkdown(parts, OPTIONS);
        expect(markdown).toContain('date: "2026-12-20T19:02:11-05:00"\n');
        expect(markdown).toContain('duration_minutes: 1\n');
        expect(markdown).toContain('# Meeting 19.02\n');
        expect(markdown).toContain('- **Me** [00:12]: hello\n');
        expect(exportFileName(parts.session, null, OPTIONS)).toBe('2026-12-20 Meeting 19.02.md');
    });

    it('leaves out a question asked before listening began, with its answer', () => {
        const listenSecond = START + 5 * 3600;
        const parts = {
            session: session({ listen_started_at_ms: listenSecond * 1000 + 250 }),
            aiMessages: [
                { role: 'user', content: 'an earlier chat', sent_at: START + 5 },
                { role: 'assistant', content: 'its answer', sent_at: START + 9 },
                { role: 'user', content: 'asked just before', sent_at: listenSecond - 1 },
                { role: 'assistant', content: 'answered as listening began', sent_at: listenSecond },
                { role: 'user', content: 'asked in the first second', sent_at: listenSecond + 1 },
                { role: 'assistant', content: 'kept', sent_at: listenSecond + 4 },
            ],
        };
        const markdown = renderSessionMarkdown(parts, OPTIONS);
        for (const gone of ['an earlier chat', 'its answer', 'asked just before', 'answered as listening began']) {
            expect(markdown).not.toContain(gone);
        }
        expect(markdown).toContain('## Ask\n\n**[00:00] asked in the first second**\n\n> kept\n');
        // The second in which listening began counts as the meeting.
        const sameSecond = { ...parts, aiMessages: [{ role: 'user', content: 'same second', sent_at: listenSecond }] };
        expect(renderSessionMarkdown(sameSecond, OPTIONS)).toContain('**[00:00] same second**');
        // An answer that came long after a question from before the meeting does not lengthen the meeting.
        const lateAnswer = {
            session: parts.session,
            transcripts: [{ speaker: 'Me', text: 'hello', started_at_ms: listenSecond * 1000 + 12_000, ended_at_ms: listenSecond * 1000 + 14_000 }],
            aiMessages: [
                { role: 'user', content: 'asked just before', sent_at: listenSecond - 1 },
                { role: 'assistant', content: 'answered fifty minutes later', sent_at: listenSecond + 3000 },
            ],
        };
        expect(renderSessionMarkdown(lateAnswer, OPTIONS)).toContain('duration_minutes: 1\n');
        // The answer to a question from the meeting does: the meeting was still going when it came.
        const answeredLate = {
            ...lateAnswer,
            aiMessages: [
                { role: 'user', content: 'asked in the meeting', sent_at: listenSecond + 20 },
                { role: 'assistant', content: 'answered five minutes later', sent_at: listenSecond + 320 },
            ],
        };
        expect(renderSessionMarkdown(answeredLate, OPTIONS)).toContain('duration_minutes: 5\n');
        // A question with no time cannot be judged, so it stays.
        const untimed = { ...parts, aiMessages: [{ role: 'user', content: 'no time stored' }] };
        expect(renderSessionMarkdown(untimed, OPTIONS)).toContain('**[00:00] no time stored**');
    });

    it('knows when a document would hold nothing but its title', () => {
        const spoken = [turn('Me', 'hello', 1)];
        expect(hasExportContent(fullParts())).toBe(true);
        expect(hasExportContent({ session: session() })).toBe(false);
        expect(hasExportContent({ session: session(), transcripts: [turn('Me', '   ', 1)] })).toBe(false);
        // The transcript is all there is, and it is switched off.
        expect(hasExportContent({ session: session(), transcripts: spoken })).toBe(true);
        expect(hasExportContent({ session: session(), transcripts: spoken }, { includeTranscript: false })).toBe(false);
        expect(hasExportContent({ session: session(), transcripts: spoken, summary: summary() }, { includeTranscript: false })).toBe(true);
        // All there is came before listening began.
        const early = { session: session({ listen_started_at_ms: START_MS + 60_000 }), aiMessages: [{ role: 'user', content: 'q', sent_at: START + 5 }] };
        expect(hasExportContent(early)).toBe(false);
        expect(renderSessionMarkdown(early, OPTIONS)).toMatch(/\n---\n\n# Meeting 14\.03\n$/);
    });
});

describe('file name limits', () => {
    it('never cuts inside a character', () => {
        expect(sanitizeFileName('a'.repeat(79) + '👍🏽' + 'b'.repeat(5))).toBe('a'.repeat(79) + '👍🏽');
    });

    it('stays within 200 bytes, which leaves room for the date and a suffix in a 255-byte file name', () => {
        const name = sanitizeFileName('会'.repeat(100));
        expect(name).toBe('会'.repeat(66));
        expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(200);
    });

    it('drops characters that hide a name or make it read backwards', () => {
        expect(sanitizeFileName('\u200b\u200b')).toBe('Meeting');
        expect(sanitizeFileName('plan\u202e txt')).toBe('plan txt');
    });
});

describe('readExportHeader and line endings', () => {
    it('reads a header saved with CRLF line endings', () => {
        const text = '---\r\nepsilon_session: "s1"\r\nexported_at: "2026-12-20T14:50:03-05:00"\r\n---\r\n\r\n# Title\r\n';
        expect(readExportHeader(text)).toEqual({ sessionId: 's1', exportedAtMs: Date.UTC(2026, 11, 20, 19, 50, 3) });
    });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/sessionMarkdown.test.mjs`
Expected: FAIL with `Error: Cannot find module '../src/features/export/sessionMarkdown'`

- [ ] **Step 3: Write the implementation**

```js
/**
 * A session as one Markdown document, and the file name it is saved under.
 *
 * Pure: no Electron, no filesystem, no clock of its own. The caller passes
 * the rows the repositories return and the time zone to print local times in.
 *
 * @typedef {object} SessionParts
 * @property {object} session            row from `sessions`
 * @property {object[]} [transcripts]    rows from `transcripts`
 * @property {object[]} [aiMessages]     rows from `ai_messages`
 * @property {object|null} [summary]     row from `summaries`
 *
 * @typedef {object} RenderOptions
 * @property {Date} [now]                    export time, default new Date()
 * @property {number} [utcOffsetMinutes]     minutes east of UTC for local times, default 0
 * @property {boolean} [includeTranscript]   default true
 */

const PLACEHOLDER_TITLE = /^Session @ /;
const FOLLOW_UP_PREFIX = '❓';
// A title in a file name: at most this many characters as a reader counts them...
const MAX_TITLE_LENGTH = 80;
// ...and this many bytes. Most volumes allow 255 for a whole file name, which
// also has to hold the date, " (99)", ".md" and the affixes of a temp file.
const MAX_TITLE_BYTES = 200;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const UTF8 = new TextEncoder();
// Zero-width space, byte-order mark and the bidirectional overrides. They can
// make a file name look empty or read backwards. The zero-width joiners stay:
// emoji and several scripts need them.
const INVISIBLE = /[\u200b\u202a-\u202e\u2066-\u2069\ufeff]/g;
// What would start a heading, quote, list or rule if a line began with it.
const BLOCK_START = /^(?:#{1,6}(?=\s|$)|>|[-+*](?=\s|$)|(?:[-*_]\s*){3,}$)/;

const pad2 = n => String(n).padStart(2, '0');
const oneLine = text => String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
/** One line that stays inside its `- ` list item: a leading block marker is escaped. */
const listItem = text => oneLine(text).replace(BLOCK_START, '\\$&').replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
// A run of backticks, what it encloses, and the same run again: a code span.
const CODE_SPAN = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g;
// A star, a backslash, or an underscore that is not inside a word: what can open or close emphasis.
const EMPHASIS = /[\\*]|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g;

/**
 * One line that stays inside `**…**`. Outside a code span, a star or a
 * backslash of its own would end the bold early, and `__name__` would lose
 * its underscores. Inside one nothing can, and an escape would be shown as
 * typed, so a code span is left as it is.
 */
function insideBold(text) {
    const line = oneLine(text);
    let out = '';
    let end = 0;
    for (const span of line.matchAll(CODE_SPAN)) {
        out += line.slice(end, span.index).replace(EMPHASIS, '\\$&') + span[0];
        end = span.index + span[0].length;
    }
    return out + line.slice(end).replace(EMPHASIS, '\\$&');
}

/** True for an empty title or the `Session @ <time>` one a new session is created with. */
function isPlaceholderTitle(title) {
    const text = String(title || '').trim();
    return !text || PLACEHOLDER_TITLE.test(text);
}

/** Wall-clock fields of an instant at a fixed UTC offset. */
function localParts(ms, utcOffsetMinutes) {
    const d = new Date(ms + utcOffsetMinutes * 60000);
    return {
        year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
        hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
    };
}

/** `2026-12-20T14:02:11-05:00` */
function isoLocal(ms, utcOffsetMinutes) {
    const p = localParts(ms, utcOffsetMinutes);
    const abs = Math.abs(utcOffsetMinutes);
    const zone = `${utcOffsetMinutes < 0 ? '-' : '+'}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
    return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}${zone}`;
}

/** `mm:ss`, or `h:mm:ss` from one hour. Negative input clamps to zero. */
function formatOffset(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

/**
 * `X` from the `**Key Topic: X**` line the live analysis writes, else ''.
 * A model that copies the prompt's own example writes `[Topic Name]`, which is
 * no topic. A long one is cut the way a file-name title is: it becomes the
 * session's title.
 */
function topicFromSummaryText(text) {
    const match = /\*\*Key Topic:\s*(.+?)\*\*/.exec(String(text || ''));
    const topic = match ? match[1].trim().replace(/:$/, '').trim() : '';
    return /^\[[^\[\]]*\]$/.test(topic) ? '' : fitTitle(topic);
}

/**
 * When the meeting began, in milliseconds. An Ask can open a session hours
 * before listening starts, so the session's own start is only the fallback,
 * for a session from before the listen start was recorded.
 */
function sessionStartMs(session) {
    const listenStartMs = Number(session && session.listen_started_at_ms);
    return listenStartMs > 0 ? listenStartMs : (Number(session && session.started_at) || 0) * 1000;
}
const turnStartMs = t => (t.started_at_ms != null ? Number(t.started_at_ms) : (Number(t.start_at) || 0) * 1000);
const turnEndMs = t => (t.ended_at_ms != null ? Number(t.ended_at_ms) : turnStartMs(t));

function parseList(json) {
    try {
        const value = JSON.parse(json || '[]');
        return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
    } catch {
        return [];
    }
}

/** Stored title, else the summary's topic, else `Meeting HH.mm` from the local start time. */
function displayTitle(session, summary, options = {}) {
    if (!isPlaceholderTitle(session && session.title)) return oneLine(session.title);
    const topic = topicFromSummaryText(summary && summary.text);
    if (topic) return oneLine(topic);
    const p = localParts(sessionStartMs(session), options.utcOffsetMinutes || 0);
    return `Meeting ${pad2(p.hour)}.${pad2(p.minute)}`;
}

/**
 * The start of `name` that fits both limits. It never splits what a reader
 * sees as one character (an emoji, a letter with its accent), and it ends at
 * a word boundary when the part that fits has one.
 */
function fitTitle(name) {
    const kept = [];
    let bytes = 0;
    for (const { segment } of GRAPHEMES.segment(name)) {
        const size = UTF8.encode(segment).length;
        if (kept.length === MAX_TITLE_LENGTH || bytes + size > MAX_TITLE_BYTES) {
            // `segment` is the first character that does not fit.
            const lastSpace = segment === ' ' ? kept.length : kept.lastIndexOf(' ');
            return kept.slice(0, lastSpace > 0 ? lastSpace : kept.length).join('').replace(/[.\s]+$/, '');
        }
        kept.push(segment);
        bytes += size;
    }
    return name;
}

/**
 * Safe on macOS, Windows and inside an Obsidian wikilink. Never empty.
 * Not a whole file name on its own: `CON` and `NUL` are reserved on Windows,
 * and `exportFileName` keeps clear of them by putting the date in front.
 */
function sanitizeFileName(text) {
    const name = String(text || '')
        .normalize('NFC')
        .replace(INVISIBLE, '')
        .replace(/[/\\:*?"<>|#^[\]\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[.\s]+/, '')
        .replace(/[.\s]+$/, '');
    return fitTitle(name) || 'Meeting';
}

/** `YYYY-MM-DD <title>.md`, dated by the local session start. */
function exportFileName(session, summary, options = {}) {
    const p = localParts(sessionStartMs(session), options.utcOffsetMinutes || 0);
    const title = sanitizeFileName(displayTitle(session, summary, options));
    return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${title}.md`;
}

/**
 * Reads the front matter of a file this module wrote. Tolerates a notes app
 * that rewrote the quoting.
 * @returns {{ sessionId: string, exportedAtMs: number|null } | null}  null when it is not an Epsilon export
 */
function readExportHeader(text) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(String(text || ''));
    if (!match) return null;
    const fields = {};
    for (const line of match[1].split(/\r?\n/)) {
        const colon = line.indexOf(':');
        if (colon <= 0) continue;
        const raw = line.slice(colon + 1).trim();
        let value;
        try {
            value = JSON.parse(raw);
        } catch {
            value = raw.replace(/^['"]|['"]$/g, '');
        }
        fields[line.slice(0, colon).trim()] = value;
    }
    if (typeof fields.epsilon_session !== 'string' || !fields.epsilon_session) return null;
    const exportedAtMs = Date.parse(fields.exported_at);
    return { sessionId: fields.epsilon_session, exportedAtMs: Number.isNaN(exportedAtMs) ? null : exportedAtMs };
}

function frontMatter(session, title, startMs, lastActivityMs, now, utcOffsetMinutes) {
    return [
        '---',
        `epsilon_session: ${JSON.stringify(String(session.id))}`,
        `title: ${JSON.stringify(title)}`,
        `date: ${JSON.stringify(isoLocal(startMs, utcOffsetMinutes))}`,
        `duration_minutes: ${Math.max(1, Math.round((lastActivityMs - startMs) / 60000))}`,
        `exported_at: ${JSON.stringify(isoLocal(now.getTime(), utcOffsetMinutes))}`,
        '---',
    ].join('\n');
}

function summarySection(summary) {
    if (!summary) return null;
    const overview = String(summary.tldr || '').split('\n').map(listItem).filter(Boolean);
    const bullets = parseList(summary.bullet_json).map(listItem).filter(Boolean);
    if (!overview.length && !bullets.length) return null;
    const lines = ['## Live summary', '', '_Rolling summary, weighted to the end of the call._'];
    if (overview.length) lines.push('', ...overview.map(point => `- ${point}`));
    if (bullets.length) {
        lines.push('', `### ${topicFromSummaryText(summary.text) || 'Current topic'}`, '', ...bullets.map(point => `- ${point}`));
    }
    return lines.join('\n');
}

function followUpsSection(summary) {
    const questions = parseList(summary && summary.action_json)
        .filter(item => item.startsWith(FOLLOW_UP_PREFIX))
        .map(item => listItem(item.slice(FOLLOW_UP_PREFIX.length)))
        .filter(Boolean);
    if (!questions.length) return null;
    return ['## Suggested follow-ups', '', ...questions.map(q => `- ${q}`)].join('\n');
}

/** The meeting's questions, each with the answer that followed it: `atMs` when it was asked, `lastMs` when it was last heard of. */
function askPairs(aiMessages, startMs) {
    const ordered = aiMessages
        .map((message, index) => ({ message, index }))
        .sort((a, b) => (a.message.sent_at || 0) - (b.message.sent_at || 0) || a.index - b.index)
        .map(entry => entry.message);
    const pairs = [];
    let open = null;
    for (const message of ordered) {
        const atMs = (Number(message.sent_at) || 0) * 1000;
        if (message.role === 'user') {
            open = { atMs, lastMs: atMs, question: message.content, answer: null };
            pairs.push(open);
        } else if (message.role === 'assistant' && open) {
            open.answer = message.content;
            open.lastMs = Math.max(open.lastMs, atMs);
            open = null;
        }
    }
    // A question from before listening began belongs to the chat before the meeting, and so does
    // its answer. `sent_at` is in whole seconds, so the second in which listening began counts as after.
    // A question with no time stays: there is nothing to judge it by.
    return pairs.filter(pair => !pair.atMs || pair.atMs >= Math.floor(startMs / 1000) * 1000);
}

function askSection(aiMessages, startMs) {
    const inMeeting = askPairs(aiMessages, startMs);
    if (!inMeeting.length) return null;
    const blocks = inMeeting.map(pair => {
        const answer = String(pair.answer || '').trim() || '(no answer recorded)';
        const quoted = answer.split(/\r?\n/).map(line => (line ? `> ${line}` : '>')).join('\n');
        return `**[${formatOffset(pair.atMs - startMs)}] ${insideBold(pair.question)}**\n\n${quoted}`;
    });
    return ['## Ask', ...blocks].join('\n\n');
}

function transcriptSection(transcripts, startMs) {
    const turns = transcripts
        .map((turn, index) => ({ turn, index, atMs: turnStartMs(turn) }))
        .sort((a, b) => a.atMs - b.atMs || a.index - b.index)
        .filter(entry => oneLine(entry.turn.text));
    if (!turns.length) return null;
    const lines = turns.map(({ turn, atMs }) => `- **${oneLine(turn.speaker) || 'Speaker'}** [${formatOffset(atMs - startMs)}]: ${oneLine(turn.text)}`);
    return ['## Transcript', '', ...lines].join('\n');
}

/** The sections that go under the title, in order. None when there is nothing to say about the meeting. */
function bodySections(parts, options = {}) {
    const startMs = sessionStartMs(parts.session);
    const summary = parts.summary || null;
    return [
        summarySection(summary),
        followUpsSection(summary),
        askSection(parts.aiMessages || [], startMs),
        options.includeTranscript === false ? null : transcriptSection(parts.transcripts || [], startMs),
    ].filter(Boolean);
}

/**
 * True when the document would hold more than its header and its title.
 * @param {SessionParts} parts
 * @param {RenderOptions} [options]
 */
function hasExportContent(parts, options = {}) {
    return bodySections(parts, options).length > 0;
}

/**
 * @param {SessionParts} parts
 * @param {RenderOptions} [options]
 * @returns {string} the document, ending in exactly one newline
 */
function renderSessionMarkdown(parts, options = {}) {
    const { session } = parts;
    const transcripts = parts.transcripts || [];
    const aiMessages = parts.aiMessages || [];
    const summary = parts.summary || null;
    const utcOffsetMinutes = options.utcOffsetMinutes || 0;
    const now = options.now || new Date();

    const startMs = sessionStartMs(session);
    // A loop, not Math.max(...times): a long session has more turns than a call takes arguments.
    // Only what is in the document counts: an answer to a question from before the meeting is not part of it.
    const lastActivityMs = [...transcripts.map(turnEndMs), ...askPairs(aiMessages, startMs).map(pair => pair.lastMs)]
        .reduce((latest, ms) => Math.max(latest, ms), startMs);
    const title = displayTitle(session, summary, { utcOffsetMinutes });

    const blocks = [
        frontMatter(session, title, startMs, lastActivityMs, now, utcOffsetMinutes),
        `# ${title}`,
        ...bodySections(parts, options),
    ];
    return blocks.join('\n\n') + '\n';
}

module.exports = {
    renderSessionMarkdown,
    displayTitle,
    exportFileName,
    sanitizeFileName,
    topicFromSummaryText,
    isPlaceholderTitle,
    readExportHeader,
    formatOffset,
    sessionStartMs,
    hasExportContent,
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run test/sessionMarkdown.test.mjs`
Expected: PASS, `Tests  41 passed (41)`

- [ ] **Step 5: Commit**

```bash
git add src/features/export/sessionMarkdown.js test/sessionMarkdown.test.mjs
git commit -m "Export: render a session as Markdown, with its title and file name" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 5: The file writer (`exportFiles.js`)

**Files:**
- Create: `src/features/export/exportFiles.js`
- Test: `test/exportFiles.test.mjs`

The export folder is usually a notes vault that the user edits and another program may sync. It may also be on a network share or in iCloud, where a file can take seconds to answer or never answer. Three rules follow, and the tests hold them:

- A file is replaced only if it is this session's own export and nobody has changed it since. The writer sets each export's modified time to the export time in its own header, so "unchanged" means the two still agree to within 2 s. That holds however long the write took and whatever clock a file server keeps.
- The folder is never created.
- One piece of work per folder at a time. Two exports at once (the auto-export at close and a manual one, or two sessions with the same title) would otherwise pick the same free name and write through each other. Work that waits more than 2 s for its turn fails with `folder_busy` and touches no file: each call that hangs on a dead volume holds one of the four threads Node has for file access.

A fourth rule keeps a session to one file. A session's title follows the live summary until the session closes, and the file name follows the title, so an export during the meeting and the one at Stop would leave two files. The module remembers the file each session's last export wrote and removes it once the new one is in place, if it is in the same folder, is not the file just written and has not been changed. It reads that memory inside the folder's turn and looks at the earlier file twice, before the write and just before the removal: a write takes as long as the volume likes, and the user may save the earlier file meanwhile.

The module also holds the two helpers its callers need. `within(ms, work)` bounds a wait: a write to a dead volume never settles and cannot be cancelled, so a caller stops waiting and the work is left to end by itself. `failureText(error)` turns a failure into a few words. A system error's own message is never shown, because it holds the full path of the user's folder and is long.

- [ ] **Step 1: Write the failing test**

```js
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { writeExport, pickTargetPath, probeFolder, within, failureText } = require('../src/features/export/exportFiles');

const EXPORTED_AT = Date.UTC(2026, 11, 20, 19, 50, 3);
const NAME = '2026-12-20 Pricing changes.md';
const SECOND = '2026-12-20 Pricing changes (2).md';
const doc = (sessionId, body = 'body') =>
    `---\nepsilon_session: ${JSON.stringify(sessionId)}\nexported_at: "2026-12-20T19:50:03+00:00"\n---\n\n# Title\n\n${body}\n`;

let dir;
/** Set a file's modified time relative to the export time written in its header. */
const setModified = (file, deltaMs) => fs.utimesSync(file, new Date(EXPORTED_AT + deltaMs), new Date(EXPORTED_AT + deltaMs));
const names = () => fs.readdirSync(dir).sort();

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-')); });
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('writeExport', () => {
    it('writes a new file and leaves no temp file behind', async () => {
        const result = await writeExport(dir, NAME, doc('s1'), 's1');
        expect(result.path).toBe(path.join(dir, NAME));
        expect(fs.readFileSync(result.path, 'utf8')).toBe(doc('s1'));
        expect(names()).toEqual([NAME]);
    });

    it('removes its temp file and leaves no target when the write fails midway', async () => {
        const rename = vi.spyOn(require('fs/promises'), 'rename').mockRejectedValueOnce(new Error('disk full'));
        await expect(writeExport(dir, NAME, doc('s1'), 's1')).rejects.toThrow('disk full');
        rename.mockRestore();
        expect(names()).toEqual([]);
    });

    it('takes the next free name when the file belongs to something else', async () => {
        fs.writeFileSync(path.join(dir, NAME), '# My own note\n');
        const result = await writeExport(dir, NAME, doc('s1'), 's1');
        expect(path.basename(result.path)).toBe('2026-12-20 Pricing changes (2).md');
        expect(fs.readFileSync(path.join(dir, NAME), 'utf8')).toBe('# My own note\n');
    });

    it('does not replace another session that happens to share the name', async () => {
        fs.writeFileSync(path.join(dir, NAME), doc('other'));
        setModified(path.join(dir, NAME), 0);
        const result = await writeExport(dir, NAME, doc('s1'), 's1');
        expect(path.basename(result.path)).toBe('2026-12-20 Pricing changes (2).md');
    });

    it('replaces its own export in place when nobody edited it', async () => {
        const first = await writeExport(dir, NAME, doc('s1', 'first'), 's1');
        setModified(first.path, 500);
        const second = await writeExport(dir, NAME, doc('s1', 'second'), 's1');
        expect(second.path).toBe(first.path);
        expect(fs.readFileSync(first.path, 'utf8')).toContain('second');
        expect(names()).toEqual([NAME]);
    });

    it('keeps an export the user edited and writes beside it', async () => {
        const first = await writeExport(dir, NAME, doc('s1', 'first'), 's1');
        fs.appendFileSync(first.path, '\nmy own notes\n');
        setModified(first.path, 60_000);
        const second = await writeExport(dir, NAME, doc('s1', 'second'), 's1');
        expect(path.basename(second.path)).toBe('2026-12-20 Pricing changes (2).md');
        expect(fs.readFileSync(first.path, 'utf8')).toContain('my own notes');

        // A third export refreshes the (2) file instead of piling up copies.
        setModified(second.path, 0);
        const third = await writeExport(dir, NAME, doc('s1', 'third'), 's1');
        expect(third.path).toBe(second.path);
        expect(names()).toEqual(['2026-12-20 Pricing changes (2).md', NAME]);
    });

    it('refuses a missing folder and does not create it', async () => {
        const missing = path.join(dir, 'gone');
        await expect(writeExport(missing, NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'folder_missing' });
        expect(fs.existsSync(missing)).toBe(false);
        await expect(writeExport('', NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'folder_missing' });
    });

    it('steps past a folder that has the target name', async () => {
        fs.mkdirSync(path.join(dir, NAME));
        const result = await writeExport(dir, NAME, doc('s1'), 's1');
        expect(path.basename(result.path)).toBe('2026-12-20 Pricing changes (2).md');
    });
});

describe('pickTargetPath', () => {
    it('gives up after 99 names', async () => {
        fs.writeFileSync(path.join(dir, 'n.md'), 'x');
        for (let n = 2; n <= 99; n++) fs.writeFileSync(path.join(dir, `n (${n}).md`), 'x');
        await expect(pickTargetPath(dir, 'n.md', 's1')).rejects.toMatchObject({ code: 'too_many_collisions' });
    });
});

describe('probeFolder', () => {
    it('passes for a writable folder and leaves nothing behind', async () => {
        await probeFolder(dir);
        expect(names()).toEqual([]);
    });

    it('fails for a missing folder', async () => {
        await expect(probeFolder(path.join(dir, 'gone'))).rejects.toMatchObject({ code: 'folder_missing' });
    });
});

describe('a long front matter', () => {
    it('still recognises its own export when the header runs past the first two kilobytes', async () => {
        const long = `---\nepsilon_session: "s1"\ntitle: ${JSON.stringify('会'.repeat(700))}\nexported_at: "2026-12-20T19:50:03+00:00"\n---\n\n# Title\n\nbody\n`;
        fs.writeFileSync(path.join(dir, NAME), long);
        setModified(path.join(dir, NAME), 0);
        const result = await writeExport(dir, NAME, doc('s1', 'second export'), 's1');
        expect(result.path).toBe(path.join(dir, NAME));
        expect(names()).toEqual([NAME]);
    });
});

/** A file-system error as Node raises it. */
const systemError = code => Object.assign(new Error(`${code}: simulated`), { code });

describe('what counts as untouched', () => {
    it('gives an export its export time as its modified time, so a slow write or another clock cannot make it look edited', async () => {
        const first = await writeExport(dir, NAME, doc('s1', 'first'), 's1');
        expect(fs.statSync(first.path).mtimeMs).toBe(EXPORTED_AT);
        const second = await writeExport(dir, NAME, doc('s1', 'second'), 's1');
        expect(second.path).toBe(first.path);
        expect(names()).toEqual([NAME]);
    });

    it.each([
        [2000, NAME],
        [2001, SECOND],
        [-2000, NAME],
        [-2001, SECOND],
    ])('with a modified time %i ms from the export time, the next export goes to %s', async (deltaMs, expected) => {
        const first = await writeExport(dir, NAME, doc('s1', 'first'), 's1');
        setModified(first.path, deltaMs);
        const second = await writeExport(dir, NAME, doc('s1', 'second'), 's1');
        expect(path.basename(second.path)).toBe(expected);
    });

    it('steps past a link, even one that points nowhere, and leaves it in place', async () => {
        fs.symlinkSync(path.join(dir, 'nowhere.md'), path.join(dir, NAME));
        const result = await writeExport(dir, NAME, doc('s1'), 's1');
        expect(path.basename(result.path)).toBe(SECOND);
        expect(fs.lstatSync(path.join(dir, NAME)).isSymbolicLink()).toBe(true);
    });
});

describe('two exports at once', () => {
    it('writes the same session twice into one whole file, the later text last', async () => {
        const [first, second] = await Promise.all([
            writeExport(dir, NAME, doc('s1', 'first '.repeat(200_000)), 's1'),
            writeExport(dir, NAME, doc('s1', 'second'), 's1'),
        ]);
        expect(first.path).toBe(second.path);
        expect(fs.readFileSync(first.path, 'utf8')).toBe(doc('s1', 'second'));
        expect(names()).toEqual([NAME]);
    });

    it('gives two sessions that share a name a whole file each', async () => {
        const long = doc('a', 'from a '.repeat(200_000));
        const [a, b] = await Promise.all([
            writeExport(dir, NAME, long, 'a'),
            writeExport(dir, NAME, doc('b', 'from b'), 'b'),
        ]);
        expect(path.basename(a.path)).toBe(NAME);
        expect(path.basename(b.path)).toBe(SECOND);
        expect(fs.readFileSync(a.path, 'utf8')).toBe(long);
        expect(fs.readFileSync(b.path, 'utf8')).toBe(doc('b', 'from b'));
        expect(names()).toEqual([SECOND, NAME]);
    });

    it('carries on in the same folder after an export that failed', async () => {
        vi.spyOn(require('fs/promises'), 'rename').mockRejectedValueOnce(new Error('disk full'));
        const [failed, next] = await Promise.allSettled([
            writeExport(dir, NAME, doc('s1', 'first'), 's1'),
            writeExport(dir, NAME, doc('s1', 'second'), 's1'),
        ]);
        expect(failed.reason.message).toBe('disk full');
        expect(next.value.path).toBe(path.join(dir, NAME));
        expect(names()).toEqual([NAME]);
    });
});

describe('a folder that has stopped answering', () => {
    it('fails the next export after two seconds without touching the folder, and leaves other folders alone', async () => {
        const fsp = require('fs/promises');
        const realStat = fsp.stat;
        const stat = vi.spyOn(fsp, 'stat').mockImplementation(target => (target === dir ? new Promise(() => {}) : realStat(target)));
        writeExport(dir, NAME, doc('s1'), 's1');   // never settles: the folder does not answer

        vi.useFakeTimers();
        const second = expect(writeExport(dir, NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'folder_busy' });
        const probe = expect(probeFolder(dir)).rejects.toMatchObject({ code: 'folder_busy' });
        await vi.advanceTimersByTimeAsync(2000);
        await second;
        await probe;
        vi.useRealTimers();
        expect(stat.mock.calls.filter(([target]) => target === dir)).toHaveLength(1);

        const other = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-'));
        try {
            expect((await writeExport(other, NAME, doc('s1'), 's1')).path).toBe(path.join(other, NAME));
        } finally {
            fs.rmSync(other, { recursive: true, force: true });
        }
    });
});

describe('trouble on the way', () => {
    it('does not take a name for free when it cannot look at it', async () => {
        vi.spyOn(require('fs/promises'), 'lstat').mockRejectedValueOnce(systemError('EIO'));
        await expect(writeExport(dir, NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'EIO' });
        expect(names()).toEqual([]);
    });

    it('removes its temp file when the text cannot be written in full', async () => {
        vi.spyOn(require('fs/promises'), 'writeFile').mockImplementationOnce(async file => {
            fs.writeFileSync(file, 'half a docu');
            throw systemError('ENOSPC');
        });
        await expect(writeExport(dir, NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'ENOSPC' });
        expect(names()).toEqual([]);
    });

    it('reports a folder it may not open as that, not as a missing folder', async () => {
        const stat = vi.spyOn(require('fs/promises'), 'stat');
        stat.mockRejectedValueOnce(systemError('EACCES'));
        await expect(writeExport(dir, NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'EACCES' });
        stat.mockRejectedValueOnce(systemError('EPERM'));
        await expect(probeFolder(dir)).rejects.toMatchObject({ code: 'EPERM' });
    });

    it('refuses a name that would leave the folder', async () => {
        // The export folder is one level down, so a name that escapes it still lands inside `dir`.
        const inner = path.join(dir, 'inner');
        fs.mkdirSync(inner);
        for (const name of ['../outside.md', 'sub/inside.md', '..', '']) {
            await expect(writeExport(inner, name, doc('s1'), 's1')).rejects.toMatchObject({ code: 'bad_file_name' });
        }
        expect(names()).toEqual(['inner']);
        expect(fs.readdirSync(inner)).toEqual([]);
    });
});

describe('a session whose title changed', () => {
    const LATER = '2026-12-20 Rollout timeline.md';
    const OTHER = '2026-12-20 Hiring plan.md';
    const fsp = require('fs/promises');

    it('moves to its new name: the earlier file goes once the new one is written', async () => {
        await writeExport(dir, NAME, doc('s1'), 's1');
        const second = await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(second.path).toBe(path.join(dir, LATER));
        expect(names()).toEqual([LATER]);
        expect(fs.readFileSync(second.path, 'utf8')).toBe(doc('s1', 'more'));
    });

    it('remembers each session\'s file separately', async () => {
        await writeExport(dir, NAME, doc('s1'), 's1');
        await writeExport(dir, OTHER, doc('s2'), 's2');
        await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([OTHER, LATER]);
    });

    it('leaves one file when two exports of the session are queued at once', async () => {
        await Promise.all([writeExport(dir, NAME, doc('s1'), 's1'), writeExport(dir, LATER, doc('s1', 'more'), 's1')]);
        expect(names()).toEqual([LATER]);
    });

    it('leaves the earlier file when the user has changed it', async () => {
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        setModified(first.path, 60_000);
        await writeExport(dir, LATER, doc('s1'), 's1');
        expect(names()).toEqual([NAME, LATER]);
    });

    it('leaves the earlier file when it is changed while the new one is being written', async () => {
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        const realRename = fsp.rename;
        vi.spyOn(fsp, 'rename').mockImplementationOnce(async (from, to) => {
            // The user saves the earlier file at this moment.
            fs.appendFileSync(first.path, '\nmy own line\n');
            setModified(first.path, 60_000);
            return realRename(from, to);
        });
        await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([NAME, LATER]);
        expect(fs.readFileSync(first.path, 'utf8')).toContain('my own line');
    });

    it('leaves what sits at the earlier path when it is no longer this session\'s export', async () => {
        // Another session's export has taken the name.
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        fs.rmSync(first.path);
        await writeExport(dir, NAME, doc('s2'), 's2');
        const second = await writeExport(dir, LATER, doc('s1'), 's1');
        expect(fs.readFileSync(first.path, 'utf8')).toBe(doc('s2'));

        // The user has written a note of their own over it.
        fs.writeFileSync(second.path, '# My own note\n');
        await writeExport(dir, '2026-12-20 Third.md', doc('s1'), 's1');
        expect(fs.readFileSync(second.path, 'utf8')).toBe('# My own note\n');
    });

    it('leaves a file in another folder, and a link at the earlier path even to an export of this session', async () => {
        const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-'));
        try {
            const far = await writeExport(elsewhere, NAME, doc('s1'), 's1');
            const first = await writeExport(dir, NAME, doc('s1'), 's1');
            expect(fs.existsSync(far.path)).toBe(true);

            fs.rmSync(first.path);
            fs.symlinkSync(far.path, first.path);
            await writeExport(dir, LATER, doc('s1', 'more'), 's1');
            expect(names()).toEqual([NAME, LATER]);
            expect(fs.lstatSync(first.path).isSymbolicLink()).toBe(true);
        } finally {
            fs.rmSync(elsewhere, { recursive: true, force: true });
        }
    });

    it('leaves the earlier file when it cannot be looked at', async () => {
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        const realLstat = fsp.lstat;
        vi.spyOn(fsp, 'lstat').mockImplementation((file, ...rest) => (file === first.path
            ? Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
            : realLstat(file, ...rest)));
        await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([NAME, LATER]);
    });

    it('still reports the new file when the earlier one cannot be removed', async () => {
        await writeExport(dir, NAME, doc('s1'), 's1');
        vi.spyOn(fsp, 'rm').mockRejectedValueOnce(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }));
        const second = await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(second.path).toBe(path.join(dir, LATER));
        expect(names()).toEqual([NAME, LATER]);
    });

    it('keeps the earlier file when the new one cannot be written', async () => {
        await writeExport(dir, NAME, doc('s1'), 's1');
        const rename = vi.spyOn(fsp, 'rename').mockRejectedValueOnce(new Error('disk full'));
        await expect(writeExport(dir, LATER, doc('s1'), 's1')).rejects.toThrow('disk full');
        rename.mockRestore();
        expect(names()).toEqual([NAME]);
    });

    it('keeps the file when the new name differs only in its capitals', async () => {
        await writeExport(dir, NAME, doc('s1'), 's1');
        const ignoresCase = fs.existsSync(path.join(dir, NAME.toUpperCase()));
        const second = await writeExport(dir, NAME.replace('Pricing changes', 'Pricing Changes'), doc('s1', 'more'), 's1');
        // Where case is ignored (a Mac's default) the two names are one file, replaced in place: removing "the
        // earlier one" there would remove the export. Where it is not, both stay: names this close are never
        // told apart, because not every network share can be trusted to.
        expect(names()).toHaveLength(ignoresCase ? 1 : 2);
        expect(fs.readFileSync(second.path, 'utf8')).toBe(doc('s1', 'more'));
    });

    it('does not trust file numbers to tell apart two names that differ only in their capitals', async () => {
        // Some network shares make up a file's number from its name: one file then shows a number per spelling.
        const numberOf = file => BigInt(`0x${require('node:crypto').createHash('md5').update(path.basename(file)).digest('hex').slice(0, 12)}`);
        const realLstat = fsp.lstat;
        vi.spyOn(fsp, 'lstat').mockImplementation(async (file, options) => {
            const real = await realLstat(file, options);
            return options && options.bigint ? { dev: real.dev, ino: numberOf(file) } : real;
        });
        await writeExport(dir, NAME, doc('s1'), 's1');
        const ignoresCase = fs.existsSync(path.join(dir, NAME.toUpperCase()));
        const second = await writeExport(dir, NAME.replace('Pricing changes', 'Pricing Changes'), doc('s1', 'more'), 's1');
        expect(names()).toHaveLength(ignoresCase ? 1 : 2);
        expect(fs.readFileSync(second.path, 'utf8')).toBe(doc('s1', 'more'));
    });

    it('looks at one file at a time', async () => {
        // On a volume that has stopped answering, every look in flight holds one of Node's four file threads.
        let inFlight = 0;
        let most = 0;
        const realLstat = fsp.lstat;
        vi.spyOn(fsp, 'lstat').mockImplementation(async (...args) => {
            most = Math.max(most, ++inFlight);
            try { return await realLstat(...args); } finally { inFlight -= 1; }
        });
        await writeExport(dir, NAME, doc('s1'), 's1');
        await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([LATER]);
        expect(most).toBe(1);
    });

    it('never removes a second name of the file it is replacing', async () => {
        // A hard link gives one file two names on any volume, as ignoring case does on some.
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        fs.linkSync(first.path, path.join(dir, LATER));
        const second = await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([NAME, LATER]);
        expect(fs.readFileSync(second.path, 'utf8')).toBe(doc('s1', 'more'));
    });

    it('removes the earlier file also when the new name already holds an older export of this session', async () => {
        // Left by an earlier run of the app: nothing remembers it, but it is this session's and untouched.
        fs.writeFileSync(path.join(dir, LATER), doc('s1', 'from an earlier run'));
        setModified(path.join(dir, LATER), 0);
        await writeExport(dir, NAME, doc('s1'), 's1');
        const second = await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([LATER]);
        expect(fs.readFileSync(second.path, 'utf8')).toBe(doc('s1', 'more'));
    });

    it('replaces in place when the name has not changed', async () => {
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        const again = await writeExport(dir, NAME, doc('s1', 'more'), 's1');
        expect(again.path).toBe(first.path);
        expect(names()).toEqual([NAME]);
        expect(fs.readFileSync(first.path, 'utf8')).toBe(doc('s1', 'more'));
    });
});

describe('within', () => {
    it('hands on what the work gives, and leaves no timer behind', async () => {
        vi.useFakeTimers();
        expect(await within(5000, Promise.resolve('done'))).toBe('done');
        await expect(within(5000, Promise.reject(systemError('EIO')))).rejects.toMatchObject({ code: 'EIO' });
        expect(vi.getTimerCount()).toBe(0);
    });

    it('stops waiting when the time is up, and drops a failure that comes later', async () => {
        vi.useFakeTimers();
        let failLate;
        let outcome;
        within(5000, new Promise((resolve, reject) => { failLate = reject; })).then(() => { outcome = 'done'; }, error => { outcome = error.code; });
        await vi.advanceTimersByTimeAsync(4999);
        expect(outcome).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(outcome).toBe('ETIMEDOUT');
        // Vitest fails the run on an unhandled rejection, so this one must be heard and dropped.
        failLate(systemError('EIO'));
        await vi.advanceTimersByTimeAsync(0);
        expect(outcome).toBe('ETIMEDOUT');
    });
});

describe('failureText', () => {
    it('puts the codes of this module and of the system into words', () => {
        expect(failureText(systemError('folder_missing'))).toBe('folder not found');
        expect(failureText(systemError('folder_busy'))).toBe('the folder is still busy');
        expect(failureText(systemError('too_many_collisions'))).toBe('too many files with this name');
        expect(failureText(systemError('EACCES'))).toBe('no permission to write to the folder');
        expect(failureText(systemError('ETIMEDOUT'))).toBe('the folder is not answering');
    });

    it('never shows what a system error says, which holds the folder path, and keeps anything else to one short line', () => {
        const error = Object.assign(new Error("EXDEV: cross-device link not permitted, rename '/Users/me/vault/a' -> '/Users/me/vault/b'"), { code: 'EXDEV' });
        expect(failureText(error)).toBe('the system reported EXDEV');
        expect(failureText(new Error(`database is locked\n${'x'.repeat(500)}`))).toBe('database is locked');
        expect(failureText(new Error('y'.repeat(500)))).toHaveLength(120);
        expect(failureText('a bare string')).toBe('a bare string');
        expect(failureText(null)).toBe('unknown error');
    });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/exportFiles.test.mjs`
Expected: FAIL with `Error: Cannot find module '../src/features/export/exportFiles'`

- [ ] **Step 3: Write the implementation**

```js
/**
 * Where an export goes on disk, and writing it there.
 *
 * Node's `fs`, `path` and `crypto` only. Everything is async so a slow or
 * hung volume cannot block the main process; a caller bounds its wait with
 * `within`, and turns a failure into words with `failureText`.
 *
 * Three rules protect the user's notes folder:
 *  - a file is only ever replaced if it is our own export of the same session
 *    and nobody has changed it since;
 *  - the folder is never created: a missing folder is an unmounted disk or a
 *    moved vault, not a request to write somewhere new;
 *  - one piece of work per folder at a time, so two exports cannot pick the
 *    same name or write through each other.
 */
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { readExportHeader } = require('./sessionMarkdown');

// Enough of a file to hold its front matter, with a long title and whatever
// properties a notes app has added to it.
const HEADER_BYTES = 64 * 1024;
// An export's modified time is set to its export time. Some volumes keep
// times only to the nearest two seconds.
const EDIT_TOLERANCE_MS = 2000;
const MAX_CANDIDATES = 99;
// How long work waits for earlier work on the same folder before it gives up.
const BUSY_WAIT_MS = 2000;

// The file each session's last export wrote, for as long as the app runs. A session's title follows the live
// summary until the session closes, and the file name follows the title: the next export under another name
// removes this file, so a session keeps one. Read and set inside the folder's turn only.
const lastWritten = new Map();

function exportError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

/** Folder -> a promise that settles when the work queued for it has ended. It never rejects. */
const queues = new Map();

/**
 * Runs `work` once earlier work on the same folder has ended.
 *
 * If that takes longer than BUSY_WAIT_MS the volume has most likely stopped
 * answering. This call then fails with `folder_busy` and touches no file:
 * each call that hangs holds one of the four threads Node has for file
 * access, and four of them would stop file access in the whole process.
 */
function inTurn(dir, work) {
    const key = path.resolve(String(dir || ''));
    const earlier = queues.get(key);
    let timer;
    const turn = !earlier ? Promise.resolve(true) : Promise.race([
        earlier.then(() => true),
        new Promise(resolve => { timer = setTimeout(resolve, BUSY_WAIT_MS, false); }),
    ]);
    const result = turn.then(mine => {
        clearTimeout(timer);
        if (!mine) throw exportError('folder_busy', `Export folder is not answering: ${dir}`);
        return work();
    });
    // What comes next waits for this work or, if this call gave up, for the work it gave up on.
    const settled = result.then(() => {}, () => {}).then(() => earlier);
    queues.set(key, settled);
    settled.then(() => { if (queues.get(key) === settled) queues.delete(key); });
    return result;
}

/** Throws `folder_missing` unless `dir` is a folder. Other trouble reaching it is thrown as it is. */
async function requireFolder(dir) {
    let stat = null;
    try {
        if (dir) stat = await fs.stat(dir);
    } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
    if (!stat || !stat.isDirectory()) throw exportError('folder_missing', `Export folder not found: ${dir}`);
}

/**
 * What is at `file` itself (a link is not followed), or null when nothing is.
 * Any other error is thrown: failing to look does not make a name free.
 */
async function entryAt(file) {
    try {
        return await fs.lstat(file);
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

/** The start of a file, and when that file was last modified. */
async function readHead(file) {
    const handle = await fs.open(file, 'r');
    try {
        const buffer = Buffer.alloc(HEADER_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
        const { mtimeMs } = await handle.stat();
        return { text: buffer.toString('utf8', 0, bytesRead), mtimeMs };
    } finally {
        await handle.close();
    }
}

/**
 * True when `file` is an export of `sessionId` that nobody has changed since
 * it was written: its modified time is still the export time in its header.
 * A file that cannot be read is not ours to replace.
 */
async function isOursAndUntouched(file, sessionId) {
    try {
        const { text, mtimeMs } = await readHead(file);
        const header = readExportHeader(text);
        if (!header || header.sessionId !== sessionId || header.exportedAtMs === null) return false;
        return Math.abs(mtimeMs - header.exportedAtMs) <= EDIT_TOLERANCE_MS;
    } catch {
        return false;
    }
}

/**
 * `name.md`, then `name (2).md` … `name (99).md`: the first that is free, or
 * that is our own untouched export of this session. `writeExport` calls this
 * inside the folder's turn; on its own it does not wait for other work.
 */
async function pickTargetPath(dir, fileName, sessionId) {
    const ext = path.extname(fileName);
    const base = path.basename(fileName, ext);
    for (let n = 1; n <= MAX_CANDIDATES; n++) {
        const candidate = path.join(dir, n === 1 ? fileName : `${base} (${n})${ext}`);
        const entry = await entryAt(candidate);
        if (!entry) return candidate;
        // Only a regular file is opened. A folder or a link is never ours, and a pipe would never answer.
        if (entry.isFile() && await isOursAndUntouched(candidate, sessionId)) return candidate;
    }
    throw exportError('too_many_collisions', `More than ${MAX_CANDIDATES} files are named like ${fileName}`);
}

/** A dot-prefixed name (notes apps ignore those) that no other write is using. */
const tempPath = (dir, kind) => path.join(dir, `.epsilon-${kind}-${crypto.randomBytes(6).toString('hex')}.tmp`);

/**
 * Gives `file` the export time in its own header as its modified time, so
 * "untouched" depends neither on how long the write took nor on the clock of
 * a file server. A volume that refuses keeps the time of the write.
 */
async function stampExportTime(file, markdown) {
    const header = readExportHeader(markdown);
    if (!header || header.exportedAtMs === null) return;
    const when = new Date(header.exportedAtMs);
    await fs.utimes(file, when, when).catch(() => {});
}

/** A name with no folder in it, so the write cannot land outside `dir`. */
const isPlainName = name => Boolean(name) && name === path.basename(name) && name !== '.' && name !== '..';

/**
 * True when the two paths name one file, or may. Comparing them as text is
 * not enough: a volume that ignores case (the default on a Mac) gives a file
 * as many spellings as its name has letters.
 */
async function isSameFile(a, b) {
    // Some network shares make up a file's number from its name. Two names that differ only in their capitals
    // are taken for one file whatever the numbers say: a wrong guess leaves a file behind and never removes one.
    if (a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase()) return true;
    const look = file => fs.lstat(file, { bigint: true }).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    // One after the other: on a volume that has stopped answering, each call in flight holds a file thread.
    const first = await look(a);
    const second = first && await look(b);
    return Boolean(first && second) && first.dev === second.dev && first.ino === second.ino;
}

/**
 * True when `previous` is this session's export under an earlier name: a file
 * in `dir`, ours and untouched, that is not the file `target` names. When the
 * two are one file (the name is unchanged, or changed only in its capitals on
 * a volume that ignores case), that file is about to be replaced in place and
 * must not be removed afterwards. Anything else, or a file that cannot be
 * looked at, is left alone.
 */
async function isSuperseded(previous, target, dir, sessionId) {
    try {
        if (!previous || path.resolve(path.dirname(previous)) !== path.resolve(dir)) return false;
        const entry = await entryAt(previous);
        if (!entry || !entry.isFile() || await isSameFile(previous, target)) return false;
        return await isOursAndUntouched(previous, sessionId);
    } catch {
        return false;
    }
}

/**
 * Writes `markdown` into `dir`. The target is whole or absent: the text goes
 * to a temp file of its own and is renamed over.
 *
 * A session's title can change between two exports (it follows the live
 * summary until the session closes), and the file name with it. Once the new
 * file is in place, the file this session's last export wrote is removed if
 * nobody has changed it, so the session keeps one file. A file the user has
 * edited stays.
 *
 * @returns {Promise<{ path: string }>}
 */
async function writeExport(dir, fileName, markdown, sessionId) {
    if (!isPlainName(fileName)) throw exportError('bad_file_name', `Not a file name: ${fileName}`);
    return inTurn(dir, async () => {
        await requireFolder(dir);
        const target = await pickTargetPath(dir, fileName, sessionId);
        // Read here, inside the folder's turn: an export of this session that was ahead in the queue has set it by now.
        const previous = lastWritten.get(sessionId);
        const superseded = await isSuperseded(previous, target, dir, sessionId);
        const temp = tempPath(dir, 'export');
        try {
            await fs.writeFile(temp, markdown, 'utf8');
            await stampExportTime(temp, markdown);
            await fs.rename(temp, target);
        } catch (error) {
            await fs.rm(temp, { force: true }).catch(() => {});
            throw error;
        }
        lastWritten.set(sessionId, target);
        // Looked at again: a write takes as long as the volume likes, and the user may have saved the earlier file meanwhile.
        if (superseded && await isSuperseded(previous, target, dir, sessionId)) {
            await fs.rm(previous, { force: true }).catch(() => {});
        }
        return { path: target };
    });
}

/** Throws unless a file can be created and removed in `dir`. */
async function probeFolder(dir) {
    return inTurn(dir, async () => {
        await requireFolder(dir);
        const probe = tempPath(dir, 'probe');
        try {
            await fs.writeFile(probe, '');
        } finally {
            await fs.rm(probe, { force: true }).catch(() => {});
        }
    });
}

/**
 * Waits for file work, but not for ever: a volume that has stopped answering
 * never settles it. The work cannot be cancelled. If it ends later, what it
 * did stands; if it fails later, nobody is waiting to be told.
 *
 * @template T
 * @param {number} ms
 * @param {Promise<T>} work
 * @returns {Promise<T>}  rejects with code `ETIMEDOUT` when `ms` pass first
 */
function within(ms, work) {
    let timer;
    const late = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(exportError('ETIMEDOUT', 'the export folder did not answer in time')), ms);
    });
    // race() listens to both, so work that fails after the wait is not an unhandled rejection.
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

// What went wrong, by the code on the error: this module's own codes, then Node's.
const FAILURES = new Map([
    ['folder_missing', 'folder not found'],
    // Earlier work on the folder has not ended: a slow volume, or one that has stopped answering.
    ['folder_busy', 'the folder is still busy'],
    ['too_many_collisions', 'too many files with this name'],
    ['ENOENT', 'folder not found'],
    ['ENOTDIR', 'folder not found'],
    ['EACCES', 'no permission to write to the folder'],
    ['EPERM', 'no permission to write to the folder'],
    ['EROFS', 'the folder is read-only'],
    ['ENOSPC', 'the disk is full'],
    ['EDQUOT', 'the disk is full'],
    ['ENAMETOOLONG', 'the file name is too long'],
    ['EBUSY', 'the folder is still busy'],
    ['EIO', 'the disk reported an error'],
    // What a sleeping network share or an unplugged disk answers, and what `within` says when the time is up.
    ['ETIMEDOUT', 'the folder is not answering'],
    ['EHOSTDOWN', 'the folder is not answering'],
    ['EHOSTUNREACH', 'the folder is not answering'],
    ['ENETDOWN', 'the folder is not answering'],
    ['ENETUNREACH', 'the folder is not answering'],
    ['ENOTCONN', 'the folder is not answering'],
    ['ESTALE', 'the folder is not answering'],
]);

const MAX_REASON_LENGTH = 120;

/**
 * A failure as a few words for a one-line status. A system error's own
 * message is never shown: it holds the full path of the user's folder.
 */
function failureText(error) {
    const code = error && error.code;
    if (FAILURES.has(code)) return FAILURES.get(code);
    if (typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)) return `the system reported ${code}`;
    const message = typeof error === 'string' ? error : error && error.message;
    return String(message || '').split('\n')[0].trim().slice(0, MAX_REASON_LENGTH) || 'unknown error';
}

module.exports = { pickTargetPath, writeExport, probeFolder, within, failureText };
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run test/exportFiles.test.mjs`
Expected: PASS, `Tests  46 passed (46)`

- [ ] **Step 5: Commit**

```bash
git add src/features/export/exportFiles.js test/exportFiles.test.mjs
git commit -m "Export: write a session file atomically and never over a note the user edited" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 6: The export service (`exportService.js`)

**Files:**
- Create: `src/features/export/exportService.js`
- Test: `test/exportService.test.mjs`

This module must not require `listenService`: `listenService` requires it when a session closes (Task 7), and a cycle would hand one of them a half-built module. Callers pass the live session id instead. The test stubs `electron`, the four repositories and `settingsService`, and writes into a real temporary folder.

Two rules about what the user reads. A failure is shown as a few words, through `failureText` from Task 5, never as a system error's own message. And `autoExport` records how a write ended only once it has something to write: a database that is closing, or an empty session, leaves the last result on the preferences page as it is. From that point the record reads "the export did not finish" until the outcome is known, so a quit while the folder is silent leaves a failure to read and not the last success. If an older export ends late because its volume hung, it does not replace the result of an export that started after it, and nothing is recorded about a folder that is no longer the export folder.

A volume that has stopped answering never settles a write. The automatic export is capped by its caller (Task 7). The manual one is capped here: `exportCurrentSession` waits 5 seconds for the write, with `within` from Task 5, then reports that the folder is not answering, so the palette always gets a line to show. The write is not cancelled; if the volume comes back, the file is written.

- [ ] **Step 1: Write the failing test**

```js
// test/exportService.test.mjs
// exportService loads electron, four repositories and the settings service at
// require time, so all of them are seeded into the CJS cache first. Vitest
// runs each file in its own forked process, so the stubs leak nowhere.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const clipboard = { writeText: vi.fn() };
const sessionRepository = { getById: vi.fn(), getLatestListen: vi.fn() };
const sttRepository = { getAllTranscriptsBySessionId: vi.fn() };
const askRepository = { getAllAiMessagesBySessionId: vi.fn() };
const summaryRepository = { getSummaryBySessionId: vi.fn() };
const settingsService = { getSettings: vi.fn(), saveSettings: vi.fn() };

stub('electron', { clipboard });
stub('../src/features/common/repositories/session', sessionRepository);
stub('../src/features/listen/stt/repositories', sttRepository);
stub('../src/features/ask/repositories', askRepository);
stub('../src/features/listen/summary/repositories', summaryRepository);
stub('../src/features/settings/settingsService', settingsService);

const exportService = require('../src/features/export/exportService');

const START = Date.UTC(2026, 11, 20, 19, 2, 11) / 1000;
const SESSION = { id: 's1', title: 'Pricing changes', session_type: 'listen', started_at: START };
// A second meeting, started an hour later: the latest one whenever a test makes it so.
const LATER = { id: 's2', title: 'Hiring plan', session_type: 'listen', started_at: START + 3600 };
const BY_ID = { s1: SESSION, s2: LATER };
const TURNS = [{ speaker: 'Me', text: 'Thanks for joining.', start_at: START + 12, started_at_ms: (START + 12) * 1000, ended_at_ms: (START + 14) * 1000 }];

let dir;
let settings;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-service-'));
    settings = { exportAutoEnabled: true, exportFolder: dir, exportIncludeTranscript: true };
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionRepository.getById.mockImplementation(id => BY_ID[id]);
    sessionRepository.getLatestListen.mockReturnValue(SESSION);
    sttRepository.getAllTranscriptsBySessionId.mockReturnValue(TURNS);
    askRepository.getAllAiMessagesBySessionId.mockReturnValue([]);
    summaryRepository.getSummaryBySessionId.mockReturnValue(undefined);
    settingsService.getSettings.mockImplementation(async () => settings);
    settingsService.saveSettings.mockResolvedValue({ success: true });
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

const exported = () => fs.readdirSync(dir).filter(name => name.endsWith('.md'));

describe('which session', () => {
    it('prefers the live session and falls back to the latest listen session', async () => {
        expect(await exportService.resolveSessionId('live')).toBe('live');
        expect(await exportService.resolveSessionId(null)).toBe('s1');
        sessionRepository.getLatestListen.mockReturnValue(undefined);
        expect(await exportService.resolveSessionId(null)).toBeNull();
    });
});

describe('which session is written', () => {
    beforeEach(() => { sessionRepository.getLatestListen.mockReturnValue(LATER); });

    it('copies and exports the live session, not the latest one', async () => {
        expect((await exportService.copyCurrentSession('s1')).message).toMatch(/Pricing changes$/);
        expect((await exportService.exportCurrentSession('s1')).message).toMatch(/Pricing changes\.md$/);
        expect(exported()).toHaveLength(1);
    });

    it('copies and exports the latest session when none is live', async () => {
        expect((await exportService.copyCurrentSession(null)).message).toMatch(/Hiring plan$/);
        expect((await exportService.exportCurrentSession(null)).message).toMatch(/Hiring plan\.md$/);
    });

    it('auto-exports the session that closed, not the latest one', async () => {
        const result = await exportService.autoExport('s1');
        expect(path.basename(result.path)).toMatch(/Pricing changes\.md$/);
        expect(exported()).toHaveLength(1);
    });
});

describe('local time', () => {
    it('dates the document and names the file in this machine\'s time zone as it stood when the meeting began', async () => {
        // UTC+5:30 at the start of the meeting, UTC at any other moment: 19:02:11 UTC on the 20th is 00:32:11 on the 21st.
        vi.spyOn(Date.prototype, 'getTimezoneOffset').mockImplementation(function () {
            return this.getTime() === START * 1000 ? -330 : 0;
        });
        const result = await exportService.copyCurrentSession('s1');
        expect(result.message).toBe('Copied: 2026-12-21 Pricing changes');
        expect(clipboard.writeText.mock.calls[0][0]).toContain('date: "2026-12-21T00:32:11+05:30"\n');
    });

    it('takes the time zone at the start of listening when an Ask opened the session earlier', async () => {
        const listenStartMs = (START + 5 * 3600) * 1000 + 250;
        sessionRepository.getById.mockReturnValue({ ...SESSION, listen_started_at_ms: listenStartMs });
        sttRepository.getAllTranscriptsBySessionId.mockReturnValue([{ speaker: 'Me', text: 'hello', started_at_ms: listenStartMs + 1000, ended_at_ms: listenStartMs + 2000 }]);
        vi.spyOn(Date.prototype, 'getTimezoneOffset').mockImplementation(function () {
            return this.getTime() === listenStartMs ? -330 : 0;
        });
        await exportService.copyCurrentSession('s1');
        expect(clipboard.writeText.mock.calls[0][0]).toContain('date: "2026-12-21T05:32:11+05:30"\n');
    });
});

describe('copyCurrentSession', () => {
    it('puts the document on the clipboard and names what it copied', async () => {
        const result = await exportService.copyCurrentSession('s1');
        expect(result.success).toBe(true);
        expect(result.message).toMatch(/^Copied: \d{4}-\d{2}-\d{2} Pricing changes$/);
        const text = clipboard.writeText.mock.calls[0][0];
        expect(text).toContain('epsilon_session: "s1"');
        expect(text).toContain('Thanks for joining.');
    });

    it('says so when there is no session at all', async () => {
        sessionRepository.getLatestListen.mockReturnValue(undefined);
        expect(await exportService.copyCurrentSession(null)).toEqual({ success: false, message: 'No session to export yet' });
        expect(clipboard.writeText).not.toHaveBeenCalled();
    });

    it('says so when the session has no turns and no Ask messages', async () => {
        sttRepository.getAllTranscriptsBySessionId.mockReturnValue([]);
        expect(await exportService.copyCurrentSession('s1')).toEqual({ success: false, message: 'Nothing to export: this session is empty' });
        expect(clipboard.writeText).not.toHaveBeenCalled();
    });

    it('says why when the transcript is all there is and it is switched off', async () => {
        settings.exportIncludeTranscript = false;
        expect(await exportService.copyCurrentSession('s1')).toEqual({ success: false, message: 'Nothing to export: the transcript is switched off in Preferences' });
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Nothing to export: the transcript is switched off in Preferences' });
        expect(clipboard.writeText).not.toHaveBeenCalled();
        expect(exported()).toHaveLength(0);
    });

    it('calls a session empty when all it holds is an Ask from before listening began', async () => {
        sessionRepository.getById.mockReturnValue({ ...SESSION, listen_started_at_ms: (START + 600) * 1000 });
        sttRepository.getAllTranscriptsBySessionId.mockReturnValue([]);
        askRepository.getAllAiMessagesBySessionId.mockReturnValue([{ role: 'user', content: 'An earlier chat', sent_at: START + 5 }]);
        expect(await exportService.copyCurrentSession('s1')).toEqual({ success: false, message: 'Nothing to export: this session is empty' });
    });

    it('honours the transcript setting', async () => {
        settings.exportIncludeTranscript = false;
        askRepository.getAllAiMessagesBySessionId.mockReturnValue([{ role: 'user', content: 'A question', sent_at: START + 5 }]);
        await exportService.copyCurrentSession('s1');
        const text = clipboard.writeText.mock.calls[0][0];
        expect(text).not.toContain('## Transcript');
        expect(text).toContain('## Ask');
    });

    it('reports a clipboard that refuses', async () => {
        clipboard.writeText.mockImplementationOnce(() => { throw new Error('clipboard unavailable'); });
        expect(await exportService.copyCurrentSession('s1')).toEqual({ success: false, message: 'Copy failed: clipboard unavailable' });
    });
});

describe('exportCurrentSession', () => {
    it('writes into the export folder and reports the file name', async () => {
        const result = await exportService.exportCurrentSession('s1');
        expect(result.success).toBe(true);
        expect(exported()).toHaveLength(1);
        expect(result.message).toBe(`Saved: ${exported()[0]}`);
        expect(result.path).toBe(path.join(dir, exported()[0]));
    });

    it('works without auto-export being on', async () => {
        settings.exportAutoEnabled = false;
        expect((await exportService.exportCurrentSession('s1')).success).toBe(true);
    });

    it('asks for a folder when none is chosen', async () => {
        settings.exportFolder = '';
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Choose an export folder in Preferences first' });
    });

    it('reports a folder that has gone away', async () => {
        settings.exportFolder = path.join(dir, 'gone');
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Export failed: folder not found' });
    });

    it.each([
        ['EACCES', 'no permission to write to the folder'],
        ['EROFS', 'the folder is read-only'],
        ['ENOSPC', 'the disk is full'],
        ['EDQUOT', 'the disk is full'],
        ['ENAMETOOLONG', 'the file name is too long'],
        ['EIO', 'the disk reported an error'],
        ['ETIMEDOUT', 'the folder is not answering'],
        ['folder_busy', 'the folder is still busy'],
    ])('puts a %s failure into words', async (code, words) => {
        vi.spyOn(require('fs/promises'), 'stat').mockRejectedValueOnce(Object.assign(new Error(`${code}: simulated`), { code }));
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: `Export failed: ${words}` });
    });

    it('never shows the folder path that a system error carries', async () => {
        const error = Object.assign(new Error(`EXDEV: cross-device link not permitted, rename '${dir}/a' -> '${dir}/b'`), { code: 'EXDEV' });
        vi.spyOn(require('fs/promises'), 'stat').mockRejectedValueOnce(error);
        const result = await exportService.exportCurrentSession('s1');
        expect(result).toEqual({ success: false, message: 'Export failed: the system reported EXDEV' });
        expect(result.message).not.toContain(dir);
    });

    it('keeps another kind of failure to one short line', async () => {
        sessionRepository.getById.mockImplementation(() => { throw new Error(`database is locked\n${'x'.repeat(500)}`); });
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Export failed: database is locked' });
        sessionRepository.getById.mockImplementation(() => { throw 'a bare string'; });
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Export failed: a bare string' });
        sessionRepository.getById.mockImplementation(() => { throw null; });
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Export failed: unknown error' });
    });

    it('says so when the session is empty', async () => {
        sttRepository.getAllTranscriptsBySessionId.mockReturnValue([]);
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Nothing to export: this session is empty' });
        expect(exported()).toHaveLength(0);
    });

    it('stops waiting after 5 seconds for a folder that does not answer', async () => {
        vi.useFakeTimers();
        vi.spyOn(require('fs/promises'), 'stat').mockReturnValue(new Promise(() => {}));
        let result;
        exportService.exportCurrentSession('s1').then(r => { result = r; });
        await vi.advanceTimersByTimeAsync(4999);
        expect(result).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(result).toEqual({ success: false, message: 'Export failed: the folder is not answering' });
    });

    it('says nothing more when the folder fails after the wait is over', async () => {
        vi.useFakeTimers();
        let failLate;
        vi.spyOn(require('fs/promises'), 'stat').mockReturnValue(new Promise((resolve, reject) => { failLate = reject; }));
        let result;
        exportService.exportCurrentSession('s1').then(r => { result = r; });
        await vi.advanceTimersByTimeAsync(5000);
        expect(result).toEqual({ success: false, message: 'Export failed: the folder is not answering' });
        // Vitest fails the run on an unhandled rejection, so this one must be heard and dropped.
        failLate(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }));
        await vi.advanceTimersByTimeAsync(0);
        expect(result).toEqual({ success: false, message: 'Export failed: the folder is not answering' });
        expect(exported()).toHaveLength(0);
    });
});

describe('one file for a session', () => {
    const titled = title => sessionRepository.getById.mockReturnValue({ ...SESSION, title });

    it('moves the file to the new name when the title changed between two exports', async () => {
        titled('Session @ 2:02:11 PM');
        const first = await exportService.exportCurrentSession('s1');
        expect(path.basename(first.path)).toMatch(/ Meeting \d\d\.\d\d\.md$/);
        titled('Pricing changes');
        const second = await exportService.autoExport('s1');
        expect(exported()).toEqual([path.basename(second.path)]);
        expect(path.basename(second.path)).toMatch(/ Pricing changes\.md$/);
        titled('Rollout timeline');
        const third = await exportService.exportCurrentSession('s1');
        expect(exported()).toEqual([path.basename(third.path)]);
    });

    it('keeps the file when the title changed only in its capitals', async () => {
        titled('Pricing Changes');
        await exportService.exportCurrentSession('s1');
        titled('Pricing changes');
        const second = await exportService.autoExport('s1');
        expect(exported()).toHaveLength(1);
        expect(fs.readFileSync(second.path, 'utf8')).toContain('# Pricing changes\n');
    });

    it('keeps the earlier file when the user has changed it since', async () => {
        titled('Session @ 2:02:11 PM');
        const first = await exportService.exportCurrentSession('s1');
        const later = new Date(Date.now() + 60_000);
        fs.utimesSync(first.path, later, later);
        titled('Pricing changes');
        await exportService.exportCurrentSession('s1');
        expect(exported()).toHaveLength(2);
    });

    it('does not touch another session\'s file', async () => {
        const mine = await exportService.exportCurrentSession('s1');
        const theirs = await exportService.exportCurrentSession('s2');
        expect(exported().sort()).toEqual([path.basename(mine.path), path.basename(theirs.path)].sort());
    });
});

describe('autoExport', () => {
    it('honours the transcript setting', async () => {
        settings.exportIncludeTranscript = false;
        summaryRepository.getSummaryBySessionId.mockReturnValue({ tldr: 'New tiers launch in March' });
        const result = await exportService.autoExport('s1');
        const text = fs.readFileSync(result.path, 'utf8');
        expect(text).toContain('New tiers launch in March');
        expect(text).not.toContain('## Transcript');
        expect(text).not.toContain('Thanks for joining.');
    });

    it('skips a session whose transcript is all there is and is switched off, and records nothing', async () => {
        settings.exportIncludeTranscript = false;
        expect(await exportService.autoExport('s1')).toEqual({ success: false, error: 'empty' });
        expect(exported()).toHaveLength(0);
        expect(settingsService.saveSettings).not.toHaveBeenCalled();
    });

    it('records "did not finish" at once, "not answering" after 10 seconds, and the file if it arrives after all', async () => {
        vi.useFakeTimers();
        const fsp = require('fs/promises');
        const realStat = fsp.stat;
        let answer;
        const held = new Promise(resolve => { answer = resolve; });
        // The first look at the folder hangs. Every later one is real.
        vi.spyOn(fsp, 'stat').mockImplementationOnce(target => held.then(() => realStat(target)));

        let result;
        exportService.autoExport('s1').then(r => { result = r; });
        await vi.advanceTimersByTimeAsync(9999);
        expect(result).toBeUndefined();
        // Until the write is known to have ended the record says it has not. A quit at this point leaves that behind.
        expect(settingsService.saveSettings).toHaveBeenCalledTimes(1);
        expect(settingsService.saveSettings).toHaveBeenLastCalledWith({
            exportLastResult: { ok: false, path: '', error: 'the export did not finish', at: expect.any(Number) },
        });
        await vi.advanceTimersByTimeAsync(1);
        expect(result).toEqual({ success: false, error: 'the folder is not answering' });
        expect(settingsService.saveSettings).toHaveBeenLastCalledWith({
            exportLastResult: { ok: false, path: '', error: 'the folder is not answering', at: expect.any(Number) },
        });

        vi.useRealTimers();
        answer();
        await vi.waitFor(() => expect(settingsService.saveSettings).toHaveBeenCalledTimes(3));
        expect(settingsService.saveSettings).toHaveBeenLastCalledWith({
            exportLastResult: { ok: true, path: path.join(dir, exported()[0]), error: '', at: expect.any(Number) },
        });
    });

    it('does not let a late success replace the result of an export that started after it', async () => {
        vi.useFakeTimers();
        const fsp = require('fs/promises');
        const realStat = fsp.stat;
        let answer;
        const held = new Promise(resolve => { answer = resolve; });
        vi.spyOn(fsp, 'stat').mockImplementationOnce(target => held.then(() => realStat(target)));

        // The first meeting's export hangs and is given up on. The second meeting's finds the folder still busy.
        const older = exportService.autoExport('s1');
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await older).success).toBe(false);
        let newer;
        exportService.autoExport('s2').then(r => { newer = r; });
        await vi.advanceTimersByTimeAsync(2000);
        expect(newer).toEqual({ success: false, error: 'the folder is still busy' });
        const recorded = settingsService.saveSettings.mock.calls.length;

        // The folder answers: the first meeting's file arrives, but what is on record is about the second.
        vi.useRealTimers();
        answer();
        await vi.waitFor(() => expect(exported()).toHaveLength(1));
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(settingsService.saveSettings).toHaveBeenCalledTimes(recorded);
        expect(settingsService.saveSettings).toHaveBeenLastCalledWith({
            exportLastResult: { ok: false, path: '', error: 'the folder is still busy', at: expect.any(Number) },
        });
    });

    it('records nothing more about a folder that is no longer the export folder', async () => {
        vi.useFakeTimers();
        const fsp = require('fs/promises');
        const realStat = fsp.stat;
        let answer;
        const held = new Promise(resolve => { answer = resolve; });
        vi.spyOn(fsp, 'stat').mockImplementationOnce(target => held.then(() => realStat(target)));

        let result;
        exportService.autoExport('s1').then(r => { result = r; });
        await vi.advanceTimersByTimeAsync(5000);
        // The user gives up on the folder and chooses another, which clears the line on the preferences page.
        settings = { ...settings, exportFolder: path.join(dir, 'another folder') };
        await vi.advanceTimersByTimeAsync(5000);
        expect(result).toEqual({ success: false, error: 'the folder is not answering' });

        vi.useRealTimers();
        answer();
        await vi.waitFor(() => expect(exported()).toHaveLength(1));
        await new Promise(resolve => setTimeout(resolve, 20));
        // Only the note made before the write began, when the folder was still the export folder.
        expect(settingsService.saveSettings).toHaveBeenCalledTimes(1);
    });

    it('writes the file and records the result', async () => {
        const result = await exportService.autoExport('s1');
        expect(result.success).toBe(true);
        expect(exported()).toHaveLength(1);
        expect(settingsService.saveSettings).toHaveBeenCalledTimes(2);
        expect(settingsService.saveSettings).toHaveBeenLastCalledWith({
            exportLastResult: { ok: true, path: result.path, error: '', at: expect.any(Number) },
        });
    });

    it('does nothing when the setting is off or no folder is chosen', async () => {
        settings.exportAutoEnabled = false;
        expect(await exportService.autoExport('s1')).toEqual({ success: false, error: 'off' });
        settings.exportAutoEnabled = true;
        settings.exportFolder = '';
        expect(await exportService.autoExport('s1')).toEqual({ success: false, error: 'off' });
        expect(exported()).toHaveLength(0);
        expect(settingsService.saveSettings).not.toHaveBeenCalled();
    });

    it('skips an empty session without recording a failure', async () => {
        sttRepository.getAllTranscriptsBySessionId.mockReturnValue([]);
        expect(await exportService.autoExport('s1')).toEqual({ success: false, error: 'empty' });
        expect(settingsService.saveSettings).not.toHaveBeenCalled();
    });

    it('records a failed write and does not throw', async () => {
        settings.exportFolder = path.join(dir, 'gone');
        expect(await exportService.autoExport('s1')).toEqual({ success: false, error: 'folder not found' });
        expect(settingsService.saveSettings).toHaveBeenLastCalledWith({
            exportLastResult: { ok: false, path: '', error: 'folder not found', at: expect.any(Number) },
        });
    });

    it('does not throw when the repositories do, and records nothing: no write was attempted', async () => {
        sessionRepository.getById.mockImplementation(() => { throw new Error('db closed'); });
        expect(await exportService.autoExport('s1')).toEqual({ success: false, error: 'db closed' });
        expect(settingsService.saveSettings).not.toHaveBeenCalled();
    });

    it('reports the file it wrote even when the result cannot be recorded', async () => {
        settingsService.saveSettings.mockRejectedValue(new Error('store is read-only'));
        const thrown = await exportService.autoExport('s1');
        expect(thrown).toEqual({ success: true, path: path.join(dir, exported()[0]) });

        settingsService.saveSettings.mockResolvedValue({ success: false, error: 'store is read-only' });
        const refused = await exportService.autoExport('s1');
        expect(refused).toEqual({ success: true, path: thrown.path });
        expect(exported()).toHaveLength(1);
    });

    it('does not let an older export that ends late replace a newer result', async () => {
        const fsp = require('fs/promises');
        const realStat = fsp.stat;
        const slow = path.join(dir, 'a share that has stopped answering');
        let failSlow;
        vi.spyOn(fsp, 'stat').mockImplementation(target => (target === slow ? new Promise((_, reject) => { failSlow = reject; }) : realStat(target)));

        settings = { ...settings, exportFolder: slow };
        const older = exportService.autoExport('s1');
        await vi.waitFor(() => expect(failSlow).toBeTypeOf('function'));

        settings = { ...settings, exportFolder: dir };
        const newer = await exportService.autoExport('s1');
        expect(newer.success).toBe(true);

        failSlow(Object.assign(new Error(`EIO: i/o error, stat '${slow}'`), { code: 'EIO' }));
        expect(await older).toEqual({ success: false, error: 'the disk reported an error' });
        // Each export says "did not finish" as it begins. After that, only the newer one's outcome is recorded.
        expect(settingsService.saveSettings).toHaveBeenCalledTimes(3);
        expect(settingsService.saveSettings).toHaveBeenLastCalledWith({
            exportLastResult: { ok: true, path: newer.path, error: '', at: expect.any(Number) },
        });
    });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/exportService.test.mjs`
Expected: FAIL with `Error: Cannot find module '../src/features/export/exportService'`

- [ ] **Step 3: Write the implementation**

```js
/**
 * Gets a session out of the app as Markdown: onto the clipboard, or into the
 * export folder, on demand or when a listen session ends.
 *
 * This module must not require listenService (which requires it at close);
 * callers pass the live session id.
 */
const path = require('path');
const { clipboard } = require('electron');
const sessionRepository = require('../common/repositories/session');
const sttRepository = require('../listen/stt/repositories');
const askRepository = require('../ask/repositories');
const summaryRepository = require('../listen/summary/repositories');
const settingsService = require('../settings/settingsService');
const { renderSessionMarkdown, exportFileName, hasExportContent, sessionStartMs } = require('./sessionMarkdown');
const { writeExport, within, failureText } = require('./exportFiles');

const MESSAGES = {
    noSession: 'No session to export yet',
    empty: 'Nothing to export: this session is empty',
    transcriptOff: 'Nothing to export: the transcript is switched off in Preferences',
    noFolder: 'Choose an export folder in Preferences first',
};

// How long "Export session to folder" waits for the folder before it says so: the palette is waiting for a line to show.
const EXPORT_WAIT_MS = 5000;
// How long an auto-export waits before it records that the folder is not answering. Nobody is waiting on this
// one (the close path gives up on it sooner), so it can be patient with a share that is waking up.
const AUTO_EXPORT_WAIT_MS = 10000;
// What an auto-export has on record from the moment it starts writing until it knows how the write ended.
const UNFINISHED = 'the export did not finish';

/** The live listen session if there is one, else the most recent listen session. */
async function resolveSessionId(liveSessionId) {
    if (liveSessionId) return liveSessionId;
    const latest = await sessionRepository.getLatestListen();
    return latest ? latest.id : null;
}

async function loadParts(id) {
    const session = await sessionRepository.getById(id);
    if (!session) return null;
    const [transcripts, aiMessages, summary] = await Promise.all([
        sttRepository.getAllTranscriptsBySessionId(id),
        askRepository.getAllAiMessagesBySessionId(id),
        summaryRepository.getSummaryBySessionId(id),
    ]);
    return { session, transcripts: transcripts || [], aiMessages: aiMessages || [], summary: summary || null };
}

function renderOptions(parts, settings) {
    return {
        now: new Date(),
        // This machine's time zone as it stood when the meeting started, so a DST change since then cannot move the date.
        utcOffsetMinutes: -new Date(sessionStartMs(parts.session)).getTimezoneOffset(),
        includeTranscript: settings.exportIncludeTranscript !== false,
    };
}

/** Why there is nothing to write, or null when there is something. */
function nothingToExport(parts, options) {
    if (hasExportContent(parts, options)) return null;
    return hasExportContent(parts, { ...options, includeTranscript: true }) ? MESSAGES.transcriptOff : MESSAGES.empty;
}

function render(parts, options) {
    return {
        markdown: renderSessionMarkdown(parts, options),
        fileName: exportFileName(parts.session, parts.summary, options),
    };
}

/** @returns {Promise<{ message: string } | { id: string, settings: object, markdown: string, fileName: string }>} */
async function prepare(liveSessionId) {
    const id = await resolveSessionId(liveSessionId);
    if (!id) return { message: MESSAGES.noSession };
    const parts = await loadParts(id);
    if (!parts) return { message: MESSAGES.noSession };
    const settings = await settingsService.getSettings();
    const options = renderOptions(parts, settings);
    const nothing = nothingToExport(parts, options);
    if (nothing) return { message: nothing };
    return { id, settings, ...render(parts, options) };
}

/** Palette: "Copy session as Markdown". */
async function copyCurrentSession(liveSessionId) {
    try {
        const ready = await prepare(liveSessionId);
        if (ready.message) return { success: false, message: ready.message };
        clipboard.writeText(ready.markdown);
        return { success: true, message: `Copied: ${ready.fileName.replace(/\.md$/, '')}` };
    } catch (error) {
        console.error('[Export] copy failed:', error);
        return { success: false, message: `Copy failed: ${failureText(error)}` };
    }
}

/** Palette: "Export session to folder". */
async function exportCurrentSession(liveSessionId) {
    try {
        const ready = await prepare(liveSessionId);
        if (ready.message) return { success: false, message: ready.message };
        if (!ready.settings.exportFolder) return { success: false, message: MESSAGES.noFolder };
        const written = await within(EXPORT_WAIT_MS, writeExport(ready.settings.exportFolder, ready.fileName, ready.markdown, ready.id));
        return { success: true, message: `Saved: ${path.basename(written.path)}`, path: written.path };
    } catch (error) {
        console.error('[Export] export failed:', error);
        return { success: false, message: `Export failed: ${failureText(error)}` };
    }
}

// Counts the auto-exports that got as far as writing. Only the newest one records its result.
let autoExportAttempts = 0;

/**
 * Saves how an auto-export ended, for the preferences page. Never throws:
 * the file is written or not whatever happens to this note about it.
 */
async function recordLastResult(result, attempt, folder) {
    // An export that ends late (its volume hung) must not replace the result of one that started after it.
    if (attempt !== autoExportAttempts) return;
    try {
        // The line on the preferences page is about the folder shown there, and the user may have chosen another since.
        const current = await settingsService.getSettings();
        if (current.exportFolder !== folder) return;
        const exportLastResult = { ok: result.success, path: result.path || '', error: result.error || '', at: Date.now() };
        const saved = await settingsService.saveSettings({ exportLastResult });
        if (saved && saved.success === false) console.error('[Export] could not record the result:', saved.error);
    } catch (error) {
        console.error('[Export] could not record the result:', error);
    }
}

/**
 * Called when a listen session ends. Does nothing unless the user turned
 * auto-export on and chose a folder. Once it has something to write, it
 * keeps the preferences page told: "did not finish" before the write, then
 * how the write ended, after AUTO_EXPORT_WAIT_MS at the latest. A folder that
 * never answers therefore leaves a failure to read and not the last success,
 * also when the app quits meanwhile. Never throws.
 */
async function autoExport(id) {
    let parts;
    let settings;
    let options;
    try {
        settings = await settingsService.getSettings();
        if (!settings.exportAutoEnabled || !settings.exportFolder) return { success: false, error: 'off' };
        parts = await loadParts(id);
        options = parts && renderOptions(parts, settings);
        if (!parts || nothingToExport(parts, options)) return { success: false, error: 'empty' };
    } catch (error) {
        // Nothing was attempted, so the last result on the preferences page stays as it is.
        console.error('[Export] auto-export failed:', error);
        return { success: false, error: failureText(error) };
    }

    const attempt = ++autoExportAttempts;
    const folder = settings.exportFolder;
    // Said before the write begins and replaced by how it ends. If the app quits while the folder is not
    // answering, this is what the preferences page shows at the next launch, and not the last success.
    await recordLastResult({ success: false, error: UNFINISHED }, attempt, folder);
    let result;
    let writing = null;
    try {
        const { markdown, fileName } = render(parts, options);
        writing = writeExport(folder, fileName, markdown, id);
        const written = await within(AUTO_EXPORT_WAIT_MS, writing);
        result = { success: true, path: written.path };
    } catch (error) {
        console.error('[Export] auto-export failed:', error);
        result = { success: false, error: failureText(error) };
        // The wait ran out, but the write goes on. If the folder answers after all, the file is there: say so.
        if (writing && error.code === 'ETIMEDOUT') {
            writing.then(written => recordLastResult({ success: true, path: written.path }, attempt, folder), () => {});
        }
    }
    await recordLastResult(result, attempt, folder);
    return result;
}

module.exports = { resolveSessionId, loadParts, copyCurrentSession, exportCurrentSession, autoExport, MESSAGES };
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run test/exportService.test.mjs`
Expected: PASS, `Tests  46 passed (46)`

- [ ] **Step 5: Commit**

```bash
git add src/features/export/exportService.js test/exportService.test.mjs
git commit -m "Export: copy a session, write it to the export folder, or auto-export it" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 7: `listenService` saves turn times, then titles and exports a session when it closes

**Files:**
- Modify: `src/features/listen/listenService.js`
- Modify: `src/features/listen/summary/summaryService.js`
- Test: `test/listenServiceFinish.test.mjs`
- Test: `test/summaryLateResult.test.mjs`

`closeSession()` runs on Stop, on a capture failure, and inside the app's `before-quit` handler. It must never fail or hang because of the export, so `finishSession` catches everything and stops waiting for the export after 3 seconds. Order inside `closeSession` matters: the STT sessions close first (Task 2 makes that flush a pending turn), then the close waits for every turn save still in flight, and only then is the session id cleared. `saveConversationTurn` refuses to save without a session id, and reads the id once, so a turn whose save outlasts its session is still stored with that session.

The title and the summary in the exported file come from the session's summary row, so that row has to belong to the right meeting. `summaryService` asks a model for a summary while the meeting goes on, and the answer can arrive after Stop, even after the next session has begun. Before this task it was saved to whichever session was live when it arrived. This task saves it to the session the analysis was started for and keeps it out of the session that is live by then. The title and the automatic export do not wait for such an answer: they use the summary that is stored when the session closes.

- [ ] **Step 1: Write the failing tests**

```js
// test/listenServiceFinish.test.mjs
// listenService loads electron, the model-state store and three repositories
// at require time, and requires exportService when a session closes. All are
// seeded into the CJS cache first. Vitest runs each file in its own process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const fakeWindow = () => ({ isDestroyed: () => false, webContents: { send: vi.fn() } });
const sessionRepository = { setAuthService() {}, getById: vi.fn(), updateTitle: vi.fn(), end: vi.fn(), touch: vi.fn(), getOrCreateActive: vi.fn() };
const sttRepository = { addTranscript: vi.fn() };
const summaryRepository = { getSummaryBySessionId: vi.fn(), saveSummary: vi.fn() };
const exportService = { autoExport: vi.fn() };

stub('electron', {
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle() {}, on() {} },
    app: { isPackaged: false, getPath: () => '/tmp', on() {} },
});
stub('../src/features/common/services/modelStateService', { getCurrentModelInfo: async () => null });
stub('../src/window/windowManager', {
    windowPool: new Map([['listen', fakeWindow()], ['header', fakeWindow()]]),
    ensureFeatureWindow: async () => fakeWindow(),
});
stub('../src/features/common/repositories/session', sessionRepository);
stub('../src/features/listen/stt/repositories', sttRepository);
stub('../src/features/listen/summary/repositories', summaryRepository);
stub('../src/features/export/exportService', exportService);

const listenService = require('../src/features/listen/listenService');

const TOPIC_SUMMARY = { text: '**Summary Overview**\n- a point\n\n**Key Topic: Pricing changes**\n- a bullet' };

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    listenService.sttService.closeSessions = vi.fn(async () => {});
    listenService.stopMacOSAudioCapture = vi.fn(async () => {});
    listenService.summaryService.addConversationTurn = vi.fn();
    listenService.turnSaves = Promise.resolve();
    listenService.currentSessionId = 's1';
    sessionRepository.getById.mockReturnValue({ id: 's1', title: 'Session @ 2:02:11 PM' });
    summaryRepository.getSummaryBySessionId.mockReturnValue(TOPIC_SUMMARY);
    exportService.autoExport.mockResolvedValue({ success: true, path: '/vault/2026-12-20 Pricing changes.md' });
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('listenService: a completed turn', () => {
    it('is saved with the times the STT service reports', async () => {
        listenService.sttService.onTranscriptionComplete('Me', ' hello there ', { startedAtMs: 1000, endedAtMs: 1800 });
        // One flat promise with no value, however many turns a meeting has.
        expect(await listenService.turnSaves).toBeUndefined();
        expect(sttRepository.addTranscript).toHaveBeenCalledWith({
            sessionId: 's1', speaker: 'Me', text: 'hello there', startedAtMs: 1000, endedAtMs: 1800,
        });
    });

    it('is still saved when the caller has no times', async () => {
        await listenService.handleTranscriptionComplete('Them', 'hi');
        expect(sttRepository.addTranscript).toHaveBeenCalledWith({
            sessionId: 's1', speaker: 'Them', text: 'hi', startedAtMs: undefined, endedAtMs: undefined,
        });
    });

    it('goes to the session it was said in, even if that session ends while it is being saved', async () => {
        let finishTouch;
        sessionRepository.touch.mockImplementationOnce(() => new Promise(resolve => { finishTouch = resolve; }));
        const saving = listenService.saveConversationTurn('Me', 'last words', {});
        listenService.currentSessionId = null;
        finishTouch();
        await saving;
        expect(sttRepository.addTranscript).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', text: 'last words' }));
    });
});

describe('listenService: closing a session', () => {
    it('ends it, titles it from the summary topic, then auto-exports it', async () => {
        expect(await listenService.closeSession()).toEqual({ success: true });
        expect(sessionRepository.end).toHaveBeenCalledWith('s1');
        expect(sessionRepository.updateTitle).toHaveBeenCalledWith('s1', 'Pricing changes');
        expect(exportService.autoExport).toHaveBeenCalledWith('s1');
        expect(sessionRepository.updateTitle.mock.invocationCallOrder[0])
            .toBeLessThan(exportService.autoExport.mock.invocationCallOrder[0]);
        expect(listenService.currentSessionId).toBeNull();
    });

    it('waits for a turn that is still being saved before it ends the session', async () => {
        let saved;
        listenService.turnSaves = new Promise(resolve => { saved = resolve; });
        const closing = listenService.closeSession();
        await new Promise(r => setTimeout(r, 0));
        expect(sessionRepository.end).not.toHaveBeenCalled();
        saved();
        await closing;
        expect(sessionRepository.end).toHaveBeenCalledWith('s1');
    });

    it('waits for every turn still being saved, not only the newest', async () => {
        let finishFirst;
        sessionRepository.touch.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }));
        listenService.sttService.onTranscriptionComplete('Me', 'a slow save', {});
        listenService.sttService.onTranscriptionComplete('Them', 'a quick save', {});
        const closing = listenService.closeSession();
        await new Promise(r => setTimeout(r, 0));
        expect(sessionRepository.end).not.toHaveBeenCalled();
        finishFirst();
        await closing;
        expect(sttRepository.addTranscript).toHaveBeenCalledTimes(2);
        expect(sessionRepository.end).toHaveBeenCalledWith('s1');
    });

    it('saves the turn the STT service flushes while it closes, before the session ends', async () => {
        let finishSave;
        sessionRepository.touch.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
        listenService.sttService.closeSessions = vi.fn(async () => {
            listenService.sttService.onTranscriptionComplete('Me', 'said just before Stop', { startedAtMs: 5000, endedAtMs: 6000 });
        });
        const closing = listenService.closeSession();
        await new Promise(r => setTimeout(r, 0));
        expect(sessionRepository.end).not.toHaveBeenCalled();
        finishSave();
        await closing;
        expect(sttRepository.addTranscript).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', text: 'said just before Stop' }));
        expect(sttRepository.addTranscript.mock.invocationCallOrder[0]).toBeLessThan(sessionRepository.end.mock.invocationCallOrder[0]);
    });

    it('leaves a title the session already has', async () => {
        sessionRepository.getById.mockReturnValue({ id: 's1', title: 'Weekly sync' });
        await listenService.closeSession();
        expect(sessionRepository.updateTitle).not.toHaveBeenCalled();
        expect(exportService.autoExport).toHaveBeenCalledWith('s1');
    });

    it('keeps the placeholder when there is no summary to take a topic from', async () => {
        summaryRepository.getSummaryBySessionId.mockReturnValue(undefined);
        await listenService.closeSession();
        expect(sessionRepository.updateTitle).not.toHaveBeenCalled();
    });

    it('does nothing after the close when no session was open', async () => {
        listenService.currentSessionId = null;
        expect(await listenService.closeSession()).toEqual({ success: true });
        expect(sessionRepository.end).not.toHaveBeenCalled();
        expect(exportService.autoExport).not.toHaveBeenCalled();
    });

    it('still succeeds when titling and the export both fail', async () => {
        sessionRepository.getById.mockImplementation(() => { throw new Error('db closed'); });
        exportService.autoExport.mockRejectedValue(new Error('disk full'));
        expect(await listenService.closeSession()).toEqual({ success: true });
        expect(exportService.autoExport).toHaveBeenCalledWith('s1');
    });

    it('stops waiting for the export after 3 seconds', async () => {
        vi.useFakeTimers();
        exportService.autoExport.mockReturnValue(new Promise(() => {}));
        let done = false;
        const closing = listenService.closeSession().then(result => { done = true; return result; });
        await vi.advanceTimersByTimeAsync(2999);
        expect(done).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(await closing).toEqual({ success: true });
    });
});
```

```js
// test/summaryLateResult.test.mjs
// A summary is asked of a model while the meeting goes on, and the answer can
// arrive after the session has ended and another has begun. These tests hold
// the answer back by hand and check where it lands.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const ANSWER = '**Summary Overview**\n- Tiers launch in March\n\n**Key Topic: Pricing changes**\n- Three tiers replace two.\n\n**Suggested Questions**\n1. When is the rollout?';

let answer;   // settles the model's reply
const chat = vi.fn(() => new Promise((resolve, reject) => { answer = { resolve, reject }; }));
const sessionRepository = { touch: vi.fn() };
const summaryRepository = { saveSummary: vi.fn(), getSummaryBySessionId: vi.fn() };

stub('electron', { BrowserWindow: {} });
stub('../src/features/common/prompts/promptBuilder.js', { getSystemPrompt: () => 'Analyse: {{CONVERSATION_HISTORY}}' });
stub('../src/features/common/ai/factory', { createLLM: () => ({ chat }), PROVIDERS: {} });
stub('../src/features/common/repositories/session', sessionRepository);
stub('../src/features/listen/summary/repositories', summaryRepository);
stub('../src/features/common/services/modelStateService', {
    getCurrentModelInfo: async () => ({ provider: 'openai', model: 'test-model', apiKey: 'k' }),
});

const SummaryService = require('../src/features/listen/summary/summaryService');

let service;

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    summaryRepository.saveSummary.mockResolvedValue({ changes: 1 });
    service = new SummaryService();
    service.setSessionId('a');
});

afterEach(() => {
    vi.restoreAllMocks();
});

/** Starts an analysis for session `a` and waits until the model has been asked. */
async function startAnalysis() {
    const pending = service.makeOutlineAndRequests(['me: what about pricing?']);
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    return { pending };
}

describe('a summary that arrives late', () => {
    it('is saved to the session it was made for, and stays out of the session that is live now', async () => {
        const { pending } = await startAnalysis();

        // The meeting ends and the next one begins before the model answers.
        service.resetConversationHistory();
        service.setSessionId('b');
        service.resetConversationHistory();
        answer.resolve({ content: ANSWER });

        expect(await pending).toBeNull();
        expect(summaryRepository.saveSummary).toHaveBeenCalledTimes(1);
        expect(summaryRepository.saveSummary).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'a', text: ANSWER }));
        expect(service.getCurrentAnalysisData()).toMatchObject({ previousResult: null, history: [] });
    });

    it('is kept and shown when its session ended and no other began', async () => {
        const { pending } = await startAnalysis();
        service.resetConversationHistory();   // what closing a session does
        answer.resolve({ content: ANSWER });

        const data = await pending;
        expect(data.topic.header).toContain('Pricing changes');
        expect(summaryRepository.saveSummary).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'a' }));
    });
});

describe('a summary that arrives in time', () => {
    it('is saved to the live session and kept for the next analysis', async () => {
        const { pending } = await startAnalysis();
        answer.resolve({ content: ANSWER });

        const data = await pending;
        expect(sessionRepository.touch).toHaveBeenCalledWith('a');
        expect(summaryRepository.saveSummary).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'a', tldr: 'Tiers launch in March', model: 'test-model',
        }));
        expect(service.getCurrentAnalysisData().previousResult).toBe(data);
    });

    it('waits for the save, and survives a database that refuses it', async () => {
        summaryRepository.saveSummary.mockRejectedValue(new Error('database is closed'));
        const { pending } = await startAnalysis();
        answer.resolve({ content: ANSWER });

        expect((await pending).topic.header).toContain('Pricing changes');
        expect(console.error).toHaveBeenCalledWith('[DB] Failed to save summary:', expect.any(Error));
    });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run test/listenServiceFinish.test.mjs test/summaryLateResult.test.mjs`
Expected: FAIL, `Tests  11 failed | 5 passed (16)`: 9 of the 12 tests in `listenServiceFinish` and 2 of the 4 in `summaryLateResult`.

- [ ] **Step 3: Add the requires, the timeout and the pending-saves field**

In `src/features/listen/listenService.js`, find:

```js
const sttRepository = require('./stt/repositories');
```

Replace with:

```js
const sttRepository = require('./stt/repositories');
const summaryRepository = require('./summary/repositories');
const { topicFromSummaryText, isPlaceholderTitle } = require('../export/sessionMarkdown');
```

In `src/features/listen/listenService.js`, find:

```js
class ListenService {
```

Replace with:

```js
// How long closing a session waits for the auto-export before moving on.
const FINISH_EXPORT_TIMEOUT_MS = 3000;

class ListenService {
```

In `src/features/listen/listenService.js`, find:

```js
        this.isInitializingSession = false;
        this.captureFailing = false;
```

Replace with:

```js
        this.isInitializingSession = false;
        this.captureFailing = false;
        // Settles once every completed turn so far is in the database; closeSession waits for it.
        this.turnSaves = Promise.resolve();
```

- [ ] **Step 4: Carry the turn times from the STT callback to the repository**

In `src/features/listen/listenService.js`, find:

```js
            onTranscriptionComplete: (speaker, text) => {
                this.handleTranscriptionComplete(speaker, text);
            },
```

Replace with:

```js
            onTranscriptionComplete: (speaker, text, timing) => {
                const save = this.handleTranscriptionComplete(speaker, text, timing).catch(error => {
                    console.error('[ListenService] Failed to handle a completed turn:', error);
                });
                // Every save so far, as one promise with no value: it stays flat however long the meeting.
                this.turnSaves = Promise.all([this.turnSaves, save]).then(() => {});
            },
```

In `src/features/listen/listenService.js`, find:

```js
    async handleTranscriptionComplete(speaker, text) {
```

Replace with:

```js
    async handleTranscriptionComplete(speaker, text, timing) {
```

In `src/features/listen/listenService.js`, find:

```js
        await this.saveConversationTurn(speaker, text);
```

Replace with:

```js
        await this.saveConversationTurn(speaker, text, timing);
```

In `src/features/listen/listenService.js`, find:

```js
    async saveConversationTurn(speaker, transcription) {
        if (!this.currentSessionId) {
```

Replace with:

```js
    async saveConversationTurn(speaker, transcription, timing = {}) {
        // Read once: the session can end while the writes below are awaited.
        const sessionId = this.currentSessionId;
        if (!sessionId) {
```

In `src/features/listen/listenService.js`, find:

```js
            await sessionRepository.touch(this.currentSessionId);
            await sttRepository.addTranscript({
                sessionId: this.currentSessionId,
                speaker: speaker,
                text: transcription.trim(),
            });
            console.log(`[DB] Saved transcript for session ${this.currentSessionId}: (${speaker})`);
```

Replace with:

```js
            await sessionRepository.touch(sessionId);
            await sttRepository.addTranscript({
                sessionId,
                speaker: speaker,
                text: transcription.trim(),
                startedAtMs: timing.startedAtMs,
                endedAtMs: timing.endedAtMs,
            });
            console.log(`[DB] Saved transcript for session ${sessionId}: (${speaker})`);
```

- [ ] **Step 5: Make `closeSession` wait for turn saves and call `finishSession`**

In `src/features/listen/listenService.js`, find:

```js
            await this.sttService.closeSessions();
```

Replace with:

```js
            await this.sttService.closeSessions();
            // closeSessions flushes turns still waiting on the debounce. Let them reach the database.
            await this.turnSaves;
```

In `src/features/listen/listenService.js`, find:

```js
            if (this.currentSessionId) {
                await sessionRepository.end(this.currentSessionId);
                console.log(`[DB] Session ${this.currentSessionId} ended.`);
            }
```

Replace with:

```js
            const endedSessionId = this.currentSessionId;
            if (endedSessionId) {
                await sessionRepository.end(endedSessionId);
                console.log(`[DB] Session ${endedSessionId} ended.`);
            }
```

In `src/features/listen/listenService.js`, find:

```js
            console.log('Listen service session closed.');
```

Replace with:

```js
            // Title and auto-export come last and cannot fail the close.
            if (endedSessionId) await this.finishSession(endedSessionId);

            console.log('Listen service session closed.');
```

- [ ] **Step 6: Add `finishSession`**

In `src/features/listen/listenService.js`, find:

```js
    getCurrentSessionData() {
```

Replace with:

```js
    /**
     * After a session ends: give it a real title, then auto-export it.
     * Never throws, and never waits more than FINISH_EXPORT_TIMEOUT_MS for the export.
     */
    async finishSession(sessionId) {
        try {
            const session = await sessionRepository.getById(sessionId);
            if (session && isPlaceholderTitle(session.title)) {
                const summary = await summaryRepository.getSummaryBySessionId(sessionId);
                const topic = topicFromSummaryText(summary && summary.text);
                if (topic) await sessionRepository.updateTitle(sessionId, topic);
            }
        } catch (error) {
            console.error('[ListenService] Could not title the session:', error);
        }

        let timer = null;
        try {
            // Required here, not at the top: exportService pulls in the settings service.
            const exportService = require('../export/exportService');
            const timeout = new Promise(resolve => {
                timer = setTimeout(() => resolve({ success: false, error: 'timeout' }), FINISH_EXPORT_TIMEOUT_MS);
            });
            const result = await Promise.race([exportService.autoExport(sessionId), timeout]);
            if (result && result.success) console.log(`[ListenService] Session exported to ${result.path}`);
            else if (result && result.error === 'timeout') console.warn('[ListenService] Auto-export is taking too long; not waiting for it.');
        } catch (error) {
            console.error('[ListenService] Auto-export failed:', error);
        } finally {
            clearTimeout(timer);
        }
    }

    getCurrentSessionData() {
```

- [ ] **Step 7: Save a summary to the session it was made for**

All five edits are inside `makeOutlineAndRequests`. The first keeps the session id and the previous analysis the request starts with; the others use those two values in place of `this.currentSessionId` and `this.previousAnalysisResult`, wait for the save, and stop when another session is live.

In `src/features/listen/summary/summaryService.js`, find:

```js
        const recentConversation = this.formatConversationForPrompt(conversationTexts, maxTurns);
```

Replace with:

```js
        const recentConversation = this.formatConversationForPrompt(conversationTexts, maxTurns);
        // The session this analysis is for. It can end, and another begin, before the model answers.
        const sessionId = this.currentSessionId;
        const previous = this.previousAnalysisResult;
```

In `src/features/listen/summary/summaryService.js`, find:

```js
            if (this.currentSessionId) {
                await sessionRepository.touch(this.currentSessionId);
            }
```

Replace with:

```js
            if (sessionId) {
                await sessionRepository.touch(sessionId);
            }
```

In `src/features/listen/summary/summaryService.js`, find:

```js
            const structuredData = this.parseResponseText(responseText, this.previousAnalysisResult);
```

Replace with:

```js
            const structuredData = this.parseResponseText(responseText, previous);
```

In `src/features/listen/summary/summaryService.js`, find:

```js
            if (this.currentSessionId) {
                try {
                    summaryRepository.saveSummary({
                        sessionId: this.currentSessionId,
```

Replace with:

```js
            if (sessionId) {
                try {
                    await summaryRepository.saveSummary({
                        sessionId,
```

In `src/features/listen/summary/summaryService.js`, find:

```js
                    console.error('[DB] Failed to save summary:', err);
                }
            }
```

Replace with:

```js
                    console.error('[DB] Failed to save summary:', err);
                }
            }
            // Another session is live by now. This summary is saved above with its own
            // session, and nothing of it may reach the new one.
            if (sessionId !== this.currentSessionId) return null;
```

- [ ] **Step 8: Run the tests to verify they pass**

Run: `npx vitest run test/listenServiceFinish.test.mjs test/summaryLateResult.test.mjs test/listenServiceCapture.test.mjs`
Expected: PASS, `Test Files  3 passed (3)`, `Tests  20 passed (20)`

- [ ] **Step 9: Commit**

```bash
git add src/features/listen/listenService.js src/features/listen/summary/summaryService.js test/listenServiceFinish.test.mjs test/summaryLateResult.test.mjs
git commit -m "Listen: when a session closes, save pending turns, title it from the summary topic and auto-export it" -m "The export is awaited for at most 3 seconds, so Stop and quit cannot hang on a slow folder, and a quit cannot beat the write. A summary that arrives late is saved to the session it was made for." -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 8: Palette-only commands (`PALETTE_COMMANDS`)

**Files:**
- Modify: `src/features/shortcuts/actions.js` (has the user's uncommitted edits)
- Modify: `test/shortcutActions.test.mjs` (has the user's uncommitted edits)

Every row in `ACTIONS` must have a `Cmd+`/`Ctrl+` default and gets a global shortcut, which takes that key from every other app. The export commands do not deserve a global key, so they go in a separate list that only the palette reads. `defaultKeybinds` and `shortcutRows` read `ACTIONS` and therefore never see them. Task 9 keeps their handlers away from global shortcut registration.

- [ ] **Step 1: Snapshot both files before touching them**

The snapshots are what lets Step 6 stage this task's lines without the user's.

```bash
SNAP="${TMPDIR:-/tmp}/epsilon-export-plan"; mkdir -p "$SNAP"
cp src/features/shortcuts/actions.js "$SNAP/actions.js.before"
cp test/shortcutActions.test.mjs "$SNAP/shortcutActions.test.mjs.before"
```

- [ ] **Step 2: Write the failing tests**

Add this to the end of `test/shortcutActions.test.mjs`, after a blank line. It uses `paletteItems`, `defaultKeybinds`, `filterActions`, `ACTIONS` and `require`, which the file already has at the top.

```js
describe('palette-only commands', () => {
    const { PALETTE_COMMANDS, shortcutRows } = require('../src/features/shortcuts/actions');

    it('are listed in the palette after every action, with no accelerator', () => {
        // A keybind stored under a command's id must not show up as its accelerator.
        const items = paletteItems({ copySessionMarkdown: 'Cmd+Shift+M', exportSession: 'Cmd+Shift+E' });
        expect(items.slice(0, -2).map(i => i.id)).toEqual(ACTIONS.filter(a => a.inPalette !== false).map(a => a.id));
        expect(items.slice(-2)).toEqual([
            { id: 'copySessionMarkdown', label: 'Copy session as Markdown', accelerator: '', feedback: true },
            { id: 'exportSession', label: 'Export session to folder', accelerator: '', feedback: true },
        ]);
    });

    it('have no default keybind and no row in the shortcut editor', () => {
        for (const platform of ['darwin', 'win32']) {
            const defaults = defaultKeybinds(platform);
            const rows = shortcutRows({}, platform).map(r => r.id);
            for (const command of PALETTE_COMMANDS) {
                expect(defaults).not.toHaveProperty(command.id);
                expect(rows).not.toContain(command.id);
            }
        }
    });

    it('do not reuse an action id', () => {
        const ids = [...ACTIONS, ...PALETTE_COMMANDS].map(a => a.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('can be found by typing', () => {
        expect(filterActions(paletteItems(), 'export').map(i => i.id)).toEqual(['exportSession']);
        expect(filterActions(paletteItems(), 'markdown').map(i => i.id)).toEqual(['copySessionMarkdown']);
    });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run test/shortcutActions.test.mjs`
Expected: FAIL with 4 failed tests, all under `palette-only commands`, one of them `TypeError: PALETTE_COMMANDS is not iterable`. Every other test in the file passes (`Tests  4 failed | 12 passed (16)` on 2026-12-20).

- [ ] **Step 4: Add the list, list it in the palette, export it**

In `src/features/shortcuts/actions.js`, find:

```js
 * this table so they can never drift apart.
```

Replace with:

```js
 * this table so they can never drift apart. The palette also lists
 * PALETTE_COMMANDS, below, which have no shortcut.
```

In `src/features/shortcuts/actions.js`, find:

```js
function platformKey(platform) {
```

Replace with:

```js
/**
 * Commands that exist only in the palette. They are not rows of ACTIONS: they
 * have no default keybind and no row in the shortcut editor, and
 * shortcutsService never registers a global shortcut for one.
 * `feedback: true` keeps the palette open to show what the command did.
 *
 * @typedef {object} PaletteCommand
 * @property {string} id
 * @property {string} label
 * @property {boolean} [feedback=false]
 */

/** @type {PaletteCommand[]} */
const PALETTE_COMMANDS = [
    { id: 'copySessionMarkdown', label: 'Copy session as Markdown', feedback: true },
    { id: 'exportSession',       label: 'Export session to folder', feedback: true },
];

function platformKey(platform) {
```

In `src/features/shortcuts/actions.js`, find:

```js
 * Rows for the palette: table order, palette-visible actions only, with the
 * accelerator the user currently has bound (falling back to nothing).
 * @param {Record<string,string>} keybinds  id -> accelerator
 */
function paletteItems(keybinds = {}) {
    return ACTIONS
        .filter(a => a.inPalette !== false)
        .map(a => ({ id: a.id, label: a.label, accelerator: keybinds[a.id] || '' }));
```

Replace with:

```js
 * Rows for the palette: the palette-visible actions in table order, each with
 * the accelerator the user currently has bound (falling back to nothing), then
 * the palette-only commands, which never have one.
 * @param {Record<string,string>} keybinds  id -> accelerator
 * @returns {{ id: string, label: string, accelerator: string, feedback?: boolean }[]}
 */
function paletteItems(keybinds = {}) {
    const actions = ACTIONS
        .filter(a => a.inPalette !== false)
        .map(a => ({ id: a.id, label: a.label, accelerator: keybinds[a.id] || '' }));
    const commands = PALETTE_COMMANDS
        .map(c => ({ id: c.id, label: c.label, accelerator: '', feedback: Boolean(c.feedback) }));
    return [...actions, ...commands];
```

In `src/features/shortcuts/actions.js`, find:

```js
module.exports = { ACTIONS, CORE_ORDER, defaultKeybinds, migrateKeybinds, shortcutRows, labelFor, paletteItems, filterActions };
```

Replace with:

```js
module.exports = { ACTIONS, PALETTE_COMMANDS, CORE_ORDER, defaultKeybinds, migrateKeybinds, shortcutRows, labelFor, paletteItems, filterActions };
```

- [ ] **Step 5: Run the shortcut tests to verify they pass**

Run: `npx vitest run test/shortcutActions.test.mjs test/shortcutParity.test.mjs test/shortcutEditor.test.mjs`
Expected: PASS, `Test Files  3 passed (3)`, `Tests  47 passed (47)`

- [ ] **Step 6: Stage only this task's lines, check, commit**

```bash
SNAP="${TMPDIR:-/tmp}/epsilon-export-plan"
diff -u --label a/src/features/shortcuts/actions.js --label b/src/features/shortcuts/actions.js "$SNAP/actions.js.before" src/features/shortcuts/actions.js | git apply --cached -
diff -u --label a/test/shortcutActions.test.mjs --label b/test/shortcutActions.test.mjs "$SNAP/shortcutActions.test.mjs.before" test/shortcutActions.test.mjs | git apply --cached -
git diff --cached --stat
git diff --cached | grep -c "resumeChat"
```

Expected: the stat lists exactly `src/features/shortcuts/actions.js` and `test/shortcutActions.test.mjs`, and the last line is `0`.

If `git apply` prints an error, nothing was staged. It means an uncommitted edit of the user's sits within three lines of this task's change. Stop and tell the user; do not work around it.

```bash
git commit -m "Shortcuts: palette-only commands for copying and exporting a session" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
git status --short -- src/features/shortcuts/actions.js test/shortcutActions.test.mjs
```

Expected: both files still show ` M`. What remains unstaged is the user's own work.

---

### Task 9: Command handlers and a result from `runAction`

**Files:**
- Modify: `src/features/shortcuts/shortcutsService.js` (has the user's uncommitted edits)
- Test: `test/shortcutsRunAction.test.mjs`

`runAction(id)` is what the palette calls over IPC. Today it discards whatever the handler returns and answers `{ success: true }`. The two new handlers return `{ success, message }` from `exportService`, and `runAction` now hands that back so the palette can show it. `exportService` and `listenService` are required inside the handlers: `shortcutsService` is loaded while `windowManager` is still loading, before either of them can load.

The handlers go in a new method, `getCommandHandler`, not in `getActionHandler`. `registerShortcuts` walks every keybind in the store and registers a global shortcut for each id that `getActionHandler` knows. A keybind stored under a command's id (a hand edit, or a version of the app that bound it) would otherwise take that key from every other app, with no row in the shortcut editor to see or clear it.

- [ ] **Step 1: Snapshot the file before touching it**

```bash
SNAP="${TMPDIR:-/tmp}/epsilon-export-plan"; mkdir -p "$SNAP"
cp src/features/shortcuts/shortcutsService.js "$SNAP/shortcutsService.js.before"
```

- [ ] **Step 2: Write the failing test**

```js
// test/shortcutsRunAction.test.mjs
// shortcutsService loads electron, its repository and the ask service at
// require time, and requires the export and listen services when a palette
// command runs. All are seeded into the CJS cache first. The actions table is
// the real one.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const globalShortcut = { register: vi.fn(() => true), unregisterAll: vi.fn(), isRegistered: vi.fn(() => true) };
const shortcutsRepository = { getAllKeybinds: vi.fn(async () => []), upsertKeybinds: vi.fn(async () => {}) };
const askService = { startNewChat: vi.fn(async () => {}) };
const exportService = { copyCurrentSession: vi.fn(), exportCurrentSession: vi.fn() };
const listenService = { currentSessionId: 'live-1' };

stub('electron', { globalShortcut, screen: { getAllDisplays: () => [] } });
stub('../src/features/shortcuts/repositories', shortcutsRepository);
stub('../src/features/ask/askService', askService);
stub('../src/features/export/exportService', exportService);
stub('../src/features/listen/listenService', listenService);

const shortcutsService = require('../src/features/shortcuts/shortcutsService');
const { defaultKeybinds } = require('../src/features/shortcuts/actions');

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    listenService.currentSessionId = 'live-1';
    shortcutsService.windowPool = null;
});

describe('shortcutsService.runAction', () => {
    it('copies the live session and hands back what the export service said', async () => {
        exportService.copyCurrentSession.mockResolvedValue({ success: true, message: 'Copied: 2026-12-20 Pricing changes' });
        expect(await shortcutsService.runAction('copySessionMarkdown')).toEqual({ success: true, message: 'Copied: 2026-12-20 Pricing changes' });
        expect(exportService.copyCurrentSession).toHaveBeenCalledWith('live-1');
    });

    it('exports the live session when there is one', async () => {
        exportService.exportCurrentSession.mockResolvedValue({ success: true, message: 'Saved: 2026-12-20 Pricing changes.md' });
        expect(await shortcutsService.runAction('exportSession')).toEqual({ success: true, message: 'Saved: 2026-12-20 Pricing changes.md' });
        expect(exportService.exportCurrentSession).toHaveBeenCalledWith('live-1');
    });

    it('copies with no live session by passing null', async () => {
        listenService.currentSessionId = null;
        exportService.copyCurrentSession.mockResolvedValue({ success: false, message: 'No session to export yet' });
        await shortcutsService.runAction('copySessionMarkdown');
        expect(exportService.copyCurrentSession).toHaveBeenCalledWith(null);
    });

    it('exports with no live session by passing null, so the latest one is used', async () => {
        listenService.currentSessionId = null;
        exportService.exportCurrentSession.mockResolvedValue({ success: false, message: 'Choose an export folder in Preferences first' });
        expect(await shortcutsService.runAction('exportSession')).toEqual({ success: false, message: 'Choose an export folder in Preferences first' });
        expect(exportService.exportCurrentSession).toHaveBeenCalledWith(null);
    });

    it('reports plain success when the handler returns nothing, or something that is not a result', async () => {
        expect(await shortcutsService.runAction('newChat')).toEqual({ success: true });
        askService.startNewChat.mockResolvedValueOnce(true);
        expect(await shortcutsService.runAction('newChat')).toEqual({ success: true });
        askService.startNewChat.mockResolvedValueOnce({ resumed: true });
        expect(await shortcutsService.runAction('newChat')).toEqual({ success: true });
        expect(askService.startNewChat).toHaveBeenCalledTimes(3);
    });

    it('hands back a failure that an action reports', async () => {
        askService.startNewChat.mockResolvedValueOnce({ success: false, error: 'No model is configured' });
        expect(await shortcutsService.runAction('newChat')).toEqual({ success: false, error: 'No model is configured' });
    });

    it('reports an unknown id and a handler that throws', async () => {
        expect(await shortcutsService.runAction('nope')).toEqual({ success: false, error: 'Unknown action: nope' });
        exportService.copyCurrentSession.mockRejectedValue(new Error('boom'));
        expect(await shortcutsService.runAction('copySessionMarkdown')).toEqual({ success: false, error: 'boom' });
    });
});

describe('shortcutsService: a palette-only command and global shortcuts', () => {
    it('has no action handler, which is what registration goes by', () => {
        expect(shortcutsService.getActionHandler('copySessionMarkdown')).toBeNull();
        expect(shortcutsService.getActionHandler('exportSession')).toBeNull();
        expect(shortcutsService.getActionHandler('newChat')).toBeTypeOf('function');
    });

    it('gets no global shortcut, even when a keybind is stored under its id', async () => {
        // Rows like these can only come from a hand edit or another version of the app.
        shortcutsRepository.getAllKeybinds.mockResolvedValueOnce([
            { action: 'copySessionMarkdown', accelerator: 'Ctrl+Alt+Shift+F11' },
            { action: 'exportSession', accelerator: 'Ctrl+Alt+Shift+F12' },
        ]);
        const header = { isDestroyed: () => false, isVisible: () => true, webContents: { send() {} } };
        shortcutsService.windowPool = new Map([['header', header]]);

        await shortcutsService.registerShortcuts();

        const registered = globalShortcut.register.mock.calls.map(([accelerator]) => accelerator);
        expect(registered).toContain(defaultKeybinds(process.platform).newChat);
        expect(registered).not.toContain('Ctrl+Alt+Shift+F11');
        expect(registered).not.toContain('Ctrl+Alt+Shift+F12');
    });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run test/shortcutsRunAction.test.mjs`
Expected: FAIL, `Tests  6 failed | 3 passed (9)`. Three tests pass already. `reports plain success when the handler returns nothing…` does because `runAction` answers `{ success: true }` to everything today. The two under `a palette-only command and global shortcuts` do because no handler exists yet; they are there to fail if the handlers are ever added to `getActionHandler`.

- [ ] **Step 4: Add the two handlers and return their result**

In `src/features/shortcuts/shortcutsService.js`, find:

```js
     * Used both for global shortcut registration and for the command palette.
     */
```

Replace with:

```js
     * Used both for global shortcut registration and for the command palette.
     * Whatever has a case here can be given a global shortcut. A palette-only
     * command belongs in getCommandHandler.
     */
```

In `src/features/shortcuts/shortcutsService.js`, find:

```js
    /** Run an action by id (used by the command palette). */
    async runAction(id) {
        const handler = this.getActionHandler(id);
```

Replace with:

```js
    /**
     * Returns the closure for a palette-only command, or null. These are kept
     * out of getActionHandler on purpose: registerShortcuts gives a global
     * shortcut to every stored keybind that getActionHandler knows, and a
     * palette-only command must never get one. Both services are required
     * here, not at the top: exportService loads settingsService, which needs
     * windowManager, and windowManager is still loading when it requires
     * this module.
     */
    getCommandHandler(id) {
        switch (id) {
            case 'copySessionMarkdown':
                return () => {
                    const exportService = require('../export/exportService');
                    const listenService = require('../listen/listenService');
                    return exportService.copyCurrentSession(listenService.currentSessionId);
                };
            case 'exportSession':
                return () => {
                    const exportService = require('../export/exportService');
                    const listenService = require('../listen/listenService');
                    return exportService.exportCurrentSession(listenService.currentSessionId);
                };
            default:
                return null;
        }
    }

    /** Run an action or a palette-only command by id (used by the command palette). */
    async runAction(id) {
        const handler = this.getActionHandler(id) || this.getCommandHandler(id);
```

In `src/features/shortcuts/shortcutsService.js`, find:

```js
            await handler();
            return { success: true };
```

Replace with:

```js
            // A command that reports back returns { success, message }; the palette shows it.
            const result = await handler();
            if (result && typeof result === 'object' && typeof result.success === 'boolean') return result;
            return { success: true };
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run test/shortcutsRunAction.test.mjs`
Expected: PASS, `Tests  9 passed (9)`

- [ ] **Step 6: Stage only this task's lines, check, commit**

```bash
SNAP="${TMPDIR:-/tmp}/epsilon-export-plan"
diff -u --label a/src/features/shortcuts/shortcutsService.js --label b/src/features/shortcuts/shortcutsService.js "$SNAP/shortcutsService.js.before" src/features/shortcuts/shortcutsService.js | git apply --cached -
git add test/shortcutsRunAction.test.mjs
git diff --cached --stat
git diff --cached | grep -c "resumeChat"
```

Expected: the stat lists exactly `src/features/shortcuts/shortcutsService.js` and `test/shortcutsRunAction.test.mjs`, and the last line is `0`. If `git apply` prints an error, stop and tell the user, as in Task 8.

```bash
git commit -m "Shortcuts: run the two export commands and return what they report" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 10: The palette shows what a command did

**Files:**
- Create: `src/features/shortcuts/paletteFeedback.js`
- Modify: `src/ui/palette/PaletteView.js`
- Test: `test/paletteFeedback.test.mjs`

Today the palette closes first and runs the action second, so an action has nowhere to report. For an item with `feedback: true` it now runs the action first, replaces the list with one line for 1.2 seconds, then closes; a key closes it sooner. Other items behave exactly as before. When the keybinds change while the palette is open, a command's row is left as it is: a keybind stored under a command's id is never drawn as its key. The overlay has no toast, and a system notification would show on a shared screen, which is why the line lives in the palette.

A command can take seconds: an export waits up to 5 for a slow folder. While it runs, a second Enter does nothing. Escape closes the palette and stops the wait: the answer is dropped when it arrives, and it can never be shown as the result of a later command. So a command that never answers cannot keep the palette busy past a close.

While the line shows, Escape closes the palette at once. Any other key does after the first quarter of a second, so the second Enter of a double press cannot hide the line unread; a modifier or an auto-repeat never closes it. Closing puts the palette back to an empty search before its window hides.

There is no DOM test harness in this repository, so `PaletteView.js` itself is covered by the build in Step 6 and the manual check in Task 13. The wording, the bookkeeping of which command is still waited for, the rule for which key closes the line, and the rule that a command never shows a key live in a pure helper, which is tested.

- [ ] **Step 1: Write the failing test**

```js
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { feedbackText, createRunTracker, dismissesNotice, applyKeybinds } = require('../src/features/shortcuts/paletteFeedback');

describe('feedbackText', () => {
    it('prefers the message, then the error', () => {
        expect(feedbackText({ success: true, message: 'Copied: 2026-12-20 Pricing changes' })).toBe('Copied: 2026-12-20 Pricing changes');
        expect(feedbackText({ success: false, message: 'No session to export yet' })).toBe('No session to export yet');
        expect(feedbackText({ success: false, error: 'Unknown action: nope' })).toBe('Unknown action: nope');
    });

    it('never shows an empty line', () => {
        expect(feedbackText({ success: true })).toBe('Done');
        expect(feedbackText({ success: false })).toBe('Something went wrong');
        expect(feedbackText(null)).toBe('Something went wrong');
        expect(feedbackText(undefined)).toBe('Something went wrong');
    });
});

describe('createRunTracker', () => {
    it('is busy from the start of a command until its answer, and an answer counts once', () => {
        const runs = createRunTracker();
        expect(runs.busy).toBe(false);
        const ticket = runs.begin();
        expect(runs.busy).toBe(true);
        expect(runs.settle(ticket)).toBe(true);
        expect(runs.busy).toBe(false);
        expect(runs.settle(ticket)).toBe(false);
    });

    it('is free again after a close, even if the command never answers', () => {
        const runs = createRunTracker();
        runs.begin(); // this one never answers
        runs.reset(); // the palette closed
        expect(runs.busy).toBe(false);
        const next = runs.begin();
        expect(runs.settle(next)).toBe(true);
    });

    it('drops an answer that arrives after a close, or after a newer command began', () => {
        const runs = createRunTracker();
        const first = runs.begin();
        runs.reset();
        expect(runs.settle(first)).toBe(false);
        const second = runs.begin();
        expect(runs.settle(first)).toBe(false);
        expect(runs.busy).toBe(true); // the second is still waited for
        expect(runs.settle(second)).toBe(true);
        expect(runs.settle(undefined)).toBe(false);
        expect(runs.settle(0)).toBe(false);
    });
});

describe('dismissesNotice', () => {
    it('closes on Escape at once, and on any other key after the first moment', () => {
        expect(dismissesNotice({ key: 'Escape' }, 0)).toBe(true);
        expect(dismissesNotice({ key: 'Enter' }, 0)).toBe(false);
        expect(dismissesNotice({ key: 'Enter' }, 249)).toBe(false);
        expect(dismissesNotice({ key: 'Enter' }, 250)).toBe(true);
        expect(dismissesNotice({ key: 'a' }, 600)).toBe(true);
    });

    it('ignores a key that is only held: a modifier, or an auto-repeat', () => {
        for (const key of ['Shift', 'Meta', 'Control', 'Alt']) expect(dismissesNotice({ key }, 600)).toBe(false);
        expect(dismissesNotice({ key: 'Enter', repeat: true }, 600)).toBe(false);
        expect(dismissesNotice({}, 600)).toBe(false);
        expect(dismissesNotice(undefined, 600)).toBe(false);
    });
});

describe('applyKeybinds', () => {
    const items = [
        { id: 'newChat', label: 'New chat', accelerator: 'Cmd+N' },
        { id: 'exportSession', label: 'Export session to folder', accelerator: '', feedback: true },
        { id: 'quietCommand', label: 'A command that reports nothing', accelerator: '', feedback: false },
    ];

    it('draws a stored keybind on an action and never on a command', () => {
        const next = applyKeybinds(items, { newChat: 'Cmd+Shift+N', exportSession: 'Cmd+E', quietCommand: 'Cmd+J' });
        expect(next[0].accelerator).toBe('Cmd+Shift+N');
        expect(next[1]).toBe(items[1]);
        expect(next[2]).toBe(items[2]);
        expect(next.map(item => item.accelerator)).toEqual(['Cmd+Shift+N', '', '']);
    });

    it('keeps the key an action has when none is stored, and the items when there are no keybinds', () => {
        expect(applyKeybinds(items, {})[0].accelerator).toBe('Cmd+N');
        expect(applyKeybinds(items, null)).toBe(items);
        expect(applyKeybinds(items, undefined)).toBe(items);
    });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/paletteFeedback.test.mjs`
Expected: FAIL with `Error: Cannot find module '../src/features/shortcuts/paletteFeedback'`

- [ ] **Step 3: Write the helper**

```js
/**
 * The palette's rules for a command that reports back, kept out of the view
 * so they are tested: the line to show, which command is still waited for,
 * which key closes the line, and that a command never shows a key.
 *
 * Pure. Plain CommonJS: the renderer bundle and the tests both load it.
 */

/**
 * The line the palette shows after a command that reports back.
 *
 * @param {{success?: boolean, message?: string, error?: string}|null|undefined} result  what `shortcut:runAction` returned
 * @returns {string}
 */
function feedbackText(result) {
    if (result && typeof result.message === 'string' && result.message) return result.message;
    if (result && typeof result.error === 'string' && result.error) return result.error;
    return result && result.success ? 'Done' : 'Something went wrong';
}

/**
 * Keeps track of the one command the palette is waiting for.
 *
 * A command can take seconds, and its answer can arrive after the palette
 * has closed or been opened again. `begin()` hands out a ticket.
 * `settle(ticket)` is true only if that command is still the one waited for.
 * `reset()`, called whenever the palette closes or loads, stops the wait.
 * So a command that never answers cannot keep the palette busy past a close,
 * and a late answer is never shown as the result of a newer command.
 *
 * The view asks `busy` before it begins a command. `begin()` while one is
 * waited for stops the wait for the older one.
 */
function createRunTracker() {
    let last = 0; // the newest ticket handed out
    let awaited = 0; // the ticket still waited for, 0 for none
    return {
        /** True while a command is waited for. */
        get busy() {
            return awaited !== 0;
        },
        begin() {
            awaited = ++last;
            return awaited;
        },
        settle(ticket) {
            if (!ticket || ticket !== awaited) return false;
            awaited = 0;
            return true;
        },
        reset() {
            awaited = 0;
        },
    };
}

/** Keys that are held, not pressed: on their own they ask for nothing. */
const HELD_KEYS = new Set(['Shift', 'Meta', 'Control', 'Alt', 'AltGraph', 'CapsLock', 'Fn']);

/** How long a fresh line ignores keys, so the second Enter of a double press cannot hide it unread. */
const NOTICE_GRACE_MS = 250;

/**
 * Whether a key press closes the palette while it shows a result.
 *
 * Escape always does. Any other key does too, except a key that is only held
 * (a modifier, an auto-repeat) and a key pressed in the first moment of the
 * line.
 *
 * @param {{key?: string, repeat?: boolean}|null|undefined} event  the keydown event
 * @param {number} shownForMs  how long the line has been on screen
 * @returns {boolean}
 */
function dismissesNotice(event, shownForMs) {
    const key = event && event.key;
    if (key === 'Escape') return true;
    if (!key || HELD_KEYS.has(key) || event.repeat) return false;
    return shownForMs >= NOTICE_GRACE_MS;
}

/**
 * The palette's items with the stored keybinds drawn on them. A palette-only
 * command (it carries `feedback`) never has a key, whatever is stored under
 * its id.
 *
 * @param {Array<{id: string, accelerator: string}>} items
 * @param {Object<string, string>|null|undefined} keybinds  accelerators by action id
 * @returns {Array<{id: string, accelerator: string}>}
 */
function applyKeybinds(items, keybinds) {
    if (!keybinds) return items;
    return items.map(item => ('feedback' in item ? item : { ...item, accelerator: keybinds[item.id] || item.accelerator }));
}

module.exports = { feedbackText, createRunTracker, dismissesNotice, applyKeybinds };
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run test/paletteFeedback.test.mjs`
Expected: PASS, `Tests  9 passed (9)`

- [ ] **Step 5: Show the result in `PaletteView.js`**

In `src/ui/palette/PaletteView.js`, find:

```js
import { accelGlyphs } from '../../features/shortcuts/accelerator.js';
```

Replace with:

```js
import { accelGlyphs } from '../../features/shortcuts/accelerator.js';
import { feedbackText, createRunTracker, dismissesNotice, applyKeybinds } from '../../features/shortcuts/paletteFeedback.js';
```

In `src/ui/palette/PaletteView.js`, find:

```js
/** The command palette: one search field over the shortcut table. */
```

Replace with:

```js
/** How long the result of a command stays on screen before the palette closes. */
const NOTICE_MS = 1200;

/** The command palette: one search field over the shortcut table. */
```

In `src/ui/palette/PaletteView.js`, find:

```js
        .empty { padding: 20px; text-align: center; font-size: 13px; color: var(--text-2); }
```

Replace with:

```js
        .empty { padding: 20px; text-align: center; font-size: 13px; color: var(--text-2); }
        .notice { padding: 20px; text-align: center; font-size: 13px; color: var(--text); overflow-wrap: anywhere; }
```

In `src/ui/palette/PaletteView.js`, find:

```js
        selectedIndex: { type: Number, state: true },
    };
```

Replace with:

```js
        selectedIndex: { type: Number, state: true },
        notice: { type: String, state: true },
    };
```

In `src/ui/palette/PaletteView.js`, find:

```js
        this.selectedIndex = 0;
        this._onLoad = (_event, items) => {
            this.items = Array.isArray(items) ? items : [];
```

Replace with:

```js
        this.selectedIndex = 0;
        this.notice = '';
        this._runs = createRunTracker();
        this._noticeTimer = null;
        this._noticeAt = 0;
        this._onLoad = (_event, items) => {
            this._clearNotice();
            this.items = Array.isArray(items) ? items : [];
```

In `src/ui/palette/PaletteView.js`, find:

```js
            this.items = this.items.map(item => ({ ...item, accelerator: keybinds[item.id] || item.accelerator }));
```

Replace with:

```js
            // A palette-only command never has a key, whatever is stored under its id.
            this.items = applyKeybinds(this.items, keybinds);
```

In `src/ui/palette/PaletteView.js`, find:

```js
        window.removeEventListener('focus', this._onWindowFocus);
    }
```

Replace with:

```js
        window.removeEventListener('focus', this._onWindowFocus);
        this._clearNotice();
    }
```

In `src/ui/palette/PaletteView.js`, find:

```js
    _close() {
        window.api?.palette?.close();
    }

    async _run(item) {
        if (!item) return;
        this._close();
        try {
            await window.api?.palette?.runAction(item.id);
        } catch (error) {
            console.error('[PaletteView] runAction failed:', error);
        }
    }
```

Replace with:

```js
    /** Stops waiting for a command and takes its line off the screen. */
    _clearNotice() {
        clearTimeout(this._noticeTimer);
        this._noticeTimer = null;
        this._runs.reset();
        this.notice = '';
    }

    _close() {
        // A command still running is no longer waited for: its answer has nowhere to show.
        this._clearNotice();
        // Back to an empty search before the window hides, so the next opening cannot start on this one's last frame.
        this.query = '';
        this.selectedIndex = 0;
        window.api?.palette?.close();
    }

    async _run(item) {
        if (!item || this.notice || this._runs.busy) return;
        if (!item.feedback) {
            this._close();
            try {
                await window.api?.palette?.runAction(item.id);
            } catch (error) {
                console.error('[PaletteView] runAction failed:', error);
            }
            return;
        }
        // A command that reports back: stay open just long enough to show what it did.
        const ticket = this._runs.begin();
        let result = null;
        try {
            result = await window.api?.palette?.runAction(item.id);
        } catch (error) {
            console.error('[PaletteView] runAction failed:', error);
        }
        // Dropped if the palette was closed or opened again while the command ran. If the window was hidden
        // some other way (it lost focus), the line is set unseen and the next opening clears it.
        if (!this._runs.settle(ticket)) return;
        this.notice = feedbackText(result);
        this._noticeAt = performance.now();
        this._noticeTimer = setTimeout(() => this._close(), NOTICE_MS);
    }
```

In `src/ui/palette/PaletteView.js`, find:

```js
    _onKeyDown(e) {
        const items = this.visibleItems;
```

Replace with:

```js
    _onKeyDown(e) {
        if (this.notice) {
            // The result is on screen: a key closes it or does nothing, and never reaches the list.
            e.preventDefault();
            if (dismissesNotice(e, performance.now() - this._noticeAt)) this._close();
            return;
        }
        const items = this.visibleItems;
```

In `src/ui/palette/PaletteView.js`, find:

```js
                    ${items.length === 0
                        ? html`<div class="empty">No matching actions</div>`
```

Replace with:

```js
                    ${this.notice
                        ? html`<div class="notice" role="status">${this.notice}</div>`
                        : items.length === 0
                        ? html`<div class="empty">No matching actions</div>`
```

- [ ] **Step 6: Build the renderer**

Run: `node build.js`
Expected: `✅ Renderer builds successful!`

- [ ] **Step 7: Commit**

```bash
git add src/features/shortcuts/paletteFeedback.js test/paletteFeedback.test.mjs src/ui/palette/PaletteView.js
git commit -m "Palette: show what a command did before closing" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 11: Export settings in `settingsService`

**Files:**
- Modify: `src/features/settings/settingsService.js`
- Test: `test/exportSettings.test.mjs`

Settings live in one object per user in the `epsilon-settings` electron-store. `getSettings()` merges stored values over `getDefaultSettings()`, and `saveSettings(partial)` merges a partial in and tells every window with `settings-updated`. `exportLastResult`, which `exportService.autoExport` writes, sits in the same object and has no default.

`setExportSettings` saves the two switches and nothing else. The folder is set only by `chooseExportFolder`, which first checks that it can write there: it writes and removes a probe file before it saves the folder. If macOS is going to ask for access to that folder, it asks now, while the user is in Preferences, and not at the end of a call. The check waits up to 30 seconds, because macOS can hold the write while it asks. When the check fails the page is told why, in the words of `failureText`: a folder that is busy with an export is not a folder that cannot be written to.

`getExportSettings` gives every value its type whatever the settings file holds, `exportLastResult` included, so the page never formats a value of the wrong shape.

When a folder is chosen, `chooseExportFolder` also clears `exportLastResult`. How the last export ended belongs to the old folder, and a failure there must not stay on the page after the user has fixed it.

- [ ] **Step 1: Write the failing test**

```js
// test/exportSettings.test.mjs
// settingsService loads electron, electron-store and several services at
// require time. All are seeded into the CJS cache first, with an in-memory
// store in place of electron-store. Vitest runs each file in its own process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

/** electron-store, reduced to dotted get and set over one object. */
const data = {};
class MemoryStore {
    get(key, fallback) {
        const value = key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), data);
        return value === undefined ? fallback : value;
    }
    set(key, value) {
        const parts = key.split('.');
        const last = parts.pop();
        const node = parts.reduce((n, part) => (n[part] = n[part] || {}), data);
        node[last] = value;
    }
}

const dialog = { showOpenDialog: vi.fn() };
stub('electron', { ipcMain: { handle() {}, on() {} }, BrowserWindow: { getAllWindows: () => [] }, dialog });
stub('electron-store', MemoryStore);
stub('../src/features/common/services/authService', { getCurrentUserId: () => 'u1' });
stub('../src/features/settings/repositories', {});
stub('../src/window/windowManager', { windowPool: new Map(), getStoredApiKey() {}, getStoredProvider() {} });
stub('../src/features/common/services/modelStateService', {});
stub('../src/features/common/services/localAIManager', {});

const settingsService = require('../src/features/settings/settingsService');

let dir;
beforeEach(() => {
    for (const key of Object.keys(data)) delete data[key];
    dialog.showOpenDialog.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-settings-'));
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** The store refuses to write, as it does on a full disk. */
const failTheNextSaves = () => vi.spyOn(MemoryStore.prototype, 'set').mockImplementation(() => { throw new Error('disk full'); });

describe('export settings', () => {
    it('start off, with no folder, and with the transcript included', async () => {
        expect(await settingsService.getExportSettings()).toEqual({
            exportAutoEnabled: false, exportFolder: '', exportIncludeTranscript: true, exportLastResult: null,
        });
    });

    it('save one switch at a time and leave the rest alone', async () => {
        await settingsService.saveSettings({ exportFolder: '/vault' });
        const after = await settingsService.setExportSettings({ exportAutoEnabled: 1 });
        expect(after).toMatchObject({ exportAutoEnabled: true, exportFolder: '/vault', exportIncludeTranscript: true });
        expect((await settingsService.setExportSettings({ exportIncludeTranscript: false })).exportIncludeTranscript).toBe(false);
        expect((await settingsService.getExportSettings()).exportAutoEnabled).toBe(true);
    });

    it('take the folder only from the picker', async () => {
        await settingsService.saveSettings({ exportFolder: '/vault' });
        expect((await settingsService.setExportSettings({ exportFolder: '/anywhere' })).exportFolder).toBe('/vault');
        expect((await settingsService.setExportSettings({ exportFolder: '' })).exportFolder).toBe('/vault');
    });

    it('save nothing for a patch that holds no export switch, or is not an object', async () => {
        const set = vi.spyOn(MemoryStore.prototype, 'set');
        for (const patch of [{}, null, undefined, 'exportAutoEnabled', 7]) {
            expect((await settingsService.setExportSettings(patch)).exportAutoEnabled).toBe(false);
        }
        expect(set).not.toHaveBeenCalled();
    });

    it('say so when a switch cannot be saved', async () => {
        failTheNextSaves();
        await expect(settingsService.setExportSettings({ exportAutoEnabled: true })).rejects.toThrow('disk full');
    });

    it('give every stored value its type, whatever the settings file holds', async () => {
        await settingsService.saveSettings({ exportAutoEnabled: 'true', exportFolder: null, exportIncludeTranscript: 0, exportLastResult: 'oops' });
        expect(await settingsService.getExportSettings()).toEqual({
            exportAutoEnabled: false, exportFolder: '', exportIncludeTranscript: true, exportLastResult: null,
        });
        await settingsService.saveSettings({ exportLastResult: { ok: 'yes', path: 42, at: 'now', extra: true } });
        expect((await settingsService.getExportSettings()).exportLastResult).toEqual({ ok: false, path: '', error: '', at: null });
    });

    it('ignore keys that are not export settings', async () => {
        await settingsService.setExportSettings({ contentProtection: false, exportLastResult: { ok: true } });
        const all = await settingsService.getSettings();
        expect(all.contentProtection).toBe(true);
        expect((await settingsService.getExportSettings()).exportLastResult).toBeNull();
    });

    it('hand back the last result the export service recorded', async () => {
        const last = { ok: true, path: '/vault/a.md', error: '', at: 5 };
        await settingsService.saveSettings({ exportLastResult: last });
        expect((await settingsService.getExportSettings()).exportLastResult).toEqual(last);
    });
});

describe('chooseExportFolder', () => {
    it('saves a folder it can write to', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        expect(await settingsService.chooseExportFolder(null)).toEqual({ folder: dir });
        expect((await settingsService.getExportSettings()).exportFolder).toBe(dir);
        expect(fs.readdirSync(dir)).toEqual([]);
        expect(dialog.showOpenDialog.mock.calls[0][0].properties).toEqual(['openDirectory', 'createDirectory']);
    });

    it('returns null and saves nothing when the picker is cancelled', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
        expect(await settingsService.chooseExportFolder(null)).toBeNull();
        expect((await settingsService.getExportSettings()).exportFolder).toBe('');
    });

    it('reports a folder it can open but not write to, and keeps the old one', async () => {
        await settingsService.saveSettings({ exportFolder: '/old' });
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        fs.chmodSync(dir, 0o500);
        try {
            expect(await settingsService.chooseExportFolder(null)).toEqual({ error: 'Epsilon cannot use that folder: no permission to write to the folder' });
        } finally {
            fs.chmodSync(dir, 0o700);
        }
        expect((await settingsService.getExportSettings()).exportFolder).toBe('/old');
    });

    it('says what is wrong with a folder that is not there', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path.join(dir, 'gone')] });
        expect(await settingsService.chooseExportFolder(null)).toEqual({ error: 'Epsilon cannot use that folder: folder not found' });
        expect((await settingsService.getExportSettings()).exportFolder).toBe('');
    });

    it('stops waiting after 30 seconds for a folder that does not answer', async () => {
        vi.useFakeTimers();
        vi.spyOn(require('fs/promises'), 'stat').mockReturnValue(new Promise(() => {}));
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        let result;
        settingsService.chooseExportFolder(null).then(r => { result = r; });
        await vi.advanceTimersByTimeAsync(29999);
        expect(result).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(result).toEqual({ error: 'Epsilon cannot use that folder: the folder is not answering' });
        expect((await settingsService.getExportSettings()).exportFolder).toBe('');
    });

    it('says so when the folder cannot be saved', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        failTheNextSaves();
        expect(await settingsService.chooseExportFolder(null)).toEqual({ error: 'Epsilon could not save that folder.' });
    });

    it('forgets how the last export ended when a folder is chosen, and only then', async () => {
        const last = { ok: false, path: '', error: 'folder not found', at: 5 };
        await settingsService.saveSettings({ exportLastResult: last });
        dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
        await settingsService.chooseExportFolder(null);
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path.join(dir, 'gone')] });
        await settingsService.chooseExportFolder(null);
        expect((await settingsService.getExportSettings()).exportLastResult).toEqual(last);
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        await settingsService.chooseExportFolder(null);
        expect((await settingsService.getExportSettings()).exportLastResult).toBeNull();
    });

    it('leaves auto-export off when the first folder is chosen, whatever was stored', async () => {
        await settingsService.saveSettings({ exportAutoEnabled: true });
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        await settingsService.chooseExportFolder(null);
        expect(await settingsService.getExportSettings()).toMatchObject({ exportFolder: dir, exportAutoEnabled: false });
        await settingsService.setExportSettings({ exportAutoEnabled: true });
        await settingsService.chooseExportFolder(null);
        expect((await settingsService.getExportSettings()).exportAutoEnabled).toBe(true);
    });

    it('opens the picker at the folder in use', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
        await settingsService.chooseExportFolder(null);
        expect(dialog.showOpenDialog.mock.calls[0][0].defaultPath).toBeUndefined();
        await settingsService.saveSettings({ exportFolder: dir });
        await settingsService.chooseExportFolder(null);
        expect(dialog.showOpenDialog.mock.calls[1][0].defaultPath).toBe(dir);
    });

    it('attaches the picker to the window that asked, unless that window is gone', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
        const parent = { isDestroyed: () => false };
        await settingsService.chooseExportFolder(parent);
        expect(dialog.showOpenDialog.mock.calls[0][0]).toBe(parent);
        await settingsService.chooseExportFolder({ isDestroyed: () => true });
        expect(dialog.showOpenDialog.mock.calls[1][0].title).toBe('Choose an export folder');
    });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/exportSettings.test.mjs`
Expected: FAIL, `Tests  18 failed (18)`, with `TypeError: settingsService.getExportSettings is not a function`

- [ ] **Step 3: Add the defaults, the three functions and their exports**

In `src/features/settings/settingsService.js`, find:

```js
        autoHideOnScreenShare: true
```

Replace with:

```js
        autoHideOnScreenShare: true,
        // Markdown export. Off until the user chooses a folder and turns it on.
        exportAutoEnabled: false,
        exportFolder: '',
        exportIncludeTranscript: true
```

In `src/features/settings/settingsService.js`, find:

```js
async function getAutoUpdateSetting() {
```

Replace with:

```js
// How long the folder picker waits for its write check. Long, because macOS can
// hold the write while it asks the user for access to the folder.
const EXPORT_PROBE_WAIT_MS = 30000;

/** `exportLastResult` in the shape the export service records, or null for anything else. */
function lastExportResult(value) {
    if (!value || typeof value !== 'object') return null;
    return {
        ok: value.ok === true,
        path: typeof value.path === 'string' ? value.path : '',
        error: typeof value.error === 'string' ? value.error : '',
        at: Number.isFinite(value.at) ? value.at : null,
    };
}

/** The export settings the General page shows, plus the last automatic export's outcome. */
async function getExportSettings() {
    const settings = await getSettings();
    return {
        exportAutoEnabled: settings.exportAutoEnabled === true,
        exportFolder: typeof settings.exportFolder === 'string' ? settings.exportFolder : '',
        exportIncludeTranscript: settings.exportIncludeTranscript !== false,
        exportLastResult: lastExportResult(settings.exportLastResult),
    };
}

/**
 * Saves either of the two export switches and returns all the export settings
 * as stored. The folder is not set here: only chooseExportFolder sets it,
 * after checking that it can write there.
 */
async function setExportSettings(patch) {
    const next = {};
    if (patch && typeof patch === 'object') {
        if ('exportAutoEnabled' in patch) next.exportAutoEnabled = Boolean(patch.exportAutoEnabled);
        if ('exportIncludeTranscript' in patch) next.exportIncludeTranscript = Boolean(patch.exportIncludeTranscript);
    }
    if (Object.keys(next).length > 0) {
        const saved = await saveSettings(next);
        if (!saved.success) throw new Error(saved.error || 'Could not save');
    }
    return getExportSettings();
}

/**
 * Folder picker for the export folder. Writes a probe file before saving, so
 * a macOS folder-permission prompt appears now and not at the end of a call.
 * @returns {Promise<null | { folder: string } | { error: string }>}  null when cancelled
 */
async function chooseExportFolder(parentWindow) {
    const { dialog } = require('electron');
    // Required here, not at the top, like the picker: only this function needs them.
    const { probeFolder, within, failureText } = require('../export/exportFiles');
    const current = await getExportSettings();
    const options = {
        title: 'Choose an export folder',
        buttonLabel: 'Choose',
        defaultPath: current.exportFolder || undefined,
        properties: ['openDirectory', 'createDirectory'],
    };
    const result = parentWindow && !parentWindow.isDestroyed()
        ? await dialog.showOpenDialog(parentWindow, options)
        : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths || !result.filePaths[0]) return null;
    const folder = result.filePaths[0];
    try {
        await within(EXPORT_PROBE_WAIT_MS, probeFolder(folder));
    } catch (error) {
        console.warn('[SettingsService] Export folder cannot be used:', error.message);
        return { error: `Epsilon cannot use that folder: ${failureText(error)}` };
    }
    // How the last export ended belongs to the old folder: a failure there says nothing about this one.
    const next = { exportFolder: folder, exportLastResult: null };
    // With no folder nothing was exported, and the page showed the switch off. A stored "on"
    // must not start exporting to the first folder chosen: the user turns it on.
    if (!current.exportFolder) next.exportAutoEnabled = false;
    const saved = await saveSettings(next);
    if (!saved.success) return { error: 'Epsilon could not save that folder.' };
    return { folder };
}

async function getAutoUpdateSetting() {
```

In `src/features/settings/settingsService.js`, find:

```js
    setUseScreenContext,
```

Replace with:

```js
    setUseScreenContext,
    getExportSettings,
    setExportSettings,
    chooseExportFolder,
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run test/exportSettings.test.mjs`
Expected: PASS, `Tests  18 passed (18)`

- [ ] **Step 5: Commit**

```bash
git add src/features/settings/settingsService.js test/exportSettings.test.mjs
git commit -m "Settings: export folder, auto-export and include-transcript, with a folder picker that checks it can write" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 12: IPC, preload and the Export section on the General page

**Files:**
- Create: `src/features/settings/exportCopy.js`
- Modify: `src/bridge/featureBridge.js`
- Modify: `src/preload.js`
- Modify: `src/ui/preferences/GeneralPage.js`
- Test: `test/exportCopy.test.mjs`

The General page is built from `pref-card`, `pref-row`, `pref-toggle`, `pref-button` and `pref-note`. Its toggles are driven by the `SETTING` map: each entry has a `get` and a `set` that returns the stored value. The page reloads on `settings-updated`, so the status line refreshes by itself after an automatic export. Use the icons that exist (`download`, `refresh`, `messageCircle`). Do not add any: `src/ui/preferences/icons.js` has the user's uncommitted edit.

The page has no test of its own, so its rules live in a pure helper, `exportCopy.js`, like `updateCopy.js`:

- `autoExportRow` decides what the auto-export row shows. The switch is on only when a copy will really be saved: with no folder it is off and locked, whatever is stored, and the row says to choose a folder. The last export is shown only while the switch is on, a success as the subtitle and a failure as an error.
- `exportStatusCopy` words the last export. `timeLabel` gives its time, with the day in front when it is not today, so a line read days later does not look like today's.

The Choose… button stays disabled and reads "Choosing…" from the click until the answer: the write check behind the picker can take up to 30 seconds, and the page cannot tell the picker from the check.

- [ ] **Step 1: Write the failing test**

```js
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { exportStatusCopy, autoExportRow, timeLabel } = require('../src/features/settings/exportCopy');

const at1450 = () => '14:50';

afterEach(() => { vi.useRealTimers(); });

describe('exportStatusCopy', () => {
    it('says nothing before the first export, or about a value that is not a result', () => {
        expect(exportStatusCopy(null)).toBeNull();
        expect(exportStatusCopy(undefined)).toBeNull();
        expect(exportStatusCopy('oops')).toBeNull();
    });

    it('names the file and the time of a successful export', () => {
        const last = { ok: true, path: '/Users/me/Vault/2026-12-20 Pricing changes.md', error: '', at: 1 };
        expect(exportStatusCopy(last, at1450)).toEqual({ text: 'Last export: 2026-12-20 Pricing changes.md, 14:50', kind: 'info' });
    });

    it('takes the file name from a Windows path too', () => {
        expect(exportStatusCopy({ ok: true, path: 'C:\\Notes\\a.md', at: 1 }, at1450).text).toBe('Last export: a.md, 14:50');
    });

    it('says "saved" when it has no file name to show', () => {
        expect(exportStatusCopy({ ok: true, path: '', error: '', at: 1 }, at1450).text).toBe('Last export: saved, 14:50');
        expect(exportStatusCopy({ ok: true, path: '/Users/me/Vault/', error: '', at: 1 }, at1450).text).toBe('Last export: saved, 14:50');
    });

    it('reports a failure as an error with its reason', () => {
        const last = { ok: false, path: '', error: 'folder not found', at: 1 };
        expect(exportStatusCopy(last, at1450)).toEqual({ text: 'Last export failed: folder not found, 14:50', kind: 'error' });
        expect(exportStatusCopy({ ok: false }, at1450).text).toBe('Last export failed: unknown error');
    });

    it('does not take a path for a success', () => {
        const last = { ok: false, path: '/Users/me/Vault/a.md', error: '', at: 1 };
        expect(exportStatusCopy(last, at1450)).toEqual({ text: 'Last export failed: unknown error, 14:50', kind: 'error' });
    });

    it('leaves the time out when none was stored', () => {
        expect(exportStatusCopy({ ok: true, path: 'a.md', error: '', at: null }, at1450).text).toBe('Last export: a.md');
        expect(exportStatusCopy({ ok: false, path: '', error: 'the disk is full', at: null }, at1450).text).toBe('Last export failed: the disk is full');
    });

    it('prints the time with timeLabel by default', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 20, 18, 0));
        const at = new Date(2026, 11, 20, 9, 5).getTime();
        expect(exportStatusCopy({ ok: true, path: 'a.md', at }).text).toBe('Last export: a.md, 09:05');
        const dayBefore = new Date(2026, 11, 19, 9, 5).getTime();
        expect(exportStatusCopy({ ok: true, path: 'a.md', at: dayBefore }).text).toBe('Last export: a.md, Dec 19 at 09:05');
    });
});

describe('timeLabel', () => {
    const now = new Date(2026, 11, 20, 18, 0).getTime();

    it('is local HH:mm for a time today', () => {
        expect(timeLabel(new Date(2026, 11, 20, 9, 5).getTime(), now)).toBe('09:05');
        expect(timeLabel(new Date(2026, 11, 20, 0, 0).getTime(), now)).toBe('00:00');
    });

    it('puts the day in front for a time on another day', () => {
        expect(timeLabel(new Date(2026, 11, 19, 23, 59).getTime(), now)).toBe('Dec 19 at 23:59');
        expect(timeLabel(new Date(2026, 0, 3, 14, 50).getTime(), now)).toBe('Jan 3 at 14:50');
    });

    it('adds the year when it is not this year', () => {
        expect(timeLabel(new Date(2025, 11, 20, 9, 5).getTime(), now)).toBe('Dec 20 2025 at 09:05');
    });
});

describe('autoExportRow', () => {
    const HELP = 'Written to the export folder when you stop listening or quit';
    const saved = { ok: true, path: '/Users/me/Vault/a.md', error: '', at: 1 };
    const failed = { ok: false, path: '', error: 'folder not found', at: 1 };
    const locked = { checked: false, disabled: true, subtitle: 'Choose an export folder first', error: '' };

    it('is off and locked until a folder is chosen, whatever is stored', () => {
        expect(autoExportRow({ autoEnabled: false, folder: '', lastResult: null })).toEqual(locked);
        expect(autoExportRow({ autoEnabled: true, folder: '', lastResult: failed }, at1450)).toEqual(locked);
        expect(autoExportRow()).toEqual(locked);
    });

    it('follows the stored switch once there is a folder', () => {
        expect(autoExportRow({ autoEnabled: false, folder: '/vault', lastResult: null })).toEqual({ checked: false, disabled: false, subtitle: HELP, error: '' });
        expect(autoExportRow({ autoEnabled: true, folder: '/vault', lastResult: null })).toEqual({ checked: true, disabled: false, subtitle: HELP, error: '' });
    });

    it('shows the last export while the switch is on: a success as the subtitle, a failure as an error', () => {
        expect(autoExportRow({ autoEnabled: true, folder: '/vault', lastResult: saved }, at1450))
            .toEqual({ checked: true, disabled: false, subtitle: 'Last export: a.md, 14:50', error: '' });
        expect(autoExportRow({ autoEnabled: true, folder: '/vault', lastResult: failed }, at1450))
            .toEqual({ checked: true, disabled: false, subtitle: HELP, error: 'Last export failed: folder not found, 14:50' });
    });

    it('says nothing about the last export once the switch is off', () => {
        const off = { checked: false, disabled: false, subtitle: HELP, error: '' };
        expect(autoExportRow({ autoEnabled: false, folder: '/vault', lastResult: failed }, at1450)).toEqual(off);
        expect(autoExportRow({ autoEnabled: false, folder: '/vault', lastResult: saved }, at1450)).toEqual(off);
    });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/exportCopy.test.mjs`
Expected: FAIL with `Error: Cannot find module '../src/features/settings/exportCopy'`

- [ ] **Step 3: Write the helper**

```js
/**
 * What the General page says about automatic export. Pure, so the wording
 * and the rules are tested. Plain CommonJS: the renderer bundle and the
 * tests both load it.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = n => String(n).padStart(2, '0');

/**
 * Local HH:mm, with the day in front when it is not today: a line that is
 * read days later must not look like today's.
 */
function timeLabel(ms, now = Date.now()) {
    const d = new Date(ms);
    const today = new Date(now);
    const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
    if (d.toDateString() === today.toDateString()) return time;
    const year = d.getFullYear() === today.getFullYear() ? '' : ` ${d.getFullYear()}`;
    return `${MONTHS[d.getMonth()]} ${d.getDate()}${year} at ${time}`;
}

/**
 * The last automatic export in one line.
 *
 * @param {{ok?: boolean, path?: string, error?: string, at?: number|null}|null|undefined} last  the stored `exportLastResult`
 * @param {(ms: number) => string} [formatTime]  defaults to timeLabel
 * @returns {{ text: string, kind: 'info'|'error' } | null}  null when nothing has been exported yet
 */
function exportStatusCopy(last, formatTime = timeLabel) {
    if (!last || typeof last !== 'object') return null;
    const when = Number.isFinite(last.at) ? `, ${formatTime(last.at)}` : '';
    if (last.ok) {
        const name = String(last.path || '').split(/[\\/]/).pop();
        return { text: `Last export: ${name || 'saved'}${when}`, kind: 'info' };
    }
    return { text: `Last export failed: ${last.error || 'unknown error'}${when}`, kind: 'error' };
}

const AUTO_EXPORT_HELP = 'Written to the export folder when you stop listening or quit';

/**
 * What the "Save a Markdown copy when a session ends" row shows. The switch
 * is on only when a copy will really be saved: without a folder nothing is
 * exported, whatever is stored. The last export is shown only while the
 * switch is on, so a failure does not stay on the page after it is turned off.
 *
 * @param {{ autoEnabled?: boolean, folder?: string, lastResult?: object|null }} state
 * @param {(ms: number) => string} [formatTime]  defaults to timeLabel
 * @returns {{ checked: boolean, disabled: boolean, subtitle: string, error: string }}
 */
function autoExportRow({ autoEnabled, folder, lastResult } = {}, formatTime) {
    if (!folder) return { checked: false, disabled: true, subtitle: 'Choose an export folder first', error: '' };
    const last = autoEnabled ? exportStatusCopy(lastResult, formatTime) : null;
    return {
        checked: Boolean(autoEnabled),
        disabled: false,
        subtitle: last && last.kind === 'info' ? last.text : AUTO_EXPORT_HELP,
        error: last && last.kind === 'error' ? last.text : '',
    };
}

module.exports = { exportStatusCopy, autoExportRow, timeLabel };
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run test/exportCopy.test.mjs`
Expected: PASS, `Tests  15 passed (15)`

- [ ] **Step 5: Register the three channels and expose them to the preferences window**

`BrowserWindow` is already imported at the top of `featureBridge.js`. Passing the window that asked makes the folder picker a sheet on the preferences window.

In `src/bridge/featureBridge.js`, find:

```js
    ipcMain.handle('settings:set-auto-hide', async (event, enabled) => await settingsService.setAutoHideOnScreenShare(enabled));
```

Replace with:

```js
    ipcMain.handle('settings:set-auto-hide', async (event, enabled) => await settingsService.setAutoHideOnScreenShare(enabled));
    ipcMain.handle('settings:get-export', async () => await settingsService.getExportSettings());
    ipcMain.handle('settings:set-export', async (event, patch) => await settingsService.setExportSettings(patch));
    ipcMain.handle('settings:choose-export-folder', async (event) => await settingsService.chooseExportFolder(BrowserWindow.fromWebContents(event.sender)));
```

In `src/preload.js`, find:

```js
    setAutoHide: (enabled) => ipcRenderer.invoke('settings:set-auto-hide', enabled),
```

Replace with:

```js
    setAutoHide: (enabled) => ipcRenderer.invoke('settings:set-auto-hide', enabled),
    getExportSettings: () => ipcRenderer.invoke('settings:get-export'),
    setExportSettings: (patch) => ipcRenderer.invoke('settings:set-export', patch),
    chooseExportFolder: () => ipcRenderer.invoke('settings:choose-export-folder'),
```

- [ ] **Step 6: Add the Export section to `GeneralPage.js`**

In `src/ui/preferences/GeneralPage.js`, find:

```js
import { updateStatusCopy } from '../../features/settings/updateCopy.js';
```

Replace with:

```js
import { updateStatusCopy } from '../../features/settings/updateCopy.js';
import { autoExportRow } from '../../features/settings/exportCopy.js';
```

In `src/ui/preferences/GeneralPage.js`, find:

```js
    autoHide:          { get: api => api.getAutoHide(),                set: (api, v) => api.setAutoHide(v) },
```

Replace with:

```js
    autoHide:          { get: api => api.getAutoHide(),                set: (api, v) => api.setAutoHide(v) },
    exportAuto:        { get: async api => (await api.getExportSettings()).exportAutoEnabled,
                         set: async (api, v) => (await api.setExportSettings({ exportAutoEnabled: v })).exportAutoEnabled },
    exportTranscript:  { get: async api => (await api.getExportSettings()).exportIncludeTranscript,
                         set: async (api, v) => (await api.setExportSettings({ exportIncludeTranscript: v })).exportIncludeTranscript },
```

In `src/ui/preferences/GeneralPage.js`, find:

```js
        checking: { state: true },
    };
```

Replace with:

```js
        checking: { state: true },
        exportInfo: { state: true }, // { folder, lastResult, error, choosing }
    };
```

In `src/ui/preferences/GeneralPage.js`, find:

```js
        this.checking = false;
        this._onSettingsUpdated = () => this.load();
```

Replace with:

```js
        this.checking = false;
        this.exportInfo = { folder: '', lastResult: null, error: '', choosing: false };
        this._onSettingsUpdated = () => this.load();
```

In `src/ui/preferences/GeneralPage.js`, find:

```js
        api.getAppInfo().then(info => { this.info = info; }).catch(() => {});
```

Replace with:

```js
        api.getAppInfo().then(info => { this.info = info; }).catch(() => {});
        api.getExportSettings().then(s => {
            this.exportInfo = { ...this.exportInfo, folder: s.exportFolder, lastResult: s.exportLastResult };
        }).catch(() => {});
```

In `src/ui/preferences/GeneralPage.js`, find:

```js
    renderToggle(id, label) {
        const s = this.settings[id];
```

Replace with:

```js
    async chooseExportFolder() {
        const api = window.api?.preferences;
        if (!api || this.exportInfo.choosing) return;
        this.exportInfo = { ...this.exportInfo, choosing: true, error: '' };
        try {
            const result = await api.chooseExportFolder();
            if (result && result.error) this.exportInfo = { ...this.exportInfo, error: result.error };
            else if (result && result.folder) this.exportInfo = { ...this.exportInfo, folder: result.folder, lastResult: null };
        } catch (error) {
            this.exportInfo = { ...this.exportInfo, error: 'Could not open the folder picker.' };
        } finally {
            this.exportInfo = { ...this.exportInfo, choosing: false };
        }
    }

    /** `disabled` and `checked` let a row show something other than the stored value: see autoExportRow. */
    renderToggle(id, label, disabled = false, checked = this.settings[id].value) {
        const s = this.settings[id];
```

The next Find is part of one line inside `renderToggle`.

In `src/ui/preferences/GeneralPage.js`, find:

```js
.checked=${s.value} ?pending=${s.pending} ?disabled=${!s.loaded} @change=
```

Replace with:

```js
.checked=${checked} ?pending=${s.pending} ?disabled=${!s.loaded || disabled} @change=
```

In `src/ui/preferences/GeneralPage.js`, find:

```js
        const loginSubtitle = isMac ? 'Start Epsilon when you log in to your Mac' : 'Start Epsilon when you sign in';
```

Replace with:

```js
        const loginSubtitle = isMac ? 'Start Epsilon when you log in to your Mac' : 'Start Epsilon when you sign in';
        const autoExport = autoExportRow({
            autoEnabled: this.settings.exportAuto.value,
            folder: this.exportInfo.folder,
            lastResult: this.exportInfo.lastResult,
        });
```

In `src/ui/preferences/GeneralPage.js`, find:

```js
            <h2>Epsilon</h2>
```

Replace with:

```js
            <h2>Export</h2>
            <pref-card>
                <pref-row icon="download" heading="Export folder" subtitle=${this.exportInfo.folder || 'Choose where Markdown copies of your sessions are saved'}>
                    ${this.exportInfo.error ? html`<pref-note kind="error">${this.exportInfo.error}</pref-note>` : nothing}
                    <pref-button ?disabled=${this.exportInfo.choosing} @click=${this.chooseExportFolder}>${this.exportInfo.choosing ? 'Choosing…' : 'Choose…'}</pref-button>
                </pref-row>
                <pref-row icon="refresh" heading="Save a Markdown copy when a session ends" subtitle=${autoExport.subtitle}>
                    ${autoExport.error ? html`<pref-note kind="error">${autoExport.error}</pref-note>` : nothing}
                    ${this.renderToggle('exportAuto', 'Save a Markdown copy when a session ends', autoExport.disabled, autoExport.checked)}
                </pref-row>
                <pref-row icon="messageCircle" heading="Include the transcript" subtitle="Turn off to export only the summary and your Ask questions">
                    ${this.renderToggle('exportTranscript', 'Include the transcript')}
                </pref-row>
            </pref-card>

            <h2>Epsilon</h2>
```

- [ ] **Step 7: Check syntax and build the renderer**

```bash
node --check src/bridge/featureBridge.js && node --check src/preload.js && node build.js
```

Expected: `✅ Renderer builds successful!` and no error before it.

- [ ] **Step 8: Commit**

```bash
git add src/features/settings/exportCopy.js test/exportCopy.test.mjs src/bridge/featureBridge.js src/preload.js src/ui/preferences/GeneralPage.js
git commit -m "Preferences: an Export section for the folder, auto-export and the transcript" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 13: Verify the whole change

**Files:**
- Modify: `docs/superpowers/specs/2026-12-20-markdown-export-design.md` (status line)

- [ ] **Step 1: Run the full suite**

Run: `npx vitest run`
Expected: every file passes, with 12 more files and 240 more tests than the baseline from Task 0 (`Test Files  42 passed (42)`, `Tests  499 passed (499)` on 2026-12-21).

- [ ] **Step 2: Build the renderer**

Run: `node build.js`
Expected: `✅ Renderer builds successful!`

- [ ] **Step 3: Launch the dev build for the manual check**

If Epsilon is already running, ask the user to quit it. Do not kill it. Then:

```bash
NODE_ENV=development npx electron . >> "${TMPDIR:-/tmp}/epsilon-export-check.log" 2>&1 &
```

Read state from the log, never through a pipe on the app:

```bash
grep -nE "Header state changed to|Session exported to|Auto-export" "${TMPDIR:-/tmp}/epsilon-export-check.log"
```

`Header state changed to: main` means the app is ready.

- [ ] **Step 4: Ask the user to run the manual check and report each result**

The keys have to be pressed by a person. Give the user this list. The letters in brackets are the spec's acceptance criteria.

1. Open Preferences (`Cmd+,`), General, Export. Before a folder is chosen, the "Save a Markdown copy when a session ends" switch is off and cannot be clicked, and its row says "Choose an export folder first". Click "Choose…" and pick a new, empty folder. If macOS asks for access to the folder, it should ask now. The row shows the folder's path. Turn the switch on.
2. Start a session (the Listen button, or `Cmd+Shift+\` unless you rebound it) with a stopwatch running and sound on both sides, for example a video playing while you talk. Get at least five turns in, because the live summary runs every fifth turn. Say one last sentence and press Stop within two seconds of finishing it.
3. Look in the folder. There is exactly one `YYYY-MM-DD <title>.md` and no file starting with a dot [1]. The title is the summary's topic, not `Meeting HH.mm` [7]. The transcript ends with your last sentence [9], the turns are in the order they were spoken, and each offset is within two seconds of the stopwatch [6].
4. Open the palette (`Cmd+K`), type `copy`, press Enter. The palette shows `Copied: <date and title>` for about a second and closes. Paste into any editor: the first lines hold `epsilon_session` [4].
5. Open the palette, type `export`, press Enter. Do it again. The folder still holds one file. Now add a line to that file in an editor, save it, and run the command a third time. Your line is still there and a second file ending in ` (2).md` has appeared [5].
6. Start another session, say something, and quit Epsilon (`Cmd+Q`) without pressing Stop. Start it again as in Step 3. The folder holds a file for that session [2].
7. In Preferences the Export section shows `Last export: <file name>, HH:mm`. Turn auto-export off: that line gives way to the row's description. Run one more short session and press Stop. No new file appears [3].

8. Open a new chat and ask Epsilon a question. Wait two minutes, then start a session, say a few sentences and press Stop. The file is named for the time listening began, not the time of the question; its first turn is within a few seconds of `[00:00]`; `duration_minutes` is the length of the meeting; and the question you asked beforehand is not in it.
9. Start a session and, within its first three turns, run "Export session to folder" from the palette: a file named `Meeting HH.mm` appears. Keep talking for at least five turns, then press Stop. The folder holds one file for this session, under the summary's topic, and the `Meeting HH.mm` file is gone [5].
10. Quit Epsilon, start it again as in Step 3, and run one more short session with auto-export on. The file is written without macOS asking again for access to the folder. If it does ask, say so: the access the picker granted did not outlive the run.

Optional, for the user to run in their own terminal (it reads the app's database, which an agent in auto mode is not allowed to open). The newest rows should show two numbers each, the first not larger than the second [6]:

```bash
sqlite3 -readonly "$HOME/Library/Application Support/Epsilon/epsilon.db" "SELECT speaker, started_at_ms, ended_at_ms FROM transcripts ORDER BY rowid DESC LIMIT 3"
```

If any item fails, stop here and report which one, with the matching lines from the log. Do not mark the spec as implemented.

- [ ] **Step 5: Mark the spec as implemented**

In `docs/superpowers/specs/2026-12-20-markdown-export-design.md`, find:

```
Date: 2026-12-20. Status: approved in conversation, not yet implemented.
```

Replace with:

```
Date: 2026-12-20. Status: implemented (plan: docs/superpowers/plans/2026-12-20-markdown-export.md).
```

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/specs/2026-12-20-markdown-export-design.md
git commit -m "Spec: Markdown export as built" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

## Where each acceptance criterion is checked

| # | Criterion (short) | Automated | Manual (Task 13, Step 4) |
|---|---|---|---|
| 1 | Stop writes exactly one file, no `.tmp` left | `exportFiles.test.mjs`, `exportService.test.mjs`, `listenServiceFinish.test.mjs` | item 3 |
| 2 | Quitting mid-session writes the file | `listenServiceFinish.test.mjs` (the close path the quit handler calls) | item 6 |
| 3 | Auto-export off writes nothing | `exportService.test.mjs`, `exportSettings.test.mjs` (off by default) | item 7 |
| 4 | Copy puts the document on the clipboard and the palette says so | `exportService.test.mjs`, `shortcutsRunAction.test.mjs`, `paletteFeedback.test.mjs` | item 4 |
| 5 | Export twice leaves one file, also when the title changed in between; an edited file is kept | `exportFiles.test.mjs`, `exportService.test.mjs` | items 5 and 9 |
| 6 | New rows have `started_at_ms <= ended_at_ms` | `turnClock.test.mjs`, `sttTurnTiming.test.mjs`, `exportRepositories.test.mjs`, Task 3 Step 9 | item 3 |
| 7 | A session with a summary gets a real title | `listenServiceFinish.test.mjs`, `summaryLateResult.test.mjs` (the summary is its own) | item 3 |
| 8 | `npm test` passes, shortcut tests unchanged | Task 8 Step 5, Task 13 Step 1 | |
| 9 | A sentence finished just before Stop is saved and exported | `sttTurnTiming.test.mjs`, `listenServiceFinish.test.mjs` | item 3 |
| 10 | A meeting is dated and timed from when listening began, without the questions asked before it | `exportRepositories.test.mjs`, `sessionMarkdown.test.mjs`, `exportService.test.mjs`, Task 3 Step 9 | item 8 |
