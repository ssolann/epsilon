// test/exportService.test.mjs
// exportService loads electron, four repositories and the settings service at
// require time, so all of them are seeded into the CJS cache first. Vitest
// runs each file in its own forked process, so the stubs leak nowhere.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const clipboard = { writeText: vi.fn() };
const sessionRepository = { getById: vi.fn(), getLatestListen: vi.fn() };
const sttRepository = { getAllTranscriptsBySessionId: vi.fn() };
const askRepository = { getAllAiMessagesBySessionId: vi.fn() };
const summaryRepository = { getSummaryBySessionId: vi.fn() };
const settingsService = { getSettings: vi.fn(), saveSettings: vi.fn() };

stub('electron', { clipboard });
stub('../src/features/common/repositories/session', sessionRepository);
stub('../src/features/listen/stt/repositories', sttRepository);
stub('../src/features/ask/repositories', askRepository);
stub('../src/features/listen/summary/repositories', summaryRepository);
stub('../src/features/settings/settingsService', settingsService);

const exportService = require('../src/features/export/exportService');

const START = Date.UTC(2026, 11, 20, 19, 2, 11) / 1000;
const SESSION = { id: 's1', title: 'Pricing changes', session_type: 'listen', started_at: START };
const TURNS = [{ speaker: 'Me', text: 'Thanks for joining.', start_at: START + 12, started_at_ms: (START + 12) * 1000, ended_at_ms: (START + 14) * 1000 }];

let dir;
let settings;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-service-'));
    settings = { exportAutoEnabled: true, exportFolder: dir, exportIncludeTranscript: true };
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionRepository.getById.mockImplementation(id => (id === 's1' ? SESSION : undefined));
    sessionRepository.getLatestListen.mockReturnValue(SESSION);
    sttRepository.getAllTranscriptsBySessionId.mockReturnValue(TURNS);
    askRepository.getAllAiMessagesBySessionId.mockReturnValue([]);
    summaryRepository.getSummaryBySessionId.mockReturnValue(undefined);
    settingsService.getSettings.mockImplementation(async () => settings);
    settingsService.saveSettings.mockResolvedValue({ success: true });
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

const exported = () => fs.readdirSync(dir).filter(name => name.endsWith('.md'));

describe('which session', () => {
    it('prefers the live session and falls back to the latest listen session', async () => {
        expect(await exportService.resolveSessionId('live')).toBe('live');
        expect(await exportService.resolveSessionId(null)).toBe('s1');
        sessionRepository.getLatestListen.mockReturnValue(undefined);
        expect(await exportService.resolveSessionId(null)).toBeNull();
    });
});

describe('copyCurrentSession', () => {
    it('puts the document on the clipboard and names what it copied', async () => {
        const result = await exportService.copyCurrentSession('s1');
        expect(result.success).toBe(true);
        expect(result.message).toMatch(/^Copied: \d{4}-\d{2}-\d{2} Pricing changes$/);
        const text = clipboard.writeText.mock.calls[0][0];
        expect(text).toContain('epsilon_session: "s1"');
        expect(text).toContain('Thanks for joining.');
    });

    it('says so when there is no session at all', async () => {
        sessionRepository.getLatestListen.mockReturnValue(undefined);
        expect(await exportService.copyCurrentSession(null)).toEqual({ success: false, message: 'No session to export yet' });
        expect(clipboard.writeText).not.toHaveBeenCalled();
    });

    it('says so when the session has no turns and no Ask messages', async () => {
        sttRepository.getAllTranscriptsBySessionId.mockReturnValue([]);
        expect(await exportService.copyCurrentSession('s1')).toEqual({ success: false, message: 'Nothing to export: this session is empty' });
        expect(clipboard.writeText).not.toHaveBeenCalled();
    });

    it('honours the transcript setting', async () => {
        settings.exportIncludeTranscript = false;
        askRepository.getAllAiMessagesBySessionId.mockReturnValue([{ role: 'user', content: 'A question', sent_at: START + 5 }]);
        await exportService.copyCurrentSession('s1');
        const text = clipboard.writeText.mock.calls[0][0];
        expect(text).not.toContain('## Transcript');
        expect(text).toContain('## Ask');
    });

    it('reports a clipboard that refuses', async () => {
        clipboard.writeText.mockImplementationOnce(() => { throw new Error('clipboard unavailable'); });
        expect(await exportService.copyCurrentSession('s1')).toEqual({ success: false, message: 'Copy failed: clipboard unavailable' });
    });
});

