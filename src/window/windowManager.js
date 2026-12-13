const { BrowserWindow, globalShortcut, screen, app, shell } = require('electron');

// DevTools draws a "W × H" size overlay on every window resize. Opt in with EPSILON_DEVTOOLS=1.
const DEVTOOLS_ENABLED = !app.isPackaged && process.env.EPSILON_DEVTOOLS === '1';
const WindowLayoutManager = require('./windowLayoutManager');
const SmoothMovementManager = require('./smoothMovementManager');
const path = require('node:path');
const os = require('os');
const shortcutsService = require('../features/shortcuts/shortcutsService');
const internalBridge = require('../bridge/internalBridge');
const permissionRepository = require('../features/common/repositories/permission');

/* ────────────────[ GLASS BYPASS ]─────────────── */
let liquidGlass;
const isLiquidGlassSupported = () => {
    if (process.platform !== 'darwin') {
        return false;
    }
    const majorVersion = parseInt(os.release().split('.')[0], 10);
    // return majorVersion >= 25; // macOS 26+ (Darwin 25+)
    return majorVersion >= 26; // See you soon!
};
let shouldUseLiquidGlass = isLiquidGlassSupported();
if (shouldUseLiquidGlass) {
    try {
        liquidGlass = require('electron-liquid-glass');
    } catch (e) {
        console.warn('Could not load optional dependency "electron-liquid-glass". The feature will be disabled.');
        shouldUseLiquidGlass = false;
    }
}
/* ────────────────[ GLASS BYPASS ]─────────────── */

let isContentProtectionOn = true;
let lastVisibleWindows = new Set(['header']);

let currentHeaderState = 'apikey';
const windowPool = new Map();


let layoutManager = null;
let movementManager = null;


function updateChildWindowLayouts(animated = true) {
    // if (movementManager.isAnimating) return;

    const visibleWindows = {};
    const listenWin = windowPool.get('listen');
    if (listenWin && !listenWin.isDestroyed() && listenWin.isVisible()) {
        visibleWindows.listen = true;
    }

    if (Object.keys(visibleWindows).length === 0) return;

    const newLayout = layoutManager.calculateFeatureWindowLayout(visibleWindows);
    movementManager.animateLayout(newLayout, animated);
}

let isQuitting = false;
app.on('before-quit', () => { isQuitting = true; });

/** Show the Preferences window and, when given, navigate it to a page id. */
const openPreferences = async (page) => {
    const win = await ensureFeatureWindow('preferences');
    if (!win) {
        console.warn('[WindowManager] openPreferences: window could not be created.');
        return { success: false, error: 'Preferences window is not available' };
    }
    if (page) win.webContents.send('preferences:navigate', page);
    internalBridge.emit('window:requestVisibility', { name: 'preferences', visible: true });
    return { success: true };
};

const closePreferences = () => {
    internalBridge.emit('window:requestVisibility', { name: 'preferences', visible: false });
    return { success: true };
};

// Set when the overlay was put away to make room for Preferences, so closing
// Preferences by any route (Back to chat, the red light, Cmd+W) brings it back.
let overlayHiddenForPreferences = false;

/** The composer's logo: put the chat away and open Preferences in its place. */
const openPreferencesFromOverlay = async (page) => {
    const header = windowPool.get('header');
    if (header && !header.isDestroyed() && header.isVisible()) {
        overlayHiddenForPreferences = true;
        await shortcutsService.setAllWindowsVisibility(false);
    }
    return openPreferences(page);
};

/** Preferences' "Back to chat": close Preferences and bring the overlay back. */
const returnToChat = async () => {
    closePreferences();
    return { success: true };
};

const restoreOverlayAfterPreferences = async () => {
    if (!overlayHiddenForPreferences) return;
    overlayHiddenForPreferences = false;
    await shortcutsService.setAllWindowsVisibility(true);
};

const togglePreferences = () => {
    const win = windowPool.get('preferences');
    const visible = win && !win.isDestroyed() && win.isVisible() && win.isFocused();
    return visible ? closePreferences() : openPreferences();
};

const moveWindowStep = (direction) => {
    internalBridge.emit('window:moveStep', { direction });
};

