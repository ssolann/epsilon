// src/features/listen/capture/sidecarRouting.js
'use strict';
// System audio is "them", the mic is "me". Pure: every dependency is passed in,
// so this runs under vitest without Electron.

/**
 * @param {import('events').EventEmitter} sidecar   emits 'system-audio' and 'mic-audio' Buffers
 * @param {object} deps
 * @param {() => string} deps.getProvider
 * @param {() => object|null} deps.getMySession
 * @param {() => object|null} deps.getTheirSession
 * @param {(provider: string, chunk: Buffer, mimeType: string) => any} deps.buildAudioPayload
 * @param {string} deps.mimeType
 * @param {(label: 'my'|'their', err: Error) => void} [deps.onError]
 * @returns {() => void} detach
 */
function attachSidecar(sidecar, { getProvider, getMySession, getTheirSession, buildAudioPayload, mimeType, onError }) {
    const forward = (getSession, label) => (chunk) => {
        const session = getSession();
        if (!session) return;
        let payload;
        try {
            payload = buildAudioPayload(getProvider(), chunk, mimeType);
        } catch (err) {
            if (onError) onError(label, err);
            return;
        }
        Promise.resolve()
            .then(() => session.sendRealtimeInput(payload))
            .catch(err => { if (onError) onError(label, err); });
    };

    const onSystem = forward(getTheirSession, 'their');
    const onMic = forward(getMySession, 'my');
    sidecar.on('system-audio', onSystem);
    sidecar.on('mic-audio', onMic);
    return () => {
        sidecar.off('system-audio', onSystem);
        sidecar.off('mic-audio', onMic);
    };
}

module.exports = { attachSidecar };
