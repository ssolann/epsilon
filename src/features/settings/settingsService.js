const { ipcMain, BrowserWindow } = require('electron');
const Store = require('electron-store');
const authService = require('../common/services/authService');
const settingsRepository = require('./repositories');
const { getStoredApiKey, getStoredProvider, windowPool } = require('../../window/windowManager');

// New imports for common services
const modelStateService = require('../common/services/modelStateService');
const localAIManager = require('../common/services/localAIManager');

const store = new Store({
    name: 'epsilon-settings',
    defaults: {
        users: {}
    }
});

// Configuration constants
const NOTIFICATION_CONFIG = {
    RELEVANT_WINDOW_TYPES: ['settings', 'main', 'preferences'],
    DEBOUNCE_DELAY: 300, // prevent spam during bulk operations (ms)
    MAX_RETRY_ATTEMPTS: 3,
    RETRY_BASE_DELAY: 1000, // exponential backoff base (ms)
};

// New facade functions for model state management
async function getModelSettings() {
    try {
        const [config, storedKeys, selectedModels, availableLlm, availableStt] = await Promise.all([
            modelStateService.getProviderConfig(),
            modelStateService.getAllApiKeys(),
            modelStateService.getSelectedModels(),
            modelStateService.getAvailableModels('llm'),
            modelStateService.getAvailableModels('stt')
        ]);
        
        return { success: true, data: { config, storedKeys, availableLlm, availableStt, selectedModels } };
    } catch (error) {
        console.error('[SettingsService] Error getting model settings:', error);
        return { success: false, error: error.message };
    }
}

async function clearApiKey(provider) {
    const success = await modelStateService.handleRemoveApiKey(provider);
    return { success };
}

async function setSelectedModel(type, modelId) {
    const success = await modelStateService.handleSetSelectedModel(type, modelId);
    return { success };
}

// LocalAI facade functions
async function getOllamaStatus() {
    return localAIManager.getServiceStatus('ollama');
}

async function ensureOllamaReady() {
    const status = await localAIManager.getServiceStatus('ollama');
    if (!status.installed || !status.running) {
        await localAIManager.startService('ollama');
    }
    return { success: true };
}

async function shutdownOllama() {
    return localAIManager.stopService('ollama');
}


// window targeting system
class WindowNotificationManager {
    constructor() {
        this.pendingNotifications = new Map();
    }

    /**
     * Send notifications only to relevant windows
     * @param {string} event - Event name
     * @param {*} data - Event data
     * @param {object} options - Notification options
     */
    notifyRelevantWindows(event, data = null, options = {}) {
        const { 
            windowTypes = NOTIFICATION_CONFIG.RELEVANT_WINDOW_TYPES,
            debounce = NOTIFICATION_CONFIG.DEBOUNCE_DELAY 
        } = options;

        if (debounce > 0) {
            this.debounceNotification(event, () => {
                this.sendToTargetWindows(event, data, windowTypes);
            }, debounce);
        } else {
            this.sendToTargetWindows(event, data, windowTypes);
        }
    }

    sendToTargetWindows(event, data, windowTypes) {
        const relevantWindows = this.getRelevantWindows(windowTypes);
        
        if (relevantWindows.length === 0) {
            console.log(`[WindowNotificationManager] No relevant windows found for event: ${event}`);
            return;
        }

        console.log(`[WindowNotificationManager] Sending ${event} to ${relevantWindows.length} relevant windows`);
        
        relevantWindows.forEach(win => {
            try {
                if (data) {
                    win.webContents.send(event, data);
                } else {
                    win.webContents.send(event);
                }
            } catch (error) {
                console.warn(`[WindowNotificationManager] Failed to send ${event} to window:`, error.message);
            }
        });
    }

    getRelevantWindows(windowTypes) {
        const allWindows = BrowserWindow.getAllWindows();
        const relevantWindows = [];

        allWindows.forEach(win => {
            if (win.isDestroyed()) return;

            for (const [windowName, poolWindow] of windowPool || []) {
                if (poolWindow === win && windowTypes.includes(windowName)) {
                    if (windowName === 'settings' || win.isVisible()) {
                        relevantWindows.push(win);
                    }
                    break;
                }
            }
        });

        return relevantWindows;
    }

