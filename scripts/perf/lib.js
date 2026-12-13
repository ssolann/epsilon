'use strict';
// Pure helpers for the perf harness. No Electron here, so they run under vitest.

const round = (n, places = 0) => (n == null ? null : Math.round(n * 10 ** places) / 10 ** places);

function processKey(p) {
    if (p.window) return `${p.type}:${p.window}`;
    if (p.name) return `${p.type}:${p.name}`;
    return p.type;
}

function stats(values) {
    if (!values.length) return { avg: null, peak: null };
    const sum = values.reduce((a, b) => a + b, 0);
    return { avg: round(sum / values.length, 1), peak: round(Math.max(...values), 1) };
}

/**
 * Collapse one scenario's raw samples into avg/peak totals and a per-process
 * breakdown. CPU ignores the first sample: Electron's getAppMetrics reports
 * percentCPUUsage since the previous call, so the first call is meaningless.
 */
function summarizeScenario(raw) {
    const samples = raw.samples || [];
    const totalRss = samples.map(s => s.processes.reduce((a, p) => a + (p.rssMB || 0), 0));
    const cpuSamples = samples.slice(1).map(s => s.processes.reduce((a, p) => a + (p.cpu || 0), 0));

    const perProcess = new Map();
    samples.forEach((s, i) => {
        for (const p of s.processes) {
            const key = processKey(p);
            if (!perProcess.has(key)) perProcess.set(key, { key, type: p.type, rss: [], cpu: [] });
            const entry = perProcess.get(key);
            entry.rss.push(p.rssMB || 0);
            if (i > 0) entry.cpu.push(p.cpu || 0);
        }
    });
    const processes = [...perProcess.values()]
        .map(e => ({ key: e.key, type: e.type, rssMB: stats(e.rss), cpuPercent: stats(e.cpu) }))
        .sort((a, b) => b.rssMB.avg - a.rssMB.avg);

    return {
        scenario: raw.scenario,
        coldStartMs: round(raw.firstPaintMs),
        sampleCount: samples.length,
        durationS: samples.length > 1 ? round((samples[samples.length - 1].t - samples[0].t) / 1000, 1) : 0,
        rssMB: stats(totalRss),
        cpuPercent: stats(cpuSamples),
        processes,
    };
}

function row(metric, value, limit, unit) {
    let status = 'n/a';
    if (value != null && limit != null) status = value <= limit ? 'pass' : 'fail';
    return { metric, value: value == null ? null : value, limit, unit, status };
}

/** One row per budget line. Peak is what is judged, since that is what users see in Activity Monitor. */
function evaluateBudget(result, budget) {
    const rows = [];
    const scenarios = (result && result.scenarios) || {};
    for (const [name, limits] of Object.entries(budget.scenarios || {})) {
        const s = scenarios[name];
        if (limits.rssMB != null) rows.push(row(`${name}.rssMB`, s ? s.rssMB.peak : null, limits.rssMB, 'MB'));
        if (limits.cpuPercent != null) rows.push(row(`${name}.cpuPercent`, s ? s.cpuPercent.avg : null, limits.cpuPercent, '%'));
        if (budget.coldStartMs != null) rows.push(row(`${name}.coldStartMs`, s ? s.coldStartMs : null, budget.coldStartMs, 'ms'));
    }
    if (budget.bundleMB != null) {
        const bundle = (result && result.bundle) || {};
        rows.push(row('bundle.appMB', bundle.appMB ?? null, budget.bundleMB, 'MB'));
    }
    return rows;
}

function formatTable(rows) {
    const w = Math.max(...rows.map(r => r.metric.length), 6);
    const fmt = v => (v == null ? '-' : String(v));
    const lines = rows.map(r => {
        const status = r.status === 'n/a' ? 'n/a ' : r.status.toUpperCase();
        return `${status.padEnd(5)} ${r.metric.padEnd(w)}  ${fmt(r.value).padStart(8)} / ${fmt(r.limit).padEnd(6)} ${r.unit}`;
    });
    return lines.join('\n');
}

module.exports = { summarizeScenario, evaluateBudget, formatTable, processKey };
