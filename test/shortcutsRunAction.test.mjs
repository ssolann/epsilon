// test/shortcutsRunAction.test.mjs
// shortcutsService loads electron, its repository and the ask service at
// require time, and requires the export and listen services when a palette
// command runs. All are seeded into the CJS cache first. The actions table is
// the real one.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const globalShortcut = { register: vi.fn(() => true), unregisterAll: vi.fn(), isRegistered: vi.fn(() => true) };
const shortcutsRepository = { getAllKeybinds: vi.fn(async () => []), upsertKeybinds: vi.fn(async () => {}) };
const askService = { startNewChat: vi.fn(async () => {}) };
const exportService = { copyCurrentSession: vi.fn(), exportCurrentSession: vi.fn() };
const listenService = { currentSessionId: 'live-1' };

stub('electron', { globalShortcut, screen: { getAllDisplays: () => [] } });
stub('../src/features/shortcuts/repositories', shortcutsRepository);
stub('../src/features/ask/askService', askService);
stub('../src/features/export/exportService', exportService);
stub('../src/features/listen/listenService', listenService);

const shortcutsService = require('../src/features/shortcuts/shortcutsService');
const { defaultKeybinds } = require('../src/features/shortcuts/actions');

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    listenService.currentSessionId = 'live-1';
    shortcutsService.windowPool = null;
});

describe('shortcutsService.runAction', () => {
    it('copies the live session and hands back what the export service said', async () => {
        exportService.copyCurrentSession.mockResolvedValue({ success: true, message: 'Copied: 2026-12-20 Pricing changes' });
        expect(await shortcutsService.runAction('copySessionMarkdown')).toEqual({ success: true, message: 'Copied: 2026-12-20 Pricing changes' });
        expect(exportService.copyCurrentSession).toHaveBeenCalledWith('live-1');
    });

    it('exports the live session when there is one', async () => {
        exportService.exportCurrentSession.mockResolvedValue({ success: true, message: 'Saved: 2026-12-20 Pricing changes.md' });
        expect(await shortcutsService.runAction('exportSession')).toEqual({ success: true, message: 'Saved: 2026-12-20 Pricing changes.md' });
        expect(exportService.exportCurrentSession).toHaveBeenCalledWith('live-1');
    });

    it('copies with no live session by passing null', async () => {
        listenService.currentSessionId = null;
        exportService.copyCurrentSession.mockResolvedValue({ success: false, message: 'No session to export yet' });
        await shortcutsService.runAction('copySessionMarkdown');
        expect(exportService.copyCurrentSession).toHaveBeenCalledWith(null);
    });

    it('exports with no live session by passing null, so the latest one is used', async () => {
        listenService.currentSessionId = null;
        exportService.exportCurrentSession.mockResolvedValue({ success: false, message: 'Choose an export folder in Preferences first' });
        expect(await shortcutsService.runAction('exportSession')).toEqual({ success: false, message: 'Choose an export folder in Preferences first' });
        expect(exportService.exportCurrentSession).toHaveBeenCalledWith(null);
    });

    it('reports plain success when the handler returns nothing, or something that is not a result', async () => {
        expect(await shortcutsService.runAction('newChat')).toEqual({ success: true });
        askService.startNewChat.mockResolvedValueOnce(true);
        expect(await shortcutsService.runAction('newChat')).toEqual({ success: true });
        askService.startNewChat.mockResolvedValueOnce({ resumed: true });
        expect(await shortcutsService.runAction('newChat')).toEqual({ success: true });
        expect(askService.startNewChat).toHaveBeenCalledTimes(3);
    });

    it('hands back a failure that an action reports', async () => {
        askService.startNewChat.mockResolvedValueOnce({ success: false, error: 'No model is configured' });
        expect(await shortcutsService.runAction('newChat')).toEqual({ success: false, error: 'No model is configured' });
    });

    it('reports an unknown id and a handler that throws', async () => {
        expect(await shortcutsService.runAction('nope')).toEqual({ success: false, error: 'Unknown action: nope' });
        exportService.copyCurrentSession.mockRejectedValue(new Error('boom'));
        expect(await shortcutsService.runAction('copySessionMarkdown')).toEqual({ success: false, error: 'boom' });
    });
});

describe('shortcutsService: a palette-only command and global shortcuts', () => {
    it('has no action handler, which is what registration goes by', () => {
        expect(shortcutsService.getActionHandler('copySessionMarkdown')).toBeNull();
        expect(shortcutsService.getActionHandler('exportSession')).toBeNull();
        expect(shortcutsService.getActionHandler('newChat')).toBeTypeOf('function');
    });

    it('gets no global shortcut, even when a keybind is stored under its id', async () => {
        // Rows like these can only come from a hand edit or another version of the app.
        shortcutsRepository.getAllKeybinds.mockResolvedValueOnce([
            { action: 'copySessionMarkdown', accelerator: 'Ctrl+Alt+Shift+F11' },
            { action: 'exportSession', accelerator: 'Ctrl+Alt+Shift+F12' },
        ]);
        const header = { isDestroyed: () => false, isVisible: () => true, webContents: { send() {} } };
        shortcutsService.windowPool = new Map([['header', header]]);

        await shortcutsService.registerShortcuts();

        const registered = globalShortcut.register.mock.calls.map(([accelerator]) => accelerator);
        expect(registered).toContain(defaultKeybinds(process.platform).newChat);
        expect(registered).not.toContain('Ctrl+Alt+Shift+F11');
        expect(registered).not.toContain('Ctrl+Alt+Shift+F12');
    });
});
