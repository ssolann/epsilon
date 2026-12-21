import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { writeExport, pickTargetPath, probeFolder, within, failureText } = require('../src/features/export/exportFiles');

const EXPORTED_AT = Date.UTC(2026, 11, 20, 19, 50, 3);
const NAME = '2026-12-20 Pricing changes.md';
const SECOND = '2026-12-20 Pricing changes (2).md';
const doc = (sessionId, body = 'body') =>
    `---\nepsilon_session: ${JSON.stringify(sessionId)}\nexported_at: "2026-12-20T19:50:03+00:00"\n---\n\n# Title\n\n${body}\n`;

let dir;
/** Set a file's modified time relative to the export time written in its header. */
const setModified = (file, deltaMs) => fs.utimesSync(file, new Date(EXPORTED_AT + deltaMs), new Date(EXPORTED_AT + deltaMs));
const names = () => fs.readdirSync(dir).sort();

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-')); });
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('writeExport', () => {
    it('writes a new file and leaves no temp file behind', async () => {
        const result = await writeExport(dir, NAME, doc('s1'), 's1');
        expect(result.path).toBe(path.join(dir, NAME));
        expect(fs.readFileSync(result.path, 'utf8')).toBe(doc('s1'));
        expect(names()).toEqual([NAME]);
    });

    it('removes its temp file and leaves no target when the write fails midway', async () => {
        const rename = vi.spyOn(require('fs/promises'), 'rename').mockRejectedValueOnce(new Error('disk full'));
        await expect(writeExport(dir, NAME, doc('s1'), 's1')).rejects.toThrow('disk full');
        rename.mockRestore();
        expect(names()).toEqual([]);
    });

    it('takes the next free name when the file belongs to something else', async () => {
        fs.writeFileSync(path.join(dir, NAME), '# My own note\n');
        const result = await writeExport(dir, NAME, doc('s1'), 's1');
        expect(path.basename(result.path)).toBe('2026-12-20 Pricing changes (2).md');
        expect(fs.readFileSync(path.join(dir, NAME), 'utf8')).toBe('# My own note\n');
    });

    it('does not replace another session that happens to share the name', async () => {
        fs.writeFileSync(path.join(dir, NAME), doc('other'));
        setModified(path.join(dir, NAME), 0);
        const result = await writeExport(dir, NAME, doc('s1'), 's1');
        expect(path.basename(result.path)).toBe('2026-12-20 Pricing changes (2).md');
    });

    it('replaces its own export in place when nobody edited it', async () => {
        const first = await writeExport(dir, NAME, doc('s1', 'first'), 's1');
        setModified(first.path, 500);
        const second = await writeExport(dir, NAME, doc('s1', 'second'), 's1');
        expect(second.path).toBe(first.path);
        expect(fs.readFileSync(first.path, 'utf8')).toContain('second');
        expect(names()).toEqual([NAME]);
    });

    it('keeps an export the user edited and writes beside it', async () => {
        const first = await writeExport(dir, NAME, doc('s1', 'first'), 's1');
        fs.appendFileSync(first.path, '\nmy own notes\n');
        setModified(first.path, 60_000);
        const second = await writeExport(dir, NAME, doc('s1', 'second'), 's1');
        expect(path.basename(second.path)).toBe('2026-12-20 Pricing changes (2).md');
        expect(fs.readFileSync(first.path, 'utf8')).toContain('my own notes');

        // A third export refreshes the (2) file instead of piling up copies.
        setModified(second.path, 0);
        const third = await writeExport(dir, NAME, doc('s1', 'third'), 's1');
        expect(third.path).toBe(second.path);
        expect(names()).toEqual(['2026-12-20 Pricing changes (2).md', NAME]);
    });

    it('refuses a missing folder and does not create it', async () => {
        const missing = path.join(dir, 'gone');
        await expect(writeExport(missing, NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'folder_missing' });
        expect(fs.existsSync(missing)).toBe(false);
        await expect(writeExport('', NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'folder_missing' });
    });

    it('steps past a folder that has the target name', async () => {
        fs.mkdirSync(path.join(dir, NAME));
        const result = await writeExport(dir, NAME, doc('s1'), 's1');
        expect(path.basename(result.path)).toBe('2026-12-20 Pricing changes (2).md');
    });
});

