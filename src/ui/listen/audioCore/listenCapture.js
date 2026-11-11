const createAecModule = require('./aec.js');

let aecModPromise = null;     // 한 번만 로드
let aecMod        = null;
let aecPtr        = 0;        // Rust Aec* 1개만 재사용

/** WASM 모듈 가져오고 1회 초기화 */
async function getAec () {
  if (aecModPromise) return aecModPromise;   // 캐시

    aecModPromise = createAecModule().then((M) => {
        aecMod = M; 

        console.log('WASM Module Loaded:', M); 
        // C 심볼 → JS 래퍼 바인딩 (딱 1번)
        M.newPtr   = M.cwrap('AecNew',        'number',
                            ['number','number','number','number']);
        M.cancel   = M.cwrap('AecCancelEcho', null,
                            ['number','number','number','number','number']);
        M.destroy  = M.cwrap('AecDestroy',    null, ['number']);
        return M;
    });

  return aecModPromise;
}

// ---------------------------
// Constants & Globals
// ---------------------------
const SAMPLE_RATE = 24000;
const AUDIO_CHUNK_DURATION = 0.1;
const SAMPLES_PER_CHUNK = SAMPLE_RATE * AUDIO_CHUNK_DURATION; // 2400
const SCRIPT_PROCESSOR_BUFFER_SIZE = 4096; // fallback path only
const AEC_FRAME_SIZE = 160;
const PCM_MIME_TYPE = 'audio/pcm;rate=24000';

// content.html lives in src/ui/app; the built worklet sits in public/build next to content.js.
const WORKLET_URL = new URL('../../../public/build/pcm-worklet.js', window.location.href).href;

const isLinux = window.api.platform.isLinux;
const isMacOS = window.api.platform.isMacOS;

let mediaStream = null;
let micMediaStream = null;
let audioContext = null;
let audioProcessor = null;
let systemAudioContext = null;
let systemAudioProcessor = null;

// Most recent 100 ms of system audio, as Int16, used as the AEC echo reference.
let latestSystemChunk = null;

// Scratch buffers reused for every chunk (IPC copies on send, so reuse is safe).
const sysF32Scratch = new Float32Array(SAMPLES_PER_CHUNK);
const micI16Scratch = new Int16Array(SAMPLES_PER_CHUNK);
const sysI16Scratch = new Int16Array(SAMPLES_PER_CHUNK);

// ---------------------------
// PCM helpers
// ---------------------------
function isVoiceActive(audioFloat32Array, threshold = 0.005) {
    if (!audioFloat32Array || audioFloat32Array.length === 0) {
        return false;
    }

    let sumOfSquares = 0;
    for (let i = 0; i < audioFloat32Array.length; i++) {
        sumOfSquares += audioFloat32Array[i] * audioFloat32Array[i];
    }
    const rms = Math.sqrt(sumOfSquares / audioFloat32Array.length);
    return rms > threshold;
}