    debounceNotification(key, fn, delay) {
        // Clear existing timeout
        if (this.pendingNotifications.has(key)) {
            clearTimeout(this.pendingNotifications.get(key));
        }

        // Set new timeout
        const timeoutId = setTimeout(() => {
            fn();
            this.pendingNotifications.delete(key);
        }, delay);

        this.pendingNotifications.set(key, timeoutId);
    }

    cleanup() {
        // Clear all pending notifications
        this.pendingNotifications.forEach(timeoutId => clearTimeout(timeoutId));
        this.pendingNotifications.clear();
    }
}

// Global instance
const windowNotificationManager = new WindowNotificationManager();

// Default keybinds configuration
const DEFAULT_KEYBINDS = {
    mac: {
        moveUp: 'Cmd+Up',
        moveDown: 'Cmd+Down',
        moveLeft: 'Cmd+Left',
        moveRight: 'Cmd+Right',
        toggleVisibility: 'Cmd+\\',
        toggleClickThrough: 'Cmd+M',
        nextStep: 'Cmd+Enter',
        manualScreenshot: 'Cmd+Shift+S',
        previousResponse: 'Cmd+[',
        nextResponse: 'Cmd+]',
        scrollUp: 'Cmd+Shift+Up',
        scrollDown: 'Cmd+Shift+Down',
    },
    windows: {
        moveUp: 'Ctrl+Up',
        moveDown: 'Ctrl+Down',
        moveLeft: 'Ctrl+Left',
        moveRight: 'Ctrl+Right',
        toggleVisibility: 'Ctrl+\\',
        toggleClickThrough: 'Ctrl+M',
        nextStep: 'Ctrl+Enter',
        manualScreenshot: 'Ctrl+Shift+S',
        previousResponse: 'Ctrl+[',
        nextResponse: 'Ctrl+]',
        scrollUp: 'Ctrl+Shift+Up',
        scrollDown: 'Ctrl+Shift+Down',
    }
};

// Service state
let currentSettings = null;

function getDefaultSettings() {
    const isMac = process.platform === 'darwin';
    return {
        profile: 'school',
        language: 'en',
        screenshotInterval: '5000',
        imageQuality: '0.8',
        layoutMode: 'stacked',
        keybinds: isMac ? DEFAULT_KEYBINDS.mac : DEFAULT_KEYBINDS.windows,
        throttleTokens: 500,
        maxTokens: 2000,
        throttlePercent: 80,
        googleSearchEnabled: false,
        backgroundTransparency: 0.5,
        fontSize: 14,
        contentProtection: true,
        autoHideOnScreenShare: true,
        // Markdown export. Off until the user chooses a folder and turns it on.
        exportAutoEnabled: false,
        exportFolder: '',
        exportIncludeTranscript: true
    };
}

async function getSettings() {
    try {
        const uid = authService.getCurrentUserId();
        const userSettingsKey = uid ? `users.${uid}` : 'users.default';
        
        const defaultSettings = getDefaultSettings();
        const savedSettings = store.get(userSettingsKey, {});
        
        currentSettings = { ...defaultSettings, ...savedSettings };
        return currentSettings;
    } catch (error) {
        console.error('[SettingsService] Error getting settings from store:', error);
        return getDefaultSettings();
    }
}

async function saveSettings(settings) {
    try {
        const uid = authService.getCurrentUserId();
        const userSettingsKey = uid ? `users.${uid}` : 'users.default';
        
        const currentSaved = store.get(userSettingsKey, {});
        const newSettings = { ...currentSaved, ...settings };
        
        store.set(userSettingsKey, newSettings);
        currentSettings = newSettings;
        
        // Use smart notification system
        windowNotificationManager.notifyRelevantWindows('settings-updated', currentSettings);

        return { success: true };
    } catch (error) {
        console.error('[SettingsService] Error saving settings to store:', error);
        return { success: false, error: error.message };
    }
}

async function getPresets() {
    try {
        // The adapter now handles which presets to return based on login state.
        const presets = await settingsRepository.getPresets();
        return presets;
    } catch (error) {
        console.error('[SettingsService] Error getting presets:', error);
        return [];
    }
}

async function getPresetTemplates() {
    try {
        const templates = await settingsRepository.getPresetTemplates();
        return templates;
    } catch (error) {
        console.error('[SettingsService] Error getting preset templates:', error);
        return [];
    }
}

