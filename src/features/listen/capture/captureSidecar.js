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
const READY_KILL_MS = 30000;
const SNAPSHOT_TIMEOUT_MS = 3000;
const BACKOFF_MS = [500, 1000, 2000];
const MAX_RESPAWNS_PER_MINUTE = 5;
const SOURCE_RETRY_DELAY_MS = 1000;
const MAX_SOURCE_RETRIES_PER_MINUTE = 5;
const SOURCE_FAILED_COOLDOWN_MS = 60 * 1000;
const READY_TIMEOUT_MS = 5000;
const KNOWN_SOURCES = ['system', 'mic'];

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
    let lastPong = null;             // clock of the last pong (or ready); null until the child has said ready
    let readyTimer = null;           // kills a child that never says ready
    let respawnTimer = null;
    let respawnTimes = [];           // timestamps of recent respawns
    let sourceRetryTimer = null;     // pending re-start of sources the binary reported dead
    let sourceRetryTimes = new Map(); // source -> timestamps of recent retries
    let failedSources = new Map();   // source -> time it hit the retry limit; eligible again after the cooldown
    let lastErrorCode = new Map();   // source -> code of the binary's last error event for it
    let state = { running: false, reconnecting: false, system: false, mic: false };
    let shuttingDown = false;

    const setState = (patch) => {
        state = { ...state, ...patch };
        emitter.emit('state', state);
    };

    const send = (obj) => {
        if (!child || child.exitCode !== null) return false;
        const { stdin } = child;
        if (!stdin || stdin.destroyed || stdin.writableEnded) return false;
        stdin.write(JSON.stringify(obj) + '\n');
        return true;
    };

    const stopHeartbeat = () => {
        if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
        if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
        lastPong = null;
    };

    const armPongDeadline = () => {
        lastPong = Date.now();
        if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
    };

    // The pong deadline is armed at `ready` (or the first pong), not at spawn:
    // a first launch slowed by a Gatekeeper/XProtect scan must not be SIGKILLed
    // before it has had a chance to answer. `waitForReady`'s own timeout bounds
    // the user-visible wait meanwhile. A child that has still said nothing
    // after 30 s is wedged, not slow: it is killed so it does not hold the
    // slot (every later start or snapshot would otherwise fail until quit).
    const startHeartbeat = () => {
        stopHeartbeat();
        readyTimer = setTimeout(() => {
            readyTimer = null;
            if (lastPong !== null) return;
            log('no ready in', READY_KILL_MS, 'ms, treating as crashed');
            killChild();
        }, READY_KILL_MS);
        pingTimer = setInterval(() => {
            if (lastPong !== null && Date.now() - lastPong >= PONG_TIMEOUT_MS) {
                log('no pong for', PONG_TIMEOUT_MS, 'ms, treating as crashed');
                killChild();
                return;
            }
            send({ cmd: 'ping' });
        }, PING_INTERVAL_MS);
    };

    const clearSourceRetry = () => {
        if (sourceRetryTimer) { clearTimeout(sourceRetryTimer); sourceRetryTimer = null; }
    };

    // A source is left alone after a permission denial (only the user can fix
    // that) and for a cooldown after it hit the retry limit (an unplugged
    // display may come back later, and the next state report picks it up).
    const retryBlocked = (s, now) => {
        if (lastErrorCode.get(s) === 'permission_denied') return true;
        if (!failedSources.has(s)) return false;
        if (now - failedSources.get(s) < SOURCE_FAILED_COOLDOWN_MS) return true;
        failedSources.delete(s);
        sourceRetryTimes.delete(s);
        return false;
    };

    const forgetSourceRetry = (s) => {
        failedSources.delete(s);
        sourceRetryTimes.delete(s);
        lastErrorCode.delete(s);
    };

    // Sources the user wants that the binary reports as not running: the user
    // clicked Stop on the screen-recording indicator, the captured display was
    // unplugged, the mic device vanished. The binary does not retry on its own.
    const deadWantedSources = () => {
        const now = Date.now();
        return [...wanted].filter(s => state[s] === false && !retryBlocked(s, now));
    };

    const scheduleSourceRetry = () => {
        if (sourceRetryTimer || !state.running || shuttingDown) return;
        if (deadWantedSources().length === 0) return;
        sourceRetryTimer = setTimeout(() => {
            sourceRetryTimer = null;
            const now = Date.now();
            const retry = [];
            for (const s of deadWantedSources()) {
                const times = (sourceRetryTimes.get(s) || []).filter(t => now - t < 60 * 1000);
                if (times.length >= MAX_SOURCE_RETRIES_PER_MINUTE) {
                    failedSources.set(s, now);
                    log('gave up on source', s, ': more than', MAX_SOURCE_RETRIES_PER_MINUTE, 'retries in a minute');
                    emitter.emit('event', { event: 'source_failed', source: s });
                    continue;
                }
                times.push(now);
                sourceRetryTimes.set(s, times);
                retry.push(s);
            }
            if (retry.length === 0) return;
            log('retrying dead sources', retry.join(','));
            send({ cmd: 'start', sources: retry });
        }, SOURCE_RETRY_DELAY_MS);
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
                if (frame.id === null) { log('malformed snapshot frame, no id'); return; }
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
            armPongDeadline();
            return;
        }
        if (ev.event === 'ready') {
            armPongDeadline();
            setState({ running: true, reconnecting: false });
            return;
        }
        if (ev.event === 'state') {
            setState({ system: Boolean(ev.system), mic: Boolean(ev.mic) });
            scheduleSourceRetry();
            return;
        }
        if (ev.event === 'error' && ev.source) lastErrorCode.set(ev.source, ev.code);
        // A snapshot failure names its request: fail that promise now with the
        // real cause rather than letting it hit the 3 s timeout.
        if (ev.event === 'error' && ev.source === 'snapshot' && Number.isInteger(ev.id) && pending.has(ev.id)) {
            const p = pending.get(ev.id);
            pending.delete(ev.id);
            clearTimeout(p.timer);
            const err = new Error(ev.message || ev.code);
            err.code = ev.code;
            p.reject(err);
        }
        emitter.emit('event', ev);
    };

    const killChild = () => {
        if (!child) return;
        const c = child;
        try { c.kill('SIGKILL'); } catch (_) { /* already gone */ }
    };

    // Decides whether the child comes back after an exit. Returns the backoff
    // delay, or null with `gaveUp` set when the per-minute limit refused it.
    const planRespawn = () => {
        if (shuttingDown || wanted.size === 0 || respawnTimer) return { delay: null, gaveUp: false };
        const now = Date.now();
        respawnTimes = respawnTimes.filter(t => now - t < 60 * 1000);
        if (respawnTimes.length >= MAX_RESPAWNS_PER_MINUTE) {
            log('gave up: more than', MAX_RESPAWNS_PER_MINUTE, 'respawns in a minute');
            return { delay: null, gaveUp: true };
        }
        const delay = BACKOFF_MS[Math.min(respawnTimes.length, BACKOFF_MS.length - 1)];
        respawnTimes.push(now);
        return { delay, gaveUp: false };
    };

    // Keyed off 'close', not 'exit': a failed spawn (ENOENT, EACCES) emits
    // 'error' and 'close' but never 'exit'. Emits exactly one state event.
    const onExit = (c, code, signal) => {
        if (c !== child) return;
        log('exited', code, signal);
        stopHeartbeat();
        clearSourceRetry();
        child = null;
        parser = null;
        failPending('capture sidecar exited');
        const { delay, gaveUp } = planRespawn();
        setState({ running: false, reconnecting: delay !== null, system: false, mic: false });
        if (delay === null) {
            if (gaveUp) emitter.emit('event', { event: 'gave_up' });
            return;
        }
        respawnTimer = setTimeout(() => { respawnTimer = null; launch(); }, delay);
    };

    const launch = () => {
        if (child) return;
        log('spawning', binaryPath);
        const c = spawn(binaryPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
        child = c;
        parser = new FrameParser();
        parser.on('frame', onFrame);
        parser.on('desync', ({ type, length }) => {
            log('desynced stream (type', type, 'length', length, '), respawning');
            killChild();
        });
        // A throwing listener must not become an uncaught exception in main.
        c.stdout.on('data', chunk => {
            if (c !== child) return;
            try { parser.push(chunk); } catch (err) { log('frame handler threw:', err && err.stack || err); }
        });
        c.stderr.on('data', chunk => { log('stderr:', String(chunk).trimEnd()); });
        c.stdin.on('error', err => { log('stdin error:', err.code || err.message); });
        c.on('error', err => { log('spawn error:', err.message); });
        c.on('close', (code, signal) => onExit(c, code, signal));
        startHeartbeat();
        // Every spawn (first launch, respawn, or a launch forced during backoff)
        // brings the wanted sources back, so no caller has to re-send them.
        if (wanted.size > 0) send({ cmd: 'start', sources: [...wanted] });
    };

    const ensureRunning = () => {
        if (!child) {
            if (respawnTimer) { clearTimeout(respawnTimer); respawnTimer = null; }
            launch();
        }
    };

    emitter.start = (sources) => {
        const known = [];
        for (const s of sources) {
            if (!KNOWN_SOURCES.includes(s)) { log('ignoring unknown source', s); continue; }
            known.push(s);
        }
        if (known.length === 0) return;
        shuttingDown = false;
        respawnTimes = [];   // a user-initiated start gets fresh backoff
        for (const s of known) {
            wanted.add(s);
            forgetSourceRetry(s);         // and a fresh source-retry budget
        }
        const wasRunning = Boolean(child);
        ensureRunning();
        // A fresh launch already sent every wanted source.
        if (wasRunning) send({ cmd: 'start', sources: known });
    };

    emitter.stop = (sources) => {
        for (const s of sources) {
            wanted.delete(s);
            forgetSourceRetry(s);
        }
        if (sourceRetryTimer) {
            // Re-arm only for the sources that are still wanted and still dead.
            clearSourceRetry();
            scheduleSourceRetry();
        }
        if (wanted.size === 0 && respawnTimer) {
            // Nothing left to restart for: drop the pending respawn.
            clearTimeout(respawnTimer);
            respawnTimer = null;
            setState({ reconnecting: false });
        }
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

    // True once the binary has said 'ready'; false when the supervisor gave up
    // on respawning or the wait timed out. Never leaves a timer or listener.
    emitter.waitForReady = (timeoutMs = READY_TIMEOUT_MS) => new Promise((resolve) => {
        if (state.running) { resolve(true); return; }
        let timer = null;
        const finish = (ok) => {
            clearTimeout(timer);
            emitter.off('state', onState);
            emitter.off('event', onEvt);
            resolve(ok);
        };
        const onState = (s) => { if (s.running) finish(true); };
        const onEvt = (ev) => { if (ev && ev.event === 'gave_up') finish(false); };
        emitter.on('state', onState);
        emitter.on('event', onEvt);
        timer = setTimeout(() => finish(false), timeoutMs);
    });

    emitter.shutdown = () => {
        shuttingDown = true;
        if (respawnTimer) { clearTimeout(respawnTimer); respawnTimer = null; }
        clearSourceRetry();
        stopHeartbeat();
        const sources = [...wanted];
        wanted.clear();
        if (!child) return;
        send({ cmd: 'stop', sources });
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
