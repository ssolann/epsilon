const { globalShortcut, screen } = require('electron');
const shortcutsRepository = require('./repositories');
const internalBridge = require('../../bridge/internalBridge');
const askService = require('../ask/askService');
const { defaultKeybinds, migrateKeybinds, paletteItems, shortcutRows } = require('./actions');


class ShortcutsService {
    constructor() {
        this.lastVisibleWindows = new Set(['header']);
        this.mouseEventsIgnored = false;
        this.windowPool = null;
        this.allWindowVisibility = true;
    }

    initialize(windowPool) {
        this.windowPool = windowPool;
        internalBridge.on('reregister-shortcuts', () => {
            console.log('[ShortcutsService] Reregistering shortcuts due to header state change.');
            this.registerShortcuts();
        });
        console.log('[ShortcutsService] Initialized with dependencies and event listener.');
    }

    /** Rows for the Keyboard Shortcuts page, from the saved keybinds. */
    async getRows() {
        const keybinds = await this.loadKeybinds();
        return shortcutRows(keybinds, process.platform);
    }

    /**
     * While the editor captures a key chord, no global shortcut may fire, or
     * pressing the current binding would run it instead of rebinding it.
     */
    beginCapture() {
        this.capturing = true;
        globalShortcut.unregisterAll();
        return { success: true };
    }

    async endCapture() {
        this.capturing = false;
        await this.registerShortcuts();
        return { success: true };
    }

    /**
     * Bind one action and re-register everything. Returns the refreshed rows
     * plus `refused` when the OS would not take the key (another app owns it).
     */
    async saveOne(id, accelerator) {
        const keybinds = await this.loadKeybinds();
        if (!(id in keybinds)) return { success: false, error: `Unknown action: ${id}` };
        keybinds[id] = accelerator || '';
        await this.saveKeybinds(keybinds);
        this.capturing = false;
        await this.registerShortcuts();
        const refused = Boolean(accelerator) && !globalShortcut.isRegistered(accelerator);
        return { success: true, refused, rows: shortcutRows(keybinds, process.platform) };
    }

    async resetOne(id) {
        const defaults = this.getDefaultKeybinds();
        if (!(id in defaults)) return { success: false, error: `Unknown action: ${id}` };
        return this.saveOne(id, defaults[id]);
    }

    async handleRestoreDefaults() {
        const defaults = this.getDefaultKeybinds();
        return defaults;
    }

    getDefaultKeybinds() {
        return defaultKeybinds(process.platform);
    }

    async loadKeybinds() {
        let keybindsArray = await shortcutsRepository.getAllKeybinds();

        if (!keybindsArray || keybindsArray.length === 0) {
            console.log(`[Shortcuts] No keybinds found. Loading defaults.`);
            const defaults = this.getDefaultKeybinds();
            await this.saveKeybinds(defaults); 
            this.keybinds = defaults;
            return defaults;
        }

        const saved = {};
        keybindsArray.forEach(k => {
            saved[k.action] = k.accelerator;
        });

        // Retired defaults follow the new default; customised keys are left alone.
        const migrated = migrateKeybinds(saved, process.platform);
        const keybinds = migrated.keybinds;
        let needsUpdate = migrated.changed;
        if (migrated.changed) console.log('[Shortcuts] Migrated keybinds off retired defaults.');

        const defaults = this.getDefaultKeybinds();
        for (const action in defaults) {
            if (!keybinds[action]) {
                keybinds[action] = defaults[action];
                needsUpdate = true;
            }
        }

        if (needsUpdate) {
            console.log('[Shortcuts] Updating missing keybinds with defaults.');
            await this.saveKeybinds(keybinds);
        }

        this.keybinds = keybinds;
        return keybinds;
    }

    async saveKeybinds(newKeybinds) {
        const keybindsToSave = [];
        for (const action in newKeybinds) {
            if (Object.prototype.hasOwnProperty.call(newKeybinds, action)) {
                keybindsToSave.push({
                    action: action,
                    accelerator: newKeybinds[action],
                });
            }
        }
        await shortcutsRepository.upsertKeybinds(keybindsToSave);
        console.log(`[Shortcuts] Saved keybinds.`);
    }

    /** Hide or show everything, no-op when already in that state. Used by the screen-share watcher. */
    async setAllWindowsVisibility(visible) {
        if (this.allWindowVisibility === visible) return;
        await this.toggleAllWindowsVisibility();
    }

    async toggleAllWindowsVisibility() {
        console.log(`[Shortcuts] toggleAllWindowsVisibility -> ${!this.allWindowVisibility ? 'show' : 'hide'}`);
        const targetVisibility = !this.allWindowVisibility;
        internalBridge.emit('window:requestToggleAllWindowsVisibility', {
            targetVisibility: targetVisibility
        });

        if (this.allWindowVisibility) {
            await this.registerShortcuts(true);
        } else {
            await this.registerShortcuts();
        }

        this.allWindowVisibility = !this.allWindowVisibility;
    }

