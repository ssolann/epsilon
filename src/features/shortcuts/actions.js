/**
 * The single table of keyboard actions.
 *
 * Pure module (no Electron) so it can be unit tested. Global shortcut
 * registration, the command palette, and the shortcut editor all read from
 * this table so they can never drift apart. The palette also lists
 * PALETTE_COMMANDS, below, which have no shortcut.
 *
 * The first `CORE_ORDER.length` rows are the core set, in the order the
 * Keyboard Shortcuts page shows them. The rest are Epsilon-only extras and
 * are listed under a second group.
 *
 * @typedef {object} Action
 * @property {string} id        stable key used in the keybinds store
 * @property {string} label     human label shown in the palette and editor
 * @property {string} mac       default accelerator on macOS
 * @property {string} win       default accelerator on Windows/Linux
 * @property {'core'|'epsilon'} group  which section of the shortcuts page
 * @property {boolean} [inPalette=true]  false hides the row from the palette
 */

/** @type {Action[]} */
const ACTIONS = [
    // --- core (reference order) ---
    { id: 'toggleVisibility',  label: 'Toggle visibility of Epsilon',           mac: 'Cmd+\\',         win: 'Ctrl+\\',         group: 'core' },
    { id: 'nextStep',          label: 'Ask Epsilon about your screen or audio', mac: 'Cmd+Enter',      win: 'Ctrl+Enter',      group: 'core' },
    { id: 'newChat',           label: 'Start a new chat',                       mac: 'Cmd+R',          win: 'Ctrl+R',          group: 'core' },
    { id: 'toggleSettings',    label: 'Open Epsilon settings',                  mac: 'Cmd+,',          win: 'Ctrl+,',          group: 'core' },
    { id: 'toggleListen',      label: 'Start or stop an Epsilon session',       mac: 'Cmd+Shift+\\',   win: 'Ctrl+Shift+\\',   group: 'core' },
    { id: 'moveUp',            label: 'Move the window position up',            mac: 'Cmd+Up',         win: 'Ctrl+Up',         group: 'core' },
    { id: 'moveDown',          label: 'Move the window position down',          mac: 'Cmd+Down',       win: 'Ctrl+Down',       group: 'core' },
    { id: 'moveLeft',          label: 'Move the window position left',          mac: 'Cmd+Left',       win: 'Ctrl+Left',       group: 'core' },
    { id: 'moveRight',         label: 'Move the window position right',         mac: 'Cmd+Right',      win: 'Ctrl+Right',      group: 'core' },
    { id: 'scrollUp',          label: 'Scroll the response window up',          mac: 'Cmd+Shift+Up',   win: 'Ctrl+Shift+Up',   group: 'core' },
    { id: 'scrollDown',        label: 'Scroll the response window down',        mac: 'Cmd+Shift+Down', win: 'Ctrl+Shift+Down', group: 'core' },
    // --- Epsilon extras ---
    { id: 'togglePalette',     label: 'Command palette',                        mac: 'Cmd+K',          win: 'Ctrl+K',          group: 'epsilon', inPalette: false },
    { id: 'manualScreenshot',  label: 'Take a screenshot for Ask',              mac: 'Cmd+Shift+S',    win: 'Ctrl+Shift+S',    group: 'epsilon' },
    { id: 'previousResponse',  label: 'Previous response',                      mac: 'Cmd+[',          win: 'Ctrl+[',          group: 'epsilon' },
    { id: 'nextResponse',      label: 'Next response',                          mac: 'Cmd+]',          win: 'Ctrl+]',          group: 'epsilon' },
    { id: 'toggleAutoHide',    label: 'Auto-hide on screen share',              mac: 'Cmd+Shift+H',    win: 'Ctrl+Shift+H',    group: 'epsilon' },
    { id: 'toggleClickThrough',label: 'Toggle click-through',                   mac: 'Cmd+M',          win: 'Ctrl+M',          group: 'epsilon' },
];

/** Core action ids in display order. */
const CORE_ORDER = ACTIONS.filter(a => a.group === 'core').map(a => a.id);

/**
 * Defaults that were shipped before and have since changed. A saved keybind
 * that still equals one of these is a user who never customised it, so it
 * follows the new default.
 */
