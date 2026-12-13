#!/usr/bin/env node
'use strict';
// npm run perf -- [--scenarios hidden,visible] [--seconds 20] [--label baseline-2026-12]
//                 [--out docs/perf/<label>.json] [--check] [--package]
//
// Launches the dev build once per scenario with the in-app sampler enabled
// (src/features/common/services/perfSampler.js), waits for it to exit, then
// summarizes RSS, CPU and cold start against scripts/perf/budget.json.
// --package runs `npm run package` first so the unpacked .app size is measured.
// --check exits 1 when any budget row fails, for CI. A failed `cycle` check
// (--scenarios cycle) always exits 1.
// Logs go to a file, never a pipe: Epsilon throws EPIPE on a closed stdout.

const { spawn, execSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { summarizeScenario, evaluateBudget, formatTable } = require('./perf/lib');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const opt = (name, dflt) => {
    const i = args.indexOf(`--${name}`);
    if (i === -1) return dflt;
    const v = args[i + 1];
    return v == null || v.startsWith('--') ? true : v;
};

const scenarios = String(opt('scenarios', 'hidden,visible')).split(',').filter(Boolean);
const seconds = Number(opt('seconds', 20));
const label = String(opt('label', `run-${new Date().toISOString().slice(0, 10)}`));
const outPath = path.resolve(root, String(opt('out', path.join('docs', 'perf', `${label}.json`))));
const check = args.includes('--check');
const doPackage = args.includes('--package');
const budget = JSON.parse(fs.readFileSync(path.join(__dirname, 'perf', 'budget.json'), 'utf8'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-perf-'));
const electron = require('electron');

function git(cmd) {
    try { return execSync(`git ${cmd}`, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; }
}

function dirSizeMB(p) {
    if (!p || !fs.existsSync(p)) return null;
    const kb = Number(execSync(`du -sk "${p}"`).toString().split('\t')[0]);
    return Math.round(kb / 1024);
}

function findApp() {
    const dist = path.join(root, 'dist');
    if (!fs.existsSync(dist)) return null;
    const hit = fs.readdirSync(dist)
        .filter(d => d.startsWith('mac'))
        .map(d => path.join(dist, d, 'Epsilon.app'))
        .find(fs.existsSync);
    return hit || null;
}

function runScenario(scenario) {
    return new Promise((resolve, reject) => {
        const sampleFile = path.join(tmp, `${scenario}.json`);
        const logFile = path.join(tmp, `${scenario}.log`);
        const log = fs.openSync(logFile, 'w');
        console.log(`[perf] ${scenario}: launching (log: ${logFile})`);
        const child = spawn(electron, ['.'], {
            cwd: root,
            stdio: ['ignore', log, log],
            env: {
                ...process.env,
                NODE_ENV: 'development',
                EPSILON_PERF_OUT: sampleFile,
                EPSILON_PERF_SCENARIO: scenario,
                EPSILON_PERF_SECONDS: String(seconds),
                ...(scenario === 'cycle' ? { EPSILON_IDLE_DESTROY_MS: process.env.EPSILON_IDLE_DESTROY_MS || '3000' } : {}),
            },
        });
        const budgetMs = (seconds + 90) * 1000;
        const killer = setTimeout(() => { child.kill('SIGTERM'); }, budgetMs);
        child.on('exit', code => {
            clearTimeout(killer);
            fs.closeSync(log);
            if (!fs.existsSync(sampleFile)) {
                return reject(new Error(`${scenario}: app exited (${code}) without writing samples; see ${logFile}`));
            }
            resolve(JSON.parse(fs.readFileSync(sampleFile, 'utf8')));
        });
        child.on('error', reject);
    });
}

(async () => {
    if (doPackage) {
        console.log('[perf] packaging (npm run package)…');
        execSync('npm run package', { cwd: root, stdio: 'inherit' });
    }

    const result = {
        label,
        date: new Date().toISOString(),
        commit: git('rev-parse --short HEAD'),
        branch: git('rev-parse --abbrev-ref HEAD'),
        electron: null,
        platform: `${process.platform}-${process.arch}`,
        host: { cpus: os.cpus()[0]?.model, cores: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30) },
        bundle: {
            appPath: findApp(),
            appMB: dirSizeMB(findApp()),
            nodeModulesMB: dirSizeMB(path.join(root, 'node_modules')),
            webNodeModulesMB: dirSizeMB(path.join(root, 'web', 'node_modules')),
            webOutMB: dirSizeMB(path.join(root, 'web', 'out')),
        },
        scenarios: {},
        raw: {},
    };

    for (const scenario of scenarios) {
        const raw = await runScenario(scenario);
        result.electron = raw.electron;
        result.scenarios[scenario] = summarizeScenario(raw);
        result.raw[scenario] = raw;
    }

    const rows = evaluateBudget(result, budget);
    result.budget = rows;
    const checks = Object.values(result.raw).flatMap(r => r.checks || []);

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(result, null, 2));

    console.log('');
    for (const [name, s] of Object.entries(result.scenarios)) {
        console.log(`${name}: cold start ${s.coldStartMs} ms, RSS avg ${s.rssMB.avg} / peak ${s.rssMB.peak} MB, CPU avg ${s.cpuPercent.avg}% over ${s.durationS}s`);
        for (const p of s.processes) console.log(`   ${p.key.padEnd(28)} ${String(p.rssMB.avg).padStart(7)} MB  ${String(p.cpuPercent.avg ?? '-').padStart(5)}%`);
    }
    console.log('');
    console.log(formatTable(rows));
    for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  (${c.detail})` : ''}`);
    console.log(`\n[perf] wrote ${path.relative(root, outPath)}`);

    const failedChecks = checks.some(c => !c.ok);
    if (failedChecks) process.exit(1);
    if (check && rows.some(r => r.status === 'fail')) process.exit(1);
})().catch(err => { console.error(err.message || err); process.exit(2); });
