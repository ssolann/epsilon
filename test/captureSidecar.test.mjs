// test/captureSidecar.test.mjs
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createCaptureSidecar } = require('../src/features/listen/capture/captureSidecar');
const { encodeFrame, FRAME } = require('../src/features/listen/capture/frames');

class FakeChild extends EventEmitter {
    // deferTerm: SIGTERM closes the child 50 ms later (like a real process
    // winding down) instead of synchronously.
    constructor({ deferTerm = false } = {}) {
        super();
        this.stdout = new EventEmitter();
        this.stderr = new EventEmitter();
        this.stdin = Object.assign(new EventEmitter(), {
            written: [],
            writableEnded: false,
            destroyed: false,
            write: (s) => { if (this.stdin.writableEnded) throw new Error('write after end'); this.stdin.written.push(s); return true; },
            end: vi.fn(() => { this.stdin.writableEnded = true; }),
        });
        this.pid = 4242;
        this.exitCode = null;
        this.kill = vi.fn((sig) => {
            if (deferTerm && sig === 'SIGTERM') { setTimeout(() => this.finish(0, sig), 50); return; }
            this.finish(0, sig || null);
        });
    }
    // Test helpers
    finish(code, signal) { this.exitCode = code; this.emit('exit', code, signal); this.emit('close', code, signal); }
    emitFrame(type, payload) { this.stdout.emit('data', encodeFrame(type, payload)); }
    emitEvent(obj) { this.emitFrame(FRAME.EVENT, Buffer.from(JSON.stringify(obj))); }
    commands() { return this.stdin.written.map(l => JSON.parse(l)); }
    crash(code = 1) { this.finish(code, null); }
    // Real Node on ENOENT/EACCES: 'error' then 'close', never 'exit', pid undefined.
    failSpawn() {
        this.pid = undefined;
        this.exitCode = -2;
        this.stdin.destroyed = true;
        this.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
        this.emit('close', -2, null);
    }
}

