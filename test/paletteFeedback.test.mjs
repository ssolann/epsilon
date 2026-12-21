import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { feedbackText, createRunTracker } = require('../src/features/shortcuts/paletteFeedback');

describe('feedbackText', () => {
    it('prefers the message, then the error', () => {
        expect(feedbackText({ success: true, message: 'Copied: 2026-12-20 Pricing changes' })).toBe('Copied: 2026-12-20 Pricing changes');
        expect(feedbackText({ success: false, message: 'No session to export yet' })).toBe('No session to export yet');
        expect(feedbackText({ success: false, error: 'Unknown action: nope' })).toBe('Unknown action: nope');
    });

    it('never shows an empty line', () => {
        expect(feedbackText({ success: true })).toBe('Done');
        expect(feedbackText({ success: false })).toBe('Something went wrong');
        expect(feedbackText(null)).toBe('Something went wrong');
        expect(feedbackText(undefined)).toBe('Something went wrong');
    });
});

describe('createRunTracker', () => {
    it('is busy from the start of a command until its answer, and an answer counts once', () => {
        const runs = createRunTracker();
        expect(runs.busy).toBe(false);
        const ticket = runs.begin();
        expect(runs.busy).toBe(true);
        expect(runs.settle(ticket)).toBe(true);
        expect(runs.busy).toBe(false);
        expect(runs.settle(ticket)).toBe(false);
    });

    it('is free again after a close, even if the command never answers', () => {
        const runs = createRunTracker();
        runs.begin(); // this one never answers
        runs.reset(); // the palette closed
        expect(runs.busy).toBe(false);
        const next = runs.begin();
        expect(runs.settle(next)).toBe(true);
    });

    it('drops an answer that arrives after a close, or after a newer command began', () => {
        const runs = createRunTracker();
        const first = runs.begin();
        runs.reset();
        expect(runs.settle(first)).toBe(false);
        const second = runs.begin();
        expect(runs.settle(first)).toBe(false);
        expect(runs.busy).toBe(true); // the second is still waited for
        expect(runs.settle(second)).toBe(true);
        expect(runs.settle(undefined)).toBe(false);
        expect(runs.settle(0)).toBe(false);
    });
});