const resizeHeaderWindow = ({ width, height, duration }) => {
    internalBridge.emit('window:resizeHeaderWindow', { width, height, duration });
};

const handleHeaderAnimationFinished = (state) => {
    internalBridge.emit('window:headerAnimationFinished', state);
};

const getHeaderPosition = () => {
    return new Promise((resolve) => {
        internalBridge.emit('window:getHeaderPosition', (position) => {
            resolve(position);
        });
    });
};

const moveHeaderTo = (newX, newY) => {
    internalBridge.emit('window:moveHeaderTo', { newX, newY });
};

const adjustWindowHeight = (winName, targetHeight) => {
    internalBridge.emit('window:adjustWindowHeight', { winName, targetHeight });
};


function setupWindowController(windowPool, layoutManager, movementManager) {
    internalBridge.on('window:requestVisibility', ({ name, visible }) => {
        handleWindowVisibilityRequest(windowPool, layoutManager, movementManager, name, visible);
    });
    internalBridge.on('window:requestToggleAllWindowsVisibility', ({ targetVisibility }) => {
        changeAllWindowsVisibility(windowPool, targetVisibility);
    });
    internalBridge.on('window:moveToDisplay', ({ displayId }) => {
        // movementManager.moveToDisplay(displayId);
        const header = windowPool.get('header');
        if (header) {
            const newPosition = layoutManager.calculateNewPositionForDisplay(header, displayId);
            if (newPosition) {
                movementManager.animateWindowPosition(header, newPosition, {
                    onComplete: () => updateChildWindowLayouts(true)
                });
            }
        }
    });
    internalBridge.on('window:moveToEdge', ({ direction }) => {
        const header = windowPool.get('header');
        if (header) {
            const newPosition = layoutManager.calculateEdgePosition(header, direction);
            movementManager.animateWindowPosition(header, newPosition, { 
                onComplete: () => updateChildWindowLayouts(true) 
            });
        }
    });

    internalBridge.on('window:moveStep', ({ direction }) => {
        const header = windowPool.get('header');
        if (header) { 
            const newHeaderPosition = layoutManager.calculateStepMovePosition(header, direction);
            if (!newHeaderPosition) return;
    
            const futureHeaderBounds = { ...header.getBounds(), ...newHeaderPosition };
            const visibleWindows = {};
            const listenWin = windowPool.get('listen');
            if (listenWin && !listenWin.isDestroyed() && listenWin.isVisible()) {
                visibleWindows.listen = true;
            }

            const newChildLayout = layoutManager.calculateFeatureWindowLayout(visibleWindows, futureHeaderBounds);
    
            movementManager.animateWindowPosition(header, newHeaderPosition);
            movementManager.animateLayout(newChildLayout);
        }
    });

    internalBridge.on('window:resizeHeaderWindow', ({ width, height, duration }) => {
        const header = windowPool.get('header');
        if (!header || header.isDestroyed()) return;

        const newHeaderBounds = layoutManager.calculateHeaderResize(header, { width, height });
        
        header.setResizable(true);

        movementManager.animateWindowBounds(header, newHeaderBounds, {
            duration: Number.isFinite(duration) ? Math.max(0, Math.min(duration, 500)) : 300,
            onComplete: () => {
                header.setResizable(false);
                updateChildWindowLayouts(true);
            }
        });
    });
    internalBridge.on('window:headerAnimationFinished', (state) => {
        const header = windowPool.get('header');
        if (!header || header.isDestroyed()) return;

        if (state === 'hidden') {
            header.hide();
        } else if (state === 'visible') {
            updateChildWindowLayouts(false);
        }
    });
    internalBridge.on('window:getHeaderPosition', (reply) => {
        const header = windowPool.get('header');
        if (header && !header.isDestroyed()) {
            reply(header.getBounds());
        } else {
            reply({ x: 0, y: 0, width: 0, height: 0 });
        }
    });
    internalBridge.on('window:moveHeaderTo', ({ newX, newY }) => {
        const header = windowPool.get('header');
        if (header) {
            const newPosition = layoutManager.calculateClampedPosition(header, { x: newX, y: newY });
            header.setPosition(newPosition.x, newPosition.y);
        }
    });
    internalBridge.on('window:adjustWindowHeight', ({ winName, targetHeight }) => {
        console.log(`[Layout Debug] adjustWindowHeight: targetHeight=${targetHeight}`);
        const senderWindow = windowPool.get(winName);
        if (senderWindow) {
            const newBounds = layoutManager.calculateWindowHeightAdjustment(senderWindow, targetHeight);
            
            const wasResizable = senderWindow.isResizable();
            if (!wasResizable) senderWindow.setResizable(true);

            movementManager.animateWindowBounds(senderWindow, newBounds, {
                onComplete: () => {
                    if (!wasResizable) senderWindow.setResizable(false);
                    updateChildWindowLayouts(true);
                }
            });
        }
    });
}

