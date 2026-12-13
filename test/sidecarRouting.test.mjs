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

    it('asks for the provider on every frame, so a switch changes the payload', async () => {
        const sidecar = new EventEmitter();
        const session = { sendRealtimeInput: vi.fn(async () => {}) };
        let provider = 'deepgram';
        const getProvider = vi.fn(() => provider);
        attachSidecar(sidecar, {
            getProvider,
            getMySession: () => session,
            getTheirSession: () => session,
            buildAudioPayload: (p, chunk, mime) => ({ p, mime }),
            mimeType: 'audio/pcm;rate=24000',
        });
        sidecar.emit('system-audio', Buffer.alloc(4800));
        provider = 'gemini';
        sidecar.emit('mic-audio', Buffer.alloc(4800));
        await flush();
        expect(getProvider).toHaveBeenCalledTimes(2);
        expect(session.sendRealtimeInput.mock.calls.map(c => c[0].p)).toEqual(['deepgram', 'gemini']);
    });

    it('reports a synchronous throw from sendRealtimeInput through onError', async () => {
        const s = setup();
        s.mySession.sendRealtimeInput.mockImplementationOnce(() => { throw new Error('not open'); });
        expect(() => s.sidecar.emit('mic-audio', Buffer.alloc(4800))).not.toThrow();
        await flush();
        expect(s.onError).toHaveBeenCalledWith('my', expect.objectContaining({ message: 'not open' }));
        s.sidecar.emit('mic-audio', Buffer.alloc(4800));
        await flush();
        expect(s.mySession.sendRealtimeInput).toHaveBeenCalledTimes(2);
    });
});
