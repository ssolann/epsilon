# Native capture sidecar for macOS (`epsilon-capture`)

Date: 2026-12-13. Status: approved design, not yet implemented.

Context: `docs/perf/README.md`. After the lazy feature windows landed, the
remaining Electron cost is the Chromium floor plus the capture path. On macOS
the mic still runs through the listen renderer (getUserMedia, an AudioWorklet
and a WASM echo canceller fed by system audio over IPC), system audio comes
from a prebuilt `SystemAudioDump` binary with no source, and Ask screenshots
go through the `screencapture` CLI plus `sharp` (28 MB of unpacked native
module). One Swift binary replaces all three.

## Goal

1. On macOS, no audio sample enters Chromium. One signed Swift binary captures
   system audio, the mic (with Apple's voice-processing echo cancellation) and
   screenshots, and streams them to the main process.
2. `SystemAudioDump`, the renderer mic path on macOS, the `screencapture` CLI
   and `sharp` are deleted. Windows keeps its renderer path and the WASM AEC.
3. The provider layer (`buildAudioPayload`, Deepgram, Whisper, OpenAI, Gemini
   sessions) is untouched: the sidecar emits the format `sttService` already
   feeds them, PCM16 mono 24 kHz in 100 ms frames.
4. Minimum macOS becomes 14.0 (ScreenCaptureKit audio needs 13, its screenshot
   API needs 14). macOS 11 to 13 are no longer supported.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Scope: audio and screenshots, not STT. | Whisper needs PCM in Node anyway; moving Deepgram into Swift would pay off for one provider. |
| D2 | Old macOS paths are deleted, not kept as a fallback. | One path to test. macOS 11 to 13 are out of Apple's support window. |
| D3 | Source under `native/capture`, built binary committed to `src/ui/assets/epsilon-capture`. | `npm start` works without Xcode command line tools, as it does today with `SystemAudioDump`. |
| D4 | Transport: child process over framed stdio, supervised by main. | Matches how `SystemAudioDump` runs today, dies with the app, no sockets or auth. A LaunchAgent that survives restarts is a later step. |
| D5 | The sidecar process starts at the first Listen and stays alive idle until quit. | Starting SCStream and the audio engine is the slow part; the idle process is a few MB. |

## Architecture

```
listen renderer ──IPC listen:startMacosSystemAudio──▶ listenService ──▶ sttService
                                                                            │ start(['system','mic'])
askService ── snapshot({height, quality, displayId}) ──▶ captureSidecar.js ─┤
                                                           (supervisor)     │ stdin: JSON lines
                                                                            ▼
                                                                    epsilon-capture (Swift)
                                                                      ├─ SystemAudioSource  SCStream, audio only
                                                                      ├─ MicSource          AVAudioEngine, voice processing
                                                                      ├─ Snapshot           SCScreenshotManager
                                                                      └─ Resampler          AVAudioConverter → 24 kHz mono Int16
                                                                            │ stdout: framed binary
                     'their' session ◀── system PCM ◀───────────────────────┤
                     'my' session    ◀── mic PCM    ◀───────────────────────┤
                     Ask             ◀── JPEG       ◀───────────────────────┘
```

### `epsilon-capture` (Swift package, `native/capture`)

- `Package.swift`: tools 5.9, platform `.macOS(.v14)`, one executable target.
- `main.swift`: reads stdin line by line, decodes one JSON command per line,
  dispatches on a serial queue, writes frames to stdout through a single
  locked writer. Exits on stdin EOF or SIGTERM after stopping sources.
- `Framing.swift`: `writeFrame(type, payload)` = 1 byte type, 4 bytes
  big-endian length, payload. Flushes per frame.
- `SystemAudioSource.swift`: `SCStream` with `capturesAudio = true`, video
  disabled (minimum width and height, `minimumFrameInterval` max), content
  filter is the display with the app's own windows excluded. Sample buffers go
  to the resampler.
- `MicSource.swift`: `AVAudioEngine` input node with
  `setVoiceProcessingEnabled(true)` so macOS performs echo cancellation and
  noise suppression against whatever is playing. Tap on the input node, buffers
  go to the resampler. Device changes (`AVAudioEngineConfigurationChange`)
  restart the engine; failure to restart emits `device_lost`.
- `Resampler.swift`: one `AVAudioConverter` per source to
  `Int16, 24 000 Hz, mono, interleaved`, accumulating into 2400-sample
  (4800-byte) frames before writing. Partial frames are flushed on stop.
- `Snapshot.swift`: `SCScreenshotManager.captureImage` of the display whose
  `CGDirectDisplayID` was requested (Electron's `screen` API reports the same
  id on macOS), scaled so the height matches the request, JPEG at the requested
  quality via `CGImageDestination`.

Each source is independently startable and stoppable; `start` for a running
source is a no-op, `stop` for a stopped one too.

### Protocol

stdin, one JSON object per line:

| command | fields | effect |
|---|---|---|
| `start` | `sources: ['system' \| 'mic']` | start the listed sources, reply with a `state` event |
| `stop` | `sources` | stop the listed sources, flush partial frames, reply with `state` |
| `snapshot` | `id` (uint32), `displayId`, `height`, `quality` (1 to 100) | one JPEG frame carrying `id` |
| `ping` | | `pong` event |

stdout, framed: `type:u8, length:u32be, payload`.

| type | payload |
|---|---|
| `0x01` | system audio, PCM16 LE mono 24 kHz, 4800 bytes per frame |
| `0x02` | mic audio, same format |
| `0x03` | `id:u32be` followed by JPEG bytes |
| `0x10` | UTF-8 JSON event: `{event:'ready'}` once at startup, `{event:'state', system:bool, mic:bool}`, `{event:'pong'}`, `{event:'error', code, source?, message}` |

Error codes: `permission_denied` (TCC refused screen or mic), `device_lost`
(input device disappeared and the engine could not restart), `sck_failed`
(SCStream start or runtime failure), `bad_command` (unparseable line, the line
is skipped). stderr carries human log lines only.

### `captureSidecar.js` (`src/features/listen/capture/`)

One module-level instance, an `EventEmitter`:

- `start(sources)`, `stop(sources)`, `snapshot({ displayId, height, quality })`
  returning `Promise<{ jpeg: Buffer }>` with a 3 s timeout, `ping()`, `shutdown()`.
- Events: `system-audio (Buffer)`, `mic-audio (Buffer)`, `event (object)`,
  `state ({ running, system, mic, reconnecting })`.
- Spawns `src/ui/assets/epsilon-capture` (or `app.asar.unpacked/...` when
  packaged) on first use. Parses stdout with a streaming frame parser that
  handles frames split across chunks and several frames per chunk. A header
  with an impossible length (over 16 MiB) means the stream is desynced: the
  child is killed and respawned.
- Heartbeat: `ping` every 2 s; no `pong` for 6 s counts as a crash.
- Respawn with backoff 0.5 s, 1 s, 2 s, then 2 s; give up after 5 respawns in
  one minute and emit `state { running: false }`. After a respawn the last
  requested `start` is re-sent so a meeting resumes.
- `shutdown()` sends `stop` for everything and SIGTERM. It is called from
  `before-quit` and from a `process.on('exit')` hook, as `whisperService` does.

### Changes to existing code

- `sttService.startMacOSAudioCapture`: calls `captureSidecar.start(['system','mic'])`
  and subscribes `system-audio` to the 'their' session and `mic-audio` to the
  'my' session through `buildAudioPayload(provider, chunk, PCM_MIME_TYPE)`.
  `stopMacOSAudioCapture` unsubscribes and calls `stop`. Deleted:
  `killExistingSystemAudioDump`, the `SystemAudioDump` spawn, stereo to mono
  conversion, and the `system-audio-data` echo feed to the renderer on macOS.
- `listenService`: a `gave_up` event (the supervisor stopped respawning), a
  `source_failed` event while macOS audio is running (the supervisor stopped
  retrying it for now; it re-arms after 60 s), and an `error` event with
  `permission_denied` for `mic` or `system` all close the session and answer
  the header with `listen:changeSessionResult { success: false, closed: true,
  error }`, at most once per session; a Stop click that arrives during that
  close is ignored, the failure's answer settles the header. The mapping is
  `captureFailure.js` (`captureFailureReason(ev, { audioRunning })`). A
  `snapshot` permission denial is askService's business (system audio needs the
  same Screen Recording grant, so a denial during a session arrives as
  `system`). A `state` with `reconnecting: true` and an `error` with
  `device_lost` or `sck_failed` are logged only: the sidecar and the supervisor
  retry on their own, and `update-status` has no renderer listener, so no
  transient status is shown.