function changeAllWindowsVisibility(windowPool, targetVisibility) {
    const header = windowPool.get('header');
    if (!header) return;

    if (typeof targetVisibility === 'boolean' &&
        header.isVisible() === targetVisibility) {
        return;
    }
  
    if (header.isVisible()) {
      lastVisibleWindows.clear();
  
      windowPool.forEach((win, name) => {
        if (win && !win.isDestroyed() && win.isVisible()) {
          lastVisibleWindows.add(name);
        }
      });
  
      lastVisibleWindows.forEach(name => {
        if (name === 'header') return;
        const win = windowPool.get(name);
        if (win && !win.isDestroyed()) win.hide();
      });
      header.hide();
  
      return;
    }
  
    lastVisibleWindows.forEach(name => {
      const win = windowPool.get(name);
      if (win && !win.isDestroyed())
        win.show();
    });
  }

/**
 * 
 * @param {Map<string, BrowserWindow>} windowPool
 * @param {WindowLayoutManager} layoutManager 
 * @param {SmoothMovementManager} movementManager
 * @param {'listen' | 'ask' | 'palette' | 'preferences'} name 
 * @param {boolean} shouldBeVisible 
 */
async function handleWindowVisibilityRequest(windowPool, layoutManager, movementManager, name, shouldBeVisible) {
    console.log(`[WindowManager] Request: set '${name}' visibility to ${shouldBeVisible}`);
    let win = windowPool.get(name);

    if (shouldBeVisible) {
        win = await ensureFeatureWindow(name);
        if (!win) {
            console.warn(`[WindowManager] Window '${name}' could not be created.`);
            return;
        }
    } else if (!win || win.isDestroyed()) {
        return;
    }

    if (win.isVisible() === shouldBeVisible) {
        console.log(`[WindowManager] Window '${name}' is already in the desired state.`);
        return;
    }

    const disableClicks = (selectedWindow) => {
        for (const [name, win] of windowPool) {
            if (win !== selectedWindow && !win.isDestroyed()) {
                win.setIgnoreMouseEvents(true, { forward: true });
            }
        }
    };

    const restoreClicks = () => {
        for (const [, win] of windowPool) {
            if (!win.isDestroyed()) win.setIgnoreMouseEvents(false);
        }
    };

    if (name === 'palette') {
        if (shouldBeVisible) {
            const bounds = layoutManager.calculatePaletteWindowPosition();
            if (bounds) win.setBounds(bounds);
            if (process.platform === 'darwin') win.setAlwaysOnTop(true, 'screen-saver');
            else win.setAlwaysOnTop(true);
            win.show();
            win.focus();
        } else {
            if (process.platform === 'darwin') win.setAlwaysOnTop(false, 'screen-saver');
            else win.setAlwaysOnTop(false);
            win.hide();
            scheduleIdleDestroy(name);
        }
        return;
    }

    if (name === 'preferences') {
        if (shouldBeVisible) {
            if (!win.isVisible()) win.center();
            win.show();
            win.focus();
        } else {
            if (shortcutsService.capturing) shortcutsService.endCapture();
            win.hide();
            scheduleIdleDestroy(name);
            restoreOverlayAfterPreferences();
        }
        return;
    }

    if (name === 'listen' || name === 'ask') {
        const win = windowPool.get(name);
        const otherName = name === 'listen' ? 'ask' : 'listen';
        const otherWin = windowPool.get(otherName);
        const isOtherWinVisible = otherWin && !otherWin.isDestroyed() && otherWin.isVisible();
        
        const ANIM_OFFSET_X = 50;
        const ANIM_OFFSET_Y = 20;

        const finalVisibility = {
            listen: (name === 'listen' && shouldBeVisible) || (otherName === 'listen' && isOtherWinVisible),
            ask: (name === 'ask' && shouldBeVisible) || (otherName === 'ask' && isOtherWinVisible),
        };
        if (!shouldBeVisible) {
            finalVisibility[name] = false;
        }

        const targetLayout = layoutManager.calculateFeatureWindowLayout(finalVisibility);

        if (shouldBeVisible) {
            if (!win) return;
            const targetBounds = targetLayout[name];
            if (!targetBounds) return;

            const startPos = { ...targetBounds };
            if (name === 'listen') startPos.x -= ANIM_OFFSET_X;
            else if (name === 'ask') startPos.y -= ANIM_OFFSET_Y;

            win.setOpacity(0);
            win.setBounds(startPos);
            win.show();

            movementManager.fade(win, { to: 1 });
            movementManager.animateLayout(targetLayout);

        } else {
            if (!win || !win.isVisible()) return;

            const currentBounds = win.getBounds();
            const targetPos = { ...currentBounds };
            if (name === 'listen') targetPos.x -= ANIM_OFFSET_X;
            else if (name === 'ask') targetPos.y -= ANIM_OFFSET_Y;

            movementManager.fade(win, { to: 0, onComplete: () => win.hide() });
            movementManager.animateWindowPosition(win, targetPos);
            scheduleIdleDestroy(name);
            
            // 다른 창들도 새 레이아웃으로 애니메이션
            const otherWindowsLayout = { ...targetLayout };
            delete otherWindowsLayout[name];
            movementManager.animateLayout(otherWindowsLayout);
        }
    }
}


