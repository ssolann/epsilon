# Perf harness

`npm run perf` launches the dev build once per scenario with the in-app sampler
(`src/features/common/services/perfSampler.js`) enabled, records
`app.getAppMetrics()` every 2 s, and judges the result against
`scripts/perf/budget.json`. Each run writes `docs/perf/<label>.json` with the
summary, the budget table and the raw samples.

```
npm run perf                                   # hidden + visible, 20 s each
npm run perf -- --scenarios meeting --seconds 600   # start Listen yourself once the overlay is up
npm run perf -- --package                      # build the unpacked .app first so bundle size is measured
npm run perf -- --check                        # exit 1 on any budget miss (CI)
npm run perf -- --label diet-01-drop-web       # name the row for a before/after comparison
```

Scenarios:

- `hidden`: presses the virtual Cmd+\ so every window is hidden. What the app
  costs sitting idle between meetings.
- `visible`: header shown, nothing else. Idle with the overlay on screen.
- `meeting`: no UI automation; start Listen by hand and the sampler records for
  `--seconds`. Needs mic + screen permission on the dev Electron binary.
- `cycle`: lifecycle check, no budget. Opens and closes preferences, the palette
  and the listen window (no session), reopens one warm, then waits for the idle
  destroy (`EPSILON_IDLE_DESTROY_MS`, 3 s in this scenario, 30 s in the app) and
  asserts every feature renderer is gone. Any failed check exits 1.

The app exits on its own when sampling ends. Logs go to a temp file whose path is
printed, never a pipe (Epsilon throws EPIPE on a closed stdout).

## Baseline, 2026-12-13 (`baseline-2026-12.json`)

Electron 30.5.1, darwin-arm64, dev build, commit d968c07.

| scenario | cold start | RSS peak | CPU avg |
|---|---|---|---|
| hidden  | 629 ms | 605 MB | 0 % |
| visible | 451 ms | 655 MB | 0.1 % |

Unpacked arm64 `.app` from `electron-builder --dir`: 288 MB, of which the
Electron framework is 224 MB, `app.asar` 34 MB and `app.asar.unpacked` (sharp)
28 MB. A universal build roughly doubles the framework share.

Where the hidden-idle memory is (avg RSS, MB):

| process | MB |
|---|---|
| main (Browser) | 128 |
| renderer: preferences | 83 |
| renderer: header | 80 |
| renderer: palette | 80 |
| renderer: listen | 78 |
| GPU | 70 |
| Network Service | 34 |

Reading: the Chromium floor (main + GPU + one renderer + network) is about
~310 MB and no JS change moves it. The other ~240 MB is three renderers that are
created at launch and kept alive while hidden (preferences, palette, listen).
Creating those on show and destroying them on hide is the single biggest lever
before any runtime change is worth discussing.

## Lazy feature windows, 2026-12-13 (`lazy-windows-2026-12.json`)

Feature windows are now created on first show and destroyed 30 s after they are
hidden (`ensureFeatureWindow` / `scheduleIdleDestroy` in
`src/window/windowManager.js`); the listen window is kept while a session is
active since its renderer runs the audio capture.

| scenario | cold start | RSS peak | delta vs baseline |
|---|---|---|---|
| hidden  | 608 ms | 293 MB | -312 MB |
| visible | 474 ms | 361 MB | -294 MB |

First open of a feature window costs ~100-150 ms (preferences, palette) to
~500 ms (listen); a reopen inside 30 s is instant. What is left is the Chromium
floor: main 125 MB, header renderer 76 MB, GPU 59 MB, network service 34 MB.

## Capture sidecar, 2026-12-13 (`after-sidecar-meeting.json`)

System audio, mic and screenshots now come from `epsilon-capture`
(`native/capture`), a Swift binary supervised by the main process. The listen
renderer no longer runs getUserMedia, the AudioWorklet or the WASM AEC on
macOS; `SystemAudioDump` and `sharp` are gone. Before = commit 5e30523 in a
scratch worktree, after = commit 100b4ca, both 5-minute Listen sessions with
speech and a playing video, dev build, darwin-arm64.

| scenario | before | after |
|---|---|---|
| meeting RSS peak | 566 MB | 563 MB |
| meeting RSS avg | 455 MB | 351 MB |
| meeting CPU avg | 5.7 % | 1.8 % |
| meeting cold start | 1139 ms | 800 ms |
| Tab:listen RSS avg | 107 MB | 87 MB |
| Utility:Audio Service + Video Capture | 58 MB | gone |
| epsilon-capture RSS (ps, avg / peak) | n/a | 64 / 70 MB |
| epsilon-capture CPU (ps, lifetime avg) | n/a | 15 % |
| app.asar.unpacked | 28 MB | 12 MB (native modules only) |

Reading: Electron's own share drops by ~100 MB average and ~4 points of CPU.
The sidecar is not an Electron process, so `getAppMetrics()` does not see it;
its 64 MB and ~15 % of one core (Apple voice processing + ScreenCaptureKit
audio + resampling) come from `ps` sampled every 5 s. `SystemAudioDump` was
likewise invisible to the before run, so the sidecar column is an addition the
baseline never counted. Peak RSS is unchanged because it is the whisper warm-up
spike, not capture. Tab:header peaked at 220 MB in the after run (avg 100 MB vs
93 MB before), an unrelated spike in the header renderer, which capture never
touches, so it is not attributed to the sidecar.
