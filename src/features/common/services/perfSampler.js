'use strict';
// Opt-in perf sampler for `npm run perf`. Does nothing unless EPSILON_PERF_OUT is set.
//
// Env:
//   EPSILON_PERF_OUT         path to write the JSON sample file (required to enable)
//   EPSILON_PERF_SCENARIO    visible | hidden | meeting   (default visible)
//   EPSILON_PERF_SECONDS     how long to sample           (default 20, meeting 600)
//   EPSILON_PERF_INTERVAL_MS sample interval              (default 2000)
//   EPSILON_PERF_SETTLE_MS   wait after first paint before sampling (default 5000)
//
// `hidden` presses the virtual Cmd+\ (hide every window) before sampling, so it
// measures what the app costs while it sits idle between meetings. `meeting`
// never touches the UI: start Listen yourself, the sampler just records longer.
// The app exits on its own when the run is done.

const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

function start({ windowPool, internalBridge }) {
    const out = process.env.EPSILON_PERF_OUT;
    if (!out) return;

    const scenario = process.env.EPSILON_PERF_SCENARIO || 'visible';
    const seconds = Number(process.env.EPSILON_PERF_SECONDS || (scenario === 'meeting' ? 600 : 20));
    const intervalMs = Number(process.env.EPSILON_PERF_INTERVAL_MS || 2000);
    const settleMs = Number(process.env.EPSILON_PERF_SETTLE_MS || 5000);

    const result = {
        scenario,
        startedAt: new Date().toISOString(),
        electron: process.versions.electron,
        platform: `${process.platform}-${process.arch}`,
        firstPaintMs: null,
        windows: [],
        samples: [],
    };

    const log = (...a) => console.log('[Perf]', ...a);

    const pidToWindow = () => {
        const map = new Map();
        for (const [name, win] of windowPool) {
            if (!win || win.isDestroyed()) continue;
            try { map.set(win.webContents.getOSProcessId(), name); } catch (_) { /* not ready */ }
        }
        return map;
    };

    const sample = () => {
        const names = pidToWindow();
        const processes = app.getAppMetrics().map(m => ({
            pid: m.pid,
            type: m.type,
            window: names.get(m.pid) || null,
            name: m.name || m.serviceName || null,
            rssMB: Math.round(m.memory.workingSetSize / 1024 * 10) / 10,
            cpu: Math.round(m.cpu.percentCPUUsage * 10) / 10,
        }));
        result.samples.push({ t: Math.round(performance.now()), processes });
    };

    const finish = () => {
        result.windows = [...windowPool.entries()]
            .filter(([, w]) => w && !w.isDestroyed())
            .map(([name, w]) => ({ name, visible: w.isVisible() }));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, JSON.stringify(result, null, 2));
        log(`wrote ${result.samples.length} samples to ${out}, exiting`);
        app.exit(0);
    };

    const run = () => {
        if (scenario === 'hidden') {
            internalBridge.emit('window:requestToggleAllWindowsVisibility', { targetVisibility: false });
        }
        setTimeout(() => {
            log(`sampling ${scenario} for ${seconds}s every ${intervalMs}ms`);
            sample();
            const timer = setInterval(sample, intervalMs);
            setTimeout(() => { clearInterval(timer); finish(); }, seconds * 1000);
        }, settleMs);
    };

    const header = windowPool.get('header');
    if (!header) { log('no header window, aborting'); return; }
    const onPainted = () => {
        result.firstPaintMs = performance.now();
        log(`first paint at ${Math.round(result.firstPaintMs)}ms since process start`);
        run();
    };
    if (header.webContents.isLoading()) header.webContents.once('did-finish-load', onPainted);
    else onPainted();
}

module.exports = { start };