describe('exportCurrentSession', () => {
    it('writes into the export folder and reports the file name', async () => {
        const result = await exportService.exportCurrentSession('s1');
        expect(result.success).toBe(true);
        expect(exported()).toHaveLength(1);
        expect(result.message).toBe(`Saved: ${exported()[0]}`);
        expect(result.path).toBe(path.join(dir, exported()[0]));
    });

    it('works without auto-export being on', async () => {
        settings.exportAutoEnabled = false;
        expect((await exportService.exportCurrentSession('s1')).success).toBe(true);
    });

    it('asks for a folder when none is chosen', async () => {
        settings.exportFolder = '';
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Choose an export folder in Preferences first' });
    });

    it('reports a folder that has gone away', async () => {
        settings.exportFolder = path.join(dir, 'gone');
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Export failed: folder not found' });
    });

    it.each([
        ['EACCES', 'no permission to write to the folder'],
        ['EROFS', 'the folder is read-only'],
        ['ENOSPC', 'the disk is full'],
        ['EDQUOT', 'the disk is full'],
        ['ENAMETOOLONG', 'the file name is too long'],
        ['EIO', 'the disk reported an error'],
        ['ETIMEDOUT', 'the folder is not answering'],
        ['folder_busy', 'the folder is still busy'],
    ])('puts a %s failure into words', async (code, words) => {
        vi.spyOn(require('fs/promises'), 'stat').mockRejectedValueOnce(Object.assign(new Error(`${code}: simulated`), { code }));
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: `Export failed: ${words}` });
    });

    it('never shows the folder path that a system error carries', async () => {
        const error = Object.assign(new Error(`EXDEV: cross-device link not permitted, rename '${dir}/a' -> '${dir}/b'`), { code: 'EXDEV' });
        vi.spyOn(require('fs/promises'), 'stat').mockRejectedValueOnce(error);
        const result = await exportService.exportCurrentSession('s1');
        expect(result).toEqual({ success: false, message: 'Export failed: the system reported EXDEV' });
        expect(result.message).not.toContain(dir);
    });

    it('keeps another kind of failure to one short line', async () => {
        sessionRepository.getById.mockImplementation(() => { throw new Error(`database is locked\n${'x'.repeat(500)}`); });
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Export failed: database is locked' });
        sessionRepository.getById.mockImplementation(() => { throw 'a bare string'; });
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Export failed: a bare string' });
        sessionRepository.getById.mockImplementation(() => { throw null; });
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Export failed: unknown error' });
    });

    it('says so when the session is empty', async () => {
        sttRepository.getAllTranscriptsBySessionId.mockReturnValue([]);
        expect(await exportService.exportCurrentSession('s1')).toEqual({ success: false, message: 'Nothing to export: this session is empty' });
        expect(exported()).toHaveLength(0);
    });

    it('stops waiting after 5 seconds for a folder that does not answer', async () => {
        vi.useFakeTimers();
        vi.spyOn(require('fs/promises'), 'stat').mockReturnValue(new Promise(() => {}));
        let result;
        exportService.exportCurrentSession('s1').then(r => { result = r; });
        await vi.advanceTimersByTimeAsync(4999);
        expect(result).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(result).toEqual({ success: false, message: 'Export failed: the folder is not answering' });
    });

    it('says nothing more when the folder fails after the wait is over', async () => {
        vi.useFakeTimers();
        let failLate;
        vi.spyOn(require('fs/promises'), 'stat').mockReturnValue(new Promise((resolve, reject) => { failLate = reject; }));
        let result;
        exportService.exportCurrentSession('s1').then(r => { result = r; });
        await vi.advanceTimersByTimeAsync(5000);
        expect(result).toEqual({ success: false, message: 'Export failed: the folder is not answering' });
        // Vitest fails the run on an unhandled rejection, so this one must be heard and dropped.
        failLate(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }));
        await vi.advanceTimersByTimeAsync(0);
        expect(result).toEqual({ success: false, message: 'Export failed: the folder is not answering' });
        expect(exported()).toHaveLength(0);
    });
});