/**
 * Apply capture protection to every window and tell every renderer, so the
 * header's eye toggle and the Preferences switch never disagree. Windows
 * created later read `isContentProtectionOn` when they are built.
 */
const setContentProtection = (status) => {
    isContentProtectionOn = Boolean(status);
    console.log(`[Protection] Content protection toggled to: ${isContentProtectionOn}`);
    windowPool.forEach(win => {
        if (win && !win.isDestroyed()) {
            win.setContentProtection(isContentProtectionOn);
            try { win.webContents.send('content-protection-changed', isContentProtectionOn); } catch (e) { /* closing */ }
        }
    });
    return isContentProtectionOn;
};

const getContentProtectionStatus = () => isContentProtectionOn;

const toggleContentProtection = () => {
    const newStatus = !getContentProtectionStatus();
    setContentProtection(newStatus);
    return newStatus;
};


const openLoginPage = () => {
    const webUrl = process.env.EPSILON_WEB_URL || 'http://localhost:3000';
    const personalizeUrl = `${webUrl}/personalize?desktop=true`;
    shell.openExternal(personalizeUrl);
    console.log('Opening personalization page:', personalizeUrl);
};

/** The History action: the local activity view in the bundled web app. */
const openActivityPage = () => {
    const webUrl = process.env.EPSILON_WEB_URL || 'http://localhost:3000';
    const activityUrl = `${webUrl}/activity?desktop=true`;
    shell.openExternal(activityUrl);
    console.log('Opening activity page:', activityUrl);
    return { success: true };
};