- `askService.captureScreenshot` on macOS: `captureSidecar.snapshot({ displayId,
  height: 384, quality: 80 })` where `displayId` is the display nearest the
  header window; returns the same `{ success, base64, width, height }` shape.
  The `screencapture` branch and `sharp` are deleted; the non-macOS
  `desktopCapturer` branch is unchanged.
- `listenCapture.js` (renderer): on macOS `startCapture` calls
  `window.api.listenCapture.startMacosSystemAudio()` and returns; `stopCapture`
  calls the stop IPC. No getUserMedia, worklet or AEC on macOS. The Windows and
  Linux branches are unchanged, so `aec.js` and `pcmWorklet.js` stay.
- `featureBridge`: `listen:sendMicAudio` and `listen:sendSystemAudio` stay for
  Windows; `listen:startMacosSystemAudio` / `stopMacosSystemAudio` keep their
  names and now start or stop both sources.
- `package.json`: drop `sharp`; add `build:native`. `electron-builder.yml`:
  `asarUnpack` lists `src/ui/assets/epsilon-capture` instead of
  `SystemAudioDump`, `sharp` and `@img`; `minimumSystemVersion: '14.0'`.
  `src/ui/assets/SystemAudioDump` is deleted.
- Permissions: the sidecar is a child of the app, so TCC attributes its mic
  and screen access to the app (the same mechanism `SystemAudioDump` relies on
  today). `permissionService` keeps reading `systemPreferences`. Nothing new
  in the permission screen.