/** Float32 [-1,1] → Int16 into `out` (allocates when `out` is missing or too small). */
function float32ToInt16(float32Array, out) {
    const n = float32Array.length;
    const int16Array = out && out.length >= n ? (out.length === n ? out : out.subarray(0, n)) : new Int16Array(n);
    for (let i = 0; i < n; i++) {
        let s = float32Array[i];
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        int16Array[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return int16Array;
}

function int16ToFloat32Into(int16Array, out) {
    const n = Math.min(int16Array.length, out.length);
    for (let i = 0; i < n; i++) out[i] = int16Array[i] / 32768;
    if (n < out.length) out.fill(0, n);
    return out;
}

/** Bytes from IPC (Uint8Array / ArrayBuffer / legacy base64 string) → aligned Int16Array view. */
function bytesToInt16(data) {
    if (typeof data === 'string') {
        const binary = atob(data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new Int16Array(bytes.buffer, 0, bytes.length >> 1);
    }
    if (data instanceof ArrayBuffer) {
        return new Int16Array(data, 0, data.byteLength >> 1);
    }
    if (ArrayBuffer.isView(data)) {
        if (data.byteOffset % 2 === 0) {
            return new Int16Array(data.buffer, data.byteOffset, data.byteLength >> 1);
        }
        return new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + (data.byteLength & ~1)));
    }
    return null;
}

/** Int16 samples → the bytes we ship over IPC (no base64; structured clone carries typed arrays). */
function int16ToBytes(int16Array) {
    return new Uint8Array(int16Array.buffer, int16Array.byteOffset, int16Array.byteLength);
}

/** Grows-as-needed Float32 accumulator for the ScriptProcessor fallback. */
class Float32Accumulator {
    constructor(capacity) {
        this.buf = new Float32Array(capacity);
        this.length = 0;
    }
    push(samples) {
        if (this.length + samples.length > this.buf.length) {
            const grown = new Float32Array(Math.max(this.buf.length * 2, this.length + samples.length));
            grown.set(this.buf.subarray(0, this.length));
            this.buf = grown;
        }
        this.buf.set(samples, this.length);
        this.length += samples.length;
    }
    take(n) {
        const out = this.buf.slice(0, n);
        this.buf.copyWithin(0, n, this.length);
        this.length -= n;
        return out;
    }
}

/* ───────────────────────── JS ↔︎ WASM 헬퍼 ───────────────────────── */
function int16PtrFromFloat32(mod, f32) {
  const len   = f32.length;
  const bytes = len * 2;
  const ptr   = mod._malloc(bytes);
  // HEAP16이 없으면 HEAPU8.buffer로 직접 래핑
  const heapBuf = (mod.HEAP16 ? mod.HEAP16.buffer : mod.HEAPU8.buffer);
  const i16   = new Int16Array(heapBuf, ptr, len);
  for (let i = 0; i < len; ++i) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    i16[i]  = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return { ptr, view: i16 };
}

function float32FromInt16View(i16) {
  const out = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; ++i) out[i] = i16[i] / 32768;
  return out;
}

/* 필요하다면 종료 시 */
function disposeAec () {
  getAec().then(mod => { if (aecPtr) mod.destroy(aecPtr); });
}

function runAecSync(micF32, sysF32) {
    if (!aecMod || !aecPtr || !aecMod.HEAPU8) {
        return micF32;
    }

    const frameSize = AEC_FRAME_SIZE;
    const numFrames = Math.floor(micF32.length / frameSize);

    const processedF32 = new Float32Array(micF32.length);

    // 시스템 오디오와 마이크 오디오의 길이를 맞춥니다. (안정성 확보)
    let alignedSysF32 = new Float32Array(micF32.length);
    if (sysF32.length > 0) {
        const lengthToCopy = Math.min(micF32.length, sysF32.length);
        alignedSysF32.set(sysF32.subarray(0, lengthToCopy));
    }

    // 2400개 샘플을 160개 프레임으로 나누어 루프 실행
    for (let i = 0; i < numFrames; i++) {
        const offset = i * frameSize;

        const micFrame = micF32.subarray(offset, offset + frameSize);
        const echoFrame = alignedSysF32.subarray(offset, offset + frameSize);

        const micPtr = int16PtrFromFloat32(aecMod, micFrame);
        const echoPtr = int16PtrFromFloat32(aecMod, echoFrame);
        const outPtr = aecMod._malloc(frameSize * 2);

        aecMod.cancel(aecPtr, micPtr.ptr, echoPtr.ptr, outPtr, frameSize);

        const heapBuf = (aecMod.HEAP16 ? aecMod.HEAP16.buffer : aecMod.HEAPU8.buffer);
        const outFrameI16 = new Int16Array(heapBuf, outPtr, frameSize);
        const outFrameF32 = float32FromInt16View(outFrameI16);

        processedF32.set(outFrameF32, offset);

        aecMod._free(micPtr.ptr);
        aecMod._free(echoPtr.ptr);
        aecMod._free(outPtr);
    }

    return processedF32;
}

// System audio data handler (main sends raw Int16LE bytes; older builds sent base64)
window.api.listenCapture.onSystemAudioData((event, { data }) => {
    const i16 = bytesToInt16(data);
    if (i16 && i16.length > 0) {
        latestSystemChunk = { samples: i16, timestamp: Date.now() };
    }
});