describe('pickTargetPath', () => {
    it('gives up after 99 names', async () => {
        fs.writeFileSync(path.join(dir, 'n.md'), 'x');
        for (let n = 2; n <= 99; n++) fs.writeFileSync(path.join(dir, `n (${n}).md`), 'x');
        await expect(pickTargetPath(dir, 'n.md', 's1')).rejects.toMatchObject({ code: 'too_many_collisions' });
    });
});

describe('probeFolder', () => {
    it('passes for a writable folder and leaves nothing behind', async () => {
        await probeFolder(dir);
        expect(names()).toEqual([]);
    });

    it('fails for a missing folder', async () => {
        await expect(probeFolder(path.join(dir, 'gone'))).rejects.toMatchObject({ code: 'folder_missing' });
    });
});

describe('a long front matter', () => {
    it('still recognises its own export when the header runs past the first two kilobytes', async () => {
        const long = `---\nepsilon_session: "s1"\ntitle: ${JSON.stringify('会'.repeat(700))}\nexported_at: "2026-12-20T19:50:03+00:00"\n---\n\n# Title\n\nbody\n`;
        fs.writeFileSync(path.join(dir, NAME), long);
        setModified(path.join(dir, NAME), 0);
        const result = await writeExport(dir, NAME, doc('s1', 'second export'), 's1');
        expect(result.path).toBe(path.join(dir, NAME));
        expect(names()).toEqual([NAME]);
    });
});

/** A file-system error as Node raises it. */
const systemError = code => Object.assign(new Error(`${code}: simulated`), { code });

describe('what counts as untouched', () => {
    it('gives an export its export time as its modified time, so a slow write or another clock cannot make it look edited', async () => {
        const first = await writeExport(dir, NAME, doc('s1', 'first'), 's1');
        expect(fs.statSync(first.path).mtimeMs).toBe(EXPORTED_AT);
        const second = await writeExport(dir, NAME, doc('s1', 'second'), 's1');
        expect(second.path).toBe(first.path);
        expect(names()).toEqual([NAME]);
    });

    it.each([
        [2000, NAME],
        [2001, SECOND],
        [-2000, NAME],
        [-2001, SECOND],
    ])('with a modified time %i ms from the export time, the next export goes to %s', async (deltaMs, expected) => {
        const first = await writeExport(dir, NAME, doc('s1', 'first'), 's1');
        setModified(first.path, deltaMs);
        const second = await writeExport(dir, NAME, doc('s1', 'second'), 's1');
        expect(path.basename(second.path)).toBe(expected);
    });

    it('steps past a link, even one that points nowhere, and leaves it in place', async () => {
        fs.symlinkSync(path.join(dir, 'nowhere.md'), path.join(dir, NAME));
        const result = await writeExport(dir, NAME, doc('s1'), 's1');
        expect(path.basename(result.path)).toBe(SECOND);
        expect(fs.lstatSync(path.join(dir, NAME)).isSymbolicLink()).toBe(true);
    });
});

describe('two exports at once', () => {
    it('writes the same session twice into one whole file, the later text last', async () => {
        const [first, second] = await Promise.all([
            writeExport(dir, NAME, doc('s1', 'first '.repeat(200_000)), 's1'),
            writeExport(dir, NAME, doc('s1', 'second'), 's1'),
        ]);
        expect(first.path).toBe(second.path);
        expect(fs.readFileSync(first.path, 'utf8')).toBe(doc('s1', 'second'));
        expect(names()).toEqual([NAME]);
    });

    it('gives two sessions that share a name a whole file each', async () => {
        const long = doc('a', 'from a '.repeat(200_000));
        const [a, b] = await Promise.all([
            writeExport(dir, NAME, long, 'a'),
            writeExport(dir, NAME, doc('b', 'from b'), 'b'),
        ]);
        expect(path.basename(a.path)).toBe(NAME);
        expect(path.basename(b.path)).toBe(SECOND);
        expect(fs.readFileSync(a.path, 'utf8')).toBe(long);
        expect(fs.readFileSync(b.path, 'utf8')).toBe(doc('b', 'from b'));
        expect(names()).toEqual([SECOND, NAME]);
    });

    it('carries on in the same folder after an export that failed', async () => {
        vi.spyOn(require('fs/promises'), 'rename').mockRejectedValueOnce(new Error('disk full'));
        const [failed, next] = await Promise.allSettled([
            writeExport(dir, NAME, doc('s1', 'first'), 's1'),
            writeExport(dir, NAME, doc('s1', 'second'), 's1'),
        ]);
        expect(failed.reason.message).toBe('disk full');
        expect(next.value.path).toBe(path.join(dir, NAME));
        expect(names()).toEqual([NAME]);
    });
});

