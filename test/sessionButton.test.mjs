import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { commandFor, afterResult, labelFor, initialStatus } = require('../src/features/listen/sessionButton');

describe('audio session button', () => {
    it('sends Listen, Stop, Done around the cycle', () => {
        expect(commandFor('idle')).toBe('Listen');
        expect(commandFor('active')).toBe('Stop');
        expect(commandFor('ended')).toBe('Done');
        expect(commandFor('garbage')).toBe('Listen');
    });

    it('advances once per successful result', () => {
        expect(afterResult('idle', true)).toBe('active');
        expect(afterResult('active', true)).toBe('ended');
        expect(afterResult('ended', true)).toBe('idle');
    });

    it('stays put on failure so a session that failed to stop still reads as active', () => {
        expect(afterResult('active', false)).toBe('active');
        expect(afterResult('active', false, true)).toBe('ended');
        expect(afterResult('idle', false, true)).toBe('ended');
        expect(afterResult('idle', false)).toBe('idle');
        expect(afterResult('ended', false)).toBe('ended');
    });

    it('labels every status, with a pending variant while a transition runs', () => {
        expect(labelFor('idle')).toBe('Start audio session');
        expect(labelFor('active')).toBe('Stop audio session');
        expect(labelFor('ended')).toBe('Dismiss session summary');
        expect(labelFor('idle', true)).toBe('Starting audio session');
        expect(labelFor('active', true)).toBe('Stopping audio session');
    });

    it('reads the initial status from the service', () => {
        expect(initialStatus(true)).toBe('active');
        expect(initialStatus(false)).toBe('idle');
    });
});