async function createPreset(title, prompt) {
    try {
        // The adapter injects the UID.
        const result = await settingsRepository.createPreset({ title, prompt });
        
        windowNotificationManager.notifyRelevantWindows('presets-updated', {
            action: 'created',
            presetId: result.id,
            title
        });
        
        return { success: true, id: result.id };
    } catch (error) {
        console.error('[SettingsService] Error creating preset:', error);
        return { success: false, error: error.message };
    }
}

async function updatePreset(id, title, prompt) {
    try {
        // The adapter injects the UID.
        await settingsRepository.updatePreset(id, { title, prompt });
        
        windowNotificationManager.notifyRelevantWindows('presets-updated', {
            action: 'updated',
            presetId: id,
            title
        });
        
        return { success: true };
    } catch (error) {
        console.error('[SettingsService] Error updating preset:', error);
        return { success: false, error: error.message };
    }
}

async function deletePreset(id) {
    try {
        // The adapter injects the UID.
        await settingsRepository.deletePreset(id);
        
        windowNotificationManager.notifyRelevantWindows('presets-updated', {
            action: 'deleted',
            presetId: id
        });
        
        return { success: true };
    } catch (error) {
        console.error('[SettingsService] Error deleting preset:', error);
        return { success: false, error: error.message };
    }
}

async function saveApiKey(apiKey, provider = 'openai') {
    try {
        // Use ModelStateService as the single source of truth for API key management
        const modelStateService = global.modelStateService;
        if (!modelStateService) {
            throw new Error('ModelStateService not initialized');
        }
        
        await modelStateService.setApiKey(provider, apiKey);
        
        // Notify windows
        BrowserWindow.getAllWindows().forEach(win => {
            if (!win.isDestroyed()) {
                win.webContents.send('api-key-validated', apiKey);
            }
        });
        
        return { success: true };
    } catch (error) {
        console.error('[SettingsService] Error saving API key:', error);
        return { success: false, error: error.message };
    }
}

async function removeApiKey() {
    try {
        // Use ModelStateService as the single source of truth for API key management
        const modelStateService = global.modelStateService;
        if (!modelStateService) {
            throw new Error('ModelStateService not initialized');
        }
        
        // Remove all API keys for all providers
        const providers = ['openai', 'anthropic', 'gemini', 'ollama', 'whisper'];
        for (const provider of providers) {
            await modelStateService.removeApiKey(provider);
        }
        
        // Notify windows
        BrowserWindow.getAllWindows().forEach(win => {
            if (!win.isDestroyed()) {
                win.webContents.send('api-key-removed');
            }
        });
        
        console.log('[SettingsService] API key removed for all providers');
        return { success: true };
    } catch (error) {
        console.error('[SettingsService] Error removing API key:', error);
        return { success: false, error: error.message };
    }
}

async function updateContentProtection(enabled) {
    try {
        const settings = await getSettings();
        settings.contentProtection = enabled;
        
        // Update content protection in main window
        const { app } = require('electron');
        const mainWindow = windowPool.get('main');
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.setContentProtection(enabled);
        }
        
        return await saveSettings(settings);
    } catch (error) {
        console.error('[SettingsService] Error updating content protection:', error);
        return { success: false, error: error.message };
    }
}

async function getAutoHideOnScreenShare() {
    const settings = await getSettings();
    return settings.autoHideOnScreenShare !== false;
}

async function setAutoHideOnScreenShare(enabled) {
    await saveSettings({ autoHideOnScreenShare: Boolean(enabled) });
    return Boolean(enabled);
}

/** Whether Ask attaches a screen capture to each question. Default on, as before the toggle existed. */
async function getUseScreenContext() {
    const settings = await getSettings();
    return settings.useScreenContext !== false;
}

async function setUseScreenContext(enabled) {
    await saveSettings({ useScreenContext: Boolean(enabled) });
    return Boolean(enabled);
}

// How long the folder picker waits for its write check. Long, because macOS can
// hold the write while it asks the user for access to the folder.
const EXPORT_PROBE_WAIT_MS = 30000;

/** `exportLastResult` in the shape the export service records, or null for anything else. */
function lastExportResult(value) {
    if (!value || typeof value !== 'object') return null;
    return {
        ok: value.ok === true,
        path: typeof value.path === 'string' ? value.path : '',
        error: typeof value.error === 'string' ? value.error : '',
        at: Number.isFinite(value.at) ? value.at : null,
    };
}