    /**
     * Returns the closure that performs `action`, or null for an unknown id.
     * Used both for global shortcut registration and for the command palette.
     * Whatever has a case here can be given a global shortcut. A palette-only
     * command belongs in getCommandHandler.
     */
    getActionHandler(action) {
        const header = this.windowPool?.get('header');
        const mainWindow = header;
        const sendToRenderer = (channel, ...args) => {
            this.windowPool.forEach(win => {
                if (win && !win.isDestroyed()) {
                    try { win.webContents.send(channel, ...args); } catch (e) { /* destroyed */ }
                }
            });
        };

        let callback = null;
        switch (action) {
            case 'togglePalette':
                callback = () => this.togglePalette();
                break;
            case 'toggleListen':
                // The header owns the listen session state machine; let it decide Listen / Stop / Done.
                callback = () => {
                    if (header && !header.isDestroyed()) header.webContents.send('header:triggerListen');
                };
                break;
            case 'toggleAutoHide':
                callback = async () => {
                    const settingsService = require('../settings/settingsService');
                    const next = !(await settingsService.getAutoHideOnScreenShare());
                    await settingsService.setAutoHideOnScreenShare(next);
                    console.log(`[Shortcuts] Auto-hide on screen share: ${next ? 'on' : 'off'}`);
                };
                break;
            case 'toggleSettings':
                // Same handoff as the composer's logo: the chat goes away, Preferences takes its place.
                callback = () => {
                    const windowManager = require('../../window/windowManager');
                    windowManager.openPreferencesFromOverlay();
                };
                break;
            case 'toggleVisibility':
                callback = () => this.toggleAllWindowsVisibility();
                break;
            case 'nextStep':
                callback = () => askService.requestSubmitFromComposer();
                break;
            case 'newChat':
                callback = () => askService.startNewChat();
                break;
            case 'scrollUp':
                callback = () => {
                    const askWindow = this.windowPool.get('header');
                    if (askWindow && !askWindow.isDestroyed() && askWindow.isVisible()) {
                        askWindow.webContents.send('scroll-response-up');
                    }
                };
                break;
            case 'scrollDown':
                callback = () => {
                    const askWindow = this.windowPool.get('header');
                    if (askWindow && !askWindow.isDestroyed() && askWindow.isVisible()) {
                        askWindow.webContents.send('scroll-response-down');
                    }
                };
                break;
            case 'moveUp':
                callback = () => { if (header && header.isVisible()) internalBridge.emit('window:moveStep', { direction: 'up' }); };
                break;
            case 'moveDown':
                callback = () => { if (header && header.isVisible()) internalBridge.emit('window:moveStep', { direction: 'down' }); };
                break;
            case 'moveLeft':
                callback = () => { if (header && header.isVisible()) internalBridge.emit('window:moveStep', { direction: 'left' }); };
                break;
            case 'moveRight':
                callback = () => { if (header && header.isVisible()) internalBridge.emit('window:moveStep', { direction: 'right' }); };
                break;
            case 'toggleClickThrough':
                 callback = () => {
                    this.mouseEventsIgnored = !this.mouseEventsIgnored;
                    if(mainWindow && !mainWindow.isDestroyed()){
                        mainWindow.setIgnoreMouseEvents(this.mouseEventsIgnored, { forward: true });
                        mainWindow.webContents.send('click-through-toggled', this.mouseEventsIgnored);
                    }
                 };
                 break;
            case 'manualScreenshot':
                callback = () => askService.captureManualScreenshot();
                break;
            case 'previousResponse':
                callback = () => sendToRenderer('navigate-previous-response');
                break;
            case 'nextResponse':
                callback = () => sendToRenderer('navigate-next-response');
                break;
        }
        return callback;
    }

    /**
     * Returns the closure for a palette-only command, or null. These are kept
     * out of getActionHandler on purpose: registerShortcuts gives a global
     * shortcut to every stored keybind that getActionHandler knows, and a
     * palette-only command must never get one. Both services are required
     * here, not at the top: exportService loads settingsService, which needs
     * windowManager, and windowManager is still loading when it requires
     * this module.
     */
    getCommandHandler(id) {
        switch (id) {
            case 'copySessionMarkdown':
                return () => {
                    const exportService = require('../export/exportService');
                    const listenService = require('../listen/listenService');
                    return exportService.copyCurrentSession(listenService.currentSessionId);
                };
            case 'exportSession':
                return () => {
                    const exportService = require('../export/exportService');
                    const listenService = require('../listen/listenService');
                    return exportService.exportCurrentSession(listenService.currentSessionId);
                };
            default:
                return null;
        }
    }

