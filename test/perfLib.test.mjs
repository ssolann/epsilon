import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { summarizeScenario, evaluateBudget, formatTable } = require('../scripts/perf/lib');

const raw = {
    scenario: 'hidden',
    firstPaintMs: 812.4,
    samples: [
        { t: 1000, processes: [
            { pid: 1, type: 'Browser', window: null, name: null, rssMB: 100, cpu: 2 },
            { pid: 2, type: 'GPU', window: null, name: null, rssMB: 50, cpu: 1 },
            { pid: 3, type: 'Tab', window: 'header', name: null, rssMB: 60, cpu: 0.5 },
        ] },
        { t: 3000, processes: [
            { pid: 1, type: 'Browser', window: null, name: null, rssMB: 120, cpu: 0 },
            { pid: 2, type: 'GPU', window: null, name: null, rssMB: 50, cpu: 0 },
            { pid: 3, type: 'Tab', window: 'header', name: null, rssMB: 70, cpu: 0.5 },
        ] },
    ],
};

describe('summarizeScenario', () => {
    it('sums RSS across processes per sample and reports avg and peak', () => {
        const s = summarizeScenario(raw);
        expect(s.coldStartMs).toBe(812);
        expect(s.sampleCount).toBe(2);
        expect(s.rssMB.avg).toBe(225);
        expect(s.rssMB.peak).toBe(240);
    });
    it('averages total CPU percent across samples', () => {
        const s = summarizeScenario(raw);
        expect(s.cpuPercent.avg).toBe(0.5);
        expect(s.cpuPercent.peak).toBe(0.5);
    });
    it('keys processes by type, then window or utility name', () => {
        const s = summarizeScenario(raw);
        const keys = s.processes.map(p => p.key);
        expect(keys).toEqual(['Browser', 'Tab:header', 'GPU']);
        const header = s.processes.find(p => p.key === 'Tab:header');
        expect(header.rssMB.avg).toBe(65);
        expect(header.rssMB.peak).toBe(70);
    });
    it('skips the first sample for CPU, which Electron reports as 0 on first call', () => {
        const s = summarizeScenario({ ...raw, samples: [raw.samples[0]] });
        expect(s.cpuPercent.avg).toBeNull();
    });
});

describe('evaluateBudget', () => {
    const budget = {
        coldStartMs: 1000,
        bundleMB: 120,
        scenarios: { hidden: { rssMB: 200, cpuPercent: 1 }, meeting: { rssMB: 300, cpuPercent: 5 } },
    };
    const result = {
        bundle: { appMB: 310 },
        scenarios: { hidden: summarizeScenario(raw) },
    };
    it('produces one row per budget line with pass, fail or n/a', () => {
        const rows = evaluateBudget(result, budget);
        const byMetric = Object.fromEntries(rows.map(r => [r.metric, r]));
        expect(byMetric['hidden.rssMB'].status).toBe('fail');
        expect(byMetric['hidden.rssMB'].value).toBe(240);
        expect(byMetric["hidden.cpuPercent"].status).toBe("pass");
        expect(byMetric['hidden.coldStartMs'].status).toBe('pass');
        expect(byMetric['bundle.appMB'].status).toBe('fail');
        expect(byMetric['meeting.rssMB'].status).toBe('n/a');
        expect(byMetric['meeting.rssMB'].value).toBeNull();
    });
    it('never fails on a missing measurement', () => {
        const rows = evaluateBudget({ scenarios: {} }, budget);
        expect(rows.every(r => r.status === 'n/a')).toBe(true);
    });
});

describe('formatTable', () => {
    it('renders one line per row with the status', () => {
        const out = formatTable([{ metric: 'hidden.rssMB', value: 240, limit: 200, status: 'fail', unit: 'MB' }]);
        expect(out).toContain('hidden.rssMB');
        expect(out).toContain('240');
        expect(out).toContain('FAIL');
    });
});
