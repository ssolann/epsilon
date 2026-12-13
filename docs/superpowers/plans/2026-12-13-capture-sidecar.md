# Native capture sidecar (`epsilon-capture`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On macOS, one Swift binary captures system audio, the mic (with Apple's echo cancellation) and screenshots, and streams them to Electron's main process over framed stdio, so no audio sample enters Chromium and `SystemAudioDump`, the renderer mic path, `screencapture` and `sharp` can be deleted.

**Architecture:** A Swift package under `native/capture` builds `epsilon-capture`, committed to `src/ui/assets/`. Main spawns it through a supervisor (`captureSidecar.js`) that frames stdout, heartbeats, respawns with backoff and re-sends the last start. `sttService` routes system frames to the "their" STT session and mic frames to the "my" session through the existing `buildAudioPayload`; `askService` asks it for JPEG snapshots. Windows and Linux keep their renderer capture paths.

**Tech Stack:** Swift 5.9+ (ScreenCaptureKit, AVFoundation, ImageIO), Node 20 / Electron 30, vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-capture-sidecar-design.md`. Read it first.

**Conventions for this repo:**
- Tests are `test/*.test.mjs`, run with `npx vitest run <file>`. They use `createRequire` to load CommonJS modules and must not require `electron`. The pattern for stubbing `child_process.spawn` before loading a module is in `test/whisperServer.test.mjs`.
- Main-process code is CommonJS under `src/features`. Renderer code under `src/ui` is bundled by `node build.js`.
- Never pipe the app's stdout (`| head`): it throws EPIPE. Launch with `NODE_ENV=development npx electron . >> <log> 2>&1 &` and read the log.
- Commit messages: imperative subject, a short body saying why, and the trailer `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`.
- Xcode command line tools with Swift 5.9+ are needed for Tasks 3 to 7 and 12 (`xcrun swiftc --version`). This machine has Swift 5.10 on macOS 14.6.1.

---

## File structure

Created:

| path | responsibility |
|---|---|
| `src/features/listen/capture/frames.js` | Wire format: frame type constants, `encodeFrame`, streaming `FrameParser`. Pure, no I/O. |
| `src/features/listen/capture/captureSidecar.js` | Supervisor: spawn, stdin commands, stdout framing, heartbeat, respawn/backoff, snapshot correlation, shutdown. Exports a factory for tests and a lazy singleton for the app. |
| `src/features/listen/capture/sidecarRouting.js` | `attachSidecar(...)`: system frames to the "their" session, mic frames to the "my" session. Pure, takes its dependencies as arguments. |
| `native/capture/Package.swift` | SwiftPM manifest, macOS 14, target `EpsilonCapture`, product `epsilon-capture`. |
| `native/capture/Sources/EpsilonCapture/Framing.swift` | Locked stdout writer, `writeFrame`, JSON event helper. |
| `native/capture/Sources/EpsilonCapture/Resampler.swift` | Any `AVAudioPCMBuffer` to Int16 mono 24 kHz, emits 2400-sample frames. |
| `native/capture/Sources/EpsilonCapture/MicSource.swift` | `AVAudioEngine` input with voice processing. |
| `native/capture/Sources/EpsilonCapture/SystemAudioSource.swift` | `SCStream` audio-only capture. |
| `native/capture/Sources/EpsilonCapture/Snapshot.swift` | `SCScreenshotManager` by display id, scaled JPEG. |
| `native/capture/Sources/EpsilonCapture/main.swift` | stdin command loop, dispatch, SIGTERM. |
| `scripts/build-native.sh` | Builds the universal binary into `src/ui/assets/epsilon-capture`. |
| `scripts/capture-smoke.js` | Dev-only end-to-end check of the real binary. |
| `test/captureFrames.test.mjs`, `test/captureSidecar.test.mjs`, `test/sidecarRouting.test.mjs` | Unit tests for the three Node modules. |

Modified: `src/features/listen/stt/sttService.js` (macOS capture block), `src/features/listen/listenService.js` (sidecar state and error events), `src/features/ask/askService.js` (macOS screenshot), `src/ui/listen/audioCore/listenCapture.js` (macOS branch of `startCapture`/`stopCapture`), `src/index.js` (shutdown), `package.json`, `electron-builder.yml`, `.gitignore`, `docs/perf/README.md`.

Deleted: `src/ui/assets/SystemAudioDump`.

---

### Task 1: Frame codec (`frames.js`)

**Files:**
- Create: `src/features/listen/capture/frames.js`
- Test: `test/captureFrames.test.mjs`

- [ ] **Step 1: Write the failing test**

```js
// test/captureFrames.test.mjs
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { FrameParser, encodeFrame, FRAME, MAX_FRAME_BYTES } = require('../src/features/listen/capture/frames');

const collect = (parser) => {
    const frames = [];
    parser.on('frame', f => frames.push(f));
    return frames;
};

describe('encodeFrame', () => {
    it('writes type, big-endian length, payload', () => {
        const buf = encodeFrame(FRAME.SYSTEM_AUDIO, Buffer.from([9, 8, 7]));
        expect([...buf]).toEqual([0x01, 0, 0, 0, 3, 9, 8, 7]);
    });
});

describe('FrameParser', () => {
    it('emits one frame from one chunk', () => {
        const p = new FrameParser();
        const frames = collect(p);
        p.push(encodeFrame(FRAME.MIC_AUDIO, Buffer.from('abc')));
        expect(frames).toHaveLength(1);
        expect(frames[0].type).toBe(FRAME.MIC_AUDIO);
        expect(frames[0].payload.toString()).toBe('abc');
    });

    it('emits two frames from one chunk', () => {
        const p = new FrameParser();
        const frames = collect(p);
        p.push(Buffer.concat([encodeFrame(FRAME.SYSTEM_AUDIO, Buffer.from('x')), encodeFrame(FRAME.EVENT, Buffer.from('{}'))]));
        expect(frames.map(f => f.type)).toEqual([FRAME.SYSTEM_AUDIO, FRAME.EVENT]);
    });

    it('reassembles a frame split at every byte boundary', () => {
        const whole = encodeFrame(FRAME.SYSTEM_AUDIO, Buffer.from([0, 0, 0, 7, 0xff, 0xd8, 1, 2]));
        for (let cut = 1; cut < whole.length; cut++) {
            const p = new FrameParser();
            const frames = collect(p);
            p.push(whole.subarray(0, cut));
            expect(frames).toHaveLength(0);
            p.push(whole.subarray(cut));
            expect(frames).toHaveLength(1);
            expect(frames[0].payload).toEqual(whole.subarray(5));
        }
    });

    it('parses the snapshot id out of a SNAPSHOT frame', () => {
        const p = new FrameParser();
        const frames = collect(p);
        p.push(encodeFrame(FRAME.SNAPSHOT, Buffer.from([0, 0, 1, 2, 0xff, 0xd8])));
        expect(frames[0].id).toBe(258);
        expect(frames[0].payload).toEqual(Buffer.from([0xff, 0xd8]));
    });

    it('parses EVENT frames as JSON', () => {
        const p = new FrameParser();
        const frames = collect(p);
        p.push(encodeFrame(FRAME.EVENT, Buffer.from('{"event":"pong"}')));
        expect(frames[0].event).toEqual({ event: 'pong' });
    });

    it('emits desync on an impossible length and stops parsing', () => {
        const p = new FrameParser();
        const errors = [];
        p.on('desync', e => errors.push(e));
        p.push(Buffer.from([0x01, 0x7f, 0xff, 0xff, 0xff, 0, 0]));
        expect(errors).toHaveLength(1);
        expect(errors[0].length).toBeGreaterThan(MAX_FRAME_BYTES);
        p.push(encodeFrame(FRAME.EVENT, Buffer.from('{}')));
        expect(errors).toHaveLength(1);
    });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run test/captureFrames.test.mjs`
Expected: FAIL, `Cannot find module '../src/features/listen/capture/frames'`.

- [ ] **Step 3: Implement**

```js
// src/features/listen/capture/frames.js
'use strict';
// Wire format shared with native/capture (Framing.swift):
//   type: u8, length: u32 big-endian, payload.
// SNAPSHOT payloads start with the request id as u32 big-endian.
const { EventEmitter } = require('node:events');

const FRAME = Object.freeze({
    SYSTEM_AUDIO: 0x01,
    MIC_AUDIO: 0x02,
    SNAPSHOT: 0x03,
    EVENT: 0x10,
});

const HEADER_BYTES = 5;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

function encodeFrame(type, payload) {
    const header = Buffer.alloc(HEADER_BYTES);
    header[0] = type;
    header.writeUInt32BE(payload.length, 1);
    return Buffer.concat([header, payload]);
}

/**
 * Streaming parser. push() any number of bytes; 'frame' fires per complete
 * frame with { type, payload } plus `id` for SNAPSHOT and `event` for EVENT.
 * A header whose length exceeds MAX_FRAME_BYTES means the stream is desynced:
 * 'desync' fires once and nothing further is parsed until reset().
 */
class FrameParser extends EventEmitter {
    constructor() {
        super();
        this.reset();
    }

    reset() {
        this.buffer = Buffer.alloc(0);
        this.dead = false;
    }

    push(chunk) {
        if (this.dead) return;
        this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : Buffer.from(chunk);
        while (this.buffer.length >= HEADER_BYTES) {
            const type = this.buffer[0];
            const length = this.buffer.readUInt32BE(1);
            if (length > MAX_FRAME_BYTES) {
                this.dead = true;
                this.emit('desync', { type, length });
                return;
            }
            if (this.buffer.length < HEADER_BYTES + length) return;
            const payload = this.buffer.subarray(HEADER_BYTES, HEADER_BYTES + length);
            this.buffer = this.buffer.subarray(HEADER_BYTES + length);
            this.emit('frame', decode(type, payload));
        }
    }
}

