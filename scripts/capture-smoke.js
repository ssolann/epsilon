#!/usr/bin/env node
'use strict';
// Drives the real epsilon-capture binary: both audio sources for N seconds
// (--seconds N, default 3) and one snapshot. Needs Microphone and Screen
// Recording permission for the terminal. Not for CI.
//
// Hard requirements: mic frames at 10/s after ~1.5 s of startup, every frame 4800 bytes, JPEG
// magic. System audio is reported but not required: ScreenCaptureKit only
// captures audio from GUI apps, not window-less CLI tools like say or afplay.
const { createCaptureSidecar } = require('../src/features/listen/capture/captureSidecar');

const argIdx = process.argv.indexOf('--seconds');
const seconds = argIdx !== -1 ? Number(process.argv[argIdx + 1]) : 3;
if (!Number.isFinite(seconds) || seconds <= 0) {
    console.error('usage: capture-smoke.js [--seconds N]');
    process.exit(2);
}

const sidecar = createCaptureSidecar({ log: (...a) => console.log('[sidecar]', ...a) });
const counts = { system: 0, mic: 0, badSize: 0 };
sidecar.on('system-audio', b => { counts.system++; if (b.length !== 4800) counts.badSize++; });
sidecar.on('mic-audio', b => { counts.mic++; if (b.length !== 4800) counts.badSize++; });
sidecar.on('event', e => console.log('[event]', JSON.stringify(e)));
sidecar.on('state', s => console.log('[state]', JSON.stringify(s)));

(async () => {
    await sidecar.start(['system', 'mic']);
    await new Promise(r => setTimeout(r, seconds * 1000));
    const { jpeg } = await sidecar.snapshot({ displayId: undefined, height: 384, quality: 80 });
    sidecar.stop(['system', 'mic']);
    await new Promise(r => setTimeout(r, 300));
    sidecar.shutdown();

    if (counts.system === 0) {
        console.log('system frames: 0 — play audio in a GUI app (browser, QuickTime) for a real check');
    }
    // 10 frames/s once the mic is up; voice processing takes ~1.5 s to start.
    const minMic = Math.max(5, Math.floor(10 * (seconds - 1.5)));
    const ok = counts.mic >= minMic && counts.badSize === 0 && jpeg[0] === 0xff && jpeg[1] === 0xd8;
    console.log({ ...counts, jpegBytes: jpeg.length, ok });
    process.exit(ok ? 0 : 1);
})().catch(err => { console.error(err); sidecar.shutdown(); process.exit(2); });