function createFeatureWindows(header, namesToCreate) {
    // if (windowPool.has('listen')) return;

    const commonChildOptions = {
        parent: header,
        show: false,
        frame: false,
        transparent: true,
        vibrancy: false,
        hasShadow: false,
        skipTaskbar: true,
        hiddenInMissionControl: true,
        resizable: false,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path.join(__dirname, '../preload.js'),
        },
    };

    const createFeatureWindow = (name) => {
        if (windowPool.has(name)) return;
        
        switch (name) {
            case 'listen': {
                const listen = new BrowserWindow({
                    ...commonChildOptions, width:400,minWidth:400,maxWidth:900,
                    maxHeight:900,
                });
                listen.setContentProtection(isContentProtectionOn);
                listen.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true});
                if (process.platform === 'darwin') {
                    listen.setWindowButtonVisibility(false);
                }
                const listenLoadOptions = { query: { view: 'listen' } };
                if (!shouldUseLiquidGlass) {
                    listen.loadFile(path.join(__dirname, '../ui/app/content.html'), listenLoadOptions);
                }
                else {
                    listenLoadOptions.query.glass = 'true';
                    listen.loadFile(path.join(__dirname, '../ui/app/content.html'), listenLoadOptions);
                    listen.webContents.once('did-finish-load', () => {
                        const viewId = liquidGlass.addView(listen.getNativeWindowHandle());
                        if (viewId !== -1) {
                            liquidGlass.unstable_setVariant(viewId, liquidGlass.GlassMaterialVariant.bubbles);
                            // liquidGlass.unstable_setScrim(viewId, 1);
                            // liquidGlass.unstable_setSubdued(viewId, 1);
                        }
                    });
                }
                if (DEVTOOLS_ENABLED) {
                    listen.webContents.openDevTools({ mode: 'detach' });
                }
                windowPool.set('listen', listen);
                break;
            }

            case 'palette': {
                const palette = new BrowserWindow({ ...commonChildOptions, width: 320, height: 380, parent: undefined, alwaysOnTop: true });
                palette.setContentProtection(isContentProtectionOn);
                palette.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
                if (process.platform === 'darwin') {
                    palette.setWindowButtonVisibility(false);
                }
                const paletteLoadOptions = { query: { view: 'palette' } };
                if (shouldUseLiquidGlass) paletteLoadOptions.query.glass = 'true';
                palette.loadFile(path.join(__dirname, '../ui/app/content.html'), paletteLoadOptions).catch(console.error);
                if (shouldUseLiquidGlass) {
                    palette.webContents.once('did-finish-load', () => {
                        const viewId = liquidGlass.addView(palette.getNativeWindowHandle());
                        if (viewId !== -1) liquidGlass.unstable_setVariant(viewId, liquidGlass.GlassMaterialVariant.bubbles);
                    });
                }
                // Keyboard-driven: losing focus means the user moved on, so close it.
                palette.on('blur', () => {
                    if (palette.isVisible()) internalBridge.emit('window:requestVisibility', { name: 'palette', visible: false });
                });
                windowPool.set('palette', palette);
                break;
            }

            case 'preferences': {
                // The reference at 2x is 861x679; the sidebar needs its gutter, hence 900.
                const preferences = new BrowserWindow({
                    width: 900,
                    height: 680,
                    minWidth: 820,
                    minHeight: 560,
                    show: false,
                    frame: true,
                    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
                    trafficLightPosition: { x: 20, y: 22 },
                    transparent: false,
                    backgroundColor: '#272424',
                    resizable: true,
                    fullscreenable: false,
                    alwaysOnTop: false,
                    skipTaskbar: false,
                    parent: undefined,
                    title: 'Epsilon Preferences',
                    webPreferences: { ...commonChildOptions.webPreferences },
                });
                preferences.setContentProtection(isContentProtectionOn);
                preferences.setMenuBarVisibility(false);
                // The overlay lives on every Space; its preferences follow it.
                preferences.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
                // The red light hides the window; the app keeps its state.
                preferences.on('close', (e) => {
                    if (isQuitting) return;
                    e.preventDefault();
                    internalBridge.emit('window:requestVisibility', { name: 'preferences', visible: false });
                });
                const prefsLoadOptions = { query: { view: 'preferences' } };
                preferences.loadFile(path.join(__dirname, '../ui/app/content.html'), prefsLoadOptions).catch(console.error);
                windowPool.set('preferences', preferences);
                if (DEVTOOLS_ENABLED) {
                    preferences.webContents.openDevTools({ mode: 'detach' });
                }
                break;
            }
        }
    };

    if (Array.isArray(namesToCreate)) {
        namesToCreate.forEach(name => createFeatureWindow(name));
    } else if (typeof namesToCreate === 'string') {
        createFeatureWindow(namesToCreate);
    } else {
        createFeatureWindow('listen');
        createFeatureWindow('preferences');
        createFeatureWindow('palette');
    }
}

function destroyFeatureWindows() {
    const featureWindows = ['listen','ask','preferences','palette'];
    featureWindows.forEach(name=>{
        cancelIdleDestroy(name);
        const win = windowPool.get(name);
        if (win && !win.isDestroyed()) win.destroy();
        windowPool.delete(name);
    });
}

