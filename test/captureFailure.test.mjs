// test/captureFailure.test.mjs
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { captureFailureReason } = require('../src/features/listen/captureFailure');

describe('captureFailureReason', () => {
    it('gave_up closes the session', () => {
        expect(captureFailureReason({ event: 'gave_up' }, { audioRunning: true })).toBe('Audio capture stopped');
    });

    it('source_failed for the mic while audio runs', () => {
        expect(captureFailureReason({ event: 'source_failed', source: 'mic' }, { audioRunning: true }))
            .toBe('Microphone capture stopped');
    });

    it('source_failed for system audio while audio runs', () => {
        expect(captureFailureReason({ event: 'source_failed', source: 'system' }, { audioRunning: true }))
            .toBe('System audio capture stopped');
    });

    it('source_failed while audio is not running is ignored', () => {
        expect(captureFailureReason({ event: 'source_failed', source: 'system' }, { audioRunning: false })).toBeNull();
        expect(captureFailureReason({ event: 'source_failed', source: 'mic' }, {})).toBeNull();
    });

    it('permission_denied for the mic', () => {
        expect(captureFailureReason({ event: 'error', code: 'permission_denied', source: 'mic' }, { audioRunning: true }))
            .toBe('Microphone permission denied');
    });

    it('permission_denied for system audio', () => {
        expect(captureFailureReason({ event: 'error', code: 'permission_denied', source: 'system' }, { audioRunning: true }))
            .toBe('Screen Recording permission denied');
    });

    it('a snapshot permission denial is not the listen session\'s business', () => {
        expect(captureFailureReason({ event: 'error', code: 'permission_denied', source: 'snapshot' }, { audioRunning: true })).toBeNull();
    });

    it('retried errors are ignored', () => {
        expect(captureFailureReason({ event: 'error', code: 'device_lost', source: 'mic' }, { audioRunning: true })).toBeNull();
        expect(captureFailureReason({ event: 'error', code: 'sck_failed', source: 'system' }, { audioRunning: true })).toBeNull();
    });

    it('other events and junk are ignored', () => {
        expect(captureFailureReason({ event: 'state', system: false, mic: false }, { audioRunning: true })).toBeNull();
        expect(captureFailureReason({ event: 'pong' }, { audioRunning: true })).toBeNull();
        expect(captureFailureReason(null, { audioRunning: true })).toBeNull();
        expect(captureFailureReason(undefined)).toBeNull();
    });
});