function decode(type, payload) {
    if (type === FRAME.SNAPSHOT && payload.length >= 4) {
        return { type, id: payload.readUInt32BE(0), payload: payload.subarray(4) };
    }
    if (type === FRAME.EVENT) {
        let event = null;
        try { event = JSON.parse(payload.toString('utf8')); } catch (_) { event = { event: 'unparseable', raw: payload.toString('utf8') }; }
        return { type, payload, event };
    }
    return { type, payload };
}

module.exports = { FRAME, HEADER_BYTES, MAX_FRAME_BYTES, encodeFrame, FrameParser };
```

- [ ] **Step 4: Run the test**

Run: `npx vitest run test/captureFrames.test.mjs`
Expected: 7 passed.

- [ ] **Step 5: Commit**

```bash
git add src/features/listen/capture/frames.js test/captureFrames.test.mjs
git commit -m "Capture sidecar: frame codec for the stdio protocol" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 2: Supervisor (`captureSidecar.js`)

**Files:**
- Create: `src/features/listen/capture/captureSidecar.js`
- Test: `test/captureSidecar.test.mjs`

The supervisor is built by a factory so tests inject `spawn` and the binary path; the app uses the lazy singleton. Timers are globals so vitest fake timers drive them.

- [ ] **Step 1: Write the failing test**

```js
// test/captureSidecar.test.mjs
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createCaptureSidecar } = require('../src/features/listen/capture/captureSidecar');
const { encodeFrame, FRAME } = require('../src/features/listen/capture/frames');

class FakeChild extends EventEmitter {
    constructor() {
        super();
        this.stdout = new EventEmitter();
        this.stderr = new EventEmitter();
        this.stdin = { written: [], write: (s) => { this.stdin.written.push(s); return true; }, end: vi.fn() };
        this.pid = 4242;
        this.exitCode = null;
        this.kill = vi.fn((sig) => { this.exitCode = 0; this.emit('exit', 0, sig || null); });
    }
    // Test helpers
    emitFrame(type, payload) { this.stdout.emit('data', encodeFrame(type, payload)); }
    emitEvent(obj) { this.emitFrame(FRAME.EVENT, Buffer.from(JSON.stringify(obj))); }
    commands() { return this.stdin.written.map(l => JSON.parse(l)); }
    crash(code = 1) { this.exitCode = code; this.emit('exit', code, null); }
}

function harness() {
    const children = [];
    const spawn = vi.fn(() => { const c = new FakeChild(); children.push(c); return c; });
    const sidecar = createCaptureSidecar({ spawn, binaryPath: '/fake/epsilon-capture', log: () => {} });
    return { spawn, children, sidecar, child: () => children[children.length - 1] };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('captureSidecar', () => {
    it('spawns on first start and writes the start command as one JSON line', async () => {
        const h = harness();
        await h.sidecar.start(['system', 'mic']);
        expect(h.spawn).toHaveBeenCalledWith('/fake/epsilon-capture', [], expect.objectContaining({ stdio: ['pipe', 'pipe', 'pipe'] }));
        expect(h.child().stdin.written).toEqual(['{"cmd":"start","sources":["system","mic"]}\n']);
    });

    it('routes audio frames to typed events', async () => {
        const h = harness();
        await h.sidecar.start(['system']);
        const sys = [], mic = [];
        h.sidecar.on('system-audio', b => sys.push(b));
        h.sidecar.on('mic-audio', b => mic.push(b));
        h.child().emitFrame(FRAME.SYSTEM_AUDIO, Buffer.from([1, 2]));
        h.child().emitFrame(FRAME.MIC_AUDIO, Buffer.from([3]));
        expect(sys).toEqual([Buffer.from([1, 2])]);
        expect(mic).toEqual([Buffer.from([3])]);
    });

    it('resolves snapshot by id and rejects after 3 s', async () => {
        const h = harness();
        const p1 = h.sidecar.snapshot({ displayId: 1, height: 384, quality: 80 });
        const cmd = h.child().commands()[0];
        expect(cmd).toMatchObject({ cmd: 'snapshot', displayId: 1, height: 384, quality: 80 });
        expect(typeof cmd.id).toBe('number');
        const idBuf = Buffer.alloc(4); idBuf.writeUInt32BE(cmd.id);
        h.child().emitFrame(FRAME.SNAPSHOT, Buffer.concat([idBuf, Buffer.from([0xff, 0xd8])]));
        await expect(p1).resolves.toEqual({ jpeg: Buffer.from([0xff, 0xd8]) });

        const p2 = h.sidecar.snapshot({ displayId: 1, height: 384, quality: 80 });
        p2.catch(() => {});
        vi.advanceTimersByTime(3001);
        await expect(p2).rejects.toThrow(/snapshot timed out/);
    });

    it('pings every 2 s and treats 6 s of silence as a crash', async () => {
        const h = harness();
        await h.sidecar.start(['mic']);
        const first = h.child();
        vi.advanceTimersByTime(2000);
        expect(first.commands().filter(c => c.cmd === 'ping')).toHaveLength(1);
        first.emitEvent({ event: 'pong' });
        // next ping at 4 s arms a 6 s pong timer; silence until 10 s kills the child
        vi.advanceTimersByTime(8001);
        expect(first.kill).toHaveBeenCalled();
        vi.advanceTimersByTime(500);
        expect(h.children).toHaveLength(2);
    });

    it('respawns with backoff and re-sends the last start', async () => {
        const h = harness();
        await h.sidecar.start(['system', 'mic']);
        h.child().crash();
        expect(h.children).toHaveLength(1);
        vi.advanceTimersByTime(499);
        expect(h.children).toHaveLength(1);
        vi.advanceTimersByTime(1);
        expect(h.children).toHaveLength(2);
        expect(h.child().commands()[0]).toEqual({ cmd: 'start', sources: ['system', 'mic'] });
        h.child().crash();
        vi.advanceTimersByTime(1000);
        expect(h.children).toHaveLength(3);
        h.child().crash();
        vi.advanceTimersByTime(2000);
        expect(h.children).toHaveLength(4);
    });

    it('gives up after 5 respawns in a minute and reports running:false', async () => {
        const h = harness();
        const states = [];
        h.sidecar.on('state', s => states.push(s));
        await h.sidecar.start(['system']);
        for (let i = 0; i < 5; i++) { h.child().crash(); vi.advanceTimersByTime(2000); }
        expect(h.children).toHaveLength(6);
        h.child().crash();
        vi.advanceTimersByTime(5000);
        expect(h.children).toHaveLength(6);
        expect(states.at(-1)).toMatchObject({ running: false, reconnecting: false });
    });

    it('marks reconnecting while a respawn is pending and clears it on ready', async () => {
        const h = harness();
        const states = [];
        h.sidecar.on('state', s => states.push(s));
        await h.sidecar.start(['system']);
        h.child().crash();
        expect(states.at(-1)).toMatchObject({ reconnecting: true });
        vi.advanceTimersByTime(500);
        h.child().emitEvent({ event: 'ready' });
        expect(states.at(-1)).toMatchObject({ running: true, reconnecting: false });
    });

    it('stop writes a stop command and forgets those sources for respawn', async () => {
        const h = harness();
        await h.sidecar.start(['system', 'mic']);
        h.sidecar.stop(['mic']);
        expect(h.child().commands().at(-1)).toEqual({ cmd: 'stop', sources: ['mic'] });
        h.child().crash();
        vi.advanceTimersByTime(500);
        expect(h.child().commands()[0]).toEqual({ cmd: 'start', sources: ['system'] });
    });

    it('does not respawn after stopping every source', async () => {
        const h = harness();
        await h.sidecar.start(['system']);
        h.sidecar.stop(['system']);
        h.child().crash();
        vi.advanceTimersByTime(5000);
        expect(h.children).toHaveLength(1);
    });

    it('kills and respawns on a desynced stream', async () => {
        const h = harness();
        await h.sidecar.start(['system']);
        h.child().stdout.emit('data', Buffer.from([0x01, 0x7f, 0xff, 0xff, 0xff]));
        expect(h.children[0].kill).toHaveBeenCalled();
        vi.advanceTimersByTime(500);
        expect(h.children).toHaveLength(2);
    });

    it('forwards sidecar error events', async () => {
        const h = harness();
        const events = [];
        h.sidecar.on('event', e => events.push(e));
        await h.sidecar.start(['mic']);
        h.child().emitEvent({ event: 'error', code: 'permission_denied', source: 'mic' });
        expect(events).toEqual([{ event: 'error', code: 'permission_denied', source: 'mic' }]);
    });

    it('shutdown sends stop, ends stdin, SIGTERMs, and does not respawn', async () => {
        const h = harness();
        await h.sidecar.start(['system', 'mic']);
        h.sidecar.shutdown();
        expect(h.child().commands().at(-1)).toEqual({ cmd: 'stop', sources: ['system', 'mic'] });
        expect(h.child().stdin.end).toHaveBeenCalled();
        expect(h.child().kill).toHaveBeenCalledWith('SIGTERM');
        vi.advanceTimersByTime(5000);
        expect(h.children).toHaveLength(1);
    });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run test/captureSidecar.test.mjs`
Expected: FAIL, `Cannot find module '../src/features/listen/capture/captureSidecar'`.

- [ ] **Step 3: Implement**

