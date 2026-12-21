import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { exportStatusCopy, autoExportRow, timeLabel } = require('../src/features/settings/exportCopy');

const at1450 = () => '14:50';

afterEach(() => { vi.useRealTimers(); });

describe('exportStatusCopy', () => {
    it('says nothing before the first export, or about a value that is not a result', () => {
        expect(exportStatusCopy(null)).toBeNull();
        expect(exportStatusCopy(undefined)).toBeNull();
        expect(exportStatusCopy('oops')).toBeNull();
    });

    it('names the file and the time of a successful export', () => {
        const last = { ok: true, path: '/Users/me/Vault/2026-12-20 Pricing changes.md', error: '', at: 1 };
        expect(exportStatusCopy(last, at1450)).toEqual({ text: 'Last export: 2026-12-20 Pricing changes.md, 14:50', kind: 'info' });
    });

    it('takes the file name from a Windows path too', () => {
        expect(exportStatusCopy({ ok: true, path: 'C:\\Notes\\a.md', at: 1 }, at1450).text).toBe('Last export: a.md, 14:50');
    });

    it('says "saved" when it has no file name to show', () => {
        expect(exportStatusCopy({ ok: true, path: '', error: '', at: 1 }, at1450).text).toBe('Last export: saved, 14:50');
        expect(exportStatusCopy({ ok: true, path: '/Users/me/Vault/', error: '', at: 1 }, at1450).text).toBe('Last export: saved, 14:50');
    });

    it('reports a failure as an error with its reason', () => {
        const last = { ok: false, path: '', error: 'folder not found', at: 1 };
        expect(exportStatusCopy(last, at1450)).toEqual({ text: 'Last export failed: folder not found, 14:50', kind: 'error' });
        expect(exportStatusCopy({ ok: false }, at1450).text).toBe('Last export failed: unknown error');
    });

    it('does not take a path for a success', () => {
        const last = { ok: false, path: '/Users/me/Vault/a.md', error: '', at: 1 };
        expect(exportStatusCopy(last, at1450)).toEqual({ text: 'Last export failed: unknown error, 14:50', kind: 'error' });
    });

    it('leaves the time out when none was stored', () => {
        expect(exportStatusCopy({ ok: true, path: 'a.md', error: '', at: null }, at1450).text).toBe('Last export: a.md');
        expect(exportStatusCopy({ ok: false, path: '', error: 'the disk is full', at: null }, at1450).text).toBe('Last export failed: the disk is full');
    });

    it('prints the time with timeLabel by default', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 20, 18, 0));
        const at = new Date(2026, 11, 20, 9, 5).getTime();
        expect(exportStatusCopy({ ok: true, path: 'a.md', at }).text).toBe('Last export: a.md, 09:05');
        const dayBefore = new Date(2026, 11, 19, 9, 5).getTime();
        expect(exportStatusCopy({ ok: true, path: 'a.md', at: dayBefore }).text).toBe('Last export: a.md, Dec 19 at 09:05');
    });
});

describe('timeLabel', () => {
    const now = new Date(2026, 11, 20, 18, 0).getTime();

    it('is local HH:mm for a time today', () => {
        expect(timeLabel(new Date(2026, 11, 20, 9, 5).getTime(), now)).toBe('09:05');
        expect(timeLabel(new Date(2026, 11, 20, 0, 0).getTime(), now)).toBe('00:00');
    });

    it('puts the day in front for a time on another day', () => {
        expect(timeLabel(new Date(2026, 11, 19, 23, 59).getTime(), now)).toBe('Dec 19 at 23:59');
        expect(timeLabel(new Date(2026, 0, 3, 14, 50).getTime(), now)).toBe('Jan 3 at 14:50');
    });

    it('adds the year when it is not this year', () => {
        expect(timeLabel(new Date(2025, 11, 20, 9, 5).getTime(), now)).toBe('Dec 20 2025 at 09:05');
    });
});

describe('autoExportRow', () => {
    const HELP = 'Written to the export folder when you stop listening or quit';
    const saved = { ok: true, path: '/Users/me/Vault/a.md', error: '', at: 1 };
    const failed = { ok: false, path: '', error: 'folder not found', at: 1 };
    const locked = { checked: false, disabled: true, subtitle: 'Choose an export folder first', error: '' };

    it('is off and locked until a folder is chosen, whatever is stored', () => {
        expect(autoExportRow({ autoEnabled: false, folder: '', lastResult: null })).toEqual(locked);
        expect(autoExportRow({ autoEnabled: true, folder: '', lastResult: failed }, at1450)).toEqual(locked);
        expect(autoExportRow()).toEqual(locked);
    });

    it('follows the stored switch once there is a folder', () => {
        expect(autoExportRow({ autoEnabled: false, folder: '/vault', lastResult: null })).toEqual({ checked: false, disabled: false, subtitle: HELP, error: '' });
        expect(autoExportRow({ autoEnabled: true, folder: '/vault', lastResult: null })).toEqual({ checked: true, disabled: false, subtitle: HELP, error: '' });
    });

    it('shows the last export while the switch is on: a success as the subtitle, a failure as an error', () => {
        expect(autoExportRow({ autoEnabled: true, folder: '/vault', lastResult: saved }, at1450))
            .toEqual({ checked: true, disabled: false, subtitle: 'Last export: a.md, 14:50', error: '' });
        expect(autoExportRow({ autoEnabled: true, folder: '/vault', lastResult: failed }, at1450))
            .toEqual({ checked: true, disabled: false, subtitle: HELP, error: 'Last export failed: folder not found, 14:50' });
    });

    it('says nothing about the last export once the switch is off', () => {
        const off = { checked: false, disabled: false, subtitle: HELP, error: '' };
        expect(autoExportRow({ autoEnabled: false, folder: '/vault', lastResult: failed }, at1450)).toEqual(off);
        expect(autoExportRow({ autoEnabled: false, folder: '/vault', lastResult: saved }, at1450)).toEqual(off);
    });
});
