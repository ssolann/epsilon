import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { shortcutRows, CORE_ORDER } = require('../src/features/shortcuts/actions');
const { accelGlyphs, parseKeyEvent, findConflict, splitAccelerator } = require('../src/features/shortcuts/accelerator');

describe('shortcutRows', () => {
    it('lists core rows first in reference order, then the epsilon group', () => {
        const rows = shortcutRows({}, 'darwin');
        expect(rows.slice(0, CORE_ORDER.length).map(r => r.id)).toEqual(CORE_ORDER);
        expect(rows.slice(CORE_ORDER.length).every(r => r.group === 'epsilon')).toBe(true);
    });

    it('marks a row default only when it equals the platform default', () => {
        const rows = shortcutRows({ toggleListen: 'Cmd+Alt+L', moveUp: '' }, 'darwin');
        const listen = rows.find(r => r.id === 'toggleListen');
        expect(listen.accelerator).toBe('Cmd+Alt+L');
        expect(listen.defaultAccelerator).toBe('Cmd+Shift+\\');
        expect(listen.isDefault).toBe(false);
        const up = rows.find(r => r.id === 'moveUp');
        expect(up.accelerator).toBe('');
        expect(up.isDefault).toBe(false);
        expect(rows.find(r => r.id === 'nextStep').isDefault).toBe(true);
    });

    it('falls back to the default for ids missing from the store', () => {
        expect(shortcutRows({}, 'win32').find(r => r.id === 'newChat').accelerator).toBe('Ctrl+R');
    });
});

describe('accelGlyphs', () => {
    it('draws modifiers in macOS order whatever the string order', () => {
        expect(accelGlyphs('Cmd+Shift+\\')).toEqual(['⇧', '⌘', '\\']);
        expect(accelGlyphs('Shift+Cmd+Up')).toEqual(['⇧', '⌘', '↑']);
        expect(accelGlyphs('Cmd+Enter')).toEqual(['⌘', '↵']);
        expect(accelGlyphs('Ctrl+Alt+Shift+Cmd+K')).toEqual(['⌃', '⌥', '⇧', '⌘', 'K']);
    });

    it('upper-cases letters, keeps punctuation, and returns nothing for an empty binding', () => {
        expect(accelGlyphs('Cmd+r')).toEqual(['⌘', 'R']);
        expect(accelGlyphs('Cmd+,')).toEqual(['⌘', ',']);
        expect(accelGlyphs('')).toEqual([]);
        expect(accelGlyphs(undefined)).toEqual([]);
    });
});

const ev = (key, mods = {}) => ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key, ...mods });

describe('parseKeyEvent', () => {
    it('waits while only modifiers are down', () => {
        expect(parseKeyEvent(ev('Meta', { metaKey: true }))).toEqual({ pending: true });
        expect(parseKeyEvent(ev('Shift', { shiftKey: true }))).toEqual({ pending: true });
    });

    it('cancels on Escape and clears on Delete or Backspace', () => {
        expect(parseKeyEvent(ev('Escape'))).toEqual({ cancel: true });
        expect(parseKeyEvent(ev('Delete'))).toEqual({ clear: true });
        expect(parseKeyEvent(ev('Backspace'))).toEqual({ clear: true });
    });

    it('builds the accelerator in Ctrl, Alt, Shift, Cmd order', () => {
        expect(parseKeyEvent(ev('\\', { metaKey: true, shiftKey: true }))).toEqual({ accelerator: 'Shift+Cmd+\\' });
        expect(parseKeyEvent(ev('r', { metaKey: true }))).toEqual({ accelerator: 'Cmd+R' });
        expect(parseKeyEvent(ev('ArrowUp', { metaKey: true, shiftKey: true }))).toEqual({ accelerator: 'Shift+Cmd+Up' });
    });

    it('refuses bare keys, shift-only letters, and reserved combos', () => {
        expect(parseKeyEvent(ev('k')).error).toBeTruthy();
        expect(parseKeyEvent(ev('K', { shiftKey: true })).error).toBeTruthy();
        expect(parseKeyEvent(ev('q', { metaKey: true }))).toEqual({ error: 'Reserved by macOS' });
    });
});

describe('findConflict', () => {
    const rows = [
        { id: 'a', accelerator: 'Cmd+Shift+\\' },
        { id: 'b', accelerator: 'Cmd+K' },
        { id: 'c', accelerator: '' },
    ];
    it('matches the same keys in any modifier order and ignores the row itself', () => {
        expect(findConflict(rows, 'x', 'Shift+Cmd+\\')).toBe('a');
        expect(findConflict(rows, 'a', 'Shift+Cmd+\\')).toBeNull();
        expect(findConflict(rows, 'x', 'Cmd+k')).toBe('b');
        expect(findConflict(rows, 'x', 'Cmd+J')).toBeNull();
        expect(findConflict(rows, 'x', '')).toBeNull();
    });
    it('splitAccelerator normalises aliases', () => {
        expect(splitAccelerator('CommandOrControl+Shift+X')).toEqual({ modifiers: ['Shift', 'Cmd'], key: 'X' });
        expect(splitAccelerator('Command+Option+P')).toEqual({ modifiers: ['Alt', 'Cmd'], key: 'P' });
    });
});