```js
// src/features/listen/capture/captureSidecar.js
'use strict';
// Supervisor for the native capture binary (native/capture). See the spec:
// docs/superpowers/specs/2026-12-13-capture-sidecar-design.md
//
// stdin:  one JSON command per line.
// stdout: frames (frames.js). stderr: the binary's log lines.
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { FrameParser, FRAME } = require('./frames');

const PING_INTERVAL_MS = 2000;
const PONG_TIMEOUT_MS = 6000;
const SNAPSHOT_TIMEOUT_MS = 3000;
const BACKOFF_MS = [500, 1000, 2000];
const MAX_RESPAWNS_PER_MINUTE = 5;

function resolveBinaryPath() {
    let app = null;
    try { app = require('electron').app; } catch (_) { /* tests, plain node */ }
    if (app && app.isPackaged) {
        return path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'ui', 'assets', 'epsilon-capture');
    }
    return path.join(__dirname, '..', '..', '..', 'ui', 'assets', 'epsilon-capture');
}

/**
 * @param {object} opts
 * @param {Function} [opts.spawn]      child_process.spawn or a stub
 * @param {string}   [opts.binaryPath]
 * @param {Function} [opts.log]
 */
function createCaptureSidecar(opts = {}) {
    const spawn = opts.spawn || require('node:child_process').spawn;
    const binaryPath = opts.binaryPath || resolveBinaryPath();
    const log = opts.log || ((...a) => console.log('[CaptureSidecar]', ...a));

    const emitter = new EventEmitter();
    let child = null;
    let parser = null;
    let wanted = new Set();          // sources that should be running; re-sent after a respawn
    let pending = new Map();         // snapshot id -> { resolve, reject, timer }
    let nextSnapshotId = 1;
    let pingTimer = null;
    let pongTimer = null;
    let respawnTimer = null;
    let respawnTimes = [];           // timestamps of recent respawns
    let state = { running: false, reconnecting: false, system: false, mic: false };
    let shuttingDown = false;

    const setState = (patch) => {
        state = { ...state, ...patch };
        emitter.emit('state', state);
    };

    const send = (obj) => {
        if (!child || child.exitCode !== null) return false;
        child.stdin.write(JSON.stringify(obj) + '\n');
        return true;
    };

    const stopHeartbeat = () => {
        if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
        if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
    };

    const startHeartbeat = () => {
        stopHeartbeat();
        pingTimer = setInterval(() => {
            send({ cmd: 'ping' });
            if (!pongTimer) {
                pongTimer = setTimeout(() => {
                    log('no pong for', PONG_TIMEOUT_MS, 'ms, treating as crashed');
                    killChild();
                }, PONG_TIMEOUT_MS);
            }
        }, PING_INTERVAL_MS);
    };

    const failPending = (reason) => {
        for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error(reason)); }
        pending.clear();
    };

    const onFrame = (frame) => {
        switch (frame.type) {
            case FRAME.SYSTEM_AUDIO: emitter.emit('system-audio', frame.payload); break;
            case FRAME.MIC_AUDIO: emitter.emit('mic-audio', frame.payload); break;
            case FRAME.SNAPSHOT: {
                const p = pending.get(frame.id);
                if (!p) return;
                pending.delete(frame.id);
                clearTimeout(p.timer);
                p.resolve({ jpeg: frame.payload });
                break;
            }
            case FRAME.EVENT: onEvent(frame.event); break;
            default: break;
        }
    };

    const onEvent = (ev) => {
        if (!ev) return;
        if (ev.event === 'pong') {
            if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
            return;
        }
        if (ev.event === 'ready') {
            setState({ running: true, reconnecting: false });
            return;
        }
        if (ev.event === 'state') {
            setState({ system: Boolean(ev.system), mic: Boolean(ev.mic) });
            return;
        }
        emitter.emit('event', ev);
    };

    const killChild = () => {
        if (!child) return;
        const c = child;
        try { c.kill('SIGKILL'); } catch (_) { /* already gone */ }
    };

    const scheduleRespawn = () => {
        if (shuttingDown || wanted.size === 0 || respawnTimer) return;
        const now = Date.now();
        respawnTimes = respawnTimes.filter(t => now - t < 60 * 1000);
        if (respawnTimes.length >= MAX_RESPAWNS_PER_MINUTE) {
            log('gave up: more than', MAX_RESPAWNS_PER_MINUTE, 'respawns in a minute');
            setState({ running: false, reconnecting: false, system: false, mic: false });
            return;
        }
        const delay = BACKOFF_MS[Math.min(respawnTimes.length, BACKOFF_MS.length - 1)];
        respawnTimes.push(now);
        setState({ running: false, reconnecting: true });
        respawnTimer = setTimeout(() => {
            respawnTimer = null;
            launch();
            send({ cmd: 'start', sources: [...wanted] });
        }, delay);
    };

    const onExit = (c, code, signal) => {
        if (c !== child) return;
        log('exited', code, signal);
        stopHeartbeat();
        child = null;
        parser = null;
        failPending('capture sidecar exited');
        if (shuttingDown) { setState({ running: false, reconnecting: false, system: false, mic: false }); return; }
        scheduleRespawn();
    };

    const launch = () => {
        if (child) return;
        log('spawning', binaryPath);
        const c = spawn(binaryPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
        child = c;
        parser = new FrameParser();
        parser.on('frame', onFrame);
        parser.on('desync', ({ length }) => {
            log('desynced stream (length', length, '), respawning');
            killChild();
        });
        c.stdout.on('data', chunk => { if (c === child) parser.push(chunk); });
        c.stderr.on('data', chunk => { log('stderr:', String(chunk).trimEnd()); });
        c.on('error', err => { log('spawn error:', err.message); });
        c.on('exit', (code, signal) => onExit(c, code, signal));
        startHeartbeat();
    };

    const ensureRunning = () => {
        if (!child) {
            if (respawnTimer) { clearTimeout(respawnTimer); respawnTimer = null; }
            launch();
        }
    };

    emitter.start = async (sources) => {
        shuttingDown = false;
        for (const s of sources) wanted.add(s);
        ensureRunning();
        send({ cmd: 'start', sources: [...sources] });
    };

    emitter.stop = (sources) => {
        for (const s of sources) wanted.delete(s);
        send({ cmd: 'stop', sources: [...sources] });
    };

    emitter.snapshot = ({ displayId, height, quality }) => new Promise((resolve, reject) => {
        ensureRunning();
        const id = nextSnapshotId++;
        if (nextSnapshotId > 0xffffffff) nextSnapshotId = 1;
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error('snapshot timed out'));
        }, SNAPSHOT_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer });
        if (!send({ cmd: 'snapshot', id, displayId, height, quality })) {
            clearTimeout(timer);
            pending.delete(id);
            reject(new Error('capture sidecar not running'));
        }
    });

    emitter.ping = () => send({ cmd: 'ping' });

    emitter.shutdown = () => {
        shuttingDown = true;
        if (respawnTimer) { clearTimeout(respawnTimer); respawnTimer = null; }
        stopHeartbeat();
        if (!child) return;
        send({ cmd: 'stop', sources: [...wanted] });
        wanted.clear();
        try { child.stdin.end(); } catch (_) { /* closed */ }
        try { child.kill('SIGTERM'); } catch (_) { /* gone */ }
    };

    emitter.getState = () => state;
    emitter.isRunning = () => Boolean(child) && child.exitCode === null;
    emitter.wantedSources = () => [...wanted];

    return emitter;
}

let singleton = null;
function getCaptureSidecar() {
    if (!singleton) singleton = createCaptureSidecar();
    return singleton;
}

// Exits that skip before-quit (signals) still take the binary down.
process.once('exit', () => { if (singleton) { try { singleton.shutdown(); } catch (_) { /* exiting */ } } });

module.exports = { createCaptureSidecar, getCaptureSidecar, resolveBinaryPath, SNAPSHOT_TIMEOUT_MS };
```

- [ ] **Step 4: Run the test**

Run: `npx vitest run test/captureSidecar.test.mjs`
Expected: 12 passed. If the "gives up" test fails, check that `respawnTimes` is pushed in `scheduleRespawn` before the timer and that fake timers advance `Date.now()` (vitest's `useFakeTimers` does by default).

- [ ] **Step 5: Run the whole suite and commit**

Run: `npx vitest run`
Expected: all green, 196 tests (177 existing + 7 + 12).

```bash
git add src/features/listen/capture/captureSidecar.js test/captureSidecar.test.mjs
git commit -m "Capture sidecar: supervisor with heartbeat, backoff and snapshot correlation" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 3: Swift package skeleton, framing, build script

Produces a binary that answers `ping` and rejects unknown commands. No capture yet.

**Files:**
- Create: `native/capture/Package.swift`
- Create: `native/capture/Sources/EpsilonCapture/Framing.swift`
- Create: `native/capture/Sources/EpsilonCapture/main.swift`
- Create: `scripts/build-native.sh`
- Modify: `package.json` (scripts), `.gitignore`

- [ ] **Step 1: Package manifest**

```swift
// native/capture/Package.swift
// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "epsilon-capture",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "epsilon-capture", targets: ["EpsilonCapture"]),
    ],
    targets: [
        .executableTarget(
            name: "EpsilonCapture",
            path: "Sources/EpsilonCapture",
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("CoreMedia"),
                .linkedFramework("ImageIO"),
            ]
        ),
    ]
)
```

- [ ] **Step 2: Framing.swift**

```swift
// native/capture/Sources/EpsilonCapture/Framing.swift
// Mirror of src/features/listen/capture/frames.js: type u8, length u32 big-endian, payload.
import Foundation

enum FrameType: UInt8 {
    case systemAudio = 0x01
    case micAudio = 0x02
    case snapshot = 0x03
    case event = 0x10
}

enum CaptureError: Error, CustomStringConvertible {
    case permissionDenied(String)
    case deviceLost(String)
    case sckFailed(String)

    var code: String {
        switch self {
        case .permissionDenied: return "permission_denied"
        case .deviceLost: return "device_lost"
        case .sckFailed: return "sck_failed"
        }
    }

