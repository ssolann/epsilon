import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { toBuffer, bufferToInt16, int16ToBuffer, Int16Resampler, wavHeader } = require('../src/features/common/utils/pcm');

describe('toBuffer', () => {
    it('accepts base64, Buffer, ArrayBuffer and typed-array views', () => {
        const bytes = Buffer.from([1, 2, 3, 4]);
        expect(toBuffer(bytes.toString('base64'))).toEqual(bytes);
        expect(toBuffer(bytes)).toBe(bytes);
        expect(toBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + 4))).toEqual(bytes);
        expect(toBuffer(new Uint8Array([1, 2, 3, 4]))).toEqual(bytes);
        const i16 = new Int16Array([0x0201, 0x0403]);
        expect(toBuffer(i16)).toEqual(bytes);
    });
    it('rejects junk', () => {
        expect(toBuffer(null)).toBeNull();
        expect(toBuffer(42)).toBeNull();
        expect(toBuffer({})).toBeNull();
    });
});

describe('Int16Resampler 24k -> 16k', () => {
    const sine = (n, rate, hz = 440) => Int16Array.from({ length: n }, (_, i) => Math.round(Math.sin(2 * Math.PI * hz * i / rate) * 10000));

    it('produces 2 output samples per 3 input samples', () => {
        const r = new Int16Resampler(24000, 16000);
        const out = r.process(sine(2400, 24000));
        expect(out.length).toBeGreaterThanOrEqual(1599);
        expect(out.length).toBeLessThanOrEqual(1600);
    });

    it('preserves a constant signal exactly', () => {
        const r = new Int16Resampler(24000, 16000);
        const out = r.process(new Int16Array(300).fill(1234));
        expect(out.every(v => v === 1234)).toBe(true);
    });

    it('is chunk-size independent (streaming == one-shot)', () => {
        const input = sine(24000, 24000);
        const oneShot = new Int16Resampler(24000, 16000).process(input);
        const streaming = new Int16Resampler(24000, 16000);
        const parts = [];
        for (let off = 0, step = 1; off < input.length; off += step, step = (step % 7) + 1) {
            parts.push(streaming.process(input.subarray(off, Math.min(input.length, off + step))));
        }
        const total = parts.reduce((n, p) => n + p.length, 0);
        const joined = new Int16Array(total);
        let w = 0; for (const p of parts) { joined.set(p, w); w += p.length; }
        expect(joined.length).toBe(oneShot.length);
        expect(Array.from(joined)).toEqual(Array.from(oneShot));
    });

    it('keeps the waveform (resampled sine matches a native 16k sine)', () => {
        const out = new Int16Resampler(24000, 16000).process(sine(2400, 24000));
        const ref = sine(out.length, 16000);
        let maxErr = 0;
        for (let i = 0; i < out.length; i++) maxErr = Math.max(maxErr, Math.abs(out[i] - ref[i]));
        expect(maxErr).toBeLessThan(120); // linear interp of a 440 Hz tone at 10000 amplitude
    });

    it('passes through at ratio 1', () => {
        const input = new Int16Array([1, 2, 3]);
        expect(new Int16Resampler(16000, 16000).process(input)).toBe(input);
    });
});

describe('bufferToInt16 / int16ToBuffer', () => {
    it('round-trips including unaligned buffers', () => {
        const padded = Buffer.from([0xff, 0x01, 0x00, 0xff, 0xff]);
        const view = padded.subarray(1); // byteOffset 1 -> unaligned for Int16Array
        const i16 = bufferToInt16(view);
        expect(Array.from(i16)).toEqual([1, -1]);
        expect(int16ToBuffer(i16)).toEqual(Buffer.from([0x01, 0x00, 0xff, 0xff]));
    });
});

describe('wavHeader', () => {
    it('writes the requested sample rate and sizes', () => {
        const h = wavHeader(3200, 16000);
        expect(h.length).toBe(44);
        expect(h.toString('ascii', 0, 4)).toBe('RIFF');
        expect(h.readUInt32LE(24)).toBe(16000);
        expect(h.readUInt32LE(28)).toBe(32000);
        expect(h.readUInt16LE(32)).toBe(2);
        expect(h.readUInt32LE(40)).toBe(3200);
        expect(h.readUInt32LE(4)).toBe(3236);
        expect(wavHeader(10, 24000).readUInt32LE(24)).toBe(24000);
    });
});
