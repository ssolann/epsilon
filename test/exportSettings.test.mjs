// test/exportSettings.test.mjs
// settingsService loads electron, electron-store and several services at
// require time. All are seeded into the CJS cache first, with an in-memory
// store in place of electron-store. Vitest runs each file in its own process.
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

/** electron-store, reduced to dotted get and set over one object. */
const data = {};
class MemoryStore {
    get(key, fallback) {
        const value = key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), data);
        return value === undefined ? fallback : value;
    }
    set(key, value) {
        const parts = key.split('.');
        const last = parts.pop();
        const node = parts.reduce((n, part) => (n[part] = n[part] || {}), data);
        node[last] = value;
    }
}

const dialog = { showOpenDialog: vi.fn() };
stub('electron', { ipcMain: { handle() {}, on() {} }, BrowserWindow: { getAllWindows: () => [] }, dialog });
stub('electron-store', MemoryStore);
stub('../src/features/common/services/authService', { getCurrentUserId: () => 'u1' });
stub('../src/features/settings/repositories', {});
stub('../src/window/windowManager', { windowPool: new Map(), getStoredApiKey() {}, getStoredProvider() {} });
stub('../src/features/common/services/modelStateService', {});
stub('../src/features/common/services/localAIManager', {});

const settingsService = require('../src/features/settings/settingsService');

let dir;
beforeEach(() => {
    for (const key of Object.keys(data)) delete data[key];
    dialog.showOpenDialog.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-settings-'));
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** The store refuses to write, as it does on a full disk. */
const failTheNextSaves = () => vi.spyOn(MemoryStore.prototype, 'set').mockImplementation(() => { throw new Error('disk full'); });

describe('export settings', () => {
    it('start off, with no folder, and with the transcript included', async () => {
        expect(await settingsService.getExportSettings()).toEqual({
            exportAutoEnabled: false, exportFolder: '', exportIncludeTranscript: true, exportLastResult: null,
        });
    });

    it('save one switch at a time and leave the rest alone', async () => {
        await settingsService.saveSettings({ exportFolder: '/vault' });
        const after = await settingsService.setExportSettings({ exportAutoEnabled: 1 });
        expect(after).toMatchObject({ exportAutoEnabled: true, exportFolder: '/vault', exportIncludeTranscript: true });
        expect((await settingsService.setExportSettings({ exportIncludeTranscript: false })).exportIncludeTranscript).toBe(false);
        expect((await settingsService.getExportSettings()).exportAutoEnabled).toBe(true);
    });

    it('take the folder only from the picker', async () => {
        await settingsService.saveSettings({ exportFolder: '/vault' });
        expect((await settingsService.setExportSettings({ exportFolder: '/anywhere' })).exportFolder).toBe('/vault');
        expect((await settingsService.setExportSettings({ exportFolder: '' })).exportFolder).toBe('/vault');
    });

    it('save nothing for a patch that holds no export switch, or is not an object', async () => {
        const set = vi.spyOn(MemoryStore.prototype, 'set');
        for (const patch of [{}, null, undefined, 'exportAutoEnabled', 7]) {
            expect((await settingsService.setExportSettings(patch)).exportAutoEnabled).toBe(false);
        }
        expect(set).not.toHaveBeenCalled();
    });

    it('say so when a switch cannot be saved', async () => {
        failTheNextSaves();
        await expect(settingsService.setExportSettings({ exportAutoEnabled: true })).rejects.toThrow('disk full');
    });

    it('give every stored value its type, whatever the settings file holds', async () => {
        await settingsService.saveSettings({ exportAutoEnabled: 'true', exportFolder: null, exportIncludeTranscript: 0, exportLastResult: 'oops' });
        expect(await settingsService.getExportSettings()).toEqual({
            exportAutoEnabled: false, exportFolder: '', exportIncludeTranscript: true, exportLastResult: null,
        });
        await settingsService.saveSettings({ exportLastResult: { ok: 'yes', path: 42, at: 'now', extra: true } });
        expect((await settingsService.getExportSettings()).exportLastResult).toEqual({ ok: false, path: '', error: '', at: null });
    });

    it('ignore keys that are not export settings', async () => {
        await settingsService.setExportSettings({ contentProtection: false, exportLastResult: { ok: true } });
        const all = await settingsService.getSettings();
        expect(all.contentProtection).toBe(true);
        expect((await settingsService.getExportSettings()).exportLastResult).toBeNull();
    });

    it('hand back the last result the export service recorded', async () => {
        const last = { ok: true, path: '/vault/a.md', error: '', at: 5 };
        await settingsService.saveSettings({ exportLastResult: last });
        expect((await settingsService.getExportSettings()).exportLastResult).toEqual(last);
    });
});

describe('chooseExportFolder', () => {
    it('saves a folder it can write to', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        expect(await settingsService.chooseExportFolder(null)).toEqual({ folder: dir });
        expect((await settingsService.getExportSettings()).exportFolder).toBe(dir);
        expect(fs.readdirSync(dir)).toEqual([]);
        expect(dialog.showOpenDialog.mock.calls[0][0].properties).toEqual(['openDirectory', 'createDirectory']);
    });

    it('returns null and saves nothing when the picker is cancelled', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
        expect(await settingsService.chooseExportFolder(null)).toBeNull();
        expect((await settingsService.getExportSettings()).exportFolder).toBe('');
    });

    it('reports a folder it can open but not write to, and keeps the old one', async () => {
        await settingsService.saveSettings({ exportFolder: '/old' });
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        fs.chmodSync(dir, 0o500);
        try {
            expect(await settingsService.chooseExportFolder(null)).toEqual({ error: 'Epsilon cannot use that folder: no permission to write to the folder' });
        } finally {
            fs.chmodSync(dir, 0o700);
        }
        expect((await settingsService.getExportSettings()).exportFolder).toBe('/old');
    });

    it('says what is wrong with a folder that is not there', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path.join(dir, 'gone')] });
        expect(await settingsService.chooseExportFolder(null)).toEqual({ error: 'Epsilon cannot use that folder: folder not found' });
        expect((await settingsService.getExportSettings()).exportFolder).toBe('');
    });

    it('stops waiting after 30 seconds for a folder that does not answer', async () => {
        vi.useFakeTimers();
        vi.spyOn(require('fs/promises'), 'stat').mockReturnValue(new Promise(() => {}));
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        let result;
        settingsService.chooseExportFolder(null).then(r => { result = r; });
        await vi.advanceTimersByTimeAsync(29999);
        expect(result).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(result).toEqual({ error: 'Epsilon cannot use that folder: the folder is not answering' });
        expect((await settingsService.getExportSettings()).exportFolder).toBe('');
    });

    it('says so when the folder cannot be saved', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        failTheNextSaves();
        expect(await settingsService.chooseExportFolder(null)).toEqual({ error: 'Epsilon could not save that folder.' });
    });

    it('forgets how the last export ended when a folder is chosen, and only then', async () => {
        const last = { ok: false, path: '', error: 'folder not found', at: 5 };
        await settingsService.saveSettings({ exportLastResult: last });
        dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
        await settingsService.chooseExportFolder(null);
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path.join(dir, 'gone')] });
        await settingsService.chooseExportFolder(null);
        expect((await settingsService.getExportSettings()).exportLastResult).toEqual(last);
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        await settingsService.chooseExportFolder(null);
        expect((await settingsService.getExportSettings()).exportLastResult).toBeNull();
    });

    it('leaves auto-export off when the first folder is chosen, whatever was stored', async () => {
        await settingsService.saveSettings({ exportAutoEnabled: true });
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [dir] });
        await settingsService.chooseExportFolder(null);
        expect(await settingsService.getExportSettings()).toMatchObject({ exportFolder: dir, exportAutoEnabled: false });
        await settingsService.setExportSettings({ exportAutoEnabled: true });
        await settingsService.chooseExportFolder(null);
        expect((await settingsService.getExportSettings()).exportAutoEnabled).toBe(true);
    });

    it('opens the picker at the folder in use', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
        await settingsService.chooseExportFolder(null);
        expect(dialog.showOpenDialog.mock.calls[0][0].defaultPath).toBeUndefined();
        await settingsService.saveSettings({ exportFolder: dir });
        await settingsService.chooseExportFolder(null);
        expect(dialog.showOpenDialog.mock.calls[1][0].defaultPath).toBe(dir);
    });

    it('attaches the picker to the window that asked, unless that window is gone', async () => {
        dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
        const parent = { isDestroyed: () => false };
        await settingsService.chooseExportFolder(parent);
        expect(dialog.showOpenDialog.mock.calls[0][0]).toBe(parent);
        await settingsService.chooseExportFolder({ isDestroyed: () => true });
        expect(dialog.showOpenDialog.mock.calls[1][0].title).toBe('Choose an export folder');
    });
});
