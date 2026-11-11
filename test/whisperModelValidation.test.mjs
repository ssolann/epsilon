import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const { WhisperService } = require('../src/features/common/services/whisperService');
const { DOWNLOAD_CHECKSUMS } = require('../src/features/common/config/checksums');

const GOOD = Buffer.from('ggml-fixture-model-bytes-0123456789abcdef');
const GOOD_SHA = crypto.createHash('sha256').update(GOOD).digest('hex');
const MODEL = 'whisper-tiny';

/** A service pointed at a temp models dir, marked initialized so no binary lookup or network runs. */
function makeService(dir) {
    const svc = new WhisperService();
    svc.modelsDir = dir;
    svc.tempDir = path.join(dir, 'tmp');
    fs.mkdirSync(svc.tempDir, { recursive: true });
    svc.whisperPath = path.join(dir, 'whisper');
    svc.installState.isInitialized = true;
    svc.availableModels[MODEL].minBytes = GOOD.length;
    // Fake network: every download writes the good fixture bytes.
    svc.downloadFile = vi.fn(async (url, destination, { onProgress } = {}) => {
        fs.writeFileSync(destination, GOOD);
        if (onProgress) onProgress(100, GOOD.length, GOOD.length);
        return { success: true, size: GOOD.length };
    });
    return svc;
}

let dir, modelPath, realSha;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-whisper-'));
    modelPath = path.join(dir, `${MODEL}.bin`);
    realSha = DOWNLOAD_CHECKSUMS.whisper.models[MODEL].sha256;
    DOWNLOAD_CHECKSUMS.whisper.models[MODEL].sha256 = GOOD_SHA;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
    DOWNLOAD_CHECKSUMS.whisper.models[MODEL].sha256 = realSha;
    fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
});

describe('ensureModelAvailable', () => {
    it('detects a truncated model file, removes it and re-downloads', async () => {
        fs.writeFileSync(modelPath, GOOD.subarray(0, 5));
        const svc = makeService(dir);
        const events = [];
        svc.on('install-progress', e => events.push(['progress', e]));
        svc.on('model-download-complete', e => events.push(['complete', e]));

        await svc.ensureModelAvailable(MODEL);

        expect(svc.downloadFile).toHaveBeenCalledTimes(1);
        expect(fs.readFileSync(modelPath)).toEqual(GOOD);
        expect(events[0]).toEqual(['progress', { model: MODEL, progress: 0 }]);
        expect(events.at(-1)).toEqual(['complete', { modelId: MODEL }]);
    });

    it('re-downloads a full-size file whose sha256 does not match', async () => {
        fs.writeFileSync(modelPath, Buffer.alloc(GOOD.length, 'x'));
        const svc = makeService(dir);
        await svc.ensureModelAvailable(MODEL);
        expect(svc.downloadFile).toHaveBeenCalledTimes(1);
        expect(fs.readFileSync(modelPath)).toEqual(GOOD);
    });

    it('leaves a good file alone and does not re-hash it on the next call', async () => {
        fs.writeFileSync(modelPath, GOOD);
        const svc = makeService(dir);
        const hashSpy = vi.spyOn(svc, 'verifyChecksum');

        await svc.ensureModelAvailable(MODEL);
        await svc.ensureModelAvailable(MODEL);

        expect(svc.downloadFile).not.toHaveBeenCalled();
        expect(hashSpy).toHaveBeenCalledTimes(1);
        expect(fs.readFileSync(modelPath)).toEqual(GOOD);
    });

    it('re-verifies after the file changes on disk despite a cached marker', async () => {
        fs.writeFileSync(modelPath, GOOD);
        const svc = makeService(dir);
        await svc.ensureModelAvailable(MODEL);

        // Simulate the file being replaced by a truncated copy between calls.
        fs.writeFileSync(modelPath, GOOD.subarray(0, 5));
        const past = new Date(Date.now() - 60_000);
        fs.utimesSync(modelPath, past, past);
        await svc.ensureModelAvailable(MODEL);

        expect(svc.downloadFile).toHaveBeenCalledTimes(1);
        expect(fs.readFileSync(modelPath)).toEqual(GOOD);
    });
});

describe('getInstalledModels', () => {
    it('reports a truncated model as not installed and removes the file', async () => {
        fs.writeFileSync(modelPath, GOOD.subarray(0, 5));
        const svc = makeService(dir);
        const models = await svc.getInstalledModels();
        expect(models.find(m => m.id === MODEL).installed).toBe(false);
        expect(fs.existsSync(modelPath)).toBe(false);
        expect(svc.downloadFile).not.toHaveBeenCalled();
    });

    it('reports a valid model as installed', async () => {
        fs.writeFileSync(modelPath, GOOD);
        const svc = makeService(dir);
        const models = await svc.getInstalledModels();
        expect(models.find(m => m.id === MODEL).installed).toBe(true);
    });
});

describe('downloadWithRetry', () => {
    it('never leaves a partial file at the final path when the download dies mid-stream', async () => {
        const svc = makeService(dir);
        svc.downloadFile = vi.fn(async (url, destination) => {
            fs.writeFileSync(destination, GOOD.subarray(0, 5));
            throw new Error('socket hang up');
        });
        const dest = path.join(dir, 'out.bin');
        await expect(svc.downloadWithRetry('https://x', dest, { maxRetries: 2, retryDelay: 0, expectedChecksum: GOOD_SHA }))
            .rejects.toThrow('socket hang up');
        expect(fs.existsSync(dest)).toBe(false);
        expect(fs.readdirSync(dir).filter(f => f.startsWith('out.bin'))).toEqual([]);
    });

    it('writes to a temp path and renames into place only after the checksum passes', async () => {
        const svc = makeService(dir);
        const seen = [];
        svc.downloadFile = vi.fn(async (url, destination) => {
            seen.push(destination);
            fs.writeFileSync(destination, GOOD);
            return { success: true, size: GOOD.length };
        });
        const dest = path.join(dir, 'out.bin');
        await svc.downloadWithRetry('https://x', dest, { expectedChecksum: GOOD_SHA });
        expect(seen[0]).not.toBe(dest);
        expect(fs.readFileSync(dest)).toEqual(GOOD);
        expect(fs.existsSync(seen[0])).toBe(false);
    });

    it('does not place a file whose checksum fails', async () => {
        const svc = makeService(dir);
        svc.downloadFile = vi.fn(async (url, destination) => {
            fs.writeFileSync(destination, Buffer.alloc(GOOD.length, 'x'));
            return { success: true, size: GOOD.length };
        });
        const dest = path.join(dir, 'out.bin');
        await expect(svc.downloadWithRetry('https://x', dest, { maxRetries: 1, expectedChecksum: GOOD_SHA }))
            .rejects.toThrow(/checksum/i);
        expect(fs.existsSync(dest)).toBe(false);
    });
});