/** The export settings the General page shows, plus the last automatic export's outcome. */
async function getExportSettings() {
    const settings = await getSettings();
    return {
        exportAutoEnabled: settings.exportAutoEnabled === true,
        exportFolder: typeof settings.exportFolder === 'string' ? settings.exportFolder : '',
        exportIncludeTranscript: settings.exportIncludeTranscript !== false,
        exportLastResult: lastExportResult(settings.exportLastResult),
    };
}

/**
 * Saves either of the two export switches and returns all the export settings
 * as stored. The folder is not set here: only chooseExportFolder sets it,
 * after checking that it can write there.
 */
async function setExportSettings(patch) {
    const next = {};
    if (patch && typeof patch === 'object') {
        if ('exportAutoEnabled' in patch) next.exportAutoEnabled = Boolean(patch.exportAutoEnabled);
        if ('exportIncludeTranscript' in patch) next.exportIncludeTranscript = Boolean(patch.exportIncludeTranscript);
    }
    if (Object.keys(next).length > 0) {
        const saved = await saveSettings(next);
        if (!saved.success) throw new Error(saved.error || 'Could not save');
    }
    return getExportSettings();
}

/**
 * Folder picker for the export folder. Writes a probe file before saving, so
 * a macOS folder-permission prompt appears now and not at the end of a call.
 * @returns {Promise<null | { folder: string } | { error: string }>}  null when cancelled
 */
async function chooseExportFolder(parentWindow) {
    const { dialog } = require('electron');
    // Required here, not at the top, like the picker: only this function needs them.
    const { probeFolder, within, failureText } = require('../export/exportFiles');
    const current = await getExportSettings();
    const options = {
        title: 'Choose an export folder',
        buttonLabel: 'Choose',
        defaultPath: current.exportFolder || undefined,
        properties: ['openDirectory', 'createDirectory'],
    };
    const result = parentWindow && !parentWindow.isDestroyed()
        ? await dialog.showOpenDialog(parentWindow, options)
        : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths || !result.filePaths[0]) return null;
    const folder = result.filePaths[0];
    try {
        await within(EXPORT_PROBE_WAIT_MS, probeFolder(folder));
    } catch (error) {
        console.warn('[SettingsService] Export folder cannot be used:', error.message);
        return { error: `Epsilon cannot use that folder: ${failureText(error)}` };
    }
    // How the last export ended belongs to the old folder: a failure there says nothing about this one.
    const next = { exportFolder: folder, exportLastResult: null };
    // With no folder nothing was exported, and the page showed the switch off. A stored "on"
    // must not start exporting to the first folder chosen: the user turns it on.
    if (!current.exportFolder) next.exportAutoEnabled = false;
    const saved = await saveSettings(next);
    if (!saved.success) return { error: 'Epsilon could not save that folder.' };
    return { folder };
}

async function getAutoUpdateSetting() {
    try {
        return settingsRepository.getAutoUpdate();
    } catch (error) {
        console.error('[SettingsService] Error getting auto update setting:', error);
        return true; // Fallback to enabled
    }
}

async function setAutoUpdateSetting(isEnabled) {
    try {
        await settingsRepository.setAutoUpdate(isEnabled);
        return { success: true };
    } catch (error) {
        console.error('[SettingsService] Error setting auto update setting:', error);
        return { success: false, error: error.message };
    }
}

function initialize() {
    // cleanup 
    windowNotificationManager.cleanup();
    
    console.log('[SettingsService] Initialized and ready.');
}

// Cleanup function
function cleanup() {
    windowNotificationManager.cleanup();
    console.log('[SettingsService] Cleaned up resources.');
}

function notifyPresetUpdate(action, presetId, title = null) {
    const data = { action, presetId };
    if (title) data.title = title;
    
    windowNotificationManager.notifyRelevantWindows('presets-updated', data);
}

module.exports = {
    initialize,
    cleanup,
    notifyPresetUpdate,
    getSettings,
    saveSettings,
    getPresets,
    getPresetTemplates,
    createPreset,
    updatePreset,
    deletePreset,
    saveApiKey,
    removeApiKey,
    updateContentProtection,
    getAutoUpdateSetting,
    getAutoHideOnScreenShare,
    setAutoHideOnScreenShare,
    getUseScreenContext,
    setUseScreenContext,
    getExportSettings,
    setExportSettings,
    chooseExportFolder,
    setAutoUpdateSetting,
    // Model settings facade
    getModelSettings,
    clearApiKey,
    setSelectedModel,
    // Ollama facade
    getOllamaStatus,
    ensureOllamaReady,
    shutdownOllama
};