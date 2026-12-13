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
