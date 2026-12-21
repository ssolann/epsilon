import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { writeExport, pickTargetPath, probeFolder } = require('../src/features/export/exportFiles');

const EXPORTED_AT = Date.UTC(2026, 11, 20, 19, 50, 3);
const NAME = '2026-12-20 Pricing changes.md';
const doc = (sessionId, body = 'body') =>
    `---\nepsilon_session: ${JSON.stringify(sessionId)}\nexported_at: "2026-12-20T19:50:03+00:00"\n---\n\n# Title\n\n${body}\n`;

let dir;
/** Set a file's modified time relative to the export time written in its header. */
const setModified = (file, deltaMs) => fs.utimesSync(file, new Date(EXPORTED_AT + deltaMs), new Date(EXPORTED_AT + deltaMs));
const names = () => fs.readdirSync(dir).sort();

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epsilon-export-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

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