describe('a folder that has stopped answering', () => {
    it('fails the next export after two seconds without touching the folder, and leaves other folders alone', async () => {
        const fsp = require('fs/promises');
        const realStat = fsp.stat;
        const stat = vi.spyOn(fsp, 'stat').mockImplementation(target => (target === dir ? new Promise(() => {}) : realStat(target)));
        writeExport(dir, NAME, doc('s1'), 's1');   // never settles: the folder does not answer

        vi.useFakeTimers();
        const second = expect(writeExport(dir, NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'folder_busy' });
        const probe = expect(probeFolder(dir)).rejects.toMatchObject({ code: 'folder_busy' });
        await vi.advanceTimersByTimeAsync(2000);
        await second;
        await probe;
        vi.useRealTimers();
        expect(stat.mock.calls.filter(([target]) => target === dir)).toHaveLength(1);

        const other = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-'));
        try {
            expect((await writeExport(other, NAME, doc('s1'), 's1')).path).toBe(path.join(other, NAME));
        } finally {
            fs.rmSync(other, { recursive: true, force: true });
        }
    });
});

describe('trouble on the way', () => {
    it('does not take a name for free when it cannot look at it', async () => {
        vi.spyOn(require('fs/promises'), 'lstat').mockRejectedValueOnce(systemError('EIO'));
        await expect(writeExport(dir, NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'EIO' });
        expect(names()).toEqual([]);
    });

    it('removes its temp file when the text cannot be written in full', async () => {
        vi.spyOn(require('fs/promises'), 'writeFile').mockImplementationOnce(async file => {
            fs.writeFileSync(file, 'half a docu');
            throw systemError('ENOSPC');
        });
        await expect(writeExport(dir, NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'ENOSPC' });
        expect(names()).toEqual([]);
    });

    it('reports a folder it may not open as that, not as a missing folder', async () => {
        const stat = vi.spyOn(require('fs/promises'), 'stat');
        stat.mockRejectedValueOnce(systemError('EACCES'));
        await expect(writeExport(dir, NAME, doc('s1'), 's1')).rejects.toMatchObject({ code: 'EACCES' });
        stat.mockRejectedValueOnce(systemError('EPERM'));
        await expect(probeFolder(dir)).rejects.toMatchObject({ code: 'EPERM' });
    });

    it('refuses a name that would leave the folder', async () => {
        // The export folder is one level down, so a name that escapes it still lands inside `dir`.
        const inner = path.join(dir, 'inner');
        fs.mkdirSync(inner);
        for (const name of ['../outside.md', 'sub/inside.md', '..', '']) {
            await expect(writeExport(inner, name, doc('s1'), 's1')).rejects.toMatchObject({ code: 'bad_file_name' });
        }
        expect(names()).toEqual(['inner']);
        expect(fs.readdirSync(inner)).toEqual([]);
    });
});

