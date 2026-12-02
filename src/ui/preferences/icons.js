import { svg } from '../assets/lit-core-2.7.4.min.js';

/**
 * Line icons (lucide, ISC licence) drawn at one stroke. `icon(name, size)`
 * returns an inline <svg> that takes `currentColor`.
 */
const PATHS = {
    gear: svg`<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>`,
    cpu: svg`<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>`,
    sliders: svg`<path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4"/>`,
    keyboard: svg`<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10"/>`,
    key: svg`<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/>`,
    info: svg`<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>`,
    download: svg`<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>`,
    eye: svg`<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>`,
    power: svg`<path d="M12 2v10M18.4 6.6a9 9 0 1 1-12.77.04"/>`,
    monitorOff: svg`<path d="M17 17H4a2 2 0 0 1-2-2V5c0-1.5 1-2 1-2M22 15V5a2 2 0 0 0-2-2H9M8 21h8M12 17v4M2 2l20 20"/>`,
    refresh: svg`<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5"/>`,
    search: svg`<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>`,
    chevronLeft: svg`<path d="m15 18-6-6 6-6"/>`,
    chevronRight: svg`<path d="m9 18 6-6-6-6"/>`,
    chevronDown: svg`<path d="m6 9 6 6 6-6"/>`,
    reset: svg`<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5"/>`,
    external: svg`<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>`,
    // per-action icons for the shortcuts table
    appWindow: svg`<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4M2 8h20M6 4v4"/>`,
    messageCircle: svg`<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>`,
    messagePlus: svg`<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6M9 10h6"/>`,
    mic: svg`<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3"/>`,
    squareUp: svg`<rect width="18" height="18" x="3" y="3" rx="2"/><path d="m16 12-4-4-4 4M12 16V8"/>`,
    squareDown: svg`<rect width="18" height="18" x="3" y="3" rx="2"/><path d="m8 12 4 4 4-4M12 8v8"/>`,
    squareLeft: svg`<rect width="18" height="18" x="3" y="3" rx="2"/><path d="m12 8-4 4 4 4M16 12H8"/>`,
    squareRight: svg`<rect width="18" height="18" x="3" y="3" rx="2"/><path d="m12 16 4-4-4-4M8 12h8"/>`,
    scrollUp: svg`<path d="m18 9-6-6-6 6M12 3v14M5 21h14"/>`,
    scrollDown: svg`<path d="M12 17V3M6 11l6 6 6-6M19 21H5"/>`,
    command: svg`<path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"/>`,
    camera: svg`<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>`,
    pointer: svg`<path d="M14 4.1 12 6M5.1 8-2.9-.8M6 12l-1.9 2M7.2 2.2 8 5.1M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z"/>`,
    epsilon: svg`<path d="M16.5 7.5c-1-1.2-2.4-1.8-4.1-1.8-3 0-5.4 1.6-5.4 3.6 0 1.6 1.5 2.5 3.6 2.7h2.6M16.5 16.5c-1 1.2-2.4 1.8-4.1 1.8-3.1 0-5.6-1.6-5.6-3.6 0-1.4 1.2-2.4 3.1-2.7"/>`,
    cloud: svg`<path d="M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 1 1 0 9Z"/>`,
    laptop: svg`<path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.3 2a1 1 0 0 1-.9 1.5H3.6a1 1 0 0 1-.9-1.5L4 16"/>`,
    check: svg`<path d="M20 6 9 17l-5-5"/>`,
};

/**
 * Solid glyphs for the sidebar tiles, where the reference draws filled
 * white marks on coloured squares. Same names as the outline set.
 */
