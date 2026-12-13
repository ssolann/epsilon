const { EventEmitter } = require('events');
const { spawn, exec } = require('child_process');
const { promisify } = require('util');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const crypto = require('crypto');
const net = require('net');
const { spawnAsync } = require('../utils/spawnHelper');
const { DOWNLOAD_CHECKSUMS } = require('../config/checksums');
const pcm = require('../utils/pcm');

const execAsync = promisify(exec);

const fsPromises = fs.promises;

// whisper-server keeps a model resident between requests. Loading a model per
// chunk (the whisper-cli path) costs ~100 ms for base and seconds for medium on
// every 1.5 s of audio; the server brings a chunk down to inference time only.
const SERVER_START_TIMEOUT_MS = 90 * 1000; // medium on a slow disk can take a while
const SERVER_THREADS = 4;

class WhisperService extends EventEmitter {
    constructor() {
        super();
        this.serviceName = 'WhisperService';
        
        // 경로 및 디렉토리
        this.whisperPath = null;
        this.modelsDir = null;
        this.tempDir = null;
        
        // 세션 관리 (세션 풀 내장)
        this.sessionPool = [];
        this.activeSessions = new Map();
        this.maxSessions = 3;

        // Persistent whisper-server processes, one per model: modelId -> { proc, port, ready, starting }
        this.servers = new Map();
        this.serverPath = undefined; // undefined = not probed yet, null = not available

        // 설치 상태
        this.installState = {
            isInstalled: false,
            isInitialized: false
        };
        
        // 사용 가능한 모델
        this.availableModels = {
            'whisper-tiny': {
                name: 'Tiny',
                size: '39M',
                minBytes: 70 * 1024 * 1024,
                url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin'
            },
            'whisper-base': {
                name: 'Base',
                size: '74M',
                minBytes: 140 * 1024 * 1024,
                url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin'
            },
            'whisper-small': {
                name: 'Small',
                size: '244M',
                minBytes: 450 * 1024 * 1024,
                url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin'
            },
            'whisper-medium': {
                name: 'Medium',
                size: '769M',
                minBytes: 1400 * 1024 * 1024,
                url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.bin'
            }
        };
    }


    // Base class methods integration
    getPlatform() {
        return process.platform;
    }

    async checkCommand(command) {
        try {
            const platform = this.getPlatform();
            const checkCmd = platform === 'win32' ? 'where' : 'which';
            const { stdout } = await execAsync(`${checkCmd} ${command}`);
            return stdout.trim();
        } catch (error) {
            return null;
        }
    }

    async waitForService(checkFn, maxAttempts = 30, delayMs = 1000) {
        for (let i = 0; i < maxAttempts; i++) {
            if (await checkFn()) {
                console.log(`[${this.serviceName}] Service is ready`);
                return true;
            }
            await new Promise(resolve => setTimeout(resolve, delayMs));
        }
        throw new Error(`${this.serviceName} service failed to start within timeout`);
    }

    async downloadFile(url, destination, options = {}) {
        const { 
            onProgress = null,
            headers = { 'User-Agent': 'Epsilon-App' },
            timeout = 300000,
            modelId = null
        } = options;

        return new Promise((resolve, reject) => {
            const file = fs.createWriteStream(destination);
            let downloadedSize = 0;
            let totalSize = 0;

            const request = https.get(url, { headers }, (response) => {
                if ([301, 302, 307, 308].includes(response.statusCode)) {
                    file.close();
                    fs.unlink(destination, () => {});
                    
                    if (!response.headers.location) {
                        reject(new Error('Redirect without location header'));
                        return;
                    }
                    
                    console.log(`[${this.serviceName}] Following redirect from ${url} to ${response.headers.location}`);
                    this.downloadFile(response.headers.location, destination, options)
                        .then(resolve)
                        .catch(reject);
                    return;
                }

                if (response.statusCode !== 200) {
                    file.close();
                    fs.unlink(destination, () => {});
                    reject(new Error(`Download failed: ${response.statusCode} ${response.statusMessage}`));
                    return;
                }

                totalSize = parseInt(response.headers['content-length'], 10) || 0;

                response.on('data', (chunk) => {
                    downloadedSize += chunk.length;
                    
                    if (totalSize > 0) {
                        const progress = Math.round((downloadedSize / totalSize) * 100);
                        
                        if (onProgress) {
                            onProgress(progress, downloadedSize, totalSize);
                        }
                    }
                });

                response.pipe(file);

                file.on('finish', () => {
                    file.close(() => {
                        resolve({ success: true, size: downloadedSize });
                    });
                });
            });

            request.on('timeout', () => {
                request.destroy();
                file.close();
                fs.unlink(destination, () => {});
                reject(new Error('Download timeout'));
            });

            request.on('error', (err) => {
                file.close();
                fs.unlink(destination, () => {});
                this.emit('download-error', { url, error: err, modelId });
                reject(err);
            });

            request.setTimeout(timeout);

            file.on('error', (err) => {
                fs.unlink(destination, () => {});
                reject(err);
            });
        });
    }