    var description: String {
        switch self {
        case .permissionDenied(let s): return "permission denied: \(s)"
        case .deviceLost(let s): return "device lost: \(s)"
        case .sckFailed(let s): return "ScreenCaptureKit: \(s)"
        }
    }
}

/// The single stdout writer. Every frame is one write(2) under a lock, so
/// frames from the audio queues and the command queue never interleave.
final class Output {
    static let shared = Output()
    private let lock = NSLock()
    private let handle = FileHandle.standardOutput

    func write(_ type: FrameType, _ payload: Data) {
        var frame = Data(capacity: 5 + payload.count)
        frame.append(type.rawValue)
        var length = UInt32(payload.count).bigEndian
        withUnsafeBytes(of: &length) { frame.append(contentsOf: $0) }
        frame.append(payload)
        lock.lock()
        defer { lock.unlock() }
        handle.write(frame)
    }

    func event(_ fields: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: fields) else { return }
        write(.event, data)
    }

    func error(_ code: String, source: String? = nil, message: String) {
        var fields: [String: Any] = ["event": "error", "code": code, "message": message]
        if let source { fields["source"] = source }
        event(fields)
    }

    func error(_ err: Error, source: String?) {
        if let c = err as? CaptureError { error(c.code, source: source, message: c.description) }
        else { error("sck_failed", source: source, message: "\(err)") }
    }
}

/// Human log line on stderr; the supervisor echoes these to the app log.
func log(_ message: String) {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
}
```

- [ ] **Step 3: main.swift (skeleton)**

```swift
// native/capture/Sources/EpsilonCapture/main.swift
import Foundation

struct Command: Decodable {
    let cmd: String
    let sources: [String]?
    let id: UInt32?
    let displayId: UInt32?
    let height: Int?
    let quality: Int?
}

let commandQueue = DispatchQueue(label: "epsilon.capture.commands")
let out = Output.shared

func stateEvent() {
    out.event(["event": "state", "system": false, "mic": false])
}

func stopAll() {}

func handle(_ c: Command) {
    switch c.cmd {
    case "ping":
        out.event(["event": "pong"])
    case "start", "stop":
        stateEvent()
    case "snapshot":
        out.error("sck_failed", message: "snapshot not implemented yet")
    default:
        out.error("bad_command", message: "unknown cmd \(c.cmd)")
    }
}

// SIGTERM from the supervisor: stop sources, then exit.
signal(SIGTERM, SIG_IGN)
let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: commandQueue)
termSource.setEventHandler { stopAll(); exit(0) }
termSource.resume()

out.event(["event": "ready"])

// stdin EOF means the parent is gone: stop and exit.
Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        if line.isEmpty { continue }
        guard let data = line.data(using: .utf8),
              let command = try? JSONDecoder().decode(Command.self, from: data) else {
            out.error("bad_command", message: "unparseable line")
            continue
        }
        commandQueue.async { handle(command) }
    }
    commandQueue.async { stopAll(); exit(0) }
}

dispatchMain()
```

- [ ] **Step 4: Build script and npm hook**

```bash
#!/usr/bin/env bash
# scripts/build-native.sh: build epsilon-capture for arm64 and x86_64, lipo, copy into src/ui/assets.
set -euo pipefail
cd "$(dirname "$0")/../native/capture"

for arch in arm64 x86_64; do
    swift build -c release --arch "$arch" --scratch-path ".build/$arch" 2>&1 | tail -2
done
ARM=$(find .build/arm64 -type f -perm +111 -name epsilon-capture | head -1)
X86=$(find .build/x86_64 -type f -perm +111 -name epsilon-capture | head -1)
test -n "$ARM" && test -n "$X86"

OUT=../../src/ui/assets/epsilon-capture
lipo -create "$ARM" "$X86" -output "$OUT"
chmod +x "$OUT"
lipo -info "$OUT"
ls -la "$OUT"
```

`package.json`, in `scripts`, after `"build:renderer"`:

```json
"build:native": "bash scripts/build-native.sh",
```

`.gitignore`, append:

```
# Swift build products (the built binary is committed under src/ui/assets)
native/capture/.build/
```

- [ ] **Step 5: Build and smoke the skeleton**

Run: `chmod +x scripts/build-native.sh && npm run build:native`
Expected: last lines `Architectures in the fat file: ... are: x86_64 arm64` and an `ls` line for `src/ui/assets/epsilon-capture`. If `swift build` fails with "unable to find SDK", run `xcode-select --install` or `sudo xcode-select -s /Library/Developer/CommandLineTools`.

Run:
```bash
printf '{"cmd":"ping"}\n{"cmd":"nope"}\n' | ./src/ui/assets/epsilon-capture 2>/dev/null | node -e "
const { FrameParser } = require('./src/features/listen/capture/frames');
const p = new FrameParser(); p.on('frame', f => console.log(f.type, JSON.stringify(f.event)));
process.stdin.on('data', c => p.push(c));"
```
Expected, three lines:
```
16 {"event":"ready"}
16 {"event":"pong"}
16 {"event":"error","code":"bad_command","message":"unknown cmd nope"}
```
(key order inside the JSON may differ.)

- [ ] **Step 6: Commit**

```bash
git add native/capture/Package.swift native/capture/Sources scripts/build-native.sh package.json .gitignore src/ui/assets/epsilon-capture
git commit -m "Capture sidecar: Swift package skeleton with framing, ping and build script" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 4: Resampler and mic source

**Files:**
- Create: `native/capture/Sources/EpsilonCapture/Resampler.swift`
- Create: `native/capture/Sources/EpsilonCapture/MicSource.swift`
- Modify: `native/capture/Sources/EpsilonCapture/main.swift`

- [ ] **Step 1: Resampler.swift**

```swift
// native/capture/Sources/EpsilonCapture/Resampler.swift
import AVFoundation

/// Converts any PCM buffer to Int16 mono 24 kHz and writes fixed 2400-sample
/// (100 ms, 4800-byte) frames of the given type. One instance per source; the
/// converter is rebuilt when the input format changes (device switch).
final class Resampler {
    static let outputFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000, channels: 1, interleaved: true)!
    static let frameSamples = 2400
    static let frameBytes = frameSamples * 2

    private let type: FrameType
    private var converter: AVAudioConverter?
    private var inputFormat: AVAudioFormat?
    private var pending = Data()
    private let lock = NSLock()

    init(type: FrameType) {
        self.type = type
    }

    func push(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }

        if converter == nil || inputFormat != buffer.format {
            inputFormat = buffer.format
            converter = AVAudioConverter(from: buffer.format, to: Resampler.outputFormat)
            if converter == nil {
                log("resampler: no converter from \(buffer.format)")
                return
            }
        }
        guard let converter else { return }

        let ratio = Resampler.outputFormat.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
        guard let output = AVAudioPCMBuffer(pcmFormat: Resampler.outputFormat, frameCapacity: capacity) else { return }

        var consumed = false
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, outStatus in
            if consumed {
                outStatus.pointee = .noDataNow
                return nil
            }
            consumed = true
            outStatus.pointee = .haveData
            return buffer
        }
        if status == .error {
            log("resampler: \(error?.localizedDescription ?? "convert failed")")
            return
        }
        guard output.frameLength > 0, let channels = output.int16ChannelData else { return }
        pending.append(UnsafeBufferPointer(start: channels[0], count: Int(output.frameLength)))

        while pending.count >= Resampler.frameBytes {
            Output.shared.write(type, pending.prefix(Resampler.frameBytes))
            pending.removeFirst(Resampler.frameBytes)
        }
    }

    /// Emit the partial frame (zero padded) and forget the converter.
    func flush() {
        lock.lock()
        defer { lock.unlock() }
        if !pending.isEmpty {
            pending.append(Data(count: Resampler.frameBytes - pending.count))
            Output.shared.write(type, pending)
        }
        pending.removeAll()
        converter = nil
        inputFormat = nil
    }
}
```

- [ ] **Step 2: MicSource.swift**

```swift
// native/capture/Sources/EpsilonCapture/MicSource.swift
import AVFoundation

/// Microphone through AVAudioEngine with voice processing on, which gives
/// macOS echo cancellation and noise suppression against whatever is playing.
final class MicSource {
    private let engine = AVAudioEngine()
    private let resampler = Resampler(type: .micAudio)
    private var observer: NSObjectProtocol?
    private(set) var isRunning = false

    func start() throws {
        if isRunning { return }
        try MicSource.ensurePermission()

        let input = engine.inputNode
        do {
            try input.setVoiceProcessingEnabled(true)
        } catch {
            log("mic: voice processing unavailable (\(error)); continuing without it")
        }
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw CaptureError.deviceLost("no input device")
        }
        input.installTap(onBus: 0, bufferSize: 2400, format: format) { [resampler] buffer, _ in
            resampler.push(buffer)
        }
        engine.prepare()
        try engine.start()
        isRunning = true
        observer = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
        ) { [weak self] _ in self?.restart() }
        log("mic: started \(Int(format.sampleRate)) Hz x\(format.channelCount)")
    }

    func stop() {
        guard isRunning else { return }
        if let observer {
            NotificationCenter.default.removeObserver(observer)
            self.observer = nil
        }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        isRunning = false
        resampler.flush()
        log("mic: stopped")
    }

    private func restart() {
        guard isRunning else { return }
        log("mic: configuration changed, restarting")
        stop()
        do {
            try start()
        } catch {
            Output.shared.error("device_lost", source: "mic", message: "\(error)")
        }
    }

    /// TCC: a child of the app, so the prompt is attributed to Epsilon.
    private static func ensurePermission() throws {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            return
        case .notDetermined:
            let semaphore = DispatchSemaphore(value: 0)
            var granted = false
            AVCaptureDevice.requestAccess(for: .audio) { ok in
                granted = ok
                semaphore.signal()
            }
            semaphore.wait()
            if !granted { throw CaptureError.permissionDenied("microphone") }
        default:
            throw CaptureError.permissionDenied("microphone")
        }
    }
}
```

