// test/summaryLateResult.test.mjs
// A summary is asked of a model while the meeting goes on, and the answer can
// arrive after the session has ended and another has begun. These tests hold
// the answer back by hand and check where it lands.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const ANSWER = '**Summary Overview**\n- Tiers launch in March\n\n**Key Topic: Pricing changes**\n- Three tiers replace two.\n\n**Suggested Questions**\n1. When is the rollout?';

let answer;   // settles the model's reply
const chat = vi.fn(() => new Promise((resolve, reject) => { answer = { resolve, reject }; }));
const sessionRepository = { touch: vi.fn() };
const summaryRepository = { saveSummary: vi.fn(), getSummaryBySessionId: vi.fn() };

stub('electron', { BrowserWindow: {} });
stub('../src/features/common/prompts/promptBuilder.js', { getSystemPrompt: () => 'Analyse: {{CONVERSATION_HISTORY}}' });
stub('../src/features/common/ai/factory', { createLLM: () => ({ chat }), PROVIDERS: {} });
stub('../src/features/common/repositories/session', sessionRepository);
stub('../src/features/listen/summary/repositories', summaryRepository);
stub('../src/features/common/services/modelStateService', {
    getCurrentModelInfo: async () => ({ provider: 'openai', model: 'test-model', apiKey: 'k' }),
});

const SummaryService = require('../src/features/listen/summary/summaryService');

let service;

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    summaryRepository.saveSummary.mockResolvedValue({ changes: 1 });
    service = new SummaryService();
    service.setSessionId('a');
});

afterEach(() => {
    vi.restoreAllMocks();
});

/** Starts an analysis for session `a` and waits until the model has been asked. */
async function startAnalysis() {
    const pending = service.makeOutlineAndRequests(['me: what about pricing?']);
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    return { pending };
}

describe('a summary that arrives late', () => {
    it('is saved to the session it was made for, and stays out of the session that is live now', async () => {
        const { pending } = await startAnalysis();

        // The meeting ends and the next one begins before the model answers.
        service.resetConversationHistory();
        service.setSessionId('b');
        service.resetConversationHistory();
        answer.resolve({ content: ANSWER });

        expect(await pending).toBeNull();
        expect(summaryRepository.saveSummary).toHaveBeenCalledTimes(1);
        expect(summaryRepository.saveSummary).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'a', text: ANSWER }));
        expect(service.getCurrentAnalysisData()).toMatchObject({ previousResult: null, history: [] });
    });

    it('is kept and shown when its session ended and no other began', async () => {
        const { pending } = await startAnalysis();
        service.resetConversationHistory();   // what closing a session does
        answer.resolve({ content: ANSWER });

        const data = await pending;
        expect(data.topic.header).toContain('Pricing changes');
        expect(summaryRepository.saveSummary).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'a' }));
    });
});

describe('a summary that arrives in time', () => {
    it('is saved to the live session and kept for the next analysis', async () => {
        const { pending } = await startAnalysis();
        answer.resolve({ content: ANSWER });

        const data = await pending;
        expect(sessionRepository.touch).toHaveBeenCalledWith('a');
        expect(summaryRepository.saveSummary).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'a', tldr: 'Tiers launch in March', model: 'test-model',
        }));
        expect(service.getCurrentAnalysisData().previousResult).toBe(data);
    });

    it('waits for the save, and survives a database that refuses it', async () => {
        summaryRepository.saveSummary.mockRejectedValue(new Error('database is closed'));
        const { pending } = await startAnalysis();
        answer.resolve({ content: ANSWER });

        expect((await pending).topic.header).toContain('Pricing changes');
        expect(console.error).toHaveBeenCalledWith('[DB] Failed to save summary:', expect.any(Error));
    });
});
