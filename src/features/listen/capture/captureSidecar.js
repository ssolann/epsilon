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
