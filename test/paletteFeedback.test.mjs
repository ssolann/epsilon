import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { feedbackText, createRunTracker, dismissesNotice, applyKeybinds } = require('../src/features/shortcuts/paletteFeedback');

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

describe('dismissesNotice', () => {
    it('closes on Escape at once, and on any other key after the first moment', () => {
        expect(dismissesNotice({ key: 'Escape' }, 0)).toBe(true);
        expect(dismissesNotice({ key: 'Enter' }, 0)).toBe(false);
        expect(dismissesNotice({ key: 'Enter' }, 249)).toBe(false);
        expect(dismissesNotice({ key: 'Enter' }, 250)).toBe(true);
        expect(dismissesNotice({ key: 'a' }, 600)).toBe(true);
    });

    it('ignores a key that is only held: a modifier, or an auto-repeat', () => {
        for (const key of ['Shift', 'Meta', 'Control', 'Alt']) expect(dismissesNotice({ key }, 600)).toBe(false);
        expect(dismissesNotice({ key: 'Enter', repeat: true }, 600)).toBe(false);
        expect(dismissesNotice({}, 600)).toBe(false);
        expect(dismissesNotice(undefined, 600)).toBe(false);
    });
});

describe('applyKeybinds', () => {
    const items = [
        { id: 'newChat', label: 'New chat', accelerator: 'Cmd+N' },
        { id: 'exportSession', label: 'Export session to folder', accelerator: '', feedback: true },
        { id: 'quietCommand', label: 'A command that reports nothing', accelerator: '', feedback: false },
    ];

    it('draws a stored keybind on an action and never on a command', () => {
        const next = applyKeybinds(items, { newChat: 'Cmd+Shift+N', exportSession: 'Cmd+E', quietCommand: 'Cmd+J' });
        expect(next[0].accelerator).toBe('Cmd+Shift+N');
        expect(next[1]).toBe(items[1]);
        expect(next[2]).toBe(items[2]);
        expect(next.map(item => item.accelerator)).toEqual(['Cmd+Shift+N', '', '']);
    });

    it('keeps the key an action has when none is stored, and the items when there are no keybinds', () => {
        expect(applyKeybinds(items, {})[0].accelerator).toBe('Cmd+N');
        expect(applyKeybinds(items, null)).toBe(items);
        expect(applyKeybinds(items, undefined)).toBe(items);
    });
});
