/* global AudioWorkletProcessor, registerProcessor */
// Runs on the audio rendering thread. Collects 128-frame render quanta into
// fixed-size Float32 chunks and posts each one (transferred, zero-copy) to the
// main thread. Replaces the deprecated ScriptProcessorNode, which ran on the
// window's main thread and therefore stalled whenever the transcript re-rendered.

class PcmChunker extends AudioWorkletProcessor {
    constructor(options) {
        super();
        const opts = (options && options.processorOptions) || {};
        this.chunkSize = opts.chunkSize || 2400;
        this.buf = new Float32Array(this.chunkSize);
        this.len = 0;
    }

    process(inputs) {
        const channel = inputs[0] && inputs[0][0];
        if (!channel || channel.length === 0) return true; // no input yet (muted / not connected)

        let off = 0;
        while (off < channel.length) {
            const n = Math.min(channel.length - off, this.chunkSize - this.len);
            this.buf.set(channel.subarray(off, off + n), this.len);
            this.len += n;
            off += n;
            if (this.len === this.chunkSize) {
                const chunk = this.buf;
                this.port.postMessage(chunk, [chunk.buffer]);
                this.buf = new Float32Array(this.chunkSize);
                this.len = 0;
            }
        }
        return true;
    }
}

registerProcessor('pcm-chunker', PcmChunker);
