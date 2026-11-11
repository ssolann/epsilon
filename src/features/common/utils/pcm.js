'use strict';

/**
 * Pure PCM helpers shared by the main process STT path and tests.
 * All audio here is mono, signed 16-bit little-endian.
 */

/** Normalise anything the IPC layer can hand us into a Buffer. */
function toBuffer(data) {
    if (data == null) return null;
    if (Buffer.isBuffer(data)) return data;
    if (typeof data === 'string') return Buffer.from(data, 'base64');
    if (data instanceof ArrayBuffer) return Buffer.from(data);
    if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    return null;
}

/** Aligned Int16Array copy of a Buffer's Int16LE samples (IPC buffers may be unaligned). */
function bufferToInt16(buf) {
    const samples = buf.length >> 1;
    const out = new Int16Array(samples);
    for (let i = 0; i < samples; i++) out[i] = buf.readInt16LE(i * 2);
    return out;
}

function int16ToBuffer(i16) {
    return Buffer.from(i16.buffer, i16.byteOffset, i16.byteLength);
}

/**
 * Linear-interpolation resampler for Int16 mono PCM. Stateful: carries the
 * fractional read position and the trailing input sample across chunks so a
 * stream fed in arbitrary pieces produces the same output as one big call.
 */
class Int16Resampler {
    constructor(fromRate, toRate) {
        if (!(fromRate > 0) || !(toRate > 0)) throw new Error('Invalid sample rates');
        this.ratio = fromRate / toRate; // input samples per output sample
        this.pos = 0;                   // next read position, relative to this.carry[0]
        this.carry = new Int16Array(0); // unconsumed input samples
    }

    /** @param {Int16Array} input @returns {Int16Array} */
    process(input) {
        if (this.ratio === 1) return input;

        let src = input;
        if (this.carry.length > 0) {
            src = new Int16Array(this.carry.length + input.length);
            src.set(this.carry, 0);
            src.set(input, this.carry.length);
        }

        // We can emit an output sample at position p while floor(p) + 1 < src.length.
        const maxOut = Math.max(0, Math.floor((src.length - 1 - this.pos) / this.ratio) + 1);
        const out = new Int16Array(maxOut);
        let p = this.pos;
        let n = 0;
        for (; n < maxOut; n++, p += this.ratio) {
            const idx = Math.floor(p);
            if (idx + 1 >= src.length) break;
            const frac = p - idx;
            out[n] = Math.round(src[idx] + (src[idx + 1] - src[idx]) * frac);
        }

        const consumed = Math.min(Math.floor(p), src.length);
        this.carry = src.slice(consumed);
        this.pos = p - consumed;
        return n === maxOut ? out : out.subarray(0, n);
    }
}

/** 44-byte canonical RIFF/WAVE header for PCM data. */
function wavHeader(dataSize, sampleRate, numChannels = 1, bitsPerSample = 16) {
    const header = Buffer.alloc(44);
    const blockAlign = numChannels * bitsPerSample / 8;
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + dataSize, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * blockAlign, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36);
    header.writeUInt32LE(dataSize, 40);
    return header;
}

module.exports = { toBuffer, bufferToInt16, int16ToBuffer, Int16Resampler, wavHeader };
