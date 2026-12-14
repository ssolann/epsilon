// test/listenServiceCapture.test.mjs
// listenService loads electron and the model-state store at require time, so
// both are seeded into the CJS cache before the module is pulled in. Vitest
// runs each file in its own forked process, so the stubs leak nowhere.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const fakeWindow = () => ({ isDestroyed: () => false, webContents: { send: vi.fn() } });
const listenWindow = fakeWindow();
const headerWindow = fakeWindow();

stub('electron', {
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle() {}, on() {} },
    app: { isPackaged: false, getPath: () => '/tmp', on() {} },
});
stub('../src/features/common/services/modelStateService', { getCurrentModelInfo: async () => null });
stub('../src/window/windowManager', {
    windowPool: new Map([['listen', listenWindow], ['header', headerWindow]]),
    ensureFeatureWindow: async () => listenWindow,
});

const listenService = require('../src/features/listen/listenService');

const darwinOnly = process.platform === 'darwin' ? describe : describe.skip;

darwinOnly('listenService: capture that never becomes ready', () => {
    let sessionActive;

    beforeEach(() => {
        sessionActive = true;
        listenService.captureFailing = false;
        listenService.sttService.isSessionActive = () => sessionActive;
        listenService.sttService.isMacOSAudioRunning = () => false;
        listenService.sttService.startMacOSAudioCapture = vi.fn(async () => false);
        listenService.closeSession = vi.fn(async () => { sessionActive = false; return { success: true }; });
        listenWindow.webContents.send.mockClear();
        headerWindow.webContents.send.mockClear();
    });

    it('handleStartMacosAudio answers the IPC with the failure and closes the session once', async () => {
        const result = await listenService.handleStartMacosAudio();
        expect(result).toEqual({ success: false, error: 'capture sidecar failed to start' });
        // failSession runs detached from the IPC reply.
        await vi.waitFor(() => expect(headerWindow.webContents.send).toHaveBeenCalled());
        expect(listenService.closeSession).toHaveBeenCalledTimes(1);
        expect(listenWindow.webContents.send).toHaveBeenCalledWith('session-state-changed', { isActive: false });
        expect(headerWindow.webContents.send).toHaveBeenCalledWith('listen:changeSessionResult', {
            success: false, closed: true, error: 'Audio capture failed to start',
        });
        expect(listenService.captureFailing).toBe(false);
    });

    it('a failed start with no active session (Stop arrived during the wait) closes nothing', async () => {
        sessionActive = false;
        const result = await listenService.handleStartMacosAudio();
        expect(result).toEqual({ success: false, error: 'capture sidecar failed to start' });
        await new Promise(r => setTimeout(r, 0));
        expect(listenService.closeSession).not.toHaveBeenCalled();
        expect(headerWindow.webContents.send).not.toHaveBeenCalled();
    });

    it('failSession runs once while a close is in flight', async () => {
        let release;
        listenService.closeSession = vi.fn(() => new Promise(r => { release = () => { sessionActive = false; r({ success: true }); }; }));
        const first = listenService.failSession('Audio capture failed to start');
        await listenService.failSession('Screen Recording permission denied');
        expect(listenService.closeSession).toHaveBeenCalledTimes(1);
        release();
        await first;
        expect(headerWindow.webContents.send).toHaveBeenCalledTimes(1);
        expect(headerWindow.webContents.send).toHaveBeenCalledWith('listen:changeSessionResult', {
            success: false, closed: true, error: 'Audio capture failed to start',
        });
    });

    it('a successful start touches neither the session nor the header', async () => {
        listenService.sttService.startMacOSAudioCapture = vi.fn(async () => true);
        expect(await listenService.handleStartMacosAudio()).toEqual({ success: true, error: null });
        await new Promise(r => setTimeout(r, 0));
        expect(listenService.closeSession).not.toHaveBeenCalled();
        expect(headerWindow.webContents.send).not.toHaveBeenCalled();
    });
});