describe('a session whose title changed', () => {
    const LATER = '2026-12-20 Rollout timeline.md';
    const OTHER = '2026-12-20 Hiring plan.md';
    const fsp = require('fs/promises');

    it('moves to its new name: the earlier file goes once the new one is written', async () => {
        await writeExport(dir, NAME, doc('s1'), 's1');
        const second = await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(second.path).toBe(path.join(dir, LATER));
        expect(names()).toEqual([LATER]);
        expect(fs.readFileSync(second.path, 'utf8')).toBe(doc('s1', 'more'));
    });

    it('remembers each session\'s file separately', async () => {
        await writeExport(dir, NAME, doc('s1'), 's1');
        await writeExport(dir, OTHER, doc('s2'), 's2');
        await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([OTHER, LATER]);
    });

    it('leaves one file when two exports of the session are queued at once', async () => {
        await Promise.all([writeExport(dir, NAME, doc('s1'), 's1'), writeExport(dir, LATER, doc('s1', 'more'), 's1')]);
        expect(names()).toEqual([LATER]);
    });

    it('leaves the earlier file when the user has changed it', async () => {
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        setModified(first.path, 60_000);
        await writeExport(dir, LATER, doc('s1'), 's1');
        expect(names()).toEqual([NAME, LATER]);
    });

    it('leaves the earlier file when it is changed while the new one is being written', async () => {
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        const realRename = fsp.rename;
        vi.spyOn(fsp, 'rename').mockImplementationOnce(async (from, to) => {
            // The user saves the earlier file at this moment.
            fs.appendFileSync(first.path, '\nmy own line\n');
            setModified(first.path, 60_000);
            return realRename(from, to);
        });
        await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([NAME, LATER]);
        expect(fs.readFileSync(first.path, 'utf8')).toContain('my own line');
    });

    it('leaves what sits at the earlier path when it is no longer this session\'s export', async () => {
        // Another session's export has taken the name.
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        fs.rmSync(first.path);
        await writeExport(dir, NAME, doc('s2'), 's2');
        const second = await writeExport(dir, LATER, doc('s1'), 's1');
        expect(fs.readFileSync(first.path, 'utf8')).toBe(doc('s2'));

        // The user has written a note of their own over it.
        fs.writeFileSync(second.path, '# My own note\n');
        await writeExport(dir, '2026-12-20 Third.md', doc('s1'), 's1');
        expect(fs.readFileSync(second.path, 'utf8')).toBe('# My own note\n');
    });

    it('leaves a file in another folder, and a link at the earlier path even to an export of this session', async () => {
        const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-'));
        try {
            const far = await writeExport(elsewhere, NAME, doc('s1'), 's1');
            const first = await writeExport(dir, NAME, doc('s1'), 's1');
            expect(fs.existsSync(far.path)).toBe(true);

            fs.rmSync(first.path);
            fs.symlinkSync(far.path, first.path);
            await writeExport(dir, LATER, doc('s1', 'more'), 's1');
            expect(names()).toEqual([NAME, LATER]);
            expect(fs.lstatSync(first.path).isSymbolicLink()).toBe(true);
        } finally {
            fs.rmSync(elsewhere, { recursive: true, force: true });
        }
    });

    it('leaves the earlier file when it cannot be looked at', async () => {
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        const realLstat = fsp.lstat;
        vi.spyOn(fsp, 'lstat').mockImplementation((file, ...rest) => (file === first.path
            ? Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
            : realLstat(file, ...rest)));
        await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([NAME, LATER]);
    });

    it('still reports the new file when the earlier one cannot be removed', async () => {
        await writeExport(dir, NAME, doc('s1'), 's1');
        vi.spyOn(fsp, 'rm').mockRejectedValueOnce(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }));
        const second = await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(second.path).toBe(path.join(dir, LATER));
        expect(names()).toEqual([NAME, LATER]);
    });

    it('keeps the earlier file when the new one cannot be written', async () => {
        await writeExport(dir, NAME, doc('s1'), 's1');
        const rename = vi.spyOn(fsp, 'rename').mockRejectedValueOnce(new Error('disk full'));
        await expect(writeExport(dir, LATER, doc('s1'), 's1')).rejects.toThrow('disk full');
        rename.mockRestore();
        expect(names()).toEqual([NAME]);
    });

    it('keeps the file when the new name differs only in its capitals', async () => {
        await writeExport(dir, NAME, doc('s1'), 's1');
        const ignoresCase = fs.existsSync(path.join(dir, NAME.toUpperCase()));
        const second = await writeExport(dir, NAME.replace('Pricing changes', 'Pricing Changes'), doc('s1', 'more'), 's1');
        // Where case is ignored (a Mac's default) the two names are one file, replaced in place: removing "the
        // earlier one" there would remove the export. Where it is not, both stay: names this close are never
        // told apart, because not every network share can be trusted to.
        expect(names()).toHaveLength(ignoresCase ? 1 : 2);
        expect(fs.readFileSync(second.path, 'utf8')).toBe(doc('s1', 'more'));
    });

    it('does not trust file numbers to tell apart two names that differ only in their capitals', async () => {
        // Some network shares make up a file's number from its name: one file then shows a number per spelling.
        const numberOf = file => BigInt(`0x${require('node:crypto').createHash('md5').update(path.basename(file)).digest('hex').slice(0, 12)}`);
        const realLstat = fsp.lstat;
        vi.spyOn(fsp, 'lstat').mockImplementation(async (file, options) => {
            const real = await realLstat(file, options);
            return options && options.bigint ? { dev: real.dev, ino: numberOf(file) } : real;
        });
        await writeExport(dir, NAME, doc('s1'), 's1');
        const ignoresCase = fs.existsSync(path.join(dir, NAME.toUpperCase()));
        const second = await writeExport(dir, NAME.replace('Pricing changes', 'Pricing Changes'), doc('s1', 'more'), 's1');
        expect(names()).toHaveLength(ignoresCase ? 1 : 2);
        expect(fs.readFileSync(second.path, 'utf8')).toBe(doc('s1', 'more'));
    });

    it('looks at one file at a time', async () => {
        // On a volume that has stopped answering, every look in flight holds one of Node's four file threads.
        let inFlight = 0;
        let most = 0;
        const realLstat = fsp.lstat;
        vi.spyOn(fsp, 'lstat').mockImplementation(async (...args) => {
            most = Math.max(most, ++inFlight);
            try { return await realLstat(...args); } finally { inFlight -= 1; }
        });
        await writeExport(dir, NAME, doc('s1'), 's1');
        await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([LATER]);
        expect(most).toBe(1);
    });

    it('never removes a second name of the file it is replacing', async () => {
        // A hard link gives one file two names on any volume, as ignoring case does on some.
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        fs.linkSync(first.path, path.join(dir, LATER));
        const second = await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([NAME, LATER]);
        expect(fs.readFileSync(second.path, 'utf8')).toBe(doc('s1', 'more'));
    });

    it('removes the earlier file also when the new name already holds an older export of this session', async () => {
        // Left by an earlier run of the app: nothing remembers it, but it is this session's and untouched.
        fs.writeFileSync(path.join(dir, LATER), doc('s1', 'from an earlier run'));
        setModified(path.join(dir, LATER), 0);
        await writeExport(dir, NAME, doc('s1'), 's1');
        const second = await writeExport(dir, LATER, doc('s1', 'more'), 's1');
        expect(names()).toEqual([LATER]);
        expect(fs.readFileSync(second.path, 'utf8')).toBe(doc('s1', 'more'));
    });

    it('replaces in place when the name has not changed', async () => {
        const first = await writeExport(dir, NAME, doc('s1'), 's1');
        const again = await writeExport(dir, NAME, doc('s1', 'more'), 's1');
        expect(again.path).toBe(first.path);
        expect(names()).toEqual([NAME]);
        expect(fs.readFileSync(first.path, 'utf8')).toBe(doc('s1', 'more'));
    });
});