// ---------------------------
// Complete token tracker (exact from renderer.js)
// ---------------------------
let tokenTracker = {
    tokens: [],
    audioStartTime: null,

    addTokens(count, type = 'image') {
        const now = Date.now();
        this.tokens.push({
            timestamp: now,
            count: count,
            type: type,
        });

        this.cleanOldTokens();
    },

    calculateImageTokens(width, height) {
        const pixels = width * height;
        if (pixels <= 384 * 384) {
            return 85;
        }

        const tiles = Math.ceil(pixels / (768 * 768));
        return tiles * 85;
    },

    trackAudioTokens() {
        if (!this.audioStartTime) {
            this.audioStartTime = Date.now();
            return;
        }

        const now = Date.now();
        const elapsedSeconds = (now - this.audioStartTime) / 1000;

        const audioTokens = Math.floor(elapsedSeconds * 16);

        if (audioTokens > 0) {
            this.addTokens(audioTokens, 'audio');
            this.audioStartTime = now;
        }
    },

    cleanOldTokens() {
        const oneMinuteAgo = Date.now() - 60 * 1000;
        this.tokens = this.tokens.filter(token => token.timestamp > oneMinuteAgo);
    },

    getTokensInLastMinute() {
        this.cleanOldTokens();
        return this.tokens.reduce((total, token) => total + token.count, 0);
    },

    shouldThrottle() {
        const throttleEnabled = localStorage.getItem('throttleTokens') === 'true';
        if (!throttleEnabled) {
            return false;
        }

        const maxTokensPerMin = parseInt(localStorage.getItem('maxTokensPerMin') || '500000', 10);
        const throttleAtPercent = parseInt(localStorage.getItem('throttleAtPercent') || '75', 10);

        const currentTokens = this.getTokensInLastMinute();
        const throttleThreshold = Math.floor((maxTokensPerMin * throttleAtPercent) / 100);

        console.log(`Token check: ${currentTokens}/${maxTokensPerMin} (throttle at ${throttleThreshold})`);

        return currentTokens >= throttleThreshold;
    },

    // Reset the tracker
    reset() {
        this.tokens = [];
        this.audioStartTime = null;
    },
};

// Track audio tokens every few seconds
setInterval(() => {
    tokenTracker.trackAudioTokens();
}, 2000);

// ---------------------------
// Audio capture plumbing
// ---------------------------

/**
 * Turn a MediaStream into 100 ms Float32 chunks delivered to `onChunk`.
 * Uses an AudioWorklet (audio thread, 128-frame quanta) and falls back to a
 * ScriptProcessorNode when the worklet module cannot be loaded.
 */
async function createPcmSource(stream, onChunk) {
    const context = new AudioContext({ sampleRate: SAMPLE_RATE });
    await context.resume();
    const source = context.createMediaStreamSource(stream);

    let processor;
    try {
        await context.audioWorklet.addModule(WORKLET_URL);
        processor = new AudioWorkletNode(context, 'pcm-chunker', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            channelCount: 1,
            channelCountMode: 'explicit',
            processorOptions: { chunkSize: SAMPLES_PER_CHUNK },
        });
        processor.port.onmessage = (event) => onChunk(event.data);
        console.log('[listenCapture] Using AudioWorklet capture');
    } catch (err) {
        console.warn('[listenCapture] AudioWorklet unavailable, falling back to ScriptProcessor:', err);
        processor = context.createScriptProcessor(SCRIPT_PROCESSOR_BUFFER_SIZE, 1, 1);
        const acc = new Float32Accumulator(SCRIPT_PROCESSOR_BUFFER_SIZE * 4);
        processor.onaudioprocess = (e) => {
            acc.push(e.inputBuffer.getChannelData(0));
            while (acc.length >= SAMPLES_PER_CHUNK) {
                onChunk(acc.take(SAMPLES_PER_CHUNK));
            }
        };
    }

    source.connect(processor);
    processor.connect(context.destination); // keeps the graph alive; the node emits silence
    return { context, processor };
}