    async downloadWithRetry(url, destination, options = {}) {
        const { 
            maxRetries = 3, 
            retryDelay = 1000, 
            expectedChecksum = null,
            modelId = null,
            ...downloadOptions 
        } = options;
        
        // Download into a sibling temp path and only rename into place once the
        // bytes are complete (and the checksum passes), so an interrupted download
        // never leaves a truncated file at the final path.
        const partialPath = `${destination}.part`;

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                const result = await this.downloadFile(url, partialPath, { 
                    ...downloadOptions, 
                    modelId 
                });
                
                if (expectedChecksum) {
                    const isValid = await this.verifyChecksum(partialPath, expectedChecksum);
                    if (!isValid) {
                        throw new Error('Checksum verification failed');
                    }
                    console.log(`[${this.serviceName}] Checksum verified successfully`);
                }
                
                await fsPromises.rename(partialPath, destination);
                return result;
            } catch (error) {
                await fsPromises.unlink(partialPath).catch(() => {});
                if (attempt === maxRetries) {
                    throw error;
                }
                
                console.log(`Download attempt ${attempt} failed, retrying in ${retryDelay}ms...`);
                await new Promise(resolve => setTimeout(resolve, retryDelay * attempt));
            }
        }
    }

    async verifyChecksum(filePath, expectedChecksum) {
        return new Promise((resolve, reject) => {
            const hash = crypto.createHash('sha256');
            const stream = fs.createReadStream(filePath);
            
            stream.on('data', (data) => hash.update(data));
            stream.on('end', () => {
                const fileChecksum = hash.digest('hex');
                console.log(`[${this.serviceName}] File checksum: ${fileChecksum}`);
                console.log(`[${this.serviceName}] Expected checksum: ${expectedChecksum}`);
                resolve(fileChecksum === expectedChecksum);
            });
            stream.on('error', reject);
        });
    }

    async autoInstall(onProgress) {
        const platform = this.getPlatform();
        console.log(`[${this.serviceName}] Starting auto-installation for ${platform}`);
        
        try {
            switch(platform) {
                case 'darwin':
                    return await this.installMacOS(onProgress);
                case 'win32':
                    return await this.installWindows(onProgress);
                case 'linux':
                    return await this.installLinux();
                default:
                    throw new Error(`Unsupported platform: ${platform}`);
            }
        } catch (error) {
            console.error(`[${this.serviceName}] Auto-installation failed:`, error);
            throw error;
        }
    }

    async shutdown(force = false) {
        console.log(`[${this.serviceName}] Starting ${force ? 'forced' : 'graceful'} shutdown...`);
        
        const isRunning = await this.isServiceRunning();
        if (!isRunning) {
            console.log(`[${this.serviceName}] Service not running, nothing to shutdown`);
            return true;
        }

        const platform = this.getPlatform();
        
        try {
            switch(platform) {
                case 'darwin':
                    return await this.shutdownMacOS(force);
                case 'win32':
                    return await this.shutdownWindows(force);
                case 'linux':
                    return await this.shutdownLinux(force);
                default:
                    console.warn(`[${this.serviceName}] Unsupported platform for shutdown: ${platform}`);
                    return false;
            }
        } catch (error) {
            console.error(`[${this.serviceName}] Error during shutdown:`, error);
            return false;
        }
    }

    async initialize() {
        if (this.installState.isInitialized) return;

        try {
            const homeDir = os.homedir();
            const whisperDir = path.join(homeDir, '.epsilon', 'whisper');
            
            this.modelsDir = path.join(whisperDir, 'models');
            this.tempDir = path.join(whisperDir, 'temp');
            
            // Windows에서는 .exe 확장자 필요
            const platform = this.getPlatform();
            const whisperExecutable = platform === 'win32' ? 'whisper-whisper.exe' : 'whisper';
            this.whisperPath = path.join(whisperDir, 'bin', whisperExecutable);

            await this.ensureDirectories();
            await this.ensureWhisperBinary();
            
            this.installState.isInitialized = true;
            console.log('[WhisperService] Initialized successfully');
        } catch (error) {
            console.error('[WhisperService] Initialization failed:', error);
            // Emit error event - LocalAIManager가 처리
            this.emit('error', {
                errorType: 'initialization-failed',
                error: error.message
            });
            throw error;
        }
    }

    async ensureDirectories() {
        await fsPromises.mkdir(this.modelsDir, { recursive: true });
        await fsPromises.mkdir(this.tempDir, { recursive: true });
        await fsPromises.mkdir(path.dirname(this.whisperPath), { recursive: true });
    }

    //  local stt session
    async getSession(config) {
        // check available session
        const availableSession = this.sessionPool.find(s => !s.inUse);
        if (availableSession) {
            availableSession.inUse = true;
            await availableSession.reconfigure(config);
            return availableSession;
        }

        // create new session
        if (this.activeSessions.size >= this.maxSessions) {
            throw new Error('Maximum session limit reached');
        }

        const session = new WhisperSession(config, this);
        await session.initialize();
        this.activeSessions.set(session.id, session);
        
        return session;
    }

    async releaseSession(sessionId) {
        const session = this.activeSessions.get(sessionId);
        if (session) {
            await session.cleanup();
            session.inUse = false;
            
            // add to session pool
            if (this.sessionPool.length < 2) {
                this.sessionPool.push(session);
            } else {
                // remove session
                await session.destroy();
                this.activeSessions.delete(sessionId);
            }
        }
    }

    //cleanup
    async cleanup() {
        // cleanup all sessions
        for (const session of this.activeSessions.values()) {
            await session.destroy();
        }

        this.activeSessions.clear();
        this.sessionPool = [];
        this.stopServers();
    }

    // ── Persistent whisper-server ─────────────────────────────────────────────

    /** Locate whisper-server: on PATH, or next to the whisper-cli binary we use. Cached. */
    async getServerPath() {
        if (this.serverPath !== undefined) return this.serverPath;

        const onPath = await this.checkCommand('whisper-server');
        if (onPath) {
            this.serverPath = onPath;
            return onPath;
        }

        if (this.whisperPath) {
            const ext = this.getPlatform() === 'win32' ? '.exe' : '';
            const sibling = path.join(path.dirname(this.whisperPath), `whisper-server${ext}`);
            try {
                await fsPromises.access(sibling, fs.constants.X_OK);
                this.serverPath = sibling;
                return sibling;
            } catch (error) {
                // not there
            }
        }

        console.log('[WhisperService] whisper-server not found; sessions will spawn whisper-cli per chunk');
        this.serverPath = null;
        return null;
    }

    hasServer(modelId) {
        return this.servers.get(modelId)?.ready === true;
    }

    getFreePort() {
        return new Promise((resolve, reject) => {
            const srv = net.createServer();
            srv.unref();
            srv.on('error', reject);
            srv.listen(0, '127.0.0.1', () => {
                const { port } = srv.address();
                srv.close(() => resolve(port));
            });
        });
    }

    /**
     * Start (or reuse) a whisper-server for the model. Resolves once it answers HTTP.
     * Throws when no server binary exists so callers can fall back to whisper-cli.
     */
    async ensureServer(modelId) {
        const existing = this.servers.get(modelId);
        if (existing) {
            if (existing.ready) return existing;
            if (existing.starting) return existing.starting;
        }

        // Reserve the slot before the first await: the "my" and "their" sessions
        // ask for the same model back to back, and a slot taken only after the
        // lookups let the second call start a second server the map never saw.
        const entry = { proc: null, port: null, ready: false, starting: null, modelId };
        this.servers.set(modelId, entry);

        entry.starting = (async () => {
            const serverPath = await this.getServerPath();
            if (!serverPath) throw new Error('whisper-server binary not available');

            const modelPath = await this.getModelPath(modelId);
            const port = await this.getFreePort();
            entry.port = port;

            const args = [
                '-m', modelPath,
                '--host', '127.0.0.1',
                '--port', String(port),
                '-t', String(SERVER_THREADS),
                '-l', 'auto',
                '--no-timestamps',
            ];
            console.log(`[WhisperService] Starting whisper-server for ${modelId} on port ${port}`);
            const proc = spawn(serverPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
            entry.proc = proc;

            let stderrTail = '';
            proc.stderr.on('data', data => {
                stderrTail = (stderrTail + data.toString()).slice(-2000);
            });
            proc.stdout.on('data', () => {});
            proc.on('error', err => {
                console.error(`[WhisperService] whisper-server (${modelId}) error:`, err.message);
            });
            proc.on('close', code => {
                console.log(`[WhisperService] whisper-server (${modelId}) exited with code ${code}`);
                if (this.servers.get(modelId) === entry) this.servers.delete(modelId);
            });

            const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
            while (Date.now() < deadline) {
                if (proc.exitCode !== null) {
                    throw new Error(`whisper-server exited during startup (code ${proc.exitCode}): ${stderrTail.trim().slice(-500)}`);
                }
                if (await this.pingServer(port)) {
                    entry.ready = true;
                    entry.starting = null;
                    console.log(`[WhisperService] whisper-server for ${modelId} ready on port ${port}`);
                    return entry;
                }
                await new Promise(r => setTimeout(r, 150));
            }
            throw new Error('whisper-server did not become ready in time');
        })().catch(err => {
            if (this.servers.get(modelId) === entry) this.servers.delete(modelId);
            if (entry.proc && entry.proc.exitCode === null) entry.proc.kill('SIGTERM');
            throw err;
        });

        return entry.starting;
    }

    async pingServer(port) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/`, { method: 'GET', signal: AbortSignal.timeout(1000) });
            return res.status > 0;
        } catch (error) {
            return false;
        }
    }

    /** POST a 16 kHz mono WAV to the model's server and return the transcript text. */
    async transcribeViaServer(modelId, wavBuffer) {
        const entry = this.servers.get(modelId);
        if (!entry || !entry.ready) throw new Error(`whisper-server for ${modelId} is not running`);

        const form = new FormData();
        form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'chunk.wav');
        form.append('response_format', 'json');
        form.append('temperature', '0.0');
        // Each chunk is independent. Without these the server feeds the previous
        // request's tokens in as prompt context and quickly degenerates to one word.
        form.append('no_context', 'true');
        form.append('max_context', '0');

        const res = await fetch(`http://127.0.0.1:${entry.port}/inference`, {
            method: 'POST',
            body: form,
            signal: AbortSignal.timeout(60 * 1000),
        });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            throw new Error(`whisper-server HTTP ${res.status}: ${body.slice(0, 300)}`);
        }
        const json = await res.json();
        if (json && typeof json.error === 'string') throw new Error(`whisper-server: ${json.error}`);
        return typeof json?.text === 'string' ? json.text : '';
    }

    stopServers() {
        if (this.servers.size === 0) return;
        for (const [modelId, entry] of this.servers) {
            if (entry.proc && entry.proc.exitCode === null) {
                console.log(`[WhisperService] Stopping whisper-server for ${modelId}`);
                entry.proc.kill('SIGTERM');
            }
        }
        this.servers.clear();
    }

    async ensureWhisperBinary() {
        const whisperCliPath = await this.checkCommand('whisper-cli');
        if (whisperCliPath) {
            this.whisperPath = whisperCliPath;
            console.log(`[WhisperService] Found whisper-cli at: ${this.whisperPath}`);
            return;
        }

        const whisperPath = await this.checkCommand('whisper');
        if (whisperPath) {
            this.whisperPath = whisperPath;
            console.log(`[WhisperService] Found whisper at: ${this.whisperPath}`);
            return;
        }

        try {
            await fsPromises.access(this.whisperPath, fs.constants.X_OK);
            console.log('[WhisperService] Custom whisper binary found');
            return;
        } catch (error) {
            // Continue to installation
        }

        const platform = this.getPlatform();
        if (platform === 'darwin') {
            console.log('[WhisperService] Whisper not found, trying Homebrew installation...');
            try {
                await this.installViaHomebrew();
                // verify installation
                const verified = await this.verifyInstallation();
                if (!verified.success) {
                    throw new Error(verified.error);
                }
                return;
            } catch (error) {
                console.log('[WhisperService] Homebrew installation failed:', error.message);
            }
        }

        await this.autoInstall();
        
        // verify installation
        const verified = await this.verifyInstallation();
        if (!verified.success) {
            throw new Error(`Whisper installation verification failed: ${verified.error}`);
        }
    }

    async installViaHomebrew() {
        const brewPath = await this.checkCommand('brew');
        if (!brewPath) {
            throw new Error('Homebrew not found. Please install Homebrew first.');
        }

        console.log('[WhisperService] Installing whisper-cpp via Homebrew...');
        await spawnAsync('brew', ['install', 'whisper-cpp']);
        
        const whisperCliPath = await this.checkCommand('whisper-cli');
        if (whisperCliPath) {
            this.whisperPath = whisperCliPath;
            console.log(`[WhisperService] Whisper-cli installed via Homebrew at: ${this.whisperPath}`);
        } else {
            const whisperPath = await this.checkCommand('whisper');
            if (whisperPath) {
                this.whisperPath = whisperPath;
                console.log(`[WhisperService] Whisper installed via Homebrew at: ${this.whisperPath}`);
            }
        }
    }


    async ensureModelAvailable(modelId) {
        if (!this.installState.isInitialized) {
            console.log('[WhisperService] Service not initialized, initializing now...');
            await this.initialize();
        }

        const modelInfo = this.availableModels[modelId];
        if (!modelInfo) {
            throw new Error(`Unknown model: ${modelId}. Available models: ${Object.keys(this.availableModels).join(', ')}`);
        }

        const modelPath = await this.getModelPath(modelId);
        const check = await this.verifyModelFile(modelId, modelPath);
        if (check.valid) {
            console.log(`[WhisperService] Model ${modelId} already available at: ${modelPath}`);
            return;
        }

        if (check.reason === 'missing') {
            console.log(`[WhisperService] Model ${modelId} not found, downloading...`);
        } else {
            console.warn(`[WhisperService] Model ${modelId} at ${modelPath} is invalid (${check.reason}), deleting and re-downloading...`);
            await this.removeModelFile(modelPath);
        }
        await this.downloadModel(modelId);
    }

    /**
     * Check that a model file on disk is complete: it must exist, be at least the
     * model's plausible minimum size, and (when a sha256 is known) hash to the
     * expected value. A successful hash is recorded in a `<model>.verified`
     * marker keyed on size + mtime so later calls do not re-read gigabytes.
     * @returns {Promise<{valid: boolean, reason?: 'missing'|'too-small'|'checksum-mismatch'}>}
     */
    async verifyModelFile(modelId, modelPath) {
        let stat;
        try {
            stat = await fsPromises.stat(modelPath);
        } catch (error) {
            return { valid: false, reason: 'missing' };
        }

        const minBytes = this.availableModels[modelId]?.minBytes || 0;
        if (stat.size < minBytes) {
            return { valid: false, reason: 'too-small' };
        }

        const expectedChecksum = DOWNLOAD_CHECKSUMS.whisper.models[modelId]?.sha256;
        if (!expectedChecksum) {
            return { valid: true };
        }

        const marker = await this.readVerifiedMarker(modelPath);
        if (marker && marker.sha256 === expectedChecksum && marker.size === stat.size && marker.mtimeMs === stat.mtimeMs) {
            return { valid: true };
        }

        const isValid = await this.verifyChecksum(modelPath, expectedChecksum);
        if (!isValid) {
            return { valid: false, reason: 'checksum-mismatch' };
        }
        await this.writeVerifiedMarker(modelPath, expectedChecksum, stat);
        return { valid: true };
    }

    verifiedMarkerPath(modelPath) {
        return `${modelPath}.verified`;
    }

    async readVerifiedMarker(modelPath) {
        try {
            return JSON.parse(await fsPromises.readFile(this.verifiedMarkerPath(modelPath), 'utf8'));
        } catch (error) {
            return null;
        }
    }

    async writeVerifiedMarker(modelPath, sha256, stat = null) {
        try {
            const s = stat || await fsPromises.stat(modelPath);
            await fsPromises.writeFile(
                this.verifiedMarkerPath(modelPath),
                JSON.stringify({ sha256, size: s.size, mtimeMs: s.mtimeMs })
            );
        } catch (error) {
            console.warn(`[WhisperService] Could not write verified marker for ${modelPath}:`, error.message);
        }
    }

    async removeModelFile(modelPath) {
        await fsPromises.unlink(modelPath).catch(() => {});
        await fsPromises.unlink(this.verifiedMarkerPath(modelPath)).catch(() => {});
    }

    async downloadModel(modelId) {
        const modelInfo = this.availableModels[modelId];
        const modelPath = await this.getModelPath(modelId);
        const checksumInfo = DOWNLOAD_CHECKSUMS.whisper.models[modelId];
        
        // Emit progress event - LocalAIManager가 처리
        this.emit('install-progress', { 
            model: modelId, 
            progress: 0 
        });
        
        await this.downloadWithRetry(modelInfo.url, modelPath, {
            expectedChecksum: checksumInfo?.sha256,
            modelId, // pass modelId to LocalAIServiceBase for event handling
            onProgress: (progress) => {
                // Emit progress event - LocalAIManager가 처리
                this.emit('install-progress', { 
                    model: modelId, 
                    progress 
                });
            }
        });
        
        if (checksumInfo?.sha256) {
            await this.writeVerifiedMarker(modelPath, checksumInfo.sha256);
        }
        console.log(`[WhisperService] Model ${modelId} downloaded successfully`);
        this.emit('model-download-complete', { modelId });
    }

    async handleDownloadModel(modelId) {
        try {
            console.log(`[WhisperService] Handling download for model: ${modelId}`);

            if (!this.installState.isInitialized) {
                await this.initialize();
            }

            await this.ensureModelAvailable(modelId);
            
            return { success: true };
        } catch (error) {
            console.error(`[WhisperService] Failed to handle download for model ${modelId}:`, error);
            return { success: false, error: error.message };
        }
    }

    async handleGetInstalledModels() {
        try {
            if (!this.installState.isInitialized) {
                await this.initialize();
            }
            const models = await this.getInstalledModels();
            return { success: true, models };
        } catch (error) {
            console.error('[WhisperService] Failed to get installed models:', error);
            return { success: false, error: error.message };
        }
    }

    async getModelPath(modelId) {
        if (!this.installState.isInitialized || !this.modelsDir) {
            throw new Error('WhisperService is not initialized. Call initialize() first.');
        }
        return path.join(this.modelsDir, `${modelId}.bin`);
    }

    async getWhisperPath() {
        return this.whisperPath;
    }

    async saveAudioToTemp(audioBuffer, sessionId = '', sampleRate = 16000) {
        const timestamp = Date.now();
        const random = Math.random().toString(36).substr(2, 6);
        const sessionPrefix = sessionId ? `${sessionId}_` : '';
        const tempFile = path.join(this.tempDir, `audio_${sessionPrefix}${timestamp}_${random}.wav`);

        const wavHeader = this.createWavHeader(audioBuffer.length, sampleRate);
        const wavBuffer = Buffer.concat([wavHeader, audioBuffer]);

        await fsPromises.writeFile(tempFile, wavBuffer);
        return tempFile;
    }

    /** The header must state the real rate of the samples; callers resample to 16 kHz first. */
    createWavHeader(dataSize, sampleRate = 16000) {
        return pcm.wavHeader(dataSize, sampleRate);
    }

    async cleanupTempFile(filePath) {
        if (!filePath || typeof filePath !== 'string') {
            console.warn('[WhisperService] Invalid file path for cleanup:', filePath);
            return;
        }

        const filesToCleanup = [
            filePath,
            filePath.replace('.wav', '.txt'),
            filePath.replace('.wav', '.json')
        ];

        for (const file of filesToCleanup) {
            try {
                // Check if file exists before attempting to delete
                await fsPromises.access(file, fs.constants.F_OK);
                await fsPromises.unlink(file);
                console.log(`[WhisperService] Cleaned up: ${file}`);
            } catch (error) {
                // File doesn't exist or already deleted - this is normal
                if (error.code !== 'ENOENT') {
                    console.warn(`[WhisperService] Failed to cleanup ${file}:`, error.message);
                }
            }
        }
    }

    async getInstalledModels() {
        if (!this.installState.isInitialized) {
            console.log('[WhisperService] Service not initialized for getInstalledModels, initializing now...');
            await this.initialize();
        }

        const models = [];
        for (const [modelId, modelInfo] of Object.entries(this.availableModels)) {
            let installed = false;
            try {
                const modelPath = await this.getModelPath(modelId);
                const check = await this.verifyModelFile(modelId, modelPath);
                installed = check.valid;
                if (!installed && check.reason !== 'missing') {
                    // A partial or corrupt file is not an install; drop it so the UI offers a fresh download.
                    console.warn(`[WhisperService] Model ${modelId} at ${modelPath} is invalid (${check.reason}), removing`);
                    await this.removeModelFile(modelPath);
                }
            } catch (error) {
                console.warn(`[WhisperService] Could not check model ${modelId}:`, error.message);
            }
            models.push({
                id: modelId,
                name: modelInfo.name,
                size: modelInfo.size,
                installed
            });
        }
        return models;
    }

    async isServiceRunning() {
        return this.installState.isInitialized;
    }

    async startService() {
        if (!this.installState.isInitialized) {
            await this.initialize();
        }
        return true;
    }

    async stopService() {
        return true;
    }

    async isInstalled() {
        try {
            const whisperPath = await this.checkCommand('whisper-cli') || await this.checkCommand('whisper');
            return !!whisperPath;
        } catch (error) {
            return false;
        }
    }

    async installMacOS() {
        throw new Error('Binary installation not available for macOS. Please install Homebrew and run: brew install whisper-cpp');
    }

    async installWindows() {
        console.log('[WhisperService] Installing Whisper on Windows...');
        const version = 'v1.7.6';
        const binaryUrl = `https://github.com/ggml-org/whisper.cpp/releases/download/${version}/whisper-bin-x64.zip`;
        const tempFile = path.join(this.tempDir, 'whisper-binary.zip');
        
        try {
            console.log('[WhisperService] Step 1: Downloading Whisper binary...');
            await this.downloadWithRetry(binaryUrl, tempFile);
            
            console.log('[WhisperService] Step 2: Extracting archive...');
            const extractDir = path.join(this.tempDir, 'extracted');
            
            // 임시 압축 해제 디렉토리 생성
            await fsPromises.mkdir(extractDir, { recursive: true });
            
            // PowerShell 명령에서 경로를 올바르게 인용
            const expandCommand = `Expand-Archive -Path "${tempFile}" -DestinationPath "${extractDir}" -Force`;
            await spawnAsync('powershell', ['-command', expandCommand]);
            
            console.log('[WhisperService] Step 3: Finding and moving whisper executable...');
            
            // 압축 해제된 디렉토리에서 whisper.exe 파일 찾기
            const whisperExecutables = await this.findWhisperExecutables(extractDir);
            
            if (whisperExecutables.length === 0) {
                throw new Error('whisper.exe not found in extracted files');
            }
            
            // 첫 번째로 찾은 whisper.exe를 목표 위치로 복사
            const sourceExecutable = whisperExecutables[0];
            const targetDir = path.dirname(this.whisperPath);
            await fsPromises.mkdir(targetDir, { recursive: true });
            await fsPromises.copyFile(sourceExecutable, this.whisperPath);
            
            console.log('[WhisperService] Step 4: Verifying installation...');
            
            // 설치 검증
            await fsPromises.access(this.whisperPath, fs.constants.F_OK);
            
            // whisper.exe 실행 테스트
            try {
                await spawnAsync(this.whisperPath, ['--help']);
                console.log('[WhisperService] Whisper executable verified successfully');
            } catch (testError) {
                console.warn('[WhisperService] Whisper executable test failed, but file exists:', testError.message);
            }
            
            console.log('[WhisperService] Step 5: Cleanup...');
            
            // 임시 파일 정리
            await fsPromises.unlink(tempFile).catch(() => {});
            await this.removeDirectory(extractDir).catch(() => {});
            
            console.log('[WhisperService] Whisper installed successfully on Windows');
            return true;
            
        } catch (error) {
            console.error('[WhisperService] Windows installation failed:', error);
            
            // 실패 시 임시 파일 정리
            await fsPromises.unlink(tempFile).catch(() => {});
            await this.removeDirectory(path.join(this.tempDir, 'extracted')).catch(() => {});
            
            throw new Error(`Failed to install Whisper on Windows: ${error.message}`);
        }
    }
    
    // 압축 해제된 디렉토리에서 whisper.exe 파일들을 재귀적으로 찾기
    async findWhisperExecutables(dir) {
        const executables = [];
        
        try {
            const items = await fsPromises.readdir(dir, { withFileTypes: true });
            
            for (const item of items) {
                const fullPath = path.join(dir, item.name);
                
                if (item.isDirectory()) {
                    const subExecutables = await this.findWhisperExecutables(fullPath);
                    executables.push(...subExecutables);
                } else if (item.isFile() && (item.name === 'whisper-whisper.exe' || item.name === 'whisper.exe' || item.name === 'main.exe')) {
                    executables.push(fullPath);
                }
            }
        } catch (error) {
            console.warn('[WhisperService] Error reading directory:', dir, error.message);
        }
        
        return executables;
    }
    
    // 디렉토리 재귀적 삭제
    async removeDirectory(dir) {
        try {
            const items = await fsPromises.readdir(dir, { withFileTypes: true });
            
            for (const item of items) {
                const fullPath = path.join(dir, item.name);
                
                if (item.isDirectory()) {
                    await this.removeDirectory(fullPath);
                } else {
                    await fsPromises.unlink(fullPath);
                }
            }
            
            await fsPromises.rmdir(dir);
        } catch (error) {
            console.warn('[WhisperService] Error removing directory:', dir, error.message);
        }
    }

    async installLinux() {
        console.log('[WhisperService] Installing Whisper on Linux...');
        const version = 'v1.7.6';
        const binaryUrl = `https://github.com/ggml-org/whisper.cpp/releases/download/${version}/whisper-cpp-${version}-linux-x64.tar.gz`;
        const tempFile = path.join(this.tempDir, 'whisper-binary.tar.gz');
        
        try {
            await this.downloadWithRetry(binaryUrl, tempFile);
            const extractDir = path.dirname(this.whisperPath);
            await spawnAsync('tar', ['-xzf', tempFile, '-C', extractDir, '--strip-components=1']);
            await spawnAsync('chmod', ['+x', this.whisperPath]);
            await fsPromises.unlink(tempFile);
            console.log('[WhisperService] Whisper installed successfully on Linux');
            return true;
        } catch (error) {
            console.error('[WhisperService] Linux installation failed:', error);
            throw new Error(`Failed to install Whisper on Linux: ${error.message}`);
        }
    }

    async shutdownMacOS(force) {
        return true;
    }

    async shutdownWindows(force) {
        return true;
    }

    async shutdownLinux(force) {
        return true;
    }
}