/* ────────────────[ FEATURE WINDOW LIFECYCLE ]───────────────
 * Feature windows (listen, preferences, palette) are created the first time
 * they are shown and destroyed a while after they are hidden. Each renderer
 * costs ~80 MB whether or not it is on screen (docs/perf/README.md), and most
 * of the day none of them is. The delay keeps a quick reopen instant.
 */
const IDLE_DESTROY_MS = Number(process.env.EPSILON_IDLE_DESTROY_MS) || 30 * 1000;
const idleDestroyTimers = new Map();
const pendingLoads = new Map();

function cancelIdleDestroy(name) {
    const timer = idleDestroyTimers.get(name);
    if (timer) {
        clearTimeout(timer);
        idleDestroyTimers.delete(name);
    }
}

/** Destroy `name` once it has been hidden for IDLE_DESTROY_MS, unless it is busy. */
function scheduleIdleDestroy(name) {
    cancelIdleDestroy(name);
    idleDestroyTimers.set(name, setTimeout(() => {
        idleDestroyTimers.delete(name);
        const win = windowPool.get(name);
        if (!win || win.isDestroyed() || win.isVisible()) return;
        if (name === 'listen') {
            // The listen renderer owns audio capture; a hidden-but-live session keeps it.
            const listenService = require('../features/listen/listenService');
            if (listenService.isSessionActive()) return;
        }
        console.log(`[WindowManager] '${name}' hidden for ${IDLE_DESTROY_MS / 1000}s, releasing its renderer`);
        win.destroy();
        if (windowPool.get(name) === win) windowPool.delete(name);
    }, IDLE_DESTROY_MS));
}

/**
 * The window for `name`, created if needed, resolved once its page has loaded
 * so a message sent to it right after is not lost. Resolves null before the
 * header exists.
 * @returns {Promise<BrowserWindow|null>}
 */
function ensureFeatureWindow(name) {
    cancelIdleDestroy(name);
    const existing = windowPool.get(name);
    if (existing && !existing.isDestroyed()) {
        return pendingLoads.get(name) || Promise.resolve(existing);
    }
    windowPool.delete(name);
    const header = windowPool.get('header');
    if (!header || header.isDestroyed()) return Promise.resolve(null);

    createFeatureWindows(header, name);
    const win = windowPool.get(name);
    if (!win) return Promise.resolve(null);

    const loaded = new Promise(resolve => {
        win.webContents.once('did-finish-load', () => {
            pendingLoads.delete(name);
            resolve(win);
        });
    });
    pendingLoads.set(name, loaded);
    win.on('closed', () => {
        pendingLoads.delete(name);
        if (windowPool.get(name) === win) windowPool.delete(name);
    });
    return loaded;
}



function getCurrentDisplay(window) {
    if (!window || window.isDestroyed()) return screen.getPrimaryDisplay();

    const windowBounds = window.getBounds();
    const windowCenter = {
        x: windowBounds.x + windowBounds.width / 2,
        y: windowBounds.y + windowBounds.height / 2,
    };

    return screen.getDisplayNearestPoint(windowCenter);
}



// The composer header: two bands, 56 + 48 tall, at the reference's 2x scale.
// HeaderController resizes to the same numbers when it shows the main header.
const HEADER_HEIGHT        = 104;
const DEFAULT_WINDOW_WIDTH = 692;