- [ ] **Step 3: Wire `mic` into main.swift**

Replace the `stateEvent`, `stopAll` and `handle` functions in `main.swift` with:

```swift
var mic = MicSource()

func stateEvent() {
    out.event(["event": "state", "system": false, "mic": mic.isRunning])
}

func stopAll() {
    mic.stop()
}

func startSource(_ name: String) {
    do {
        switch name {
        case "mic": try mic.start()
        default: out.error("bad_command", message: "unknown source \(name)")
        }
    } catch {
        out.error(error, source: name)
    }
}

func stopSource(_ name: String) {
    switch name {
    case "mic": mic.stop()
    default: out.error("bad_command", message: "unknown source \(name)")
    }
}

func handle(_ c: Command) {
    switch c.cmd {
    case "ping":
        out.event(["event": "pong"])
    case "start":
        (c.sources ?? []).forEach(startSource)
        stateEvent()
    case "stop":
        (c.sources ?? []).forEach(stopSource)
        stateEvent()
    case "snapshot":
        out.error("sck_failed", message: "snapshot not implemented yet")
    default:
        out.error("bad_command", message: "unknown cmd \(c.cmd)")
    }
}
```

- [ ] **Step 4: Build and check mic frames arrive**

Run: `npm run build:native`
Expected: build succeeds, fat binary written.

Run (speak for the 3 seconds; the first run may show the macOS microphone prompt for Electron/Terminal):
```bash
( printf '{"cmd":"start","sources":["mic"]}\n'; sleep 3; printf '{"cmd":"stop","sources":["mic"]}\n'; sleep 0.3 ) | ./src/ui/assets/epsilon-capture 2>/dev/null | node -e "
const { FrameParser, FRAME } = require('./src/features/listen/capture/frames');
const p = new FrameParser(); let mic = 0, sizes = new Set();
p.on('frame', f => { if (f.type === FRAME.MIC_AUDIO) { mic++; sizes.add(f.payload.length); } else console.log(JSON.stringify(f.event)); });
process.stdin.on('data', c => p.push(c));
process.stdin.on('end', () => console.log('mic frames:', mic, 'sizes:', [...sizes]));"
```
Expected: `ready`, `state {mic:true}`, `state {mic:false}` events and a final line like `mic frames: 30 sizes: [ 4800 ]` (about 10 per second, give or take the flush frame).

- [ ] **Step 5: Commit**

```bash
git add native/capture/Sources src/ui/assets/epsilon-capture
git commit -m "Capture sidecar: resampler and mic source with voice processing" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 5: System audio source

**Files:**
- Create: `native/capture/Sources/EpsilonCapture/SystemAudioSource.swift`
- Modify: `native/capture/Sources/EpsilonCapture/main.swift`

- [ ] **Step 1: SystemAudioSource.swift**

```swift
// native/capture/Sources/EpsilonCapture/SystemAudioSource.swift
import AVFoundation
import CoreMedia
import ScreenCaptureKit

/// System audio through an audio-only SCStream. Video is configured at the
/// minimum size and 1 fps and no video output is attached, so no frames are
/// delivered. Needs Screen Recording permission, attributed to the parent app.
final class SystemAudioSource: NSObject, SCStreamOutput, SCStreamDelegate {
    private var stream: SCStream?
    private let resampler = Resampler(type: .systemAudio)
    private let sampleQueue = DispatchQueue(label: "epsilon.capture.system")
    private(set) var isRunning = false

    func start() throws {
        if isRunning { return }
        let semaphore = DispatchSemaphore(value: 0)
        var failure: Error?
        Task {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                guard let display = content.displays.first else { throw CaptureError.sckFailed("no display") }
                let filter = SCContentFilter(display: display, excludingWindows: [])
                let config = SCStreamConfiguration()
                config.capturesAudio = true
                config.excludesCurrentProcessAudio = true
                config.sampleRate = 24000
                config.channelCount = 1
                config.width = 2
                config.height = 2
                config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
                config.showsCursor = false
                let s = SCStream(filter: filter, configuration: config, delegate: self)
                try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: self.sampleQueue)
                try await s.startCapture()
                self.stream = s
            } catch {
                failure = error
            }
            semaphore.signal()
        }
        semaphore.wait()
        if let failure {
            let ns = failure as NSError
            // SCStreamError.userDeclined: Screen Recording refused in TCC.
            if ns.domain == "com.apple.ScreenCaptureKit.SCStreamErrorDomain" && ns.code == -3801 {
                throw CaptureError.permissionDenied("screen")
            }
            throw CaptureError.sckFailed(ns.localizedDescription)
        }
        isRunning = true
        log("system: started")
    }

    func stop() {
        guard isRunning, let s = stream else { return }
        let semaphore = DispatchSemaphore(value: 0)
        Task {
            try? await s.stopCapture()
            semaphore.signal()
        }
        semaphore.wait()
        stream = nil
        isRunning = false
        resampler.flush()
        log("system: stopped")
    }

    // MARK: SCStreamOutput

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, sampleBuffer.isValid,
              let description = sampleBuffer.formatDescription,
              var asbd = description.audioStreamBasicDescription,
              let format = AVAudioFormat(streamDescription: &asbd) else { return }
        let frames = AVAudioFrameCount(sampleBuffer.numSamples)
        guard frames > 0, let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else { return }
        pcm.frameLength = frames
        let status = CMSampleBufferCopyPCMDataIntoAudioBufferList(
            sampleBuffer, at: 0, frameCount: Int32(frames), into: pcm.mutableAudioBufferList)
        guard status == noErr else { return }
        resampler.push(pcm)
    }

    // MARK: SCStreamDelegate

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        log("system: stopped with error \(error)")
        self.stream = nil
        isRunning = false
        Output.shared.error("sck_failed", source: "system", message: "\(error)")
    }
}
```

- [ ] **Step 2: Wire `system` into main.swift**

In `main.swift`, next to `var mic = MicSource()` add `var system = SystemAudioSource()`, and change:

```swift
func stateEvent() {
    out.event(["event": "state", "system": system.isRunning, "mic": mic.isRunning])
}

func stopAll() {
    mic.stop()
    system.stop()
}

func startSource(_ name: String) {
    do {
        switch name {
        case "mic": try mic.start()
        case "system": try system.start()
        default: out.error("bad_command", message: "unknown source \(name)")
        }
    } catch {
        out.error(error, source: name)
    }
}

func stopSource(_ name: String) {
    switch name {
    case "mic": mic.stop()
    case "system": system.stop()
    default: out.error("bad_command", message: "unknown source \(name)")
    }
}
```

- [ ] **Step 3: Build and check system frames arrive**

Run: `npm run build:native`

Run with something playing audio (a YouTube tab is enough):
```bash
( printf '{"cmd":"start","sources":["system","mic"]}\n'; sleep 3; printf '{"cmd":"stop","sources":["system","mic"]}\n'; sleep 0.5 ) | ./src/ui/assets/epsilon-capture 2>/dev/null | node -e "
const { FrameParser, FRAME } = require('./src/features/listen/capture/frames');
const p = new FrameParser(); const n = { sys: 0, mic: 0 };
p.on('frame', f => { if (f.type === FRAME.SYSTEM_AUDIO) n.sys++; else if (f.type === FRAME.MIC_AUDIO) n.mic++; else console.log(JSON.stringify(f.event)); });
process.stdin.on('data', c => p.push(c));
process.stdin.on('end', () => console.log(n));"
```
Expected: `state {system:true, mic:true}` and a final `{ sys: ~30, mic: ~30 }`. A `permission_denied` error for `system` means Screen Recording is not granted to the terminal you ran from (System Settings, Privacy & Security, Screen Recording); inside the app it is attributed to Electron, which already has it.

- [ ] **Step 4: Commit**

```bash
git add native/capture/Sources src/ui/assets/epsilon-capture
git commit -m "Capture sidecar: system audio through an audio-only SCStream" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 6: Snapshot and the final main.swift

**Files:**
- Create: `native/capture/Sources/EpsilonCapture/Snapshot.swift`
- Modify: `native/capture/Sources/EpsilonCapture/main.swift` (full file below)

- [ ] **Step 1: Snapshot.swift**

```swift
// native/capture/Sources/EpsilonCapture/Snapshot.swift
import CoreGraphics
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// One screenshot of a display, scaled to `height`, JPEG encoded.
/// `displayId` is a CGDirectDisplayID; Electron's screen.getDisplay*().id is the same number on macOS.
enum Snapshot {
    static func capture(displayId: UInt32?, height: Int, quality: Int,
                        completion: @escaping (Result<Data, Error>) -> Void) {
        Task {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                let wanted = content.displays.first { displayId != nil && $0.displayID == displayId! }
                guard let display = wanted ?? content.displays.first else {
                    throw CaptureError.sckFailed("no display")
                }
                let filter = SCContentFilter(display: display, excludingWindows: [])
                let config = SCStreamConfiguration()
                let targetHeight = max(height, 1)
                let scale = Double(targetHeight) / Double(max(display.height, 1))
                config.width = max(Int(Double(display.width) * scale), 1)
                config.height = targetHeight
                config.showsCursor = false
                let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                guard let jpeg = Snapshot.jpeg(image, quality: quality) else {
                    throw CaptureError.sckFailed("jpeg encode failed")
                }
                completion(.success(jpeg))
            } catch {
                completion(.failure(error))
            }
        }
    }

    static func jpeg(_ image: CGImage, quality: Int) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        let q = min(max(Double(quality), 1), 100) / 100.0
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: q] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return data as Data
    }
}
```