const LEGACY_DEFAULTS = [
    { id: 'toggleListen', mac: 'Cmd+L', win: 'Ctrl+L' },
];

/**
 * Commands that exist only in the palette. They are not rows of ACTIONS: they
 * have no default keybind and no row in the shortcut editor, and
 * shortcutsService never registers a global shortcut for one.
 * `feedback: true` keeps the palette open to show what the command did.
 *
 * @typedef {object} PaletteCommand
 * @property {string} id
 * @property {string} label
 * @property {boolean} [feedback=false]
 */

/** @type {PaletteCommand[]} */
const PALETTE_COMMANDS = [
    { id: 'copySessionMarkdown', label: 'Copy session as Markdown', feedback: true },
    { id: 'exportSession',       label: 'Export session to folder', feedback: true },
];

function platformKey(platform) {
    return platform === 'darwin' ? 'mac' : 'win';
}

/** Default accelerator per action id for a platform ('darwin' or anything else). */
function defaultKeybinds(platform) {
    const key = platformKey(platform);
    const out = {};
    for (const action of ACTIONS) out[action.id] = action[key];
    return out;
}

/**
 * Rewrites saved keybinds that still sit on a retired default. Does not add
 * missing ids (loadKeybinds fills those) and does not mutate the input.
 * @param {Record<string,string>} saved  id -> accelerator
 * @returns {{ keybinds: Record<string,string>, changed: boolean }}
 */
function migrateKeybinds(saved = {}, platform) {
    const key = platformKey(platform);
    const keybinds = { ...saved };
    let changed = false;
    for (const legacy of LEGACY_DEFAULTS) {
        if (keybinds[legacy.id] === legacy[key]) {
            const current = ACTIONS.find(a => a.id === legacy.id);
            keybinds[legacy.id] = current[key];
            changed = true;
        }
    }
    return { keybinds, changed };
}

/**
 * Rows for the Keyboard Shortcuts page: core group in reference order, then
 * the Epsilon group, each with the bound accelerator and whether it is still
 * the platform default.
 * @param {Record<string,string>} keybinds  id -> accelerator
 * @returns {{group:string, id:string, label:string, accelerator:string, defaultAccelerator:string, isDefault:boolean}[]}
 */
function shortcutRows(keybinds = {}, platform) {
    const defaults = defaultKeybinds(platform);
    return ACTIONS.map(a => {
        const accelerator = keybinds[a.id] === undefined ? defaults[a.id] : keybinds[a.id];
        return {
            group: a.group,
            id: a.id,
            label: a.label,
            accelerator: accelerator || '',
            defaultAccelerator: defaults[a.id],
            isDefault: accelerator === defaults[a.id],
        };
    });
}

function labelFor(id) {
    const action = ACTIONS.find(a => a.id === id);
    return action ? action.label : id;
}

/**
 * Rows for the palette: the palette-visible actions in table order, each with
 * the accelerator the user currently has bound (falling back to nothing), then
 * the palette-only commands, which never have one.
 * @param {Record<string,string>} keybinds  id -> accelerator
 * @returns {{ id: string, label: string, accelerator: string, feedback?: boolean }[]}
 */
function paletteItems(keybinds = {}) {
    const actions = ACTIONS
        .filter(a => a.inPalette !== false)
        .map(a => ({ id: a.id, label: a.label, accelerator: keybinds[a.id] || '' }));
    const commands = PALETTE_COMMANDS
        .map(c => ({ id: c.id, label: c.label, accelerator: '', feedback: Boolean(c.feedback) }));
    return [...actions, ...commands];
}

/**
 * Case-insensitive match on label. Every whitespace-separated word in the
 * query must appear somewhere in the label. Keeps the input order.
 */
function filterActions(items, query) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return items;
    return items.filter(item => {
        const label = item.label.toLowerCase();
        return words.every(w => label.includes(w));
    });
}

module.exports = { ACTIONS, PALETTE_COMMANDS, CORE_ORDER, defaultKeybinds, migrateKeybinds, shortcutRows, labelFor, paletteItems, filterActions };