function sendMicChunk(int16Samples) {
    window.api.listenCapture
        .sendMicAudioContent({ data: int16ToBytes(int16Samples), mimeType: PCM_MIME_TYPE })
        .catch(err => console.error('[listenCapture] Failed to send mic audio:', err));
}

/** Mic path with WASM echo cancellation against the latest system-audio chunk (macOS / Windows). */
function handleMicChunkWithAec(micF32) {
    let processed = micF32;
    if (latestSystemChunk) {
        int16ToFloat32Into(latestSystemChunk.samples, sysF32Scratch);
        processed = runAecSync(micF32, sysF32Scratch);
    }
    sendMicChunk(float32ToInt16(processed, micI16Scratch));
}

/** Mic path without AEC (Linux). */
function handleMicChunkRaw(micF32) {
    sendMicChunk(float32ToInt16(micF32, micI16Scratch));
}

async function setupMicProcessing(micStream) {
    /* ── WASM 먼저 로드 ───────────────────────── */
    const mod = await getAec();
    if (!aecPtr) aecPtr = mod.newPtr(AEC_FRAME_SIZE, 1600, SAMPLE_RATE, 1);

    const { context, processor } = await createPcmSource(micStream, handleMicChunkWithAec);
    audioProcessor = processor;
    return { context, processor };
}

async function setupLinuxMicProcessing(micStream) {
    const { context, processor } = await createPcmSource(micStream, handleMicChunkRaw);
    audioProcessor = processor;
    return { context, processor };
}

async function setupSystemAudioProcessing(systemStream) {
    return createPcmSource(systemStream, (chunkF32) => {
        const i16 = float32ToInt16(chunkF32, sysI16Scratch);
        window.api.listenCapture
            .sendSystemAudioContent({ data: int16ToBytes(i16), mimeType: PCM_MIME_TYPE })
            .catch(error => console.error('Failed to send system audio:', error));
    });
}

