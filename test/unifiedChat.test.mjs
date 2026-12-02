import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../src/features/ask/askService.js', import.meta.url), 'utf8');

function setup({ stream, model } = {}) {
    const sent = [];
    const header = { isDestroyed: () => false, isVisible: () => true, show: vi.fn(), focus: vi.fn(), webContents: { send: vi.fn((channel, state) => sent.push([channel, structuredClone(state)])) } };
    const streamChat = vi.fn(stream || (async () => ({ body: new ReadableStream({ start(controller) {
        const data = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Yes, working.' } }] }) + '\n\ndata: [DONE]\n';
        // Exercise packet boundaries inside JSON instead of one event per read.
        for (const part of [data.slice(0, 18), data.slice(18, 37), data.slice(37)]) controller.enqueue(new TextEncoder().encode(part));
        controller.close();
    } }) })));
    const repositories = { addAiMessage: vi.fn(async () => {}) };
    const session = { getOrCreateActive: vi.fn(async () => 'session-1'), getById: vi.fn(async () => ({ session_type: 'ask' })), end: vi.fn(async () => {}) };
    const mocks = {
        electron: {},
        '../common/ai/factory': { createStreamingLLM: () => ({ streamChat }) },
        '../common/ai/modelRegistry': { isModelUnavailableError: () => false },
        '../../window/windowManager': { windowPool: new Map([['header', header]]) },
        '../common/repositories/session': session,
        './repositories': repositories,
        '../common/prompts/promptBuilder': { getSystemPrompt: () => 'Answer the question.' },
        '../common/services/modelStateService': { getCurrentModelInfo: model || (async () => ({ provider: 'test', apiKey: 'test', model: 'test' })) },
        './screenContext': require('../src/features/ask/screenContext'),
        sharp: null,
    };
    const context = { module: { exports: {} }, require: id => id in mocks ? mocks[id] : require(id), console: { log() {}, warn() {}, error() {} }, AbortController, TextDecoder, Buffer };
    vm.runInNewContext(source, context, { filename: 'askService.js' });
    const service = context.module.exports;
    service.useScreenContext = false;
    return { service, header, streamChat, sent, repositories };
}

describe('unified chat service', () => {
    it('streams into the header without any legacy Ask window and retains follow-up context', async () => {
        const { service, streamChat, sent } = setup();
        expect(await service.sendMessage('Is this working?')).toEqual({ success: true });
        expect(service.getState()).toMatchObject({ isVisible: true, isLoading: false, isStreaming: false, currentResponse: 'Yes, working.' });
        expect(sent.some(([channel, s]) => channel === 'ask:stateUpdate' && s.isLoading)).toBe(true);
        await service.sendMessage('What next?');
        expect(service.getState().history).toEqual([{ question: 'Is this working?', response: 'Yes, working.', error: '' }]);
        expect(streamChat.mock.calls[1][0]).toEqual(expect.arrayContaining([
            { role: 'user', content: 'Is this working?' }, { role: 'assistant', content: 'Yes, working.' },
        ]));
    });

    it('collapses and resumes without dropping the conversation; new chat resets it', async () => {
        const { service } = setup();
        await service.sendMessage('hello');
        await service.closeAskWindow();
        expect(service.getState()).toMatchObject({ isVisible: false, currentQuestion: 'hello', currentResponse: 'Yes, working.' });
        service.expandConversation();
        expect(service.getState().isVisible).toBe(true);
        await service.startNewChat();
        expect(service.getState()).toMatchObject({ isVisible: false, currentQuestion: '', currentResponse: '', history: [], error: '' });
    });

    it('shows provider failures in the same conversation and releases the pending state', async () => {
        const { service } = setup({ stream: async () => { throw new Error('Provider unavailable'); } });
        expect(await service.sendMessage('hello')).toEqual({ success: false, error: 'Provider unavailable' });
        expect(service.getState()).toMatchObject({ isVisible: true, isLoading: false, isStreaming: false, error: 'Provider unavailable' });
    });

    it('stops an answer mid-stream, keeps the partial text, and frees the composer', async () => {
        const encoder = new TextEncoder();
        const { service } = setup({ stream: async () => ({ body: new ReadableStream({ start(controller) {
            controller.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Partial answer' } }] }) + '\n'));
            // Never closes: the answer is still coming when the user stops it.
        } }) }) });
        const pending = service.sendMessage('long question');
        await vi.waitFor(() => expect(service.getState().currentResponse).toBe('Partial answer'));
        expect(service.getState().isStreaming).toBe(true);
        expect(service.stopResponse()).toEqual({ success: true });
        expect(service.getState()).toMatchObject({ isLoading: false, isStreaming: false, currentResponse: 'Partial answer', isVisible: true });
        await pending;
        expect(service.getState()).toMatchObject({ isLoading: false, isStreaming: false, currentResponse: 'Partial answer' });
        expect(service.stopResponse()).toEqual({ success: false, error: 'idle' });
    });

    it('rejects duplicate submits and ignores a late response after New Chat', async () => {
        let resolveResponse;
        const { service } = setup({ stream: () => new Promise(resolve => { resolveResponse = resolve; }) });
        const pending = service.sendMessage('old question');
        await vi.waitFor(() => expect(resolveResponse).toBeTypeOf('function'));
        expect(await service.sendMessage('duplicate')).toEqual({ success: false, error: 'busy' });
        await service.startNewChat();
        const cancel = vi.fn(async () => {});
        resolveResponse({ body: { getReader: () => ({ cancel }) } });
        await pending;
        expect(cancel).toHaveBeenCalled();
        expect(service.getState()).toMatchObject({ currentQuestion: '', currentResponse: '', history: [], isLoading: false, isStreaming: false });
    });
});

function loadWindowClass(file, electron) {
    const context = { module: { exports: {} }, require: id => id === 'electron' ? electron : require(id), console, setTimeout, clearTimeout };
    vm.runInNewContext(readFileSync(new URL(file, import.meta.url), 'utf8'), context);
    return context.module.exports;
}

describe('chat expansion window bounds', () => {
    it('keeps expansion within the current monitor work area', () => {
        const display = { workArea: { x: -1440, y: 25, width: 1440, height: 850 } };
        const Layout = loadWindowClass('../src/window/windowLayoutManager.js', { screen: { getDisplayNearestPoint: () => display } });
        const layout = new Layout(new Map());
        const win = { isDestroyed: () => false, getBounds: () => ({ x: -800, y: 750, width: 692, height: 104 }) };
        expect(layout.calculateHeaderResize(win, { width: 692, height: 500 })).toEqual({ x: -800, y: 375, width: 692, height: 500 });
    });

    it('applies reduced-motion resizing immediately with no animation timer', () => {
        const Movement = loadWindowClass('../src/window/smoothMovementManager.js', {});
        const movement = new Movement(new Map());
        const win = { isDestroyed: () => false, getBounds: () => ({ x: 0, y: 25, width: 692, height: 104 }), setBounds: vi.fn() };
        const done = vi.fn();
        const target = { x: 0, y: 25, width: 692, height: 500 };
        movement.animateWindowBounds(win, target, { duration: 0, onComplete: done });
        expect(win.setBounds).toHaveBeenLastCalledWith(target);
        expect(done).toHaveBeenCalledOnce();
        expect(movement.animationTimers.size).toBe(0);
        expect(movement.isAnimating).toBe(false);
    });
});
