// src/features/listen/captureFailure.js
'use strict';
// Maps a capture sidecar `event` to the reason the listen session must close,
// or null when the event is informational (the binary and the supervisor
// retry on their own). Pure, so listenService's policy is testable without
// electron.

/**
 * @param {object} ev                  an event from the sidecar's 'event' channel
 * @param {object} ctx
 * @param {boolean} ctx.audioRunning   sttService.isMacOSAudioRunning()
 * @returns {string|null}              error text for the header, or null
 */
function captureFailureReason(ev, { audioRunning } = {}) {
    if (!ev || typeof ev !== 'object') return null;
    switch (ev.event) {
        case 'gave_up':
            return 'Audio capture stopped';
        case 'source_failed':
            // The supervisor already retried the source for a minute.
            if (!audioRunning) return null;
            if (ev.source === 'mic') return 'Microphone capture stopped';
            if (ev.source === 'system') return 'System audio capture stopped';
            return null;
        case 'error':
            // Only a permission denial is final; device_lost, sck_failed and
            // the rest are retried. The binary reports audio sources as 'mic'
            // and 'system'; a 'snapshot' denial is askService's business.
            if (ev.code !== 'permission_denied') return null;
            if (ev.source === 'mic') return 'Microphone permission denied';
            if (ev.source === 'system') return 'Screen Recording permission denied';
            return null;
        default:
            return null;
    }
}

module.exports = { captureFailureReason };