function harness({ log = () => {}, deferTerm = false } = {}) {
    const children = [];
    const spawn = vi.fn(() => { const c = new FakeChild({ deferTerm }); children.push(c); return c; });
    const sidecar = createCaptureSidecar({ spawn, binaryPath: '/fake/epsilon-capture', log });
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

    it('a snapshot error event carrying the request id rejects at once with its cause', async () => {
        const h = harness();
        const events = [];
        h.sidecar.on('event', e => events.push(e));
        const p = h.sidecar.snapshot({ displayId: 1, height: 384, quality: 80 });
        p.catch(() => {});
        const { id } = h.child().commands()[0];
        const before = vi.getTimerCount();
        h.child().emitEvent({ event: 'error', code: 'sck_failed', source: 'snapshot', id, message: 'ScreenCaptureKit: no display' });
        expect(vi.getTimerCount()).toBe(before - 1);
        await expect(p).rejects.toThrow('ScreenCaptureKit: no display');
        await expect(p).rejects.toMatchObject({ code: 'sck_failed' });
        expect(events).toEqual([{ event: 'error', code: 'sck_failed', source: 'snapshot', id, message: 'ScreenCaptureKit: no display' }]);
    });

    it('a snapshot error event without an id, or with an unknown one, leaves the request to the timeout', async () => {
        const h = harness();
        const p = h.sidecar.snapshot({ displayId: 1, height: 384, quality: 80 });
        p.catch(() => {});
        const { id } = h.child().commands()[0];
        const before = vi.getTimerCount();
        h.child().emitEvent({ event: 'error', code: 'sck_failed', source: 'snapshot', message: 'no id' });
        h.child().emitEvent({ event: 'error', code: 'sck_failed', source: 'snapshot', id: id + 1000, message: 'other id' });
        expect(vi.getTimerCount()).toBe(before);
        vi.advanceTimersByTime(3001);
        await expect(p).rejects.toThrow(/snapshot timed out/);
    });

    it('logs and ignores a snapshot frame without an id', async () => {
        const log = vi.fn();
        const h = harness({ log });
        const p = h.sidecar.snapshot({ displayId: 1, height: 384, quality: 80 });
        p.catch(() => {});
        expect(() => h.child().emitFrame(FRAME.SNAPSHOT, Buffer.from([0xff, 0xd8]))).not.toThrow();
        expect(log.mock.calls.some(args => String(args[0]).includes('malformed snapshot'))).toBe(true);
        vi.advanceTimersByTime(3001);
        await expect(p).rejects.toThrow(/snapshot timed out/);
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

    it('does not enforce the pong deadline before ready; 6 s of silence after ready kills the child', async () => {
        const h = harness();
        await h.sidecar.start(['mic']);
        const first = h.child();
        // A first launch slowed by a Gatekeeper scan: pinged, never answered, not killed.
        vi.advanceTimersByTime(10000);
        expect(first.commands().filter(c => c.cmd === 'ping')).toHaveLength(5);
        expect(first.kill).not.toHaveBeenCalled();
        expect(h.children).toHaveLength(1);
        first.emitEvent({ event: 'ready' });
        vi.advanceTimersByTime(5999);
        expect(first.kill).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(first.kill).toHaveBeenCalled();
    });

    it('kills a child that has said nothing for 30 s, once, and respawns it', async () => {
        const log = vi.fn();
        const h = harness({ log });
        await h.sidecar.start(['mic']);
        const first = h.child();
        vi.advanceTimersByTime(29999);
        expect(first.kill).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(first.kill).toHaveBeenCalledTimes(1);
        expect(first.kill).toHaveBeenCalledWith('SIGKILL');
        expect(log).toHaveBeenCalledWith('no ready in', 30000, 'ms, treating as crashed');
        vi.advanceTimersByTime(500);
        expect(h.children).toHaveLength(2);
        expect(h.child().commands()[0]).toEqual({ cmd: 'start', sources: ['mic'] });
        // The replacement gets its own deadline; ready disarms it (and the
        // pong deadline it arms is answered).
        const second = h.child();
        second.emitEvent({ event: 'ready' });
        for (let i = 0; i < 15; i++) { second.emitEvent({ event: 'pong' }); vi.advanceTimersByTime(2000); }
        expect(first.kill).toHaveBeenCalledTimes(1);
        expect(second.kill).not.toHaveBeenCalled();
        expect(h.children).toHaveLength(2);
    });

    it('ready at 10 s disarms the 30 s deadline', async () => {
        const h = harness();
        await h.sidecar.start(['mic']);
        const first = h.child();
        vi.advanceTimersByTime(10000);
        first.emitEvent({ event: 'ready' });
        // Only the ping interval is left.
        expect(vi.getTimerCount()).toBe(1);
        for (let i = 0; i < 20; i++) { first.emitEvent({ event: 'pong' }); vi.advanceTimersByTime(2000); }
        expect(first.kill).not.toHaveBeenCalled();
        expect(h.children).toHaveLength(1);
    });

    it('stop of every source before ready still clears the wedged child, and the next start spawns fresh', async () => {
        const h = harness();
        await h.sidecar.start(['mic']);
        const first = h.child();
        vi.advanceTimersByTime(5000);
        h.sidecar.stop(['mic']);
        expect(h.sidecar.isRunning()).toBe(true);
        vi.advanceTimersByTime(25000);
        expect(first.kill).toHaveBeenCalledTimes(1);
        expect(h.sidecar.isRunning()).toBe(false);
        expect(h.children).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
        await h.sidecar.start(['mic']);
        expect(h.children).toHaveLength(2);
        expect(h.child().commands()).toEqual([{ cmd: 'start', sources: ['mic'] }]);
    });

    it('ignores unknown sources: they are logged, not sent, and alone they spawn nothing', async () => {
        const log = vi.fn();
        const h = harness({ log });
        h.sidecar.start(['camera']);
        expect(h.spawn).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith('ignoring unknown source', 'camera');
        h.sidecar.start(['system', 'camera']);
        expect(h.child().commands()).toEqual([{ cmd: 'start', sources: ['system'] }]);
        expect(h.sidecar.wantedSources()).toEqual(['system']);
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

    it('stopping every source during backoff cancels the pending respawn', async () => {
        const h = harness();
        const states = [];
        h.sidecar.on('state', s => states.push(s));
        await h.sidecar.start(['system']);
        h.child().crash();
        expect(states.at(-1)).toMatchObject({ reconnecting: true });
        h.sidecar.stop(['system']);
        expect(states.at(-1)).toMatchObject({ reconnecting: false });
        vi.advanceTimersByTime(5000);
        expect(h.children).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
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

    it('kills and respawns on an unknown frame type', async () => {
        const h = harness();
        await h.sidecar.start(['system']);
        h.child().stdout.emit('data', Buffer.from([0x7e, 0x00, 0x00, 0x00, 0x00]));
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

    it('contains a throwing frame listener and keeps delivering later frames', async () => {
        const log = vi.fn();
        const h = harness({ log });
        await h.sidecar.start(['system']);
        const got = [];
        h.sidecar.once('system-audio', () => { throw new Error('listener boom'); });
        h.sidecar.on('system-audio', b => got.push(b));
        expect(() => h.child().emitFrame(FRAME.SYSTEM_AUDIO, Buffer.from([1]))).not.toThrow();
        expect(log.mock.calls.some(args => String(args[0]).includes('frame handler threw'))).toBe(true);
        h.child().emitFrame(FRAME.SYSTEM_AUDIO, Buffer.from([2]));
        expect(got).toEqual([Buffer.from([2])]);
        expect(h.children[0].kill).not.toHaveBeenCalled();
    });

    it('a snapshot during backoff launches early and the new child gets start before snapshot', async () => {
        const h = harness();
        await h.sidecar.start(['system', 'mic']);
        h.child().crash();
        vi.advanceTimersByTime(100);
        const p = h.sidecar.snapshot({ displayId: 1, height: 384, quality: 80 });
        p.catch(() => {});
        expect(h.children).toHaveLength(2);
        expect(h.child().commands().map(c => c.cmd)).toEqual(['start', 'snapshot']);
        expect(h.child().commands()[0]).toEqual({ cmd: 'start', sources: ['system', 'mic'] });
        vi.advanceTimersByTime(5000);
        expect(h.children).toHaveLength(2);
    });

    it('start during backoff launches early with the union of wanted sources', async () => {
        const h = harness();
        await h.sidecar.start(['system']);
        h.child().crash();
        vi.advanceTimersByTime(100);
        await h.sidecar.start(['mic']);
        expect(h.children).toHaveLength(2);
        expect(h.child().commands()).toEqual([{ cmd: 'start', sources: ['system', 'mic'] }]);
        vi.advanceTimersByTime(5000);
        expect(h.children).toHaveLength(2);
    });

    it('start while running only sends the new sources', async () => {
        const h = harness();
        await h.sidecar.start(['system']);
        await h.sidecar.start(['mic']);
        expect(h.child().commands()).toEqual([
            { cmd: 'start', sources: ['system'] },
            { cmd: 'start', sources: ['mic'] },
        ]);
        expect(h.sidecar.wantedSources()).toEqual(['system', 'mic']);
    });

    it('a failed spawn (error + close, no exit) schedules a respawn and emits state', async () => {
        const h = harness();
        const states = [];
        h.sidecar.on('state', s => states.push(s));
        await h.sidecar.start(['system']);
        expect(() => h.child().failSpawn()).not.toThrow();
        expect(states).toEqual([{ running: false, reconnecting: true, system: false, mic: false }]);
        vi.advanceTimersByTime(500);
        expect(h.children).toHaveLength(2);
        expect(h.child().commands()[0]).toEqual({ cmd: 'start', sources: ['system'] });
    });

    it('a crash with nothing wanted emits one state event with reconnecting:false', async () => {
        const h = harness();
        const states = [];
        await h.sidecar.start(['system']);
        h.sidecar.stop(['system']);
        h.sidecar.on('state', s => states.push(s));
        h.child().crash();
        vi.advanceTimersByTime(5000);
        expect(states).toEqual([{ running: false, reconnecting: false, system: false, mic: false }]);
        expect(h.children).toHaveLength(1);
    });

    it('a crash emits one state event before the respawn is armed', async () => {
        const h = harness();
        const states = [];
        await h.sidecar.start(['system']);
        h.sidecar.on('state', s => states.push(s));
        h.child().crash();
        expect(states).toEqual([{ running: false, reconnecting: true, system: false, mic: false }]);
    });

    it('giving up emits a gave_up event after the state event', async () => {
        const h = harness();
        const order = [];
        h.sidecar.on('state', s => order.push(['state', s]));
        h.sidecar.on('event', e => order.push(['event', e]));
        await h.sidecar.start(['system']);
        for (let i = 0; i < 5; i++) { h.child().crash(); vi.advanceTimersByTime(2000); }
        order.length = 0;
        h.child().crash();
        expect(order).toEqual([
            ['state', { running: false, reconnecting: false, system: false, mic: false }],
            ['event', { event: 'gave_up' }],
        ]);
    });

    it('a user start after give-up gets fresh backoff', async () => {
        const h = harness();
        await h.sidecar.start(['system']);
        for (let i = 0; i < 6; i++) { h.child().crash(); vi.advanceTimersByTime(2000); }
        expect(h.children).toHaveLength(6);
        await h.sidecar.start(['system']);
        expect(h.children).toHaveLength(7);
        h.child().crash();
        vi.advanceTimersByTime(500);
        expect(h.children).toHaveLength(8);
    });

    it('stdin errors are logged, not thrown', async () => {
        const log = vi.fn();
        const h = harness({ log });
        await h.sidecar.start(['system']);
        expect(() => h.child().stdin.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' }))).not.toThrow();
        expect(log).toHaveBeenCalledWith('stdin error:', 'EPIPE');
    });

    it('shutdown twice, then start while the child is still closing, writes nothing and throws nothing', async () => {
        const h = harness({ deferTerm: true });
        await h.sidecar.start(['system']);
        const first = h.child();
        h.sidecar.shutdown();
        expect(first.commands().map(c => c.cmd)).toEqual(['start', 'stop']);
        expect(h.sidecar.wantedSources()).toEqual([]);
        expect(() => h.sidecar.shutdown()).not.toThrow();
        expect(() => h.sidecar.start(['system'])).not.toThrow();
        expect(first.commands().map(c => c.cmd)).toEqual(['start', 'stop']);
        expect(h.children).toHaveLength(1);
        // Once the old child closes, the requested start brings a new one up.
        vi.advanceTimersByTime(50);
        vi.advanceTimersByTime(500);
        expect(h.children).toHaveLength(2);
        expect(h.child().commands()).toEqual([{ cmd: 'start', sources: ['system'] }]);
    });

    it('shutdown with no child clears wanted sources', async () => {
        const h = harness();
        await h.sidecar.start(['system']);
        h.sidecar.stop(['system']);
        h.child().crash();
        h.sidecar.start(['mic']);
        h.child().crash();
        // wanted = {mic}, respawn pending, no child
        h.sidecar.shutdown();
        expect(h.sidecar.wantedSources()).toEqual([]);
        vi.advanceTimersByTime(5000);
        expect(h.children).toHaveLength(2);
        expect(vi.getTimerCount()).toBe(0);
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
        expect(vi.getTimerCount()).toBe(0);
    });

    describe('dead-source retry', () => {
        const startedCommands = (h) => h.child().commands().filter(c => c.cmd === 'start');

        it('re-sends start for a wanted source the binary reports as not running, after 1 s', async () => {
            const h = harness();
            await h.sidecar.start(['system', 'mic']);
            h.child().emitEvent({ event: 'ready' });
            h.child().emitEvent({ event: 'state', system: false, mic: true });
            vi.advanceTimersByTime(999);
            expect(startedCommands(h)).toHaveLength(1);
            vi.advanceTimersByTime(1);
            expect(h.child().commands().at(-1)).toEqual({ cmd: 'start', sources: ['system'] });
            // One timer per dead report, not one per state event.
            h.child().emitEvent({ event: 'state', system: false, mic: true });
            h.child().emitEvent({ event: 'state', system: false, mic: true });
            vi.advanceTimersByTime(1000);
            expect(startedCommands(h)).toHaveLength(3);
        });

        it('does not retry while the binary is not running or when the source is not wanted', async () => {
            const h = harness();
            await h.sidecar.start(['system']);
            // No ready yet: running is false.
            h.child().emitEvent({ event: 'state', system: false, mic: false });
            vi.advanceTimersByTime(1000);
            expect(startedCommands(h)).toHaveLength(1);
            h.child().emitEvent({ event: 'ready' });
            // mic is reported dead but was never wanted.
            h.child().emitEvent({ event: 'state', system: true, mic: false });
            vi.advanceTimersByTime(1000);
            expect(startedCommands(h)).toHaveLength(1);
        });

        it('gives up on a source after 5 retries in a minute: the sixth emits source_failed and sends nothing', async () => {
            const h = harness();
            const events = [];
            h.sidecar.on('event', e => events.push(e));
            await h.sidecar.start(['system']);
            h.child().emitEvent({ event: 'ready' });
            // This runs past the 6 s pong timeout, so answer the pings.
            const reportDead = () => {
                h.child().emitEvent({ event: 'pong' });
                h.child().emitEvent({ event: 'state', system: false, mic: false });
                vi.advanceTimersByTime(1000);
            };
            for (let i = 0; i < 5; i++) {
                reportDead();
                expect(startedCommands(h)).toHaveLength(2 + i);
            }
            expect(events).toEqual([]);
            reportDead();
            expect(startedCommands(h)).toHaveLength(6);
            expect(events).toEqual([{ event: 'source_failed', source: 'system' }]);
            // Reported once: a later dead report neither retries nor re-emits.
            reportDead();
            expect(startedCommands(h)).toHaveLength(6);
            expect(events).toHaveLength(1);
            // A user start gets a fresh budget.
            h.sidecar.start(['system']);
            reportDead();
            expect(h.children).toHaveLength(1);
            expect(startedCommands(h)).toHaveLength(8);
            expect(startedCommands(h).at(-1)).toEqual({ cmd: 'start', sources: ['system'] });
        });

        it('stop before the timer fires cancels the retry', async () => {
            const h = harness();
            await h.sidecar.start(['system']);
            h.child().emitEvent({ event: 'ready' });
            h.child().emitEvent({ event: 'state', system: false, mic: false });
            h.sidecar.stop(['system']);
            expect(h.child().commands().at(-1)).toEqual({ cmd: 'stop', sources: ['system'] });
            vi.advanceTimersByTime(1000);
            expect(startedCommands(h)).toHaveLength(1);
            expect(h.child().commands().at(-1)).toEqual({ cmd: 'stop', sources: ['system'] });
        });

        it('stop of one source keeps the retry for the other', async () => {
            const h = harness();
            await h.sidecar.start(['system', 'mic']);
            h.child().emitEvent({ event: 'ready' });
            h.child().emitEvent({ event: 'state', system: false, mic: false });
            h.sidecar.stop(['mic']);
            vi.advanceTimersByTime(1000);
            expect(h.child().commands().at(-1)).toEqual({ cmd: 'start', sources: ['system'] });
        });

        it('shutdown with a retry pending leaves no timers', async () => {
            const h = harness();
            await h.sidecar.start(['system']);
            h.child().emitEvent({ event: 'ready' });
            h.child().emitEvent({ event: 'state', system: false, mic: false });
            h.sidecar.shutdown();
            expect(vi.getTimerCount()).toBe(0);
            vi.advanceTimersByTime(1000);
            expect(startedCommands(h)).toHaveLength(1);
        });

        it('a crash with a retry pending clears it, and the respawn resends every wanted source', async () => {
            const h = harness();
            await h.sidecar.start(['system', 'mic']);
            h.child().emitEvent({ event: 'ready' });
            h.child().emitEvent({ event: 'state', system: false, mic: true });
            h.child().crash();
            vi.advanceTimersByTime(500);
            expect(h.children).toHaveLength(2);
            expect(h.child().commands()).toEqual([{ cmd: 'start', sources: ['system', 'mic'] }]);
            vi.advanceTimersByTime(1000);
            expect(startedCommands(h)).toHaveLength(1);
        });

        it('does not retry a source after a permission denial until a user start', async () => {
            const h = harness();
            await h.sidecar.start(['mic']);
            h.child().emitEvent({ event: 'ready' });
            h.child().emitEvent({ event: 'error', code: 'permission_denied', source: 'mic' });
            h.child().emitEvent({ event: 'state', system: false, mic: false });
            vi.advanceTimersByTime(1000);
            expect(startedCommands(h)).toHaveLength(1);
            h.sidecar.start(['mic']);
            expect(startedCommands(h)).toHaveLength(2);
            h.child().emitEvent({ event: 'state', system: false, mic: false });
            vi.advanceTimersByTime(1000);
            expect(startedCommands(h)).toHaveLength(3);
            expect(startedCommands(h).at(-1)).toEqual({ cmd: 'start', sources: ['mic'] });
        });

        it('a given-up source becomes eligible again 60 s later', async () => {
            const h = harness();
            const events = [];
            h.sidecar.on('event', e => events.push(e));
            await h.sidecar.start(['system']);
            h.child().emitEvent({ event: 'ready' });
            const reportDead = () => {
                h.child().emitEvent({ event: 'pong' });
                h.child().emitEvent({ event: 'state', system: false, mic: false });
                vi.advanceTimersByTime(1000);
            };
            for (let i = 0; i < 6; i++) reportDead();
            expect(startedCommands(h)).toHaveLength(6);
            expect(events).toEqual([{ event: 'source_failed', source: 'system' }]);
            // Still in the cooldown: a dead report is ignored.
            for (let i = 0; i < 58; i++) { h.child().emitEvent({ event: 'pong' }); vi.advanceTimersByTime(1000); }
            reportDead();
            expect(startedCommands(h)).toHaveLength(6);
            // Past it: the next report retries, with a fresh budget.
            h.child().emitEvent({ event: 'pong' });
            vi.advanceTimersByTime(1000);
            reportDead();
            expect(startedCommands(h)).toHaveLength(7);
            expect(events).toHaveLength(1);
        });

        it("the binary's state reply to shutdown's stop does not arm a retry", async () => {
            const h = harness({ deferTerm: true });
            await h.sidecar.start(['system', 'mic']);
            h.child().emitEvent({ event: 'ready' });
            h.sidecar.shutdown();
            h.child().emitEvent({ event: 'state', system: false, mic: false });
            vi.advanceTimersByTime(1000);
            expect(startedCommands(h)).toHaveLength(1);
            expect(vi.getTimerCount()).toBe(0);
        });
    });

    describe('waitForReady', () => {
        it('resolves true on ready', async () => {
            const h = harness();
            await h.sidecar.start(['system']);
            const p = h.sidecar.waitForReady();
            h.child().emitEvent({ event: 'ready' });
            expect(await p).toBe(true);
        });

        it('resolves true at once when already running', async () => {
            const h = harness();
            await h.sidecar.start(['system']);
            h.child().emitEvent({ event: 'ready' });
            const timers = vi.getTimerCount();
            expect(await h.sidecar.waitForReady()).toBe(true);
            expect(vi.getTimerCount()).toBe(timers);
        });

        it('resolves false when the supervisor gives up', async () => {
            const h = harness();
            await h.sidecar.start(['system']);
            const p = h.sidecar.waitForReady();
            for (let i = 0; i < 5; i++) { h.child().crash(); vi.advanceTimersByTime(2000); }
            h.child().crash();
            expect(await p).toBe(false);
            expect(vi.getTimerCount()).toBe(0);
        });

        it('resolves false on timeout and leaves no timer', async () => {
            const h = harness();
            const p = h.sidecar.waitForReady(100);
            vi.advanceTimersByTime(100);
            expect(await p).toBe(false);
            expect(vi.getTimerCount()).toBe(0);
            expect(h.sidecar.listenerCount('state')).toBe(0);
            expect(h.sidecar.listenerCount('event')).toBe(0);
        });
    });
});
