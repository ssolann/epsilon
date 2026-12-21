// test/listenServiceFinish.test.mjs
// listenService loads electron, the model-state store and three repositories
// at require time, and requires exportService when a session closes. All are
// seeded into the CJS cache first. Vitest runs each file in its own process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const fakeWindow = () => ({ isDestroyed: () => false, webContents: { send: vi.fn() } });
const sessionRepository = { setAuthService() {}, getById: vi.fn(), updateTitle: vi.fn(), end: vi.fn(), touch: vi.fn(), getOrCreateActive: vi.fn() };
const sttRepository = { addTranscript: vi.fn() };
const summaryRepository = { getSummaryBySessionId: vi.fn(), saveSummary: vi.fn() };
const exportService = { autoExport: vi.fn() };

stub('electron', {
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle() {}, on() {} },
    app: { isPackaged: false, getPath: () => '/tmp', on() {} },
});
stub('../src/features/common/services/modelStateService', { getCurrentModelInfo: async () => null });
stub('../src/window/windowManager', {
    windowPool: new Map([['listen', fakeWindow()], ['header', fakeWindow()]]),
    ensureFeatureWindow: async () => fakeWindow(),
});
stub('../src/features/common/repositories/session', sessionRepository);
stub('../src/features/listen/stt/repositories', sttRepository);
stub('../src/features/listen/summary/repositories', summaryRepository);
stub('../src/features/export/exportService', exportService);

const listenService = require('../src/features/listen/listenService');

const TOPIC_SUMMARY = { text: '**Summary Overview**\n- a point\n\n**Key Topic: Pricing changes**\n- a bullet' };

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    listenService.sttService.closeSessions = vi.fn(async () => {});
    listenService.stopMacOSAudioCapture = vi.fn(async () => {});
    listenService.summaryService.addConversationTurn = vi.fn();
    listenService.turnSaves = Promise.resolve();
    listenService.currentSessionId = 's1';
    sessionRepository.getById.mockReturnValue({ id: 's1', title: 'Session @ 2:02:11 PM' });
    summaryRepository.getSummaryBySessionId.mockReturnValue(TOPIC_SUMMARY);
    exportService.autoExport.mockResolvedValue({ success: true, path: '/vault/2026-12-20 Pricing changes.md' });
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('listenService: a completed turn', () => {
    it('is saved with the times the STT service reports', async () => {
        listenService.sttService.onTranscriptionComplete('Me', ' hello there ', { startedAtMs: 1000, endedAtMs: 1800 });
        // One flat promise with no value, however many turns a meeting has.
        expect(await listenService.turnSaves).toBeUndefined();
        expect(sttRepository.addTranscript).toHaveBeenCalledWith({
            sessionId: 's1', speaker: 'Me', text: 'hello there', startedAtMs: 1000, endedAtMs: 1800,
        });
    });

    it('is still saved when the caller has no times', async () => {
        await listenService.handleTranscriptionComplete('Them', 'hi');
        expect(sttRepository.addTranscript).toHaveBeenCalledWith({
            sessionId: 's1', speaker: 'Them', text: 'hi', startedAtMs: undefined, endedAtMs: undefined,
        });
    });

    it('goes to the session it was said in, even if that session ends while it is being saved', async () => {
        let finishTouch;
        sessionRepository.touch.mockImplementationOnce(() => new Promise(resolve => { finishTouch = resolve; }));
        const saving = listenService.saveConversationTurn('Me', 'last words', {});
        listenService.currentSessionId = null;
        finishTouch();
        await saving;
        expect(sttRepository.addTranscript).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', text: 'last words' }));
    });
});