// ---------------------------
// Main capture functions
// ---------------------------
async function startCapture(screenshotIntervalSeconds = 5, imageQuality = 'medium') {

    // Reset token tracker when starting new capture session
    tokenTracker.reset();
    latestSystemChunk = null;
    console.log('🎯 Token tracker reset for new capture session');

    try {
        if (isMacOS) {

            const sessionActive = await window.api.listenCapture.isSessionActive();
            if (!sessionActive) {
                throw new Error('STT sessions not initialized - please wait for initialization to complete');
            }

            // On macOS, use SystemAudioDump for audio and getDisplayMedia for screen
            console.log('Starting macOS capture with SystemAudioDump...');

            // Start macOS audio capture
            const audioResult = await window.api.listenCapture.startMacosSystemAudio();
            if (!audioResult.success) {
                console.warn('[listenCapture] macOS audio start failed:', audioResult.error);

                // 이미 실행 중 → stop 후 재시도
                if (audioResult.error === 'already_running') {
                    await window.api.listenCapture.stopMacosSystemAudio();
                    await new Promise(r => setTimeout(r, 500));
                    const retry = await window.api.listenCapture.startMacosSystemAudio();
                    if (!retry.success) {
                        throw new Error('Retry failed: ' + retry.error);
                    }
                } else {
                    throw new Error('Failed to start macOS audio capture: ' + audioResult.error);
                }
            }

            try {
                micMediaStream = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        sampleRate: SAMPLE_RATE,
                        channelCount: 1,
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true,
                    },
                    video: false,
                });

                console.log('macOS microphone capture started');
                const { context, processor } = await setupMicProcessing(micMediaStream);
                audioContext = context;
                audioProcessor = processor;
            } catch (micErr) {
                console.warn('Failed to get microphone on macOS:', micErr);
            }

            console.log('macOS screen capture started - audio handled by SystemAudioDump');
        } else if (isLinux) {

            const sessionActive = await window.api.listenCapture.isSessionActive();
            if (!sessionActive) {
                throw new Error('STT sessions not initialized - please wait for initialization to complete');
            }
            
            // Linux - use display media for screen capture and getUserMedia for microphone
            mediaStream = await navigator.mediaDevices.getDisplayMedia({
                video: {
                    frameRate: 1,
                    width: { ideal: 1920 },
                    height: { ideal: 1080 },
                },
                audio: false, // Don't use system audio loopback on Linux
            });

            // Get microphone input for Linux
            try {
                micMediaStream = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        sampleRate: SAMPLE_RATE,
                        channelCount: 1,
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true,
                    },
                    video: false,
                });

                console.log('Linux microphone capture started');

                const { context, processor } = await setupLinuxMicProcessing(micMediaStream);
                audioContext = context;
                audioProcessor = processor;
            } catch (micError) {
                console.warn('Failed to get microphone access on Linux:', micError);
                // Continue without microphone if permission denied
            }

            console.log('Linux screen capture started');
        } else {
            // Windows - capture mic and system audio separately using native loopback
            console.log('Starting Windows capture with native loopback audio...');

            // Ensure STT sessions are initialized before starting audio capture
            const sessionActive = await window.api.listenCapture.isSessionActive();
            if (!sessionActive) {
                throw new Error('STT sessions not initialized - please wait for initialization to complete');
            }

            // 1. Get user's microphone
            try {
                micMediaStream = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        sampleRate: SAMPLE_RATE,
                        channelCount: 1,
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true,
                    },
                    video: false,
                });
                console.log('Windows microphone capture started');
                const { context, processor } = await setupMicProcessing(micMediaStream);
                audioContext = context;
                audioProcessor = processor;
            } catch (micErr) {
                console.warn('Could not get microphone access on Windows:', micErr);
            }

            // 2. Get system audio using native Electron loopback
            try {
                mediaStream = await navigator.mediaDevices.getDisplayMedia({
                    video: true,
                    audio: true // This will now use native loopback from our handler
                });
                
                // Verify we got audio tracks
                const audioTracks = mediaStream.getAudioTracks();
                if (audioTracks.length === 0) {
                    throw new Error('No audio track in native loopback stream');
                }
                
                console.log('Windows native loopback audio capture started');
                const { context, processor } = await setupSystemAudioProcessing(mediaStream);
                systemAudioContext = context;
                systemAudioProcessor = processor;
            } catch (sysAudioErr) {
                console.error('Failed to start Windows native loopback audio:', sysAudioErr);
                // Continue without system audio
            }
        }
    } catch (err) {
        console.error('Error starting capture:', err);
    }
}

function stopCapture() {
    // Clean up microphone resources
    if (audioProcessor) {
        if (audioProcessor.port) audioProcessor.port.onmessage = null;
        audioProcessor.disconnect();
        audioProcessor = null;
    }
    if (audioContext) {
        audioContext.close();
        audioContext = null;
    }

    // Clean up system audio resources
    if (systemAudioProcessor) {
        if (systemAudioProcessor.port) systemAudioProcessor.port.onmessage = null;
        systemAudioProcessor.disconnect();
        systemAudioProcessor = null;
    }
    if (systemAudioContext) {
        systemAudioContext.close();
        systemAudioContext = null;
    }

    // Stop and release media stream tracks
    if (mediaStream) {
        mediaStream.getTracks().forEach(track => track.stop());
        mediaStream = null;
    }
    if (micMediaStream) {
        micMediaStream.getTracks().forEach(t => t.stop());
        micMediaStream = null;
    }
    latestSystemChunk = null;

    // Stop macOS audio capture if running
    if (isMacOS) {
        window.api.listenCapture.stopMacosSystemAudio().catch(err => {
            console.error('Error stopping macOS audio:', err);
        });
    }
}

// ---------------------------
// Exports & global registration
// ---------------------------
module.exports = {
    getAec,          // 새로 만든 초기화 함수
    runAecSync,      // sync 버전
    disposeAec,      // 필요시 Rust 객체 파괴
    startCapture,
    stopCapture,
    isLinux,
    isMacOS,
};

// Expose functions to global scope for external access (exact from renderer.js)
if (typeof window !== 'undefined') {
    window.listenCapture = module.exports;
    window.epsilon = window.epsilon || {};
    window.epsilon.startCapture = startCapture;
    window.epsilon.stopCapture = stopCapture;
}