## Build

`scripts/build-native.sh`: `swift build -c release --arch arm64` and
`--arch x86_64` under `native/capture`, `lipo -create` into
`src/ui/assets/epsilon-capture`, `chmod +x`. `npm run build:native` runs it.
The binary is committed; rebuild and commit whenever the Swift changes. Needs
Xcode command line tools with Swift 5.9 or later on the machine that builds it.
electron-builder signs nested executables under `asarUnpack` with the app's
identity, and the existing hardened-runtime entitlements already grant
`device.audio-input` and `device.microphone`.

## Testing

vitest, no Electron:

- Frame parser: one frame per chunk, two frames in one chunk, a frame split at
  every byte boundary, JPEG frame id extraction, an impossible length triggers
  the desync path.
- Supervisor with a stubbed `child_process.spawn` (the pattern in
  `test/whisperServer.test.mjs`): respawn backoff sequence, give-up after 5 in
  a minute, last `start` re-sent after respawn, heartbeat timeout counts as a
  crash, `snapshot` resolves on the matching id and rejects after 3 s,
  `shutdown` sends `stop` then SIGTERM.
- Routing: with fake `my` and `their` sessions, a `system-audio` frame reaches
  only `their.sendRealtimeInput` and a `mic-audio` frame only `my`, both
  wrapped by `buildAudioPayload` for the configured provider.

Dev-only, needs permissions, not in CI: `scripts/capture-smoke.js` spawns the
real binary, starts both sources for 3 s, asserts frames of type `0x01` and
`0x02` arrive with 4800-byte payloads, requests a snapshot and asserts a JPEG
(`FF D8` prefix) comes back with the requested height.

Acceptance:

1. `npm run perf -- --scenarios meeting` before and after, CPU and RSS during
   a 10-minute session.
2. The live Listen check through the log: both `Me` and `Them` transcribe.
3. Once with headphones and once on speakers, Them audio is not transcribed as
   Me (voice-processing echo cancellation holds).
4. Ask returns a screenshot of the display the header is on, 384 px high.
5. `npm run perf -- --scenarios cycle` still passes, and quitting the app
   leaves no `epsilon-capture` process behind.

## Out of scope

- Windows and Linux capture (unchanged renderer paths).
- Per-application audio attribution ("them" by app), local Whisper inside the
  sidecar, OCR on screenshots, a LaunchAgent that survives app restarts. All
  are natural follow-ups once the protocol exists.