// WhisperSession class
class WhisperSession {
    constructor(config, service) {
        this.id = `session_${Date.now()}_${Math.random()}`;
        this.config = config;
        this.service = service;
        this.process = null;
        this.inUse = true;
        this.audioBuffer = Buffer.alloc(0);
    }

    async initialize() {
        await this.service.ensureModelAvailable(this.config.model);
        this.startProcessingLoop();
    }

    async reconfigure(config) {
        this.config = config;
        await this.service.ensureModelAvailable(this.config.model);
    }

    startProcessingLoop() {
        // TODO: 실제 처리 루프 구현
    }

    async cleanup() {
        // 임시 파일 정리
        await this.cleanupTempFiles();
    }

    async cleanupTempFiles() {
        // TODO: 임시 파일 정리 구현
    }

    async destroy() {
        if (this.process) {
            this.process.kill();
        }
        // 임시 파일 정리
        await this.cleanupTempFiles();
    }
}

// verify installation
WhisperService.prototype.verifyInstallation = async function() {
    try {
        console.log('[WhisperService] Verifying installation...');
        
        // 1. check binary
        if (!this.whisperPath) {
            return { success: false, error: 'Whisper binary path not set' };
        }
        
        try {
            await fsPromises.access(this.whisperPath, fs.constants.X_OK);
        } catch (error) {
            return { success: false, error: 'Whisper binary not executable' };
        }
        
        // 2. check version
        try {
            const { stdout } = await spawnAsync(this.whisperPath, ['--help']);
            if (!stdout.includes('whisper')) {
                return { success: false, error: 'Invalid whisper binary' };
            }
        } catch (error) {
            return { success: false, error: 'Whisper binary not responding' };
        }
        
        // 3. check directories
        try {
            await fsPromises.access(this.modelsDir, fs.constants.W_OK);
            await fsPromises.access(this.tempDir, fs.constants.W_OK);
        } catch (error) {
            return { success: false, error: 'Required directories not accessible' };
        }
        
        console.log('[WhisperService] Installation verified successfully');
        return { success: true };
        
    } catch (error) {
        console.error('[WhisperService] Verification failed:', error);
        return { success: false, error: error.message };
    }
};

// Export singleton instance
const whisperService = new WhisperService();
// Last resort for exits that skip the app's shutdown (signals, crashes in
// before-quit): kill() is synchronous, so it is safe here.
process.once('exit', () => { try { whisperService.stopServers(); } catch (_) { /* exiting */ } });

module.exports = whisperService;
module.exports.WhisperService = WhisperService;