describe('listenService: closing a session', () => {
    it('ends it, titles it from the summary topic, then auto-exports it', async () => {
        expect(await listenService.closeSession()).toEqual({ success: true });
        expect(sessionRepository.end).toHaveBeenCalledWith('s1');
        expect(sessionRepository.updateTitle).toHaveBeenCalledWith('s1', 'Pricing changes');
        expect(exportService.autoExport).toHaveBeenCalledWith('s1');
        expect(sessionRepository.updateTitle.mock.invocationCallOrder[0])
            .toBeLessThan(exportService.autoExport.mock.invocationCallOrder[0]);
        expect(listenService.currentSessionId).toBeNull();
    });

    it('waits for a turn that is still being saved before it ends the session', async () => {
        let saved;
        listenService.turnSaves = new Promise(resolve => { saved = resolve; });
        const closing = listenService.closeSession();
        await new Promise(r => setTimeout(r, 0));
        expect(sessionRepository.end).not.toHaveBeenCalled();
        saved();
        await closing;
        expect(sessionRepository.end).toHaveBeenCalledWith('s1');
    });

    it('waits for every turn still being saved, not only the newest', async () => {
        let finishFirst;
        sessionRepository.touch.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }));
        listenService.sttService.onTranscriptionComplete('Me', 'a slow save', {});
        listenService.sttService.onTranscriptionComplete('Them', 'a quick save', {});
        const closing = listenService.closeSession();
        await new Promise(r => setTimeout(r, 0));
        expect(sessionRepository.end).not.toHaveBeenCalled();
        finishFirst();
        await closing;
        expect(sttRepository.addTranscript).toHaveBeenCalledTimes(2);
        expect(sessionRepository.end).toHaveBeenCalledWith('s1');
    });

    it('saves the turn the STT service flushes while it closes, before the session ends', async () => {
        let finishSave;
        sessionRepository.touch.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
        listenService.sttService.closeSessions = vi.fn(async () => {
            listenService.sttService.onTranscriptionComplete('Me', 'said just before Stop', { startedAtMs: 5000, endedAtMs: 6000 });
        });
        const closing = listenService.closeSession();
        await new Promise(r => setTimeout(r, 0));
        expect(sessionRepository.end).not.toHaveBeenCalled();
        finishSave();
        await closing;
        expect(sttRepository.addTranscript).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', text: 'said just before Stop' }));
        expect(sttRepository.addTranscript.mock.invocationCallOrder[0]).toBeLessThan(sessionRepository.end.mock.invocationCallOrder[0]);
    });

    it('leaves a title the session already has', async () => {
        sessionRepository.getById.mockReturnValue({ id: 's1', title: 'Weekly sync' });
        await listenService.closeSession();
        expect(sessionRepository.updateTitle).not.toHaveBeenCalled();
        expect(exportService.autoExport).toHaveBeenCalledWith('s1');
    });

    it('keeps the placeholder when there is no summary to take a topic from', async () => {
        summaryRepository.getSummaryBySessionId.mockReturnValue(undefined);
        await listenService.closeSession();
        expect(sessionRepository.updateTitle).not.toHaveBeenCalled();
    });

    it('does nothing after the close when no session was open', async () => {
        listenService.currentSessionId = null;
        expect(await listenService.closeSession()).toEqual({ success: true });
        expect(sessionRepository.end).not.toHaveBeenCalled();
        expect(exportService.autoExport).not.toHaveBeenCalled();
    });

    it('still succeeds when titling and the export both fail', async () => {
        sessionRepository.getById.mockImplementation(() => { throw new Error('db closed'); });
        exportService.autoExport.mockRejectedValue(new Error('disk full'));
        expect(await listenService.closeSession()).toEqual({ success: true });
        expect(exportService.autoExport).toHaveBeenCalledWith('s1');
    });

    it('stops waiting for the export after 3 seconds', async () => {
        vi.useFakeTimers();
        exportService.autoExport.mockReturnValue(new Promise(() => {}));
        let done = false;
        const closing = listenService.closeSession().then(result => { done = true; return result; });
        await vi.advanceTimersByTimeAsync(2999);
        expect(done).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(await closing).toEqual({ success: true });
    });
});
