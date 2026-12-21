/**
 * The palette's rules for a command that reports back, kept out of the view
 * so they are tested: the line to show, which command is still waited for,
 * which key closes the line, and that a command never shows a key.
 *
 * Pure. Plain CommonJS: the renderer bundle and the tests both load it.
 */

/**
 * The line the palette shows after a command that reports back.
 *
 * @param {{success?: boolean, message?: string, error?: string}|null|undefined} result  what `shortcut:runAction` returned
 * @returns {string}
 */
function feedbackText(result) {
    if (result && typeof result.message === 'string' && result.message) return result.message;
    if (result && typeof result.error === 'string' && result.error) return result.error;
    return result && result.success ? 'Done' : 'Something went wrong';
}

/**
 * Keeps track of the one command the palette is waiting for.
 *
 * A command can take seconds, and its answer can arrive after the palette
 * has closed or been opened again. `begin()` hands out a ticket.
 * `settle(ticket)` is true only if that command is still the one waited for.
 * `reset()`, called whenever the palette closes or loads, stops the wait.
 * So a command that never answers cannot keep the palette busy past a close,
 * and a late answer is never shown as the result of a newer command.
 *
 * The view asks `busy` before it begins a command. `begin()` while one is
 * waited for stops the wait for the older one.
 */
function createRunTracker() {
    let last = 0; // the newest ticket handed out
    let awaited = 0; // the ticket still waited for, 0 for none
    return {
        /** True while a command is waited for. */
        get busy() {
            return awaited !== 0;
        },
        begin() {
            awaited = ++last;
            return awaited;
        },
        settle(ticket) {
            if (!ticket || ticket !== awaited) return false;
            awaited = 0;
            return true;
        },
        reset() {
            awaited = 0;
        },
    };
}

/** Keys that are held, not pressed: on their own they ask for nothing. */
const HELD_KEYS = new Set(['Shift', 'Meta', 'Control', 'Alt', 'AltGraph', 'CapsLock', 'Fn']);

/** How long a fresh line ignores keys, so the second Enter of a double press cannot hide it unread. */
const NOTICE_GRACE_MS = 250;

/**
 * Whether a key press closes the palette while it shows a result.
 *
 * Escape always does. Any other key does too, except a key that is only held
 * (a modifier, an auto-repeat) and a key pressed in the first moment of the
 * line.
 *
 * @param {{key?: string, repeat?: boolean}|null|undefined} event  the keydown event
 * @param {number} shownForMs  how long the line has been on screen
 * @returns {boolean}
 */
function dismissesNotice(event, shownForMs) {
    const key = event && event.key;
    if (key === 'Escape') return true;
    if (!key || HELD_KEYS.has(key) || event.repeat) return false;
    return shownForMs >= NOTICE_GRACE_MS;
}

/**
 * The palette's items with the stored keybinds drawn on them. A palette-only
 * command (it carries `feedback`) never has a key, whatever is stored under
 * its id.
 *
 * @param {Array<{id: string, accelerator: string}>} items
 * @param {Object<string, string>|null|undefined} keybinds  accelerators by action id
 * @returns {Array<{id: string, accelerator: string}>}
 */
function applyKeybinds(items, keybinds) {
    if (!keybinds) return items;
    return items.map(item => ('feedback' in item ? item : { ...item, accelerator: keybinds[item.id] || item.accelerator }));
}

module.exports = { feedbackText, createRunTracker, dismissesNotice, applyKeybinds };
