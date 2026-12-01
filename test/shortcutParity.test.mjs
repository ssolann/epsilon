import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ACTIONS, defaultKeybinds, labelFor, migrateKeybinds, CORE_ORDER } = require('../src/features/shortcuts/actions');

// The Cluely reference list, in its on-screen order, with Epsilon in place of Cluely.
const REFERENCE = [
    ['toggleVisibility', 'Toggle visibility of Epsilon',              'Cmd+\\',          'Ctrl+\\'],
    ['nextStep',         'Ask Epsilon about your screen or audio',    'Cmd+Enter',       'Ctrl+Enter'],
    ['newChat',          'Start a new chat',                          'Cmd+R',           'Ctrl+R'],
    ['toggleSettings',   'Open Epsilon settings',                     'Cmd+,',           'Ctrl+,'],
    ['toggleListen',     'Start or stop an Epsilon session',          'Cmd+Shift+\\',    'Ctrl+Shift+\\'],
    ['moveUp',           'Move the window position up',               'Cmd+Up',          'Ctrl+Up'],
    ['moveDown',         'Move the window position down',             'Cmd+Down',        'Ctrl+Down'],
    ['moveLeft',         'Move the window position left',             'Cmd+Left',        'Ctrl+Left'],
    ['moveRight',        'Move the window position right',            'Cmd+Right',       'Ctrl+Right'],
    ['scrollUp',         'Scroll the response window up',             'Cmd+Shift+Up',    'Ctrl+Shift+Up'],
    ['scrollDown',       'Scroll the response window down',           'Cmd+Shift+Down',  'Ctrl+Shift+Down'],
];

describe('core shortcuts match the reference list', () => {
    it('CORE_ORDER is the reference order', () => {
        expect(CORE_ORDER).toEqual(REFERENCE.map(r => r[0]));
    });

    it.each(REFERENCE)('%s is labelled "%s" with defaults %s / %s', (id, label, mac, win) => {
        const action = ACTIONS.find(a => a.id === id);
        expect(action, `action ${id} missing`).toBeDefined();
        expect(action.group).toBe('core');
        expect(labelFor(id)).toBe(label);
        expect(defaultKeybinds('darwin')[id]).toBe(mac);
        expect(defaultKeybinds('win32')[id]).toBe(win);
    });

    it('every other action is in the epsilon group', () => {
        for (const a of ACTIONS) {
            if (!CORE_ORDER.includes(a.id)) expect(a.group).toBe('epsilon');
        }
    });

    it('core actions come first in table order, in reference order', () => {
        const ids = ACTIONS.map(a => a.id);
        expect(ids.slice(0, CORE_ORDER.length)).toEqual(CORE_ORDER);
    });
});

describe('migrateKeybinds', () => {
    it('moves toggleListen off the old Cmd+L default', () => {
        const { keybinds, changed } = migrateKeybinds({ toggleListen: 'Cmd+L', nextStep: 'Cmd+Enter' }, 'darwin');
        expect(keybinds.toggleListen).toBe('Cmd+Shift+\\');
        expect(keybinds.nextStep).toBe('Cmd+Enter');
        expect(changed).toBe(true);
    });

    it('uses Ctrl on other platforms', () => {
        const { keybinds, changed } = migrateKeybinds({ toggleListen: 'Ctrl+L' }, 'linux');
        expect(keybinds.toggleListen).toBe('Ctrl+Shift+\\');
        expect(changed).toBe(true);
    });

    it('leaves a custom toggleListen alone', () => {
        const { keybinds, changed } = migrateKeybinds({ toggleListen: 'Cmd+Alt+L' }, 'darwin');
        expect(keybinds.toggleListen).toBe('Cmd+Alt+L');
        expect(changed).toBe(false);
    });

    it('leaves a disabled (empty) toggleListen alone', () => {
        const { keybinds, changed } = migrateKeybinds({ toggleListen: '' }, 'darwin');
        expect(keybinds.toggleListen).toBe('');
        expect(changed).toBe(false);
    });

    it('does not touch other ids and does not mutate the input', () => {
        const input = { toggleListen: 'Cmd+L', moveUp: 'Cmd+L' };
        const { keybinds } = migrateKeybinds(input, 'darwin');
        expect(keybinds.moveUp).toBe('Cmd+L');
        expect(input.toggleListen).toBe('Cmd+L');
    });

    it('does not fight a user who moved Cmd+R to something else before newChat existed', () => {
        // newChat missing entirely: migration leaves it absent, loadKeybinds fills the default.
        const { keybinds } = migrateKeybinds({ toggleListen: 'Cmd+Shift+\\' }, 'darwin');
        expect(keybinds.newChat).toBeUndefined();
    });
});
