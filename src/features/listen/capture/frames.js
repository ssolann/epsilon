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
