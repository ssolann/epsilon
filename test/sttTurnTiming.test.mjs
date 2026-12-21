// test/sttTurnTiming.test.mjs
// sttService loads electron, the provider factory and the model-state store
// at require time and looks up the listen window when it sends, so all four
// are seeded into the CJS cache first. Vitest runs each file in its own
// forked process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const listenWindow = { isDestroyed: () => false, webContents: { send: vi.fn() } };
// The model the store reports, the options of each provider session the
// service opens, and what a session does when it is closed.
let sttModel = null;
let opened = [];
let onClose = () => {};
stub('electron', { BrowserWindow: { getAllWindows: () => [] } });
stub('../src/features/common/services/modelStateService', { getCurrentModelInfo: async () => sttModel });
stub('../src/window/windowManager', { windowPool: new Map([['listen', listenWindow]]) });
stub('../src/features/common/ai/factory', {
    createSTT: async (provider, options) => {
        opened.push(options);
        return { close: async () => onClose(options) };
    },
});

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

// The same clock, driven through the real provider handlers: these are the
// call sites that decide what the clock hears about.
describe('SttService provider results', () => {
    let stt;
    let completed;

    // Open both sessions for a provider and return what feeds each speaker's handler a result.
    const start = async provider => {
        sttModel = { provider, model: 'test-model', apiKey: 'test-key' };
        opened = [];
        await stt.initializeSttSessions('en');
        const handler = type => opened.find(options => options.sessionType === type).callbacks.onmessage;
        return { Me: handler('my'), Them: handler('their') };
    };
    const deepgram = (transcript, isFinal) => ({ channel: { alternatives: [{ transcript }] }, is_final: isFinal });
    const delta = text => ({ type: 'conversation.item.input_audio_transcription.delta', delta: text });
    const done = text => ({ type: 'conversation.item.input_audio_transcription.completed', transcript: text });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        onClose = () => {};
        stt = new SttService();
        completed = vi.fn();
        stt.setCallbacks({ onTranscriptionComplete: completed, onStatusUpdate: () => {} });
    });

    afterEach(() => { vi.useRealTimers(); });

    for (const speaker of ['Me', 'Them']) {
        it(`Deepgram, ${speaker}: a turn runs from its first interim result to its last final`, async () => {
            const feed = await start('deepgram');
            feed[speaker](deepgram('hel', false));
            vi.setSystemTime(1_000_800);
            feed[speaker](deepgram('hello', true));
            vi.advanceTimersByTime(2000);
            expect(completed).toHaveBeenCalledTimes(1);
            expect(completed).toHaveBeenCalledWith(speaker, 'hello', { startedAtMs: 1_000_000, endedAtMs: 1_000_800 });
        });

        it(`OpenAI, ${speaker}: a turn runs from its first delta to its completed transcript`, async () => {
            const feed = await start('openai');
            feed[speaker](delta('Hel'));
            vi.setSystemTime(1_000_300);
            feed[speaker](delta('lo'));
            vi.setSystemTime(1_000_900);
            feed[speaker](done('Hello'));
            vi.advanceTimersByTime(2000);
            expect(completed).toHaveBeenCalledTimes(1);
            expect(completed).toHaveBeenCalledWith(speaker, 'Hello', { startedAtMs: 1_000_000, endedAtMs: 1_000_900 });
        });
    }

    it('Deepgram: an interim result its final takes back does not date the next turn', async () => {
        const feed = await start('deepgram');
        feed.Me(deepgram('uh', false));
        vi.setSystemTime(1_000_500);
        feed.Me(deepgram('', true));
        vi.advanceTimersByTime(5000);
        expect(completed).not.toHaveBeenCalled();
        vi.setSystemTime(1_060_000);
        feed.Me(deepgram('so it goes', true));
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledTimes(1);
        expect(completed).toHaveBeenCalledWith('Me', 'so it goes', { startedAtMs: 1_060_000, endedAtMs: 1_060_000 });
    });

    it('Deepgram: finals already buffered are still saved after an interim result is taken back', async () => {
        const feed = await start('deepgram');
        feed.Them(deepgram('hello', true));
        vi.setSystemTime(1_001_000);
        feed.Them(deepgram('uh', false));      // an interim result stops the debounce
        vi.setSystemTime(1_001_500);
        feed.Them(deepgram('', true));
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledTimes(1);
        // The end stays where the withdrawn result put it: a sound was made then.
        expect(completed).toHaveBeenCalledWith('Them', 'hello', { startedAtMs: 1_000_000, endedAtMs: 1_001_000 });
    });

    it('OpenAI: an empty completed transcript takes back its deltas', async () => {
        const feed = await start('openai');
        feed.Me(delta(' '));
        vi.setSystemTime(1_000_400);
        feed.Me(done(''));
        vi.setSystemTime(1_030_000);
        feed.Me(done('Next point'));
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledTimes(1);
        expect(completed).toHaveBeenCalledWith('Me', 'Next point', { startedAtMs: 1_030_000, endedAtMs: 1_030_000 });
    });

    it('OpenAI: a delta that carries the audio marker is not saved at close', async () => {
        const feed = await start('openai');
        feed.Me(delta('hello'));
        feed.Me(delta('vq_lbr_audio_0123'));
        feed.Them(delta('vq_lbr_audio_4567'));
        await stt.closeSessions();
        expect(completed).toHaveBeenCalledTimes(1);
        expect(completed.mock.calls[0].slice(0, 2)).toEqual(['Me', 'hello']);
    });

    it('closing joins finals already buffered and a result still in progress with a space', async () => {
        const feed = await start('deepgram');
        feed.Them(deepgram('I think we should', true));
        feed.Them(deepgram('ship it', false));
        await stt.closeSessions();
        expect(completed).toHaveBeenCalledWith('Them', 'I think we should ship it', { startedAtMs: 1_000_000, endedAtMs: 1_000_000 });
    });

    it('a result that arrives while the sessions are closing does not reach the next session', async () => {
        let feed = await start('deepgram');
        onClose = options => { if (options.sessionType === 'my') feed.Me(deepgram('too late', true)); };
        await stt.closeSessions();
        vi.advanceTimersByTime(5000);
        expect(completed).not.toHaveBeenCalled();

        onClose = () => {};
        vi.setSystemTime(1_100_000);
        feed = await start('deepgram');
        feed.Me(deepgram('hello', true));
        vi.advanceTimersByTime(2000);
        expect(completed).toHaveBeenCalledTimes(1);
        expect(completed).toHaveBeenCalledWith('Me', 'hello', { startedAtMs: 1_100_000, endedAtMs: 1_100_000 });
    });
});