describe('autoExport', () => {
    it('writes the file and records the result', async () => {
        const result = await exportService.autoExport('s1');
        expect(result.success).toBe(true);
        expect(exported()).toHaveLength(1);
        expect(settingsService.saveSettings).toHaveBeenCalledWith({
            exportLastResult: { ok: true, path: result.path, error: '', at: expect.any(Number) },
        });
    });

    it('does nothing when the setting is off or no folder is chosen', async () => {
        settings.exportAutoEnabled = false;
        expect(await exportService.autoExport('s1')).toEqual({ success: false, error: 'off' });
        settings.exportAutoEnabled = true;
        settings.exportFolder = '';
        expect(await exportService.autoExport('s1')).toEqual({ success: false, error: 'off' });
        expect(exported()).toHaveLength(0);
        expect(settingsService.saveSettings).not.toHaveBeenCalled();
    });

    it('skips an empty session without recording a failure', async () => {
        sttRepository.getAllTranscriptsBySessionId.mockReturnValue([]);
        expect(await exportService.autoExport('s1')).toEqual({ success: false, error: 'empty' });
        expect(settingsService.saveSettings).not.toHaveBeenCalled();
    });

    it('records a failed write and does not throw', async () => {
        settings.exportFolder = path.join(dir, 'gone');
        expect(await exportService.autoExport('s1')).toEqual({ success: false, error: 'folder not found' });
        expect(settingsService.saveSettings).toHaveBeenCalledWith({
            exportLastResult: { ok: false, path: '', error: 'folder not found', at: expect.any(Number) },
        });
    });

    it('does not throw when the repositories do, and records nothing: no write was attempted', async () => {
        sessionRepository.getById.mockImplementation(() => { throw new Error('db closed'); });
        expect(await exportService.autoExport('s1')).toEqual({ success: false, error: 'db closed' });
        expect(settingsService.saveSettings).not.toHaveBeenCalled();
    });

    it('reports the file it wrote even when the result cannot be recorded', async () => {
        settingsService.saveSettings.mockRejectedValueOnce(new Error('store is read-only'));
        const thrown = await exportService.autoExport('s1');
        expect(thrown).toEqual({ success: true, path: path.join(dir, exported()[0]) });

        settingsService.saveSettings.mockResolvedValueOnce({ success: false, error: 'store is read-only' });
        const refused = await exportService.autoExport('s1');
        expect(refused).toEqual({ success: true, path: thrown.path });
        expect(exported()).toHaveLength(1);
    });

    it('does not let an older export that ends late replace a newer result', async () => {
        const fsp = require('fs/promises');
        const realStat = fsp.stat;
        const slow = path.join(dir, 'a share that has stopped answering');
        let failSlow;
        vi.spyOn(fsp, 'stat').mockImplementation(target => (target === slow ? new Promise((_, reject) => { failSlow = reject; }) : realStat(target)));

        settings = { ...settings, exportFolder: slow };
        const older = exportService.autoExport('s1');
        await vi.waitFor(() => expect(failSlow).toBeTypeOf('function'));

        settings = { ...settings, exportFolder: dir };
        const newer = await exportService.autoExport('s1');
        expect(newer.success).toBe(true);

        failSlow(Object.assign(new Error(`EIO: i/o error, stat '${slow}'`), { code: 'EIO' }));
        expect(await older).toEqual({ success: false, error: 'the disk reported an error' });
        expect(settingsService.saveSettings).toHaveBeenCalledTimes(1);
        expect(settingsService.saveSettings).toHaveBeenCalledWith({
            exportLastResult: { ok: true, path: newer.path, error: '', at: expect.any(Number) },
        });
    });
});