function createWindows() {

    const primaryDisplay = screen.getPrimaryDisplay();
    const { y: workAreaY, width: screenWidth } = primaryDisplay.workArea;

    const initialX = Math.round((screenWidth - DEFAULT_WINDOW_WIDTH) / 2);
    const initialY = workAreaY + 21;
        
    const header = new BrowserWindow({
        width: DEFAULT_WINDOW_WIDTH,
        height: HEADER_HEIGHT,
        x: initialX,
        y: initialY,
        frame: false,
        transparent: true,
        vibrancy: false,
        hasShadow: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        hiddenInMissionControl: true,
        resizable: false,
        focusable: true,
        acceptFirstMouse: true,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path.join(__dirname, '../preload.js'),
            backgroundThrottling: false,
            webSecurity: false,
            enableRemoteModule: false,
            // Ensure proper rendering and prevent pixelation
            experimentalFeatures: false,
        },
        // Prevent pixelation and ensure proper rendering
        useContentSize: true,
        disableAutoHideCursor: true,
    });
    if (process.platform === 'darwin') {
        header.setWindowButtonVisibility(false);
    }
    const headerLoadOptions = {};
    if (!shouldUseLiquidGlass) {
        header.loadFile(path.join(__dirname, '../ui/app/header.html'), headerLoadOptions);
    }
    else {
        headerLoadOptions.query = { glass: 'true' };
        header.loadFile(path.join(__dirname, '../ui/app/header.html'), headerLoadOptions);
        header.webContents.once('did-finish-load', () => {
            const viewId = liquidGlass.addView(header.getNativeWindowHandle());
            if (viewId !== -1) {
                liquidGlass.unstable_setVariant(viewId, liquidGlass.GlassMaterialVariant.bubbles);
                // liquidGlass.unstable_setScrim(viewId, 1); 
                // liquidGlass.unstable_setSubdued(viewId, 1);
            }
        });
    }
    windowPool.set('header', header);
    layoutManager = new WindowLayoutManager(windowPool);
    movementManager = new SmoothMovementManager(windowPool);


    header.on('moved', () => {
        if (movementManager.isAnimating) {
            return;
        }
        updateChildWindowLayouts(false);
    });

    header.webContents.once('dom-ready', () => {
        shortcutsService.initialize(windowPool);
        shortcutsService.registerShortcuts();
    });

    setupIpcHandlers(windowPool, layoutManager);
    setupWindowController(windowPool, layoutManager, movementManager);

    // Feature windows are created on first show; see ensureFeatureWindow.

    header.setContentProtection(isContentProtectionOn);
    header.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    
    // Open DevTools in development
    if (DEVTOOLS_ENABLED) {
        header.webContents.openDevTools({ mode: 'detach' });
    }

    header.on('focus', () => {
        console.log('[WindowManager] Header gained focus');
    });

    header.on('blur', () => {
        console.log('[WindowManager] Header lost focus');
    });

    header.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'mouseDown') {
            const target = input.target;
            if (target && (target.includes('input') || target.includes('apikey'))) {
                header.focus();
            }
        }
    });

    header.on('resize', () => updateChildWindowLayouts(false));

    return windowPool;
}


function setupIpcHandlers(windowPool, layoutManager) {
    screen.on('display-added', (event, newDisplay) => {
        console.log('[Display] New display added:', newDisplay.id);
    });

    screen.on('display-removed', (event, oldDisplay) => {
        console.log('[Display] Display removed:', oldDisplay.id);
        const header = windowPool.get('header');

        if (header && getCurrentDisplay(header).id === oldDisplay.id) {
            const primaryDisplay = screen.getPrimaryDisplay();
            const newPosition = layoutManager.calculateNewPositionForDisplay(header, primaryDisplay.id);
            if (newPosition) {
                // 복구 상황이므로 애니메이션 없이 즉시 이동
                header.setPosition(newPosition.x, newPosition.y, false);
                updateChildWindowLayouts(false);
            }
        }
    });

    screen.on('display-metrics-changed', (event, display, changedMetrics) => {
        // 레이아웃 업데이트 함수를 새 버전으로 호출
        updateChildWindowLayouts(false);
    });
}


const handleHeaderStateChanged = (state) => {
    console.log(`[WindowManager] Header state changed to: ${state}`);
    currentHeaderState = state;

    if (state !== 'main') {         // 'apikey' | 'permission'
        destroyFeatureWindows();
    }
    internalBridge.emit('reregister-shortcuts');
};


module.exports = {
    createWindows,
    ensureFeatureWindow,
    windowPool,
    toggleContentProtection,
    setContentProtection,
    resizeHeaderWindow,
    getContentProtectionStatus,
    openActivityPage,
    openPreferences,
    openPreferencesFromOverlay,
    returnToChat,
    closePreferences,
    togglePreferences,
    openLoginPage,
    moveWindowStep,
    handleHeaderStateChanged,
    handleHeaderAnimationFinished,
    getHeaderPosition,
    moveHeaderTo,
    adjustWindowHeight,
};