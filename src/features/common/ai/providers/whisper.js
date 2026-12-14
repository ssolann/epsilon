let spawn, EventEmitter, pcm;

if (typeof window === 'undefined') {
    spawn = require('child_process').spawn;
    EventEmitter = require('events').EventEmitter;
    pcm = require('../../utils/pcm');
} else {
    class DummyEventEmitter {
        on() {}
        emit() {}
        removeAllListeners() {}
        listenerCount() { return 0; }
    }
    EventEmitter = DummyEventEmitter;
}

// Audio reaches us from the renderer / capture sidecar at 24 kHz. whisper.cpp
// wants 16 kHz, so every session resamples on ingest and the WAV it ships is
// honestly labelled 16 kHz (it used to carry 24 kHz samples under a 16 kHz
// header, which played 1.5x slow and cost 1.5x the compute).
const INPUT_SAMPLE_RATE = 24000;
const WHISPER_SAMPLE_RATE = 16000;
const PROCESS_INTERVAL_MS = 1500;
const MIN_BUFFER_BYTES = WHISPER_SAMPLE_RATE * 2 * 0.15; // 150 ms

class WhisperSTTSession extends EventEmitter {
    constructor(model, whisperService, sessionId, options = {}) {
        super();
        this.model = model;
        this.whisperService = whisperService;
        this.sessionId = sessionId || `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        this.inputSampleRate = options.inputSampleRate || INPUT_SAMPLE_RATE;
        this.resampler = pcm ? new pcm.Int16Resampler(this.inputSampleRate, WHISPER_SAMPLE_RATE) : null;
        this.process = null;
        this.busy = false;
        this.isRunning = false;
        this.chunks = [];
        this.bufferedBytes = 0;
        this.processingInterval = null;
        this.lastTranscription = '';
    }

    async initialize() {
        try {
            await this.whisperService.ensureModelAvailable(this.model);
            // Persistent server keeps the model loaded between chunks. If it is
            // unavailable we fall back to one whisper-cli process per chunk.
            if (typeof this.whisperService.ensureServer === 'function') {
                try {
                    await this.whisperService.ensureServer(this.model);
                } catch (error) {
                    console.warn(`[WhisperSTT-${this.sessionId}] whisper-server unavailable, falling back to whisper-cli per chunk:`, error.message);
                }
            }
            this.isRunning = true;
            this.startProcessingLoop();
            return true;
        } catch (error) {
            console.error('[WhisperSTT] Initialization error:', error);
            this.emitError(error);
            return false;
        }
    }

    startProcessingLoop() {
        this.processingInterval = setInterval(() => {
            if (this.bufferedBytes >= MIN_BUFFER_BYTES && !this.busy) {
                this.processAudioChunk().catch(error => {
                    console.error('[WhisperSTT] Processing error:', error);
                });
            }
        }, PROCESS_INTERVAL_MS);
    }

    takeBufferedAudio() {
        const audio = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
        this.chunks = [];
        this.bufferedBytes = 0;
        return audio;
    }

    async processAudioChunk() {
        if (!this.isRunning || this.bufferedBytes === 0 || this.busy) return;

        const audio = this.takeBufferedAudio();
        this.busy = true;
        try {
            const useServer = typeof this.whisperService.hasServer === 'function' && this.whisperService.hasServer(this.model);
            const text = useServer
                ? await this.transcribeViaServer(audio)
                : await this.transcribeViaProcess(audio);
            this.emitTranscription(text);
        } catch (error) {
            console.error(`[WhisperSTT-${this.sessionId}] Processing error:`, error);
            this.emitError(error);
        } finally {
            this.busy = false;
        }
    }

    async transcribeViaServer(audio) {
        const wav = Buffer.concat([pcm.wavHeader(audio.length, WHISPER_SAMPLE_RATE), audio]);
        return this.whisperService.transcribeViaServer(this.model, wav);
    }

    async transcribeViaProcess(audio) {
        const tempFile = await this.whisperService.saveAudioToTemp(audio, this.sessionId, WHISPER_SAMPLE_RATE);
        if (!tempFile || typeof tempFile !== 'string') {
            throw new Error(`Invalid temp file path: ${tempFile}`);
        }

        try {
            const whisperPath = await this.whisperService.getWhisperPath();
            const modelPath = await this.whisperService.getModelPath(this.model);
            if (!whisperPath || !modelPath) {
                throw new Error(`Invalid whisper or model path: ${whisperPath}, ${modelPath}`);
            }

            return await new Promise((resolve, reject) => {
                const proc = spawn(whisperPath, [
                    '-m', modelPath,
                    '-f', tempFile,
                    '--no-timestamps',
                    '--language', 'auto',
                    '--threads', '4',
                    '--print-progress', 'false',
                ]);
                this.process = proc;

                let output = '';
                let errorOutput = '';
                proc.stdout.on('data', data => { output += data.toString(); });
                proc.stderr.on('data', data => { errorOutput += data.toString(); });
                proc.on('error', reject);
                proc.on('close', code => {
                    if (this.process === proc) this.process = null;
                    if (code === 0) {
                        resolve(output);
                    } else {
                        reject(new Error(`whisper-cli exited with code ${code}: ${errorOutput.trim().slice(-500)}`));
                    }
                });
            });
        } finally {
            await this.whisperService.cleanupTempFile(tempFile);
        }
    }

    emitTranscription(rawText) {
        const transcription = (rawText || '').trim();
        if (!transcription || transcription === this.lastTranscription) return;
        this.lastTranscription = transcription;
        console.log(`[WhisperSTT-${this.sessionId}] Transcription: "${transcription}"`);
        this.emit('transcription', {
            text: transcription,
            timestamp: Date.now(),
            confidence: 1.0,
            sessionId: this.sessionId,
        });
    }

    emitError(error) {
        // EventEmitter throws on an unhandled 'error' event; only emit when someone listens.
        if (this.listenerCount('error') > 0) this.emit('error', error);
    }

    sendRealtimeInput(audioData) {
        if (!this.isRunning) {
            console.warn(`[WhisperSTT-${this.sessionId}] Session not running, cannot accept audio`);
            return;
        }

        const buf = pcm.toBuffer(audioData);
        if (!buf) {
            console.error('[WhisperSTT] Invalid audio data type:', typeof audioData);
            return;
        }
        if (buf.length < 2) return;

        const resampled = this.resampler.process(pcm.bufferToInt16(buf));
        if (resampled.length === 0) return;
        const out = pcm.int16ToBuffer(resampled);
        this.chunks.push(out);
        this.bufferedBytes += out.length;
    }

    async close() {
        console.log(`[WhisperSTT-${this.sessionId}] Closing session`);
        this.isRunning = false;

        if (this.processingInterval) {
            clearInterval(this.processingInterval);
            this.processingInterval = null;
        }

        if (this.process) {
            this.process.kill('SIGTERM');
            this.process = null;
        }

        this.chunks = [];
        this.bufferedBytes = 0;
        this.removeAllListeners();
    }
}

class WhisperProvider {
    static async validateApiKey() {
        // Whisper is a local service, no API key validation needed.
        return { success: true };
    }

    constructor() {
        this.whisperService = null;
    }

    async initialize() {
        if (!this.whisperService) {
            this.whisperService = require('../../services/whisperService');
            if (!this.whisperService.isInitialized) {
                await this.whisperService.initialize();
            }
        }
    }

    async createSTT(config) {
        await this.initialize();

        const model = config.model || 'whisper-tiny';
        const sessionType = config.sessionType || 'unknown';
        console.log(`[WhisperProvider] Creating ${sessionType} STT session with model: ${model}`);

        const sessionId = `${sessionType}_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
        const session = new WhisperSTTSession(model, this.whisperService, sessionId);
        console.log(`[WhisperProvider] Created session: ${sessionId}`);

        if (config.callbacks) {
            if (config.callbacks.onmessage) session.on('transcription', config.callbacks.onmessage);
            if (config.callbacks.onerror) session.on('error', config.callbacks.onerror);
            if (config.callbacks.onclose) session.on('close', config.callbacks.onclose);
        }

        const initialized = await session.initialize();
        if (!initialized) {
            throw new Error('Failed to initialize Whisper STT session');
        }

        return session;
    }

    async createLLM() {
        throw new Error('Whisper provider does not support LLM functionality');
    }

    async createStreamingLLM() {
        console.warn('[WhisperProvider] Streaming LLM is not supported by Whisper.');
        throw new Error('Whisper does not support LLM.');
    }
}

module.exports = {
    WhisperProvider,
    WhisperSTTSession,
    WHISPER_SAMPLE_RATE,
    INPUT_SAMPLE_RATE,
};
