// src/preload.js
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Platform information for renderer processes
  platform: {
    isLinux: process.platform === 'linux',
    isMacOS: process.platform === 'darwin',
    isWindows: process.platform === 'win32',
    platform: process.platform
  },
  
  // Common utilities used across multiple components
  common: {
    // User & Auth
    getCurrentUser: () => ipcRenderer.invoke('get-current-user'),
    
    // App Control
      quitApplication: () => ipcRenderer.invoke('quit-application'),
      openExternal: (url) => ipcRenderer.invoke('open-external', url),

    // User state listener (used by multiple components)
      onUserStateChanged: (callback) => ipcRenderer.on('user-state-changed', callback),
      removeOnUserStateChanged: (callback) => ipcRenderer.removeListener('user-state-changed', callback),
  },

  // UI Component specific namespaces
  // src/ui/app/ApiKeyHeader.js
  apiKeyHeader: {
    // Model & Provider Management
    getProviderConfig: () => ipcRenderer.invoke('model:get-provider-config'),
    // LocalAI 통합 API
    getLocalAIStatus: (service) => ipcRenderer.invoke('localai:get-status', service),
    installLocalAI: (service, options) => ipcRenderer.invoke('localai:install', { service, options }),
    startLocalAIService: (service) => ipcRenderer.invoke('localai:start-service', service),
    stopLocalAIService: (service) => ipcRenderer.invoke('localai:stop-service', service),
    installLocalAIModel: (service, modelId, options) => ipcRenderer.invoke('localai:install-model', { service, modelId, options }),
    getInstalledModels: (service) => ipcRenderer.invoke('localai:get-installed-models', service),
    
    // Legacy support (호환성 위해 유지)
    getOllamaStatus: () => ipcRenderer.invoke('localai:get-status', 'ollama'),
    getModelSuggestions: () => ipcRenderer.invoke('ollama:get-model-suggestions'),
    ensureOllamaReady: () => ipcRenderer.invoke('ollama:ensure-ready'),
    installOllama: () => ipcRenderer.invoke('localai:install', { service: 'ollama' }),
    startOllamaService: () => ipcRenderer.invoke('localai:start-service', 'ollama'),
    pullOllamaModel: (modelName) => ipcRenderer.invoke('ollama:pull-model', modelName),
    downloadWhisperModel: (modelId) => ipcRenderer.invoke('whisper:download-model', modelId),
    validateKey: (data) => ipcRenderer.invoke('model:validate-key', data),
    setSelectedModel: (data) => ipcRenderer.invoke('model:set-selected-model', data),
    areProvidersConfigured: () => ipcRenderer.invoke('model:are-providers-configured'),
    
    // Window Management
    getHeaderPosition: () => ipcRenderer.invoke('get-header-position'),
    moveHeaderTo: (x, y) => ipcRenderer.invoke('move-header-to', x, y),
    
    // Listeners
    // LocalAI 통합 이벤트 리스너
    onLocalAIProgress: (callback) => ipcRenderer.on('localai:install-progress', callback),
    removeOnLocalAIProgress: (callback) => ipcRenderer.removeListener('localai:install-progress', callback),
    onLocalAIComplete: (callback) => ipcRenderer.on('localai:installation-complete', callback),
    removeOnLocalAIComplete: (callback) => ipcRenderer.removeListener('localai:installation-complete', callback),
    onLocalAIError: (callback) => ipcRenderer.on('localai:error-notification', callback),
    removeOnLocalAIError: (callback) => ipcRenderer.removeListener('localai:error-notification', callback),
    onLocalAIModelReady: (callback) => ipcRenderer.on('localai:model-ready', callback),
    removeOnLocalAIModelReady: (callback) => ipcRenderer.removeListener('localai:model-ready', callback),
    

    // Remove all listeners (for cleanup)
    removeAllListeners: () => {
      // LocalAI 통합 이벤트
      ipcRenderer.removeAllListeners('localai:install-progress');
      ipcRenderer.removeAllListeners('localai:installation-complete');
      ipcRenderer.removeAllListeners('localai:error-notification');
      ipcRenderer.removeAllListeners('localai:model-ready');
      ipcRenderer.removeAllListeners('localai:service-status-changed');
    }
  },

  // src/ui/app/HeaderController.js
  headerController: {
    // State Management
    sendHeaderStateChanged: (state) => ipcRenderer.send('header-state-changed', state),
    reInitializeModelState: () => ipcRenderer.invoke('model:re-initialize-state'),
    
    // Window Management
    resizeHeaderWindow: (dimensions) => ipcRenderer.invoke('resize-header-window', dimensions),
    
    // Permissions
    checkSystemPermissions: () => ipcRenderer.invoke('check-system-permissions'),
    checkPermissionsCompleted: () => ipcRenderer.invoke('check-permissions-completed'),
    
    // Listeners
    onUserStateChanged: (callback) => ipcRenderer.on('user-state-changed', callback),
    removeOnUserStateChanged: (callback) => ipcRenderer.removeListener('user-state-changed', callback),
    onForceShowApiKeyHeader: (callback) => ipcRenderer.on('force-show-apikey-header', callback),
    removeOnForceShowApiKeyHeader: (callback) => ipcRenderer.removeListener('force-show-apikey-header', callback),
  },

  // src/ui/app/MainHeader.js
  mainHeader: {
    // Window Management
    getHeaderPosition: () => ipcRenderer.invoke('get-header-position'),
    moveHeaderTo: (x, y) => ipcRenderer.invoke('move-header-to', x, y),
    sendHeaderAnimationFinished: (state) => ipcRenderer.send('header-animation-finished', state),

    // Composer actions
    sendMessage: (text) => ipcRenderer.invoke('ask:sendQuestionFromAsk', text),
    getAskState: () => ipcRenderer.invoke('ask:getState'),
    collapseConversation: () => ipcRenderer.invoke('ask:closeAskWindow'),
    expandConversation: () => ipcRenderer.invoke('ask:expandConversation'),
    startNewChat: () => ipcRenderer.invoke('ask:newChat'),
    stopResponse: () => ipcRenderer.invoke('ask:stop'),
    setUseScreenContext: (enabled) => ipcRenderer.invoke('ask:setUseScreenContext', enabled),
    getContentProtectionStatus: () => ipcRenderer.invoke('get-content-protection-status'),
    setContentProtection: (enabled) => ipcRenderer.invoke('set-content-protection', enabled),
    sendListenButtonClick: (listenButtonText) => ipcRenderer.invoke('listen:changeSession', listenButtonText),
    isListenSessionActive: () => ipcRenderer.invoke('listen:isSessionActive'),
    openPreferences: (page) => ipcRenderer.invoke('preferences:open-from-overlay', page),
    openActivityPage: () => ipcRenderer.invoke('open-activity-page'),
    getShortcuts: () => ipcRenderer.invoke('settings:getCurrentShortcuts'),
    sendToggleAllWindowsVisibility: () => ipcRenderer.invoke('shortcut:toggleAllWindowsVisibility'),

    // Listeners
    onAskStateUpdate: (callback) => ipcRenderer.on('ask:stateUpdate', callback),
    removeOnAskStateUpdate: (callback) => ipcRenderer.removeListener('ask:stateUpdate', callback),
    onContentProtectionChanged: (callback) => ipcRenderer.on('content-protection-changed', callback),
    removeOnContentProtectionChanged: (callback) => ipcRenderer.removeListener('content-protection-changed', callback),
    onListenChangeSessionResult: (callback) => ipcRenderer.on('listen:changeSessionResult', callback),
    removeOnListenChangeSessionResult: (callback) => ipcRenderer.removeListener('listen:changeSessionResult', callback),
    onShortcutsUpdated: (callback) => ipcRenderer.on('shortcuts-updated', callback),
    removeOnShortcutsUpdated: (callback) => ipcRenderer.removeListener('shortcuts-updated', callback),
    onTriggerListen: (callback) => ipcRenderer.on('header:triggerListen', callback),
    removeOnTriggerListen: (callback) => ipcRenderer.removeListener('header:triggerListen', callback),
    onSubmitRequested: (callback) => ipcRenderer.on('header:submit', callback),
    removeOnSubmitRequested: (callback) => ipcRenderer.removeListener('header:submit', callback),
    onNewChat: (callback) => ipcRenderer.on('header:newChat', callback),
    removeOnNewChat: (callback) => ipcRenderer.removeListener('header:newChat', callback),
    onFocusComposer: (callback) => ipcRenderer.on('header:focusComposer', callback),
    removeOnFocusComposer: (callback) => ipcRenderer.removeListener('header:focusComposer', callback)
  },

  // src/ui/palette/PaletteView.js
  palette: {
    runAction: (id) => ipcRenderer.invoke('shortcut:runAction', id),
    close: () => ipcRenderer.send('palette:close'),
    onLoad: (callback) => ipcRenderer.on('palette:load', callback),
    removeOnLoad: (callback) => ipcRenderer.removeListener('palette:load', callback),
    onShortcutsUpdated: (callback) => ipcRenderer.on('shortcuts-updated', callback),
    removeOnShortcutsUpdated: (callback) => ipcRenderer.removeListener('shortcuts-updated', callback)
  },

  // src/ui/app/PermissionHeader.js
  permissionHeader: {
    // Permission Management
    checkSystemPermissions: () => ipcRenderer.invoke('check-system-permissions'),
    requestMicrophonePermission: () => ipcRenderer.invoke('request-microphone-permission'),
    openSystemPreferences: (preference) => ipcRenderer.invoke('open-system-preferences', preference),
    markKeychainCompleted: () => ipcRenderer.invoke('mark-keychain-completed'),
    checkKeychainCompleted: (uid) => ipcRenderer.invoke('check-keychain-completed', uid),
    initializeEncryptionKey: () => ipcRenderer.invoke('initialize-encryption-key') // New for keychain
  },

  // src/ui/app/EpsilonApp.js
  epsilonApp: {
    // Listeners
    onClickThroughToggled: (callback) => ipcRenderer.on('click-through-toggled', callback),
    removeOnClickThroughToggled: (callback) => ipcRenderer.removeListener('click-through-toggled', callback),
    removeAllClickThroughListeners: () => ipcRenderer.removeAllListeners('click-through-toggled')
  },

  // src/ui/ask/AskView.js
  askView: {
    // Window Management
    closeAskWindow: () => ipcRenderer.invoke('ask:closeAskWindow'),
    adjustWindowHeight: (winName, height) => ipcRenderer.invoke('adjust-window-height', { winName, height }),
    
    getState: () => ipcRenderer.invoke('ask:getState'),

    // Screenshot functionality
    captureScreenshot: (options) => ipcRenderer.invoke('ask:captureScreenshot', options),

    // Listeners
    onAskStateUpdate: (callback) => ipcRenderer.on('ask:stateUpdate', callback),
    removeOnAskStateUpdate: (callback) => ipcRenderer.removeListener('ask:stateUpdate', callback),

    onAskStreamError: (callback) => ipcRenderer.on('ask-response-stream-error', callback),
    removeOnAskStreamError: (callback) => ipcRenderer.removeListener('ask-response-stream-error', callback),

    onScrollResponseUp: (callback) => ipcRenderer.on('scroll-response-up', callback),
    removeOnScrollResponseUp: (callback) => ipcRenderer.removeListener('scroll-response-up', callback),
    onScrollResponseDown: (callback) => ipcRenderer.on('scroll-response-down', callback),
    removeOnScrollResponseDown: (callback) => ipcRenderer.removeListener('scroll-response-down', callback)
  },

  // src/ui/listen/ListenView.js
  listenView: {
    // Window Management
    adjustWindowHeight: (winName, height) => ipcRenderer.invoke('adjust-window-height', { winName, height }),
    
    // Listeners
    onSessionStateChanged: (callback) => ipcRenderer.on('session-state-changed', callback),
    removeOnSessionStateChanged: (callback) => ipcRenderer.removeListener('session-state-changed', callback)
  },

  // src/ui/listen/stt/SttView.js
  sttView: {
    // Listeners
    onSttUpdate: (callback) => ipcRenderer.on('stt-update', callback),
    removeOnSttUpdate: (callback) => ipcRenderer.removeListener('stt-update', callback)
  },

  // src/ui/listen/summary/SummaryView.js
  summaryView: {
    // Message Handling
    sendQuestionFromSummary: (text) => ipcRenderer.invoke('ask:sendQuestionFromSummary', text),
    
    // Listeners
    onSummaryUpdate: (callback) => ipcRenderer.on('summary-update', callback),
    removeOnSummaryUpdate: (callback) => ipcRenderer.removeListener('summary-update', callback),
    removeAllSummaryUpdateListeners: () => ipcRenderer.removeAllListeners('summary-update')
  },

  // src/ui/settings/SettingsView.js
  // src/ui/preferences/*
  preferences: {
    open: (page) => ipcRenderer.invoke('preferences:open', page),
    close: () => ipcRenderer.invoke('preferences:close'),
    returnToChat: () => ipcRenderer.invoke('preferences:return-to-chat'),
    getAppInfo: () => ipcRenderer.invoke('app:get-info'),
    checkForUpdates: () => ipcRenderer.invoke('update:check'),
    quitApplication: () => ipcRenderer.invoke('quit-application'),
    openExternal: (url) => ipcRenderer.invoke('open-external', url),

    // Shortcuts
    getShortcutRows: () => ipcRenderer.invoke('shortcut:getRows'),
    saveShortcut: (id, accelerator) => ipcRenderer.invoke('shortcut:saveOne', { id, accelerator }),
    resetShortcut: (id) => ipcRenderer.invoke('shortcut:resetOne', id),
    beginCapture: () => ipcRenderer.invoke('shortcut:beginCapture'),
    endCapture: () => ipcRenderer.invoke('shortcut:endCapture'),

    // General
    getContentProtectionStatus: () => ipcRenderer.invoke('get-content-protection-status'),
    toggleContentProtection: () => ipcRenderer.invoke('toggle-content-protection'),
    setContentProtection: (enabled) => ipcRenderer.invoke('set-content-protection', enabled),

    // Models
    getModelSettings: () => ipcRenderer.invoke('settings:get-model-settings'),
    saveApiKey: (provider, key) => ipcRenderer.invoke('model:validate-key', { provider, key }),
    removeApiKey: (provider) => ipcRenderer.invoke('model:remove-api-key', provider),
    setSelectedModel: (type, modelId) => ipcRenderer.invoke('model:set-selected-model', { type, modelId }),
    getOllamaStatus: () => ipcRenderer.invoke('ollama:get-status'),
    getOllamaSuggestions: () => ipcRenderer.invoke('ollama:get-model-suggestions'),
    ensureOllamaReady: () => ipcRenderer.invoke('ollama:ensure-ready'),
    shutdownOllama: () => ipcRenderer.invoke('ollama:shutdown', false),
    pullOllamaModel: (modelName) => ipcRenderer.invoke('ollama:pull-model', modelName),
    getWhisperInstalledModels: () => ipcRenderer.invoke('whisper:get-installed-models'),
    downloadWhisperModel: (modelId) => ipcRenderer.invoke('whisper:download-model', modelId),

    // Modes (prompt presets)
    getPresets: () => ipcRenderer.invoke('settings:getPresets'),
    createPreset: (title, prompt) => ipcRenderer.invoke('settings:createPreset', { title, prompt }),
    updatePreset: (id, title, prompt) => ipcRenderer.invoke('settings:updatePreset', { id, title, prompt }),
    deletePreset: (id) => ipcRenderer.invoke('settings:deletePreset', id),
    getAutoHide: () => ipcRenderer.invoke('settings:get-auto-hide'),
    setAutoHide: (enabled) => ipcRenderer.invoke('settings:set-auto-hide', enabled),
    getExportSettings: () => ipcRenderer.invoke('settings:get-export'),
    setExportSettings: (patch) => ipcRenderer.invoke('settings:set-export', patch),
    chooseExportFolder: () => ipcRenderer.invoke('settings:choose-export-folder'),
    getAutoUpdate: () => ipcRenderer.invoke('settings:get-auto-update'),
    setAutoUpdate: (enabled) => ipcRenderer.invoke('settings:set-auto-update', enabled),
    getLoginItem: () => ipcRenderer.invoke('settings:get-login-item'),
    setLoginItem: (enabled) => ipcRenderer.invoke('settings:set-login-item', enabled),

    // Listeners
    onNavigate: (callback) => ipcRenderer.on('preferences:navigate', callback),
    removeOnNavigate: (callback) => ipcRenderer.removeListener('preferences:navigate', callback),
    onShortcutsUpdated: (callback) => ipcRenderer.on('shortcuts-updated', callback),
    removeOnShortcutsUpdated: (callback) => ipcRenderer.removeListener('shortcuts-updated', callback),
    onSettingsUpdated: (callback) => ipcRenderer.on('settings-updated', callback),
    removeOnSettingsUpdated: (callback) => ipcRenderer.removeListener('settings-updated', callback),
    onContentProtectionChanged: (callback) => ipcRenderer.on('content-protection-changed', callback),
    removeOnContentProtectionChanged: (callback) => ipcRenderer.removeListener('content-protection-changed', callback),
    onModelStateUpdated: (callback) => ipcRenderer.on('model-state:updated', callback),
    removeOnModelStateUpdated: (callback) => ipcRenderer.removeListener('model-state:updated', callback),
    onLocalAIInstallProgress: (callback) => ipcRenderer.on('localai:install-progress', callback),
    removeOnLocalAIInstallProgress: (callback) => ipcRenderer.removeListener('localai:install-progress', callback),
    onPresetsUpdated: (callback) => ipcRenderer.on('presets-updated', callback),
    removeOnPresetsUpdated: (callback) => ipcRenderer.removeListener('presets-updated', callback),
  },

  // src/ui/app/content.html inline scripts
  content: {
    // Listeners
    onSettingsWindowHideAnimation: (callback) => ipcRenderer.on('settings-window-hide-animation', callback),
    removeOnSettingsWindowHideAnimation: (callback) => ipcRenderer.removeListener('settings-window-hide-animation', callback),    
  },

  // src/ui/listen/audioCore/listenCapture.js
  listenCapture: {
    // Audio Management
    sendMicAudioContent: (data) => ipcRenderer.invoke('listen:sendMicAudio', data),
    sendSystemAudioContent: (data) => ipcRenderer.invoke('listen:sendSystemAudio', data),
    startMacosSystemAudio: () => ipcRenderer.invoke('listen:startMacosSystemAudio'),
    stopMacosSystemAudio: () => ipcRenderer.invoke('listen:stopMacosSystemAudio'),
    
    // Session Management
    isSessionActive: () => ipcRenderer.invoke('listen:isSessionActive'),
    
    // Listeners
    onSystemAudioData: (callback) => ipcRenderer.on('system-audio-data', callback),
    removeOnSystemAudioData: (callback) => ipcRenderer.removeListener('system-audio-data', callback)
  },

  // src/ui/listen/audioCore/renderer.js
  renderer: {
    // Listeners
    onChangeListenCaptureState: (callback) => ipcRenderer.on('change-listen-capture-state', callback),
    removeOnChangeListenCaptureState: (callback) => ipcRenderer.removeListener('change-listen-capture-state', callback)
  }
});
