import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { WhisperSTTSession } = require('../src/features/common/ai/providers/whisper');

const pcm24k = (seconds) => {
    const n = Math.round(24000 * seconds);
    const i16 = new Int16Array(n);
    for (let i = 0; i < n; i++) i16[i] = Math.round(Math.sin(2 * Math.PI * 440 * i / 24000) * 8000);
    return Buffer.from(i16.buffer);
};

function fakeService({ server = true } = {}) {
    const calls = { server: [], temp: [] };
    return {
        calls,
        ensureModelAvailable: vi.fn(async () => true),
        ensureServer: vi.fn(async () => { if (!server) throw new Error('no server'); return { ready: true }; }),
        hasServer: vi.fn(() => server),
        transcribeViaServer: vi.fn(async (model, wav) => { calls.server.push(wav); return '  hello world \n'; }),
        saveAudioToTemp: vi.fn(async (buf, id, rate) => { calls.temp.push({ buf, rate }); return '/tmp/x.wav'; }),
        cleanupTempFile: vi.fn(async () => {}),
        getWhisperPath: vi.fn(async () => null),
        getModelPath: vi.fn(async () => null),
    };
}

describe('WhisperSTTSession', () => {
    it('resamples 24 kHz input to 16 kHz and ships a correctly labelled WAV to the server', async () => {
        const svc = fakeService();
        const s = new WhisperSTTSession('whisper-base', svc, 'test');
        const got = [];
        s.on('transcription', t => got.push(t));
        expect(await s.initialize()).toBe(true);

        const audio = pcm24k(1.5); // 36000 samples -> 24000 at 16 kHz
        for (let off = 0; off < audio.length; off += 4800) s.sendRealtimeInput(audio.subarray(off, off + 4800));
        expect(s.bufferedBytes).toBeGreaterThanOrEqual((24000 - 2) * 2);
        expect(s.bufferedBytes).toBeLessThanOrEqual(24000 * 2);

        await s.processAudioChunk();
        expect(svc.transcribeViaServer).toHaveBeenCalledTimes(1);
        const wav = svc.calls.server[0];
        expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
        expect(wav.readUInt32LE(24)).toBe(16000);
        expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
        expect(got).toEqual([expect.objectContaining({ text: 'hello world', sessionId: 'test' })]);
        expect(s.bufferedBytes).toBe(0);
        await s.close();
    });

    it('accepts base64 and typed-array input alike', async () => {
        const svc = fakeService();
        const s = new WhisperSTTSession('whisper-base', svc, 'test');
        await s.initialize();
        const audio = pcm24k(0.1);
        s.sendRealtimeInput(audio.toString('base64'));
        const afterB64 = s.bufferedBytes;
        s.sendRealtimeInput(new Uint8Array(audio));
        expect(s.bufferedBytes).toBeCloseTo(afterB64 * 2, -1);
        await s.close();
    });

    it('dedupes identical consecutive transcripts and ignores blanks', async () => {
        const svc = fakeService();
        svc.transcribeViaServer = vi.fn().mockResolvedValueOnce('same').mockResolvedValueOnce('same').mockResolvedValueOnce('   ');
        const s = new WhisperSTTSession('whisper-base', svc, 'test');
        const got = [];
        s.on('transcription', t => got.push(t.text));
        await s.initialize();
        for (let i = 0; i < 3; i++) { s.sendRealtimeInput(pcm24k(0.2)); await s.processAudioChunk(); }
        expect(got).toEqual(['same']);
        await s.close();
    });

    it('falls back to whisper-cli when no server is available, writing a 16 kHz temp WAV', async () => {
        const svc = fakeService({ server: false });
        const s = new WhisperSTTSession('whisper-base', svc, 'test');
        const errors = [];
        s.on('error', e => errors.push(e));
        expect(await s.initialize()).toBe(true); // ensureServer failure is non-fatal
        s.sendRealtimeInput(pcm24k(0.5));
        await s.processAudioChunk(); // getWhisperPath is null -> error path, but the temp file was requested at 16 kHz
        expect(svc.saveAudioToTemp).toHaveBeenCalledTimes(1);
        expect(svc.calls.temp[0].rate).toBe(16000);
        expect(svc.cleanupTempFile).toHaveBeenCalledWith('/tmp/x.wav');
        expect(errors.length).toBe(1);
        expect(s.busy).toBe(false);
        await s.close();
    });

    it('does not run two transcriptions at once', async () => {
        const svc = fakeService();
        let resolveFirst;
        svc.transcribeViaServer = vi.fn(() => new Promise(r => { resolveFirst = r; }));
        const s = new WhisperSTTSession('whisper-base', svc, 'test');
        await s.initialize();
        s.sendRealtimeInput(pcm24k(0.5));
        const p1 = s.processAudioChunk();
        s.sendRealtimeInput(pcm24k(0.5));
        await s.processAudioChunk(); // returns immediately: busy
        expect(svc.transcribeViaServer).toHaveBeenCalledTimes(1);
        resolveFirst('x');
        await p1;
        expect(s.bufferedBytes).toBeGreaterThan(0); // second chunk still queued
        await s.close();
    });
});
