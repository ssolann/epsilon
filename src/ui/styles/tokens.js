import { css } from '../assets/lit-core-2.7.4.min.js';

/**
 * The overlay's shared design tokens: one graphite ramp, three text roles,
 * one accent, one live colour. The composer, the Ask panel, the listen
 * panel, the palette and the onboarding cards all read these, so they look
 * like one app. Preferences keeps its own warmer ramp for an opaque window.
 */
export const overlayTokens = css`
    :host {
        --font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
        --mono: "SF Mono", Menlo, Monaco, Consolas, monospace;
        --text: rgba(255, 255, 255, 0.92);
        --text-2: rgba(255, 255, 255, 0.56);
        --text-3: rgba(255, 255, 255, 0.36);
        --band-top: rgba(46, 46, 50, 0.74);
        --band-bottom: rgba(16, 16, 18, 0.84);
        --surface: rgba(255, 255, 255, 0.06);
        --hover: rgba(255, 255, 255, 0.08);
        --pressed: rgba(255, 255, 255, 0.12);
        --control: rgba(255, 255, 255, 0.10);
        --control-hover: rgba(255, 255, 255, 0.15);
        --hairline: rgba(255, 255, 255, 0.07);
        --accent: #0a84ff;
        --accent-soft: rgba(10, 132, 255, 0.25);
        --live: #30d158;
        --danger: #ff6961;
        --radius-shell: 16px;
        --radius-tile: 8px;
        --ease: cubic-bezier(0.2, 0.7, 0.2, 1);
        --fast: 120ms;
        font-family: var(--font);
        color: var(--text);
        -webkit-font-smoothing: antialiased;
    }
    *, *::before, *::after { box-sizing: border-box; }
    @media (prefers-reduced-transparency: reduce) {
        :host {
            --band-top: rgba(46, 46, 50, 0.96);
            --band-bottom: rgba(16, 16, 18, 0.98);
        }
    }
`;

/** A floating panel: the composer's bottom band as a surface, with the same corner and shadow. */
export const overlayPanel = css`
    .panel {
        background: var(--band-bottom);
        border-radius: var(--radius-shell);
        backdrop-filter: blur(24px) saturate(1.2);
        box-shadow: 0 1px 0 rgba(255, 255, 255, 0.06) inset, 0 8px 24px rgba(0, 0, 0, 0.28);
        overflow: hidden;
    }
    @media (prefers-reduced-transparency: reduce) { .panel { backdrop-filter: none; } }
    :host-context(body.has-glass) .panel { background: transparent !important; backdrop-filter: none !important; box-shadow: none !important; }
`;

/** Quiet controls shared by the panels. */
export const overlayControls = css`
    button {
        -webkit-app-region: no-drag;
        font: inherit;
        color: inherit;
        border: none;
        background: transparent;
        padding: 0;
        margin: 0;
        cursor: pointer;
        transition: background-color var(--fast) var(--ease), color var(--fast) var(--ease), opacity var(--fast) var(--ease);
    }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    button:disabled { cursor: default; opacity: 0.4; }
    .icon-button {
        display: grid;
        place-items: center;
        width: 28px;
        height: 28px;
        border-radius: var(--radius-tile);
        color: var(--text-2);
    }
    .icon-button:hover:not(:disabled) { background: var(--hover); color: var(--text); }
    .pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 28px;
        padding: 0 12px;
        border-radius: 14px;
        background: var(--control);
        color: var(--text);
        font-size: 13px;
        font-weight: 500;
        white-space: nowrap;
    }
    .pill:hover:not(:disabled) { background: var(--control-hover); }
    .pill.primary { background: var(--text); color: #111; }
    .pill.primary:hover:not(:disabled) { background: #fff; }
    .keycap {
        min-width: 20px;
        height: 20px;
        padding: 0 5px;
        border-radius: 5px;
        display: grid;
        place-items: center;
        background: var(--control);
        color: var(--text-2);
        font-size: 11px;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
    }
    .scroll { scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.18) transparent; }
    .scroll::-webkit-scrollbar { width: 8px; }
    .scroll::-webkit-scrollbar-thumb { background: rgba(255,255,255,.18); border-radius: 4px; border: 2px solid transparent; background-clip: padding-box; }
    @media (prefers-reduced-motion: reduce) { button { transition: none; } }
`;

/** Rendered markdown inside a panel, quiet and readable. */
export const overlayMarkdown = css`
    .markdown { font-size: 14px; line-height: 1.6; color: var(--text); user-select: text; cursor: text; }
    .markdown * { user-select: text; cursor: text; }
    .markdown p { margin: 0 0 10px; }
    .markdown p:last-child { margin-bottom: 0; }
    .markdown h1, .markdown h2, .markdown h3, .markdown h4 { margin: 16px 0 6px; font-weight: 600; line-height: 1.3; }
    .markdown h1 { font-size: 17px; } .markdown h2 { font-size: 16px; } .markdown h3, .markdown h4 { font-size: 15px; }
    .markdown ul, .markdown ol { margin: 6px 0 10px; padding-left: 22px; }
    .markdown li { margin: 3px 0; }
    .markdown code { font-family: var(--mono); font-size: 12.5px; background: var(--control); padding: 1px 5px; border-radius: 4px; }
    .markdown pre { margin: 10px 0; padding: 12px; border-radius: 8px; background: rgba(0, 0, 0, 0.35); overflow-x: auto; }
    .markdown pre code { background: transparent; padding: 0; white-space: pre; }
    .markdown blockquote { margin: 10px 0; padding: 4px 12px; border-left: 2px solid var(--text-3); color: var(--text-2); }
    .markdown a { color: var(--accent); text-decoration: none; }
    .markdown a:hover { text-decoration: underline; }
    .markdown table { border-collapse: collapse; margin: 10px 0; font-size: 13px; }
    .markdown th, .markdown td { padding: 4px 10px; border-bottom: 1px solid var(--hairline); text-align: left; }
    .markdown hr { border: none; border-top: 1px solid var(--hairline); margin: 12px 0; }
    .hljs-keyword { color: #c792ea; } .hljs-string { color: #c3e88d; } .hljs-comment { color: var(--text-3); }
    .hljs-number { color: #f78c6c; } .hljs-function, .hljs-title { color: #82aaff; } .hljs-attr { color: #ffcb6b; }
    .hljs-built_in, .hljs-variable { color: #89ddff; } .hljs-tag { color: #f07178; }
`;