const FILLED = {
    gear: svg`<path fill="currentColor" stroke="none" d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6a.5.5 0 0 0 .1-.7l-2-3.4a.5.5 0 0 0-.6-.2l-2.5 1a7.3 7.3 0 0 0-1.7-1l-.4-2.6a.5.5 0 0 0-.5-.5h-4a.5.5 0 0 0-.5.4l-.4 2.7a7.3 7.3 0 0 0-1.7 1l-2.5-1a.5.5 0 0 0-.6.2l-2 3.4a.5.5 0 0 0 .1.7L4.6 11a7.6 7.6 0 0 0 0 2l-2.1 1.6a.5.5 0 0 0-.1.7l2 3.4c.1.2.4.3.6.2l2.5-1a7.3 7.3 0 0 0 1.7 1l.4 2.6c0 .3.2.5.5.5h4c.2 0 .5-.2.5-.4l.4-2.7a7.3 7.3 0 0 0 1.7-1l2.5 1c.2.1.5 0 .6-.2l2-3.4a.5.5 0 0 0-.1-.7L19.4 13ZM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z"/>`,
    cpu: svg`<path fill="currentColor" stroke="none" d="M9 2h2v2h2V2h2v2h1a3 3 0 0 1 3 3v1h2v2h-2v2h2v2h-2v1a3 3 0 0 1-3 3h-1v2h-2v-2h-2v2H9v-2H8a3 3 0 0 1-3-3v-1H3v-2h2v-2H3V8h2V7a3 3 0 0 1 3-3h1V2Zm0 7v6h6V9H9Z"/>`,
    sliders: svg`<path fill="currentColor" stroke="none" d="M3 5h8v2H3V5Zm11 0h7v2h-7V5ZM3 11h4v2H3v-2Zm7 0h11v2H10v-2ZM3 17h9v2H3v-2Zm12 0h6v2h-6v-2Z"/><rect fill="currentColor" stroke="none" x="12" y="3" width="3" height="6" rx="1"/><rect fill="currentColor" stroke="none" x="7" y="9" width="3" height="6" rx="1"/><rect fill="currentColor" stroke="none" x="14" y="15" width="3" height="6" rx="1"/>`,
    keyboard: svg`<path fill="currentColor" stroke="none" d="M4 5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H4Zm2 3h2v2H6V8Zm4 0h2v2h-2V8Zm4 0h2v2h-2V8Zm-7 4h2v2H7v-2Zm4 0h2v2h-2v-2Zm4 0h2v2h-2v-2ZM7 15h10v2H7v-2Z"/>`,
    key: svg`<path fill="currentColor" stroke="none" d="M15.5 2a6.5 6.5 0 0 0-6.2 8.4l-6.8 6.8A1.5 1.5 0 0 0 2 18.3V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1h1a1 1 0 0 0 1-1v-1h1a1 1 0 0 0 1-1v-1.2l2.6-2.6A6.5 6.5 0 1 0 15.5 2Zm1 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z"/>`,
    info: svg`<path fill="currentColor" stroke="none" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 15h-2v-6h2v6Zm0-8h-2V7h2v2Z"/>`,
};

export function filledIcon(name, size = 14) {
    const paths = FILLED[name] || PATHS[name] || PATHS.keyboard;
    return svg`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

/** Icon for a shortcut action id. Falls back to the keyboard glyph. */
export const ACTION_ICONS = {
    toggleVisibility: 'appWindow',
    nextStep: 'messageCircle',
    newChat: 'messagePlus',
    toggleSettings: 'gear',
    toggleListen: 'mic',
    moveUp: 'squareUp',
    moveDown: 'squareDown',
    moveLeft: 'squareLeft',
    moveRight: 'squareRight',
    scrollUp: 'scrollUp',
    scrollDown: 'scrollDown',
    togglePalette: 'command',
    manualScreenshot: 'camera',
    previousResponse: 'chevronLeft',
    nextResponse: 'chevronRight',
    toggleAutoHide: 'monitorOff',
    toggleClickThrough: 'pointer',
};

export function icon(name, size = 16) {
    const paths = PATHS[name] || PATHS.keyboard;
    return svg`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}
