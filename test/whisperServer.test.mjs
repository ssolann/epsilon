import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// Stub child_process.spawn before the service is loaded so no whisper-server runs.
const cp = require('node:child_process');
const spawned = [];
cp.spawn = (cmd, args) => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter();
    p.stderr = new EventEmitter();
    p.exitCode = null;
    p.pid = 1000 + spawned.length;
    p.args = args;
    p.kill = vi.fn(() => { p.exitCode = 0; });
    spawned.push(p);
    return p;
};
const { WhisperService } = require('../src/features/common/services/whisperService');

function service() {
    const svc = new WhisperService();
    let port = 50000;
    svc.getServerPath = async () => '/usr/bin/whisper-server';
    svc.getModelPath = async () => '/models/whisper-base.bin';
    svc.getFreePort = async () => port++;
    svc.pingServer = async () => true;
    return svc;
}

beforeEach(() => { spawned.length = 0; });

describe('WhisperService.ensureServer', () => {
    it('starts one server when two sessions ask for the same model at once', async () => {
        const svc = service();
        const [a, b] = await Promise.all([svc.ensureServer('whisper-base'), svc.ensureServer('whisper-base')]);
        expect(spawned.length).toBe(1);
        expect(a).toBe(b);
        expect(a.ready).toBe(true);
        expect(svc.servers.size).toBe(1);
    });

    it('reuses a ready server on a later call', async () => {
        const svc = service();
        const a = await svc.ensureServer('whisper-base');
        const b = await svc.ensureServer('whisper-base');
        expect(spawned.length).toBe(1);
        expect(a).toBe(b);
    });

    it('stopServers kills every server it started', async () => {
        const svc = service();
        await Promise.all([svc.ensureServer('whisper-base'), svc.ensureServer('whisper-base'), svc.ensureServer('whisper-tiny')]);
        expect(spawned.length).toBe(2);
        svc.stopServers();
        for (const p of spawned) expect(p.kill).toHaveBeenCalledWith('SIGTERM');
        expect(svc.servers.size).toBe(0);
    });

    it('drops the slot when startup fails so the next call retries', async () => {
        const svc = service();
        svc.pingServer = async () => { spawned[0].exitCode = 1; return false; };
        await expect(svc.ensureServer('whisper-base')).rejects.toThrow(/exited during startup/);
        expect(svc.servers.size).toBe(0);
    });
});
