import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { exportStatusCopy } = require('../src/features/settings/exportCopy');

const at1450 = () => '14:50';

describe('exportStatusCopy', () => {
    it('says nothing before the first export', () => {
        expect(exportStatusCopy(null)).toBeNull();
        expect(exportStatusCopy(undefined)).toBeNull();
    });

    it('names the file and the time of a successful export', () => {
        const last = { ok: true, path: '/Users/me/Vault/2026-12-20 Pricing changes.md', error: '', at: 1 };
        expect(exportStatusCopy(last, at1450)).toEqual({ text: 'Last export: 2026-12-20 Pricing changes.md, 14:50', kind: 'info' });
    });

    it('takes the file name from a Windows path too', () => {
        expect(exportStatusCopy({ ok: true, path: 'C:\\Notes\\a.md', at: 1 }, at1450).text).toBe('Last export: a.md, 14:50');
    });

    it('reports a failure as an error with its reason', () => {
        const last = { ok: false, path: '', error: 'folder not found', at: 1 };
        expect(exportStatusCopy(last, at1450)).toEqual({ text: 'Last export failed: folder not found, 14:50', kind: 'error' });
        expect(exportStatusCopy({ ok: false }, at1450).text).toBe('Last export failed: unknown error');
    });

    it('prints local HH:mm by default', () => {
        const at = new Date(2026, 11, 20, 9, 5).getTime();
        expect(exportStatusCopy({ ok: true, path: 'a.md', at }).text).toBe('Last export: a.md, 09:05');
    });
});
