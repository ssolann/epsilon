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

    it('emits a frame with an empty payload for length 0', () => {
        const p = new FrameParser();
        const frames = collect(p);
        p.push(encodeFrame(FRAME.SYSTEM_AUDIO, Buffer.alloc(0)));
        expect(frames).toHaveLength(1);
        expect(frames[0].payload.length).toBe(0);
    });

    it('emits desync on an unknown type byte', () => {
        const p = new FrameParser();
        const errors = [];
        p.on('desync', e => errors.push(e));
        p.push(Buffer.from([0x7f, 0, 0, 0, 0]));
        expect(errors).toEqual([{ type: 0x7f, length: 0 }]);
    });

    it('keeps a SNAPSHOT shorter than 4 bytes visible with id null', () => {
        const p = new FrameParser();
        const frames = collect(p);
        p.push(encodeFrame(FRAME.SNAPSHOT, Buffer.from([1, 2])));
        expect(frames).toHaveLength(1);
        expect(frames[0].id).toBeNull();
    });

    it('normalises invalid-JSON EVENT to unparseable', () => {
        const p = new FrameParser();
        const frames = collect(p);
        p.push(encodeFrame(FRAME.EVENT, Buffer.from('not json')));
        expect(frames[0].event.event).toBe('unparseable');
    });

    it('normalises non-object JSON EVENT to unparseable', () => {
        for (const text of ['42', 'null', '"s"', '[1]']) {
            const p = new FrameParser();
            const frames = collect(p);
            p.push(encodeFrame(FRAME.EVENT, Buffer.from(text)));
            expect(frames[0].event).toEqual({ event: 'unparseable', raw: text });
        }
    });

    it('resumes parsing after reset() following a desync', () => {
        const p = new FrameParser();
        const frames = collect(p);
        p.on('desync', () => {});
        p.push(Buffer.from([0x7f, 0, 0, 0, 0]));
        p.reset();
        p.push(encodeFrame(FRAME.EVENT, Buffer.from('{}')));
        expect(frames).toHaveLength(1);
    });

    it('accepts a length of exactly MAX_FRAME_BYTES', () => {
        const p = new FrameParser();
        const frames = collect(p);
        const header = Buffer.from([FRAME.SYSTEM_AUDIO, 0, 0, 0, 0]);
        header.writeUInt32BE(MAX_FRAME_BYTES, 1);
        p.push(header);
        p.push(Buffer.alloc(MAX_FRAME_BYTES));
        expect(frames).toHaveLength(1);
        expect(frames[0].payload.length).toBe(MAX_FRAME_BYTES);
    });
});
