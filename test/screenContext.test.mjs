import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { decideScreenAttachment, applyScreenContextToggle, canSubmit } = require('../src/features/ask/screenContext');

const pending = { base64: 'abc', timestamp: 1 };

describe('decideScreenAttachment', () => {
    it('captures the screen when Use screen is on and nothing is pending', () => {
        expect(decideScreenAttachment({ useScreenContext: true, pendingScreenshot: null }))
            .toEqual({ source: 'capture', pendingScreenshot: null });
    });

    it('uses and consumes the pending capture when Use screen is on', () => {
        expect(decideScreenAttachment({ useScreenContext: true, pendingScreenshot: pending }))
            .toEqual({ source: 'pending', pendingScreenshot: null });
    });

    it('attaches nothing when Use screen is off, even with a stale pending capture', () => {
        expect(decideScreenAttachment({ useScreenContext: false, pendingScreenshot: pending }))
            .toEqual({ source: 'none', pendingScreenshot: null });
    });
});

describe('applyScreenContextToggle', () => {
    it('turning it off drops the pending capture and its badge', () => {
        expect(applyScreenContextToggle(false, pending))
            .toEqual({ useScreenContext: false, pendingScreenshot: null, hasPendingScreenshot: false });
    });

    it('turning it on keeps a pending capture', () => {
        expect(applyScreenContextToggle(true, pending))
            .toEqual({ useScreenContext: true, pendingScreenshot: pending, hasPendingScreenshot: true });
    });

    it('coerces the flag to a boolean', () => {
        expect(applyScreenContextToggle('yes', null).useScreenContext).toBe(true);
        expect(applyScreenContextToggle(0, null).useScreenContext).toBe(false);
    });
});

describe('canSubmit', () => {
    it('refuses whitespace-only text when the screen is not used', () => {
        expect(canSubmit({ text: '   ', useScreenContext: false })).toBe(false);
        expect(canSubmit({ text: '', useScreenContext: false })).toBe(false);
    });

    it('allows an empty prompt when the screen will be attached (screen-only shortcut)', () => {
        expect(canSubmit({ text: '', useScreenContext: true })).toBe(true);
    });

    it('allows text in either state', () => {
        expect(canSubmit({ text: 'what is this', useScreenContext: false })).toBe(true);
        expect(canSubmit({ text: 'what is this', useScreenContext: true })).toBe(true);
    });
});
