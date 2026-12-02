/**
 * Pure helpers for showing and capturing accelerators. No Electron, no DOM.
 *
 * Accelerators are Electron strings such as "Cmd+Shift+\". Display order
 * follows macOS (⌃ ⌥ ⇧ ⌘) regardless of the order in the string.
 */

const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Cmd'];

const MODIFIER_ALIASES = {
    Cmd: 'Cmd', Command: 'Cmd', Meta: 'Cmd', Super: 'Cmd', CommandOrControl: 'Cmd', CmdOrCtrl: 'Cmd',
    Ctrl: 'Ctrl', Control: 'Ctrl',
    Alt: 'Alt', Option: 'Alt',
    Shift: 'Shift',
};

const GLYPHS = {
    Cmd: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧',
    Enter: '↵', Return: '↵', Backspace: '⌫', Delete: '⌦', Tab: '⇥', Escape: '⎋', Esc: '⎋',
    Up: '↑', Down: '↓', Left: '←', Right: '→', Space: '␣',
};

/**
 * Split an accelerator into its modifiers (canonical names, macOS order) and
 * its key. Returns null for an empty accelerator.
 * @param {string} accelerator
 */
function splitAccelerator(accelerator) {
    const parts = String(accelerator || '').split('+').filter(Boolean);
    if (parts.length === 0) return null;
    const modifiers = [];
    let key = '';
    for (const part of parts) {
        const mod = MODIFIER_ALIASES[part];
        if (mod) modifiers.push(mod);
        else key = part;
    }
    modifiers.sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
    return { modifiers: [...new Set(modifiers)], key };
}

/**
 * Glyphs to draw as key caps, one per cap, in macOS order.
 * "Cmd+Shift+\" -> ["⇧", "⌘", "\"]. Empty accelerator -> [].
 * @param {string} accelerator
 * @returns {string[]}
 */
function accelGlyphs(accelerator) {
    const split = splitAccelerator(accelerator);
    if (!split) return [];
    const caps = split.modifiers.map(m => GLYPHS[m]);
    if (split.key) caps.push(GLYPHS[split.key] || split.key.toUpperCase());
    return caps;
}

/** Combinations the OS or every app owns; never let the user bind these. */
const RESERVED = new Set([
    'Cmd+Q', 'Cmd+W', 'Cmd+A', 'Cmd+S', 'Cmd+Z', 'Cmd+X', 'Cmd+C', 'Cmd+V', 'Cmd+P', 'Cmd+F', 'Cmd+G',
    'Cmd+H', 'Cmd+N', 'Cmd+O', 'Cmd+T', 'Cmd+Tab', 'Cmd+Space',
    'Ctrl+Q', 'Ctrl+W', 'Ctrl+A', 'Ctrl+S', 'Ctrl+Z', 'Ctrl+X', 'Ctrl+C', 'Ctrl+V', 'Ctrl+P', 'Ctrl+F', 'Ctrl+G',
    'Ctrl+H', 'Ctrl+N', 'Ctrl+O', 'Ctrl+T', 'Alt+Tab',
]);

const KEY_NAMES = {
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    ' ': 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Escape: 'Escape',
    Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
};

/**
 * Turn a keydown event (or anything with the same five fields) into an
 * accelerator, or an error the editor can show.
 *
 * Returns:
 *   { pending: true }           only modifiers so far, keep listening
 *   { cancel: true }            Escape with no modifiers
 *   { clear: true }             Backspace or Delete with no modifiers
 *   { accelerator: 'Cmd+K' }    a valid binding
 *   { error: '...' }            a binding the editor must refuse
 *
 * @param {{metaKey:boolean, ctrlKey:boolean, altKey:boolean, shiftKey:boolean, key:string}} e
 */
function parseKeyEvent(e) {
    const modifiers = [];
    if (e.ctrlKey) modifiers.push('Ctrl');
    if (e.altKey) modifiers.push('Alt');
    if (e.shiftKey) modifiers.push('Shift');
    if (e.metaKey) modifiers.push('Cmd');

    if (['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn'].includes(e.key)) return { pending: true };

    if (modifiers.length === 0) {
        if (e.key === 'Escape') return { cancel: true };
        if (e.key === 'Backspace' || e.key === 'Delete') return { clear: true };
        return { error: 'Add ⌘, ⌃, ⌥ or ⇧ to the key' };
    }

    let key = KEY_NAMES[e.key];
    if (!key) {
        if (typeof e.key === 'string' && e.key.length === 1) key = e.key.toUpperCase();
        else if (/^F\d{1,2}$/.test(e.key)) key = e.key;
        else return { error: `Can't bind ${e.key}` };
    }

    // Shift alone with a letter is a typed capital, not a shortcut.
    if (modifiers.length === 1 && modifiers[0] === 'Shift' && /^[A-Z0-9]$/.test(key)) {
        return { error: 'Add ⌘, ⌃ or ⌥ as well' };
    }

    const accelerator = [...modifiers, key].join('+');
    if (RESERVED.has(accelerator)) return { error: 'Reserved by macOS' };
    return { accelerator };
}

/**
 * The id of another row that already uses `accelerator`, or null.
 * @param {{id:string, accelerator:string}[]} rows
 */
function findConflict(rows, id, accelerator) {
    if (!accelerator) return null;
    const target = splitAccelerator(accelerator);
    const same = rows.find(r => {
        if (r.id === id || !r.accelerator) return false;
        const other = splitAccelerator(r.accelerator);
        return other && other.key.toUpperCase() === target.key.toUpperCase()
            && other.modifiers.join('+') === target.modifiers.join('+');
    });
    return same ? same.id : null;
}

module.exports = { splitAccelerator, accelGlyphs, parseKeyEvent, findConflict, RESERVED };