describe('within', () => {
    it('hands on what the work gives, and leaves no timer behind', async () => {
        vi.useFakeTimers();
        expect(await within(5000, Promise.resolve('done'))).toBe('done');
        await expect(within(5000, Promise.reject(systemError('EIO')))).rejects.toMatchObject({ code: 'EIO' });
        expect(vi.getTimerCount()).toBe(0);
    });

    it('stops waiting when the time is up, and drops a failure that comes later', async () => {
        vi.useFakeTimers();
        let failLate;
        let outcome;
        within(5000, new Promise((resolve, reject) => { failLate = reject; })).then(() => { outcome = 'done'; }, error => { outcome = error.code; });
        await vi.advanceTimersByTimeAsync(4999);
        expect(outcome).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(outcome).toBe('ETIMEDOUT');
        // Vitest fails the run on an unhandled rejection, so this one must be heard and dropped.
        failLate(systemError('EIO'));
        await vi.advanceTimersByTimeAsync(0);
        expect(outcome).toBe('ETIMEDOUT');
    });
});

describe('failureText', () => {
    it('puts the codes of this module and of the system into words', () => {
        expect(failureText(systemError('folder_missing'))).toBe('folder not found');
        expect(failureText(systemError('folder_busy'))).toBe('the folder is still busy');
        expect(failureText(systemError('too_many_collisions'))).toBe('too many files with this name');
        expect(failureText(systemError('EACCES'))).toBe('no permission to write to the folder');
        expect(failureText(systemError('ETIMEDOUT'))).toBe('the folder is not answering');
    });

    it('never shows what a system error says, which holds the folder path, and keeps anything else to one short line', () => {
        const error = Object.assign(new Error("EXDEV: cross-device link not permitted, rename '/Users/me/vault/a' -> '/Users/me/vault/b'"), { code: 'EXDEV' });
        expect(failureText(error)).toBe('the system reported EXDEV');
        expect(failureText(new Error(`database is locked\n${'x'.repeat(500)}`))).toBe('database is locked');
        expect(failureText(new Error('y'.repeat(500)))).toHaveLength(120);
        expect(failureText('a bare string')).toBe('a bare string');
        expect(failureText(null)).toBe('unknown error');
    });
});