- [ ] **Step 2: Final main.swift**

Replace the whole file:

```swift
// native/capture/Sources/EpsilonCapture/main.swift
// epsilon-capture: system audio, mic and screenshots for Epsilon on macOS.
// Protocol: docs/superpowers/specs/2026-12-13-capture-sidecar-design.md
import Foundation

struct Command: Decodable {
    let cmd: String
    let sources: [String]?
    let id: UInt32?
    let displayId: UInt32?
    let height: Int?
    let quality: Int?
}

let commandQueue = DispatchQueue(label: "epsilon.capture.commands")
let out = Output.shared
var mic = MicSource()
var system = SystemAudioSource()

func stateEvent() {
    out.event(["event": "state", "system": system.isRunning, "mic": mic.isRunning])
}

func stopAll() {
    mic.stop()
    system.stop()
}

func startSource(_ name: String) {
    do {
        switch name {
        case "mic": try mic.start()
        case "system": try system.start()
        default: out.error("bad_command", message: "unknown source \(name)")
        }
    } catch {
        out.error(error, source: name)
    }
}

func stopSource(_ name: String) {
    switch name {
    case "mic": mic.stop()
    case "system": system.stop()
    default: out.error("bad_command", message: "unknown source \(name)")
    }
}

func snapshot(_ c: Command) {
    let id = c.id ?? 0
    Snapshot.capture(displayId: c.displayId, height: c.height ?? 384, quality: c.quality ?? 80) { result in
        commandQueue.async {
            switch result {
            case .success(let jpeg):
                var payload = Data(capacity: 4 + jpeg.count)
                var be = id.bigEndian
                withUnsafeBytes(of: &be) { payload.append(contentsOf: $0) }
                payload.append(jpeg)
                out.write(.snapshot, payload)
            case .failure(let error):
                out.error(error, source: "snapshot")
            }
        }
    }
}

func handle(_ c: Command) {
    switch c.cmd {
    case "ping":
        out.event(["event": "pong"])
    case "start":
        (c.sources ?? []).forEach(startSource)
        stateEvent()
    case "stop":
        (c.sources ?? []).forEach(stopSource)
        stateEvent()
    case "snapshot":
        snapshot(c)
    default:
        out.error("bad_command", message: "unknown cmd \(c.cmd)")
    }
}

// SIGTERM from the supervisor: stop sources, then exit.
signal(SIGTERM, SIG_IGN)
let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: commandQueue)
termSource.setEventHandler { stopAll(); exit(0) }
termSource.resume()

out.event(["event": "ready"])

// stdin EOF means the parent is gone: stop and exit.
Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        if line.isEmpty { continue }
        guard let data = line.data(using: .utf8),
              let command = try? JSONDecoder().decode(Command.self, from: data) else {
            out.error("bad_command", message: "unparseable line")
            continue
        }
        commandQueue.async { handle(command) }
    }
    commandQueue.async { stopAll(); exit(0) }
}

dispatchMain()
```

- [ ] **Step 3: Build and check a snapshot**

Run: `npm run build:native`

Run:
```bash
( printf '{"cmd":"snapshot","id":7,"height":384,"quality":80}\n'; sleep 2 ) | ./src/ui/assets/epsilon-capture 2>/dev/null | node -e "
const { FrameParser, FRAME } = require('./src/features/listen/capture/frames');
const fs = require('fs'); const p = new FrameParser();
p.on('frame', f => { if (f.type === FRAME.SNAPSHOT) { fs.writeFileSync('/tmp/epsilon-snap.jpg', f.payload); console.log('id', f.id, 'bytes', f.payload.length, 'jpeg', f.payload[0] === 0xff && f.payload[1] === 0xd8); } else console.log(JSON.stringify(f.event)); });
process.stdin.on('data', c => p.push(c));"
sips -g pixelHeight /tmp/epsilon-snap.jpg
```
Expected: `id 7 bytes <tens of KB> jpeg true` and `pixelHeight: 384`. Open `/tmp/epsilon-snap.jpg` to eyeball it.

- [ ] **Step 4: Commit**

```bash
git add native/capture/Sources src/ui/assets/epsilon-capture
git commit -m "Capture sidecar: display snapshots as scaled JPEG" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 7: Dev smoke script for the real binary

**Files:**
- Create: `scripts/capture-smoke.js`
- Modify: `package.json` (scripts)

- [ ] **Step 1: Write the script**

```js
#!/usr/bin/env node
'use strict';
// Drives the real epsilon-capture binary: both audio sources for 3 s and one
// snapshot. Needs Microphone and Screen Recording permission for the terminal
// (or run it from inside the app's log instead). Not for CI.
const { createCaptureSidecar } = require('../src/features/listen/capture/captureSidecar');

const sidecar = createCaptureSidecar({ log: (...a) => console.log('[sidecar]', ...a) });
const counts = { system: 0, mic: 0, badSize: 0 };
sidecar.on('system-audio', b => { counts.system++; if (b.length !== 4800) counts.badSize++; });
sidecar.on('mic-audio', b => { counts.mic++; if (b.length !== 4800) counts.badSize++; });
sidecar.on('event', e => console.log('[event]', JSON.stringify(e)));
sidecar.on('state', s => console.log('[state]', JSON.stringify(s)));

(async () => {
    await sidecar.start(['system', 'mic']);
    await new Promise(r => setTimeout(r, 3000));
    const { jpeg } = await sidecar.snapshot({ displayId: undefined, height: 384, quality: 80 });
    sidecar.stop(['system', 'mic']);
    await new Promise(r => setTimeout(r, 300));
    sidecar.shutdown();

    const ok = counts.system >= 20 && counts.mic >= 20 && counts.badSize === 0 && jpeg[0] === 0xff && jpeg[1] === 0xd8;
    console.log({ ...counts, jpegBytes: jpeg.length, ok });
    process.exit(ok ? 0 : 1);
})().catch(err => { console.error(err); sidecar.shutdown(); process.exit(2); });
```

`package.json`, in `scripts`:

```json
"capture:smoke": "node scripts/capture-smoke.js",
```

- [ ] **Step 2: Run it**

Run: `npm run capture:smoke` with audio playing.
Expected: a `ready` state, `state {system:true, mic:true}`, then `{ system: ~30, mic: ~30, badSize: 0, jpegBytes: ..., ok: true }` and exit code 0.

- [ ] **Step 3: Commit**

```bash
git add scripts/capture-smoke.js package.json
git commit -m "Capture sidecar: dev smoke script against the real binary" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 8: Route sidecar audio into the STT sessions

**Files:**
- Create: `src/features/listen/capture/sidecarRouting.js`
- Test: `test/sidecarRouting.test.mjs`
- Modify: `src/features/listen/stt/sttService.js` (lines 2, 56, and the block from `killExistingSystemAudioDump()` through `stopMacOSAudioCapture()`, about lines 602 to 733)

- [ ] **Step 1: Write the failing test**

```js
// test/sidecarRouting.test.mjs
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { attachSidecar } = require('../src/features/listen/capture/sidecarRouting');

const flush = () => new Promise(r => setTimeout(r, 0));

function setup({ provider = 'deepgram', my = true, their = true } = {}) {
    const sidecar = new EventEmitter();
    const mySession = my ? { sendRealtimeInput: vi.fn(async () => {}) } : null;
    const theirSession = their ? { sendRealtimeInput: vi.fn(async () => {}) } : null;
    const buildAudioPayload = vi.fn((p, chunk, mime) => ({ p, chunk, mime }));
    const onError = vi.fn();
    const detach = attachSidecar(sidecar, {
        getProvider: () => provider,
        getMySession: () => mySession,
        getTheirSession: () => theirSession,
        buildAudioPayload,
        mimeType: 'audio/pcm;rate=24000',
        onError,
    });
    return { sidecar, mySession, theirSession, buildAudioPayload, onError, detach };
}

describe('attachSidecar', () => {
    it('sends system frames to the their session only, wrapped for the provider', async () => {
        const s = setup({ provider: 'gemini' });
        const chunk = Buffer.alloc(4800);
        s.sidecar.emit('system-audio', chunk);
        await flush();
        expect(s.buildAudioPayload).toHaveBeenCalledWith('gemini', chunk, 'audio/pcm;rate=24000');
        expect(s.theirSession.sendRealtimeInput).toHaveBeenCalledWith({ p: 'gemini', chunk, mime: 'audio/pcm;rate=24000' });
        expect(s.mySession.sendRealtimeInput).not.toHaveBeenCalled();
    });

    it('sends mic frames to the my session only', async () => {
        const s = setup();
        s.sidecar.emit('mic-audio', Buffer.alloc(4800));
        await flush();
        expect(s.mySession.sendRealtimeInput).toHaveBeenCalledTimes(1);
        expect(s.theirSession.sendRealtimeInput).not.toHaveBeenCalled();
    });

    it('drops frames while a session is missing instead of throwing', async () => {
        const s = setup({ my: false });
        expect(() => s.sidecar.emit('mic-audio', Buffer.alloc(4800))).not.toThrow();
        await flush();
        expect(s.onError).not.toHaveBeenCalled();
    });

    it('reports send failures through onError and keeps going', async () => {
        const s = setup();
        s.theirSession.sendRealtimeInput.mockRejectedValueOnce(new Error('socket closed'));
        s.sidecar.emit('system-audio', Buffer.alloc(4800));
        await flush();
        expect(s.onError).toHaveBeenCalledWith('their', expect.objectContaining({ message: 'socket closed' }));
        s.sidecar.emit('system-audio', Buffer.alloc(4800));
        await flush();
        expect(s.theirSession.sendRealtimeInput).toHaveBeenCalledTimes(2);
    });

    it('detach stops routing', async () => {
        const s = setup();
        s.detach();
        s.sidecar.emit('system-audio', Buffer.alloc(4800));
        s.sidecar.emit('mic-audio', Buffer.alloc(4800));
        await flush();
        expect(s.theirSession.sendRealtimeInput).not.toHaveBeenCalled();
        expect(s.mySession.sendRealtimeInput).not.toHaveBeenCalled();
    });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run test/sidecarRouting.test.mjs`