    /** Run an action or a palette-only command by id (used by the command palette). */
    async runAction(id) {
        const handler = this.getActionHandler(id) || this.getCommandHandler(id);
        if (!handler) {
            console.warn(`[Shortcuts] runAction: unknown action "${id}"`);
            return { success: false, error: `Unknown action: ${id}` };
        }
        try {
            // A command that reports back returns { success, message }; the palette shows it.
            const result = await handler();
            if (result && typeof result === 'object' && typeof result.success === 'boolean') return result;
            return { success: true };
        } catch (error) {
            console.error(`[Shortcuts] runAction "${id}" failed:`, error);
            return { success: false, error: error.message };
        }
    }

    /** Synchronous on purpose: the palette must open on the keypress, never wait on the database. */
    getPaletteItems() {
        return paletteItems(this.keybinds || this.getDefaultKeybinds());
    }

    async togglePalette() {
        const existing = this.windowPool?.get('palette');
        if (existing && !existing.isDestroyed() && existing.isVisible()) {
            internalBridge.emit('window:requestVisibility', { name: 'palette', visible: false });
            return;
        }
        const { ensureFeatureWindow } = require('../../window/windowManager');
        const palette = await ensureFeatureWindow('palette');
        if (!palette) {
            console.warn('[Shortcuts] togglePalette: palette window could not be created.');
            return;
        }
        palette.webContents.send('palette:load', this.getPaletteItems());
        internalBridge.emit('window:requestVisibility', { name: 'palette', visible: true });
    }

    closePalette() {
        internalBridge.emit('window:requestVisibility', { name: 'palette', visible: false });
    }

    async registerShortcuts(registerOnlyToggleVisibility = false) {
        if (!this.windowPool) {
            console.error('[Shortcuts] Service not initialized. Cannot register shortcuts.');
            return;
        }
        const keybinds = await this.loadKeybinds();
        globalShortcut.unregisterAll();
        
        const header = this.windowPool.get('header');
        const mainWindow = header;

        const sendToRenderer = (channel, ...args) => {
            this.windowPool.forEach(win => {
                if (win && !win.isDestroyed()) {
                    try {
                        win.webContents.send(channel, ...args);
                    } catch (e) {
                        // Ignore errors for destroyed windows
                    }
                }
            });
        };
        
        sendToRenderer('shortcuts-updated', keybinds);

        if (registerOnlyToggleVisibility) {
            if (keybinds.toggleVisibility) {
                globalShortcut.register(keybinds.toggleVisibility, () => {
                    console.log(`[Shortcuts] ${keybinds.toggleVisibility} -> toggleVisibility (hidden state)`);
                    this.toggleAllWindowsVisibility();
                });
            }
            console.log('[Shortcuts] registerOnlyToggleVisibility, only toggleVisibility shortcut is registered.');
            return;
        }

        // --- Hardcoded shortcuts ---
        const isMac = process.platform === 'darwin';
        const modifier = isMac ? 'Cmd' : 'Ctrl';
        
        // Monitor switching
        const displays = screen.getAllDisplays();
        if (displays.length > 1) {
            displays.forEach((display, index) => {
                const key = `${modifier}+Shift+${index + 1}`;
                globalShortcut.register(key, () => internalBridge.emit('window:moveToDisplay', { displayId: display.id }));
            });
        }

        // Edge snapping
        const edgeDirections = [
            { key: `${modifier}+Shift+Left`, direction: 'left' },
            { key: `${modifier}+Shift+Right`, direction: 'right' },
        ];
        edgeDirections.forEach(({ key, direction }) => {
            globalShortcut.register(key, () => {
                if (header && header.isVisible()) internalBridge.emit('window:moveToEdge', { direction });
            });
        });

        // --- User-configurable shortcuts ---
        if (header?.currentHeaderState === 'apikey') {
            if (keybinds.toggleVisibility) {
                globalShortcut.register(keybinds.toggleVisibility, () => this.toggleAllWindowsVisibility());
            }
            console.log('[Shortcuts] ApiKeyHeader is active, only toggleVisibility shortcut is registered.');
            return;
        }

        for (const action in keybinds) {
            const accelerator = keybinds[action];
            if (!accelerator) continue;

            const callback = this.getActionHandler(action);
            if (callback) {
                try {
                    const ok = globalShortcut.register(accelerator, () => {
                        console.log(`[Shortcuts] ${accelerator} -> ${action}`);
                        return callback();
                    });
                    if (!ok) console.warn(`[Shortcuts] OS refused to register "${action}" (${accelerator}); another app may own it.`);
                } catch(e) {
                    console.error(`[Shortcuts] Failed to register shortcut for "${action}" (${accelerator}):`, e.message);
                }
            }
        }
        const registered = Object.entries(keybinds).filter(([, acc]) => acc && globalShortcut.isRegistered(acc)).map(([a]) => a);
        console.log(`[Shortcuts] All shortcuts have been registered. Active: ${registered.join(', ')}`);
    }

    unregisterAll() {
        globalShortcut.unregisterAll();
        console.log('[Shortcuts] All shortcuts have been unregistered.');
    }
}


const shortcutsService = new ShortcutsService();

module.exports = shortcutsService;