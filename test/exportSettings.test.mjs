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
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-settings-'));
});
afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('export settings', () => {
    it('start off, with no folder, and with the transcript included', async () => {
        expect(await settingsService.getExportSettings()).toEqual({
            exportAutoEnabled: false, exportFolder: '', exportIncludeTranscript: true, exportLastResult: null,
        });
    });

    it('save one key at a time and leave the others alone', async () => {
        await settingsService.setExportSettings({ exportFolder: '/vault' });
        const after = await settingsService.setExportSettings({ exportAutoEnabled: 1 });
        expect(after).toMatchObject({ exportAutoEnabled: true, exportFolder: '/vault', exportIncludeTranscript: true });
        expect((await settingsService.setExportSettings({ exportIncludeTranscript: false })).exportIncludeTranscript).toBe(false);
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

    it('reports a folder it cannot write to and keeps the old one', async () => {
        await settingsService.setExportSettings({ exportFolder: '/old' });
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path.join(dir, 'gone')] });
        expect(await settingsService.chooseExportFolder(null)).toEqual({ error: 'Epsilon cannot write to that folder.' });
        expect((await settingsService.getExportSettings()).exportFolder).toBe('/old');
    });

    it('attaches the picker to the window that asked', async () => {
        const parent = { isDestroyed: () => false };
        dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
        await settingsService.chooseExportFolder(parent);
        expect(dialog.showOpenDialog.mock.calls[0][0]).toBe(parent);
    });
});