Expected: FAIL, cannot find module.

- [ ] **Step 3: Implement sidecarRouting.js**

```js
// src/features/listen/capture/sidecarRouting.js
'use strict';
// System audio is "them", the mic is "me". Pure: every dependency is passed in,
// so this runs under vitest without Electron.

/**
 * @param {import('events').EventEmitter} sidecar   emits 'system-audio' and 'mic-audio' Buffers
 * @param {object} deps
 * @param {() => string} deps.getProvider
 * @param {() => object|null} deps.getMySession
 * @param {() => object|null} deps.getTheirSession
 * @param {(provider: string, chunk: Buffer, mimeType: string) => any} deps.buildAudioPayload
 * @param {string} deps.mimeType
 * @param {(label: 'my'|'their', err: Error) => void} [deps.onError]
 * @returns {() => void} detach
 */
function attachSidecar(sidecar, { getProvider, getMySession, getTheirSession, buildAudioPayload, mimeType, onError }) {
    const forward = (getSession, label) => (chunk) => {
        const session = getSession();
        if (!session) return;
        let payload;
        try {
            payload = buildAudioPayload(getProvider(), chunk, mimeType);
        } catch (err) {
            if (onError) onError(label, err);
            return;
        }
        Promise.resolve()
            .then(() => session.sendRealtimeInput(payload))
            .catch(err => { if (onError) onError(label, err); });
    };

    const onSystem = forward(getTheirSession, 'their');
    const onMic = forward(getMySession, 'my');
    sidecar.on('system-audio', onSystem);
    sidecar.on('mic-audio', onMic);
    return () => {
        sidecar.off('system-audio', onSystem);
        sidecar.off('mic-audio', onMic);
    };
}

module.exports = { attachSidecar };
```

- [ ] **Step 4: Run the test**

Run: `npx vitest run test/sidecarRouting.test.mjs`
Expected: 5 passed.

- [ ] **Step 5: Replace the macOS capture block in sttService.js**

Delete these from `src/features/listen/stt/sttService.js`:
- line 2: `const { spawn } = require('child_process');` (after this task nothing in the file uses `spawn`; confirm with `grep -n spawn src/features/listen/stt/sttService.js`, which must print nothing)
- in the constructor, `this.systemAudioProc = null;` (line 56), replace with `this.detachSidecar = null;`
- the methods `killExistingSystemAudioDump()`, `startMacOSAudioCapture()`, `convertStereoToMono()` and `stopMacOSAudioCapture()` (the contiguous block that starts at `killExistingSystemAudioDump() {` and ends just before `isSessionActive() {`).

Insert in their place, just before `isSessionActive() {`:

```js
    /**
     * macOS: system audio and mic come from the native sidecar (native/capture),
     * already as PCM16 mono 24 kHz, so they go straight to the two sessions.
     */
    async startMacOSAudioCapture() {
        if (process.platform !== 'darwin' || !this.theirSttSession) return false;
        if (this.detachSidecar) return true;

        let modelInfo = this.modelInfo;
        if (!modelInfo) {
            console.warn('[SttService] modelInfo not found, fetching on-the-fly as a fallback...');
            modelInfo = await modelStateService.getCurrentModelInfo('stt');
        }
        if (!modelInfo) throw new Error('STT model info could not be retrieved.');
        const provider = modelInfo.provider;

        const { getCaptureSidecar } = require('../capture/captureSidecar');
        const { attachSidecar } = require('../capture/sidecarRouting');
        const sidecar = getCaptureSidecar();
        this.detachSidecar = attachSidecar(sidecar, {
            getProvider: () => provider,
            getMySession: () => this.mySttSession,
            getTheirSession: () => this.theirSttSession,
            buildAudioPayload,
            mimeType: PCM_MIME_TYPE,
            onError: (label, err) => console.error(`[SttService] ${label} audio send failed:`, err.message),
        });
        await sidecar.start(['system', 'mic']);
        console.log('[SttService] capture sidecar started: system + mic');
        return true;
    }

    isMacOSAudioRunning() {
        return Boolean(this.detachSidecar);
    }

    stopMacOSAudioCapture() {
        if (!this.detachSidecar) return;
        this.detachSidecar();
        this.detachSidecar = null;
        try {
            require('../capture/captureSidecar').getCaptureSidecar().stop(['system', 'mic']);
        } catch (err) {
            console.warn('[SttService] capture sidecar stop failed:', err.message);
        }
        console.log('[SttService] capture sidecar stopped');
    }

```

- [ ] **Step 6: Syntax check, full suite, commit**

Run: `node --check src/features/listen/stt/sttService.js && npx vitest run`
Expected: syntax ok, all tests green (201).

```bash
git add src/features/listen/capture/sidecarRouting.js test/sidecarRouting.test.mjs src/features/listen/stt/sttService.js
git commit -m "macOS audio from the capture sidecar instead of SystemAudioDump" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 9: Sidecar failures in listenService

**Files:**
- Modify: `src/features/listen/listenService.js` (`initialize()`, line ~51)
- Modify: `docs/superpowers/specs/2026-12-13-capture-sidecar-design.md` (one sentence)

The spec said to push a "Reconnecting" status over `update-status`; no renderer listens on that channel (`grep -rn update-status src/ui src/preload.js` is empty), so reconnects are logged only, and a give-up closes the session and tells the header, which is the path the UI already handles.

- [ ] **Step 1: Replace `initialize()` and add `watchCaptureSidecar()`**

```js
    initialize() {
        this.setupIpcHandlers();
        if (process.platform === 'darwin') this.watchCaptureSidecar();
        console.log('[ListenService] Initialized and ready.');
    }

    /**
     * The native capture sidecar respawns itself after a crash; the UI only
     * hears about it when it gives up or when macOS refused a permission.
     */
    watchCaptureSidecar() {
        const { getCaptureSidecar } = require('./capture/captureSidecar');
        const sidecar = getCaptureSidecar();

        const failSession = async (error) => {
            if (!this.sttService.isSessionActive()) return;
            console.error('[ListenService] capture failed, closing session:', error);
            await this.closeSession();
            this.sendToRenderer('session-state-changed', { isActive: false });
            const { windowPool } = require('../../window/windowManager');
            const header = windowPool.get('header');
            if (header && !header.isDestroyed()) {
                header.webContents.send('listen:changeSessionResult', { success: false, error });
            }
        };

        sidecar.on('state', (state) => {
            if (state.reconnecting) {
                console.warn('[ListenService] capture sidecar restarting');
            } else if (!state.running && this.sttService.isMacOSAudioRunning()) {
                failSession('Audio capture stopped');
            }
        });

        sidecar.on('event', (ev) => {
            if (ev.event !== 'error') return;
            console.error('[ListenService] capture sidecar error:', ev.code, ev.source || '', ev.message || '');
            if (ev.code === 'permission_denied') {
                failSession(`${ev.source === 'screen' ? 'Screen Recording' : 'Microphone'} permission denied`);
            }
        });
    }
```

- [ ] **Step 2: Update the spec sentence**

In `docs/superpowers/specs/2026-12-13-capture-sidecar-design.md`, under "Changes to existing code", replace the `listenService` bullet with:

```
- `listenService`: a sidecar `state` with `reconnecting: true` is logged; a
  `state` with `running: false` while audio was requested (the supervisor gave
  up) closes the session and answers the header with
  `listen:changeSessionResult { success: false, error }`; an `error` event with
  `permission_denied` does the same. (`update-status` has no renderer listener,
  so no transient status is shown.)
```

- [ ] **Step 3: Syntax check and commit**

Run: `node --check src/features/listen/listenService.js && npx vitest run`
Expected: ok, 201 tests.

```bash
git add src/features/listen/listenService.js docs/superpowers/specs/2026-12-13-capture-sidecar-design.md
git commit -m "Close the listen session when the capture sidecar gives up or is refused" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 10: Ask screenshots from the sidecar

**Files:**
- Modify: `src/features/ask/askService.js` (lines 21 to 41 requires, lines 44 to 95 the darwin branch of `captureScreenshot`)

- [ ] **Step 1: Replace the darwin branch**

In `captureScreenshot`, replace everything from `if (process.platform === 'darwin') {` through the matching closing `}` before the `try {` of the `desktopCapturer` branch (about lines 45 to 95) with:

```js
    if (process.platform === 'darwin') {
        try {
            const { screen } = require('electron');
            const { getCaptureSidecar } = require('../listen/capture/captureSidecar');
            const height = 384;

            // The display the overlay is on; the sidecar falls back to the main display.
            let displayId;
            const header = getWindowPool()?.get('header');
            if (header && !header.isDestroyed()) {
                const b = header.getBounds();
                displayId = screen.getDisplayNearestPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 }).id;
            }

            const { jpeg } = await getCaptureSidecar().snapshot({ displayId, height, quality: 80 });
            const base64 = jpeg.toString('base64');
            lastScreenshot = { base64, width: null, height, timestamp: Date.now() };
            return { success: true, base64, width: null, height };
        } catch (error) {
            console.error('Failed to capture screenshot:', error);
            return { success: false, error: error.message };
        }
    }
```

- [ ] **Step 2: Remove sharp, execFile, os, fs if unused**

Delete lines 32 to 41 (the `let sharp; try { sharp = require('sharp') } ...` block). Then run:

```bash
grep -n "execFile\|\bos\.\|\bfs\.\|sharp" src/features/ask/askService.js
```

Delete the `execFile`, `os`, `fs` and `util` requires (lines 22 to 25) for each name the grep shows is no longer used anywhere else in the file. Keep any that still has a use.

- [ ] **Step 3: Syntax check, suite, commit**

Run: `node --check src/features/ask/askService.js && npx vitest run`
Expected: ok, 201 tests (the Ask tests do not call `captureScreenshot`).

```bash
git add src/features/ask/askService.js
git commit -m "Ask screenshots on macOS from the capture sidecar, no sharp" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 11: Renderer: macOS does no capture of its own

**Files:**
- Modify: `src/ui/listen/audioCore/listenCapture.js` (`startCapture` macOS branch lines ~403 to 456, `stopCapture` lines ~550 to 590)

- [ ] **Step 1: Replace the macOS branch of `startCapture`**

Replace the whole `if (isMacOS) { ... }` block (from `if (isMacOS) {` to the line before `} else if (isLinux) {`) with:

```js
        if (isMacOS) {
            // All macOS capture (system audio, mic, screenshots) runs in the native
            // sidecar owned by the main process. This renderer only shows the transcript.
            const sessionActive = await window.api.listenCapture.isSessionActive();
            if (!sessionActive) {
                throw new Error('STT sessions not initialized - please wait for initialization to complete');
            }
            const audioResult = await window.api.listenCapture.startMacosSystemAudio();
            if (!audioResult.success && audioResult.error !== 'already_running') {
                throw new Error('Failed to start macOS capture: ' + audioResult.error);
            }
            console.log('macOS capture running in the native sidecar');
```

Keep the `} else if (isLinux) {` line that follows.

- [ ] **Step 2: Keep `stopCapture` as is**

`stopCapture` already guards every resource with `if (...)` and already calls `stopMacosSystemAudio()` on macOS, so nothing changes. Confirm by reading lines 550 to 590.

- [ ] **Step 3: Rebuild the renderer and check the bundle**

Run: `node build.js && grep -c "SystemAudioDump" public/build/content.js`
Expected: `✅ Renderer builds successful!` and `0`.

- [ ] **Step 4: Commit**

```bash
git add src/ui/listen/audioCore/listenCapture.js
git commit -m "Renderer: no mic or AEC on macOS, capture lives in the sidecar" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 12: Packaging, deletions, shutdown

**Files:**
- Delete: `src/ui/assets/SystemAudioDump`
- Modify: `package.json` (dependencies), `package-lock.json` (via npm), `electron-builder.yml` (lines 28 to 31 `asarUnpack`, line 65 `minimumSystemVersion`), `src/index.js` (`before-quit`, lines ~262 to 273)

- [ ] **Step 1: Delete SystemAudioDump and every reference**

```bash
git rm src/ui/assets/SystemAudioDump
grep -rn "SystemAudioDump" src scripts electron-builder.yml README.md docs/perf | grep -v "docs/superpowers"
```
Expected after the edits below: only historical mentions in `docs/perf/README.md` (leave those) and the spec/plan. The `system-audio-data` channel in `src/preload.js` and `src/bridge/featureBridge.js` stays: Windows still echoes loopback audio to the renderer's AEC through it.

- [ ] **Step 2: electron-builder.yml**

Replace the `asarUnpack` block:

```yaml
asarUnpack:
    - "src/ui/assets/epsilon-capture"
```

Change `minimumSystemVersion: '11.0'` to `minimumSystemVersion: '14.0'`.

- [ ] **Step 3: Drop sharp**

```bash
npm uninstall sharp
grep -n "sharp\|@img" package.json electron-builder.yml
```
Expected: no matches. (`npm uninstall` rewrites `package-lock.json` and removes `node_modules/sharp` and `node_modules/@img`.)

- [ ] **Step 4: Shutdown hook in index.js**

In `src/index.js`, inside the `before-quit` handler, right after the whisper-server block (`// 1b. Kill any resident whisper-server processes ...`), add:

```js
        // 1c. The native capture sidecar: stop sources and SIGTERM it.
        try {
            require('./features/listen/capture/captureSidecar').getCaptureSidecar().shutdown();
        } catch (captureError) {
            console.warn('[Shutdown] capture sidecar stop failed:', captureError.message);
        }
```

- [ ] **Step 5: Package and verify the unpacked app**

Run: `npm run package > /private/tmp/claude-501/s/583493376520/scratchpad/package2.log 2>&1; tail -3 /private/tmp/claude-501/s/583493376520/scratchpad/package2.log`
Expected: `electron-builder --dir` completes into `dist/mac-arm64/` (signing is skipped on a machine without a Developer ID, as before).

```bash
ls -la dist/mac-arm64/Epsilon.app/Contents/Resources/app.asar.unpacked/src/ui/assets/
du -sh dist/mac-arm64/Epsilon.app dist/mac-arm64/Epsilon.app/Contents/Resources/app.asar.unpacked
```
Expected: `epsilon-capture` present and executable, no `SystemAudioDump`; `app.asar.unpacked` is under 2 MB (it was 28 MB with sharp).

- [ ] **Step 6: Commit**

```bash
git add -A package.json package-lock.json electron-builder.yml src/index.js src/ui/assets
git commit -m "Ship epsilon-capture, drop SystemAudioDump and sharp, require macOS 14" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 13: Acceptance

**Files:**
- Modify: `docs/perf/README.md` (append a section), `docs/perf/` (new JSON rows)

- [ ] **Step 1: Baseline the meeting scenario on the commit before this work**

```bash
git stash list   # must be empty or unrelated
git worktree add /private/tmp/claude-501/s/583493376520/scratchpad/epsilon-before 5e30523
cd /private/tmp/claude-501/s/583493376520/scratchpad/epsilon-before && npm install --no-audit --no-fund > /dev/null 2>&1 && node build.js > /dev/null && (cd web && npm install --no-audit --no-fund > /dev/null 2>&1 && npm run build > /dev/null 2>&1)
npm run perf -- --scenarios meeting --seconds 300 --label before-sidecar-meeting --out /Users/solanduressa/Documents/Code/epsilon/docs/perf/before-sidecar-meeting.json
```
When the overlay appears, click Listen and talk or play audio for the 5 minutes; the app exits on its own. Then:

```bash
cd /Users/solanduressa/Documents/Code/epsilon && git worktree remove --force /private/tmp/claude-501/s/583493376520/scratchpad/epsilon-before
```

- [ ] **Step 2: Measure the meeting scenario on this branch**

```bash
node build.js && npm run perf -- --scenarios meeting --seconds 300 --label after-sidecar-meeting
```
Click Listen as before. Compare `rssMB.peak`, `cpuPercent.avg` and the `Tab:listen` row between `docs/perf/before-sidecar-meeting.json` and `docs/perf/after-sidecar-meeting.json`. Also note the new `Utility`-less child: `epsilon-capture` is not an Electron process, so add its RSS by hand: `ps -o rss,command -p $(pgrep -f epsilon-capture)` during the run.

- [ ] **Step 3: Live Listen check through the log**

```bash
LOG=/private/tmp/claude-501/s/583493376520/scratchpad/epsilon-sidecar.log; : > "$LOG"; (NODE_ENV=development npx electron . >> "$LOG" 2>&1 &)
```
Click Listen, speak, play audio, then:

```bash
grep -nE "CaptureSidecar\]|SttService\] capture|Transcription complete|permission|sck_failed|device_lost" "$LOG" | head -30
```
Expected: `[CaptureSidecar] spawning ...`, `[SttService] capture sidecar started: system + mic`, then `Transcription complete: Me - ...` and `Them - ...` lines. No `permission` or `sck_failed` lines.

- [ ] **Step 4: Echo cancellation**

With the app listening, play a video on the laptop speakers for 30 s without speaking, then with headphones. Expected: `Them` lines carry the video's words; `Me` lines stay empty or noise-only in both cases. If `Me` echoes the video on speakers, check the log for `mic: voice processing unavailable` from the sidecar's stderr.

- [ ] **Step 5: Ask screenshot**

Press the Ask shortcut with screen context on and ask "what is on my screen". Expected: an answer that describes the display the header is on. In the log: no `Failed to capture screenshot`.

- [ ] **Step 6: Lifecycle and quit**

```bash
npm run perf -- --scenarios cycle --seconds 5 --out /private/tmp/claude-501/s/583493376520/scratchpad/cycle2.json
```
Expected: all nine checks PASS. Then, with the app running after a Listen session, quit it (Cmd+Q or SIGTERM to the Electron pid) and:

```bash
pgrep -fl epsilon-capture; pgrep -fl "whisper-server -m"
```
Expected: no output from either.

- [ ] **Step 7: Record results and commit**

Append to `docs/perf/README.md`:

```markdown
## Capture sidecar, 2026-12-XX (`after-sidecar-meeting.json`)

System audio, mic and screenshots now come from `epsilon-capture`
(`native/capture`), a Swift binary supervised by the main process. The listen
renderer no longer runs getUserMedia, the AudioWorklet or the WASM AEC on
macOS; `SystemAudioDump` and `sharp` are gone.

| scenario | before | after |
|---|---|---|
| meeting RSS peak | ___ MB | ___ MB |
| meeting CPU avg | ___ % | ___ % |
| Tab:listen RSS avg | ___ MB | ___ MB |
| epsilon-capture RSS | n/a | ___ MB |
| app.asar.unpacked | 28 MB | ___ MB |
```

Fill in every blank from the two JSON files and the `du`/`ps` output (no blanks may remain), then:

```bash
git add docs/perf/README.md docs/perf/before-sidecar-meeting.json docs/perf/after-sidecar-meeting.json
git commit -m "Perf: meeting scenario before and after the capture sidecar" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```
