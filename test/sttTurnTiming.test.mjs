// test/sttTurnTiming.test.mjs
// sttService loads electron and the model-state store at require time and
// looks up the listen window when it sends, so all three are seeded into the
// CJS cache first. Vitest runs each file in its own forked process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const listenWindow = { isDestroyed: () => false, webContents: { send: vi.fn() } };
stub('electron', { BrowserWindow: { getAllWindows: () => [] } });
stub('../src/features/common/services/modelStateService', { getCurrentModelInfo: async () => null });
stub('../src/window/windowManager', { windowPool: new Map([['listen', listenWindow]]) });

const SttService = require('../src/features/listen/stt/sttService');

describe('SttService turn timing', () => {
    let stt;
    let completed;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        listenWindow.webContents.send.mockClear();
        stt = new SttService();
        stt.modelInfo = { provider: 'deepgram', model: 'nova-3' };
        completed = vi.fn();
        stt.setCallbacks({ onTranscriptionComplete: completed, onStatusUpdate: () => {} });
    });

    afterEach(() => { vi.useRealTimers(); });

    it('still sends every update to the listen window', () => {
        stt.publishSttUpdate({ speaker: 'Me', text: 'hel', isPartial: true });
        expect(listenWindow.webContents.send).toHaveBeenCalledWith('stt-update', { speaker: 'Me', text: 'hel', isPartial: true });
    });

    it('reports a turn from its first update to its last, not to the debounce', () => {
        stt.publishSttUpdate({ speaker: 'Me', text: 'hel', isPartial: true });
        vi.setSystemTime(1_000_800);
        stt.publishSttUpdate({ speaker: 'Me', text: 'hello', isPartial: true });
        stt.debounceMyCompletion('hello');
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledTimes(1);
        expect(completed).toHaveBeenCalledWith('Me', 'hello', { startedAtMs: 1_000_000, endedAtMs: 1_000_800 });
    });

    it('a final result with no partial before it still starts the turn', () => {
        stt.debounceMyCompletion('yes');       // Deepgram sends some finals with no interim result first
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledWith('Me', 'yes', { startedAtMs: 1_000_000, endedAtMs: 1_000_000 });
    });

    it('a final result moves the end of the turn', () => {
        stt.publishSttUpdate({ speaker: 'Them', text: 'so', isPartial: true });
        vi.setSystemTime(1_001_500);
        stt.debounceTheirCompletion('so it goes');
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledWith('Them', 'so it goes', { startedAtMs: 1_000_000, endedAtMs: 1_001_500 });
    });

    it('the final update a flush sends does not start the next turn', () => {
        stt.publishSttUpdate({ speaker: 'Them', text: 'one', isPartial: true });
        stt.debounceTheirCompletion('one');
        vi.advanceTimersByTime(2000);          // flush at 1_002_000
        vi.setSystemTime(1_010_000);
        stt.publishSttUpdate({ speaker: 'Them', text: 'two', isPartial: true });
        stt.debounceTheirCompletion('two');
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenNthCalledWith(2, 'Them', 'two', { startedAtMs: 1_010_000, endedAtMs: 1_010_000 });
    });

    it('times the two speakers separately', () => {
        stt.publishSttUpdate({ speaker: 'Me', text: 'a', isPartial: true });
        stt.debounceMyCompletion('a');
        vi.setSystemTime(1_000_300);
        stt.publishSttUpdate({ speaker: 'Them', text: 'b', isPartial: true });
        stt.debounceTheirCompletion('b');
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledWith('Me', 'a', { startedAtMs: 1_000_000, endedAtMs: 1_000_000 });
        expect(completed).toHaveBeenCalledWith('Them', 'b', { startedAtMs: 1_000_300, endedAtMs: 1_000_300 });
    });

    it('closing saves a turn that was still waiting on the debounce', async () => {
        stt.publishSttUpdate({ speaker: 'Me', text: 'last words', isPartial: true });
        stt.debounceMyCompletion('last words');
        await stt.closeSessions();
        expect(completed).toHaveBeenCalledWith('Me', 'last words', { startedAtMs: 1_000_000, endedAtMs: 1_000_000 });
        vi.advanceTimersByTime(5000);
        expect(completed).toHaveBeenCalledTimes(1);
    });

    it('closing saves an interim result that never became final', async () => {
        stt.publishSttUpdate({ speaker: 'Them', text: 'and so', isPartial: true });
        stt.theirCurrentUtterance = 'and so';
        await stt.closeSessions();
        expect(completed).toHaveBeenCalledWith('Them', 'and so', { startedAtMs: 1_000_000, endedAtMs: 1_000_000 });
    });

    it('closing with nothing buffered saves nothing', async () => {
        await stt.closeSessions();
        expect(completed).not.toHaveBeenCalled();
    });
});
