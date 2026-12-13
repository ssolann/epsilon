import { html, css, svg, LitElement, nothing } from '../assets/lit-core-2.7.4.min.js';
import { accelGlyphs } from '../../features/shortcuts/accelerator.js';
import { commandFor, afterResult, labelFor, initialStatus } from '../../features/listen/sessionButton.js';
import '../ask/AskView.js';

/** The one line of copy the composer owns. Both toggle states use it (epic 001, section 4). */
export const PROMPT_PLACEHOLDER = 'Ask or search anything';

/** Line icons, lucide at one stroke, taking `currentColor`. */
const ICON = {
    back: svg`<path d="M19 12H5m7-7-7 7 7 7"/>`,
    image: svg`<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>`,
    eye: svg`<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>`,
    eyeOff: svg`<path d="M10.7 5.1A10.4 10.4 0 0 1 12 5c7 0 10 7 10 7a13.6 13.6 0 0 1-1.9 2.8"/><path d="M14.1 14.1a3 3 0 1 1-4.2-4.2"/><path d="M6.6 6.6C3.6 8.4 2 12 2 12s3 7 10 7a10.3 10.3 0 0 0 5.4-1.6"/><path d="m2 2 20 20"/>`,
    modes: svg`<rect x="3" y="3" width="7.5" height="7.5" rx="2" fill="currentColor" stroke="none"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2" fill="currentColor" stroke="none"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor" stroke="none"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor" stroke="none"/>`,
    send: svg`<path d="M20 4v7a4 4 0 0 1-4 4H4"/><path d="m9 10-5 5 5 5"/>`,
    stop: svg`<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>`,
    down: svg`<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>`,
    epsilon: svg`<circle cx="12" cy="12" r="9.5"/><path d="M15.6 8.6c-.8-.9-1.9-1.4-3.2-1.4-2.4 0-4.2 1.2-4.2 2.8 0 1.2 1.1 1.9 2.8 2h2M15.6 15.4c-.8.9-1.9 1.4-3.2 1.4-2.4 0-4.4-1.2-4.4-2.8 0-1.1 1-1.9 2.4-2.1"/>`,
};

const WAVE_BARS = [
    { x: 4, y: 9, h: 6 },
    { x: 8, y: 6, h: 12 },
    { x: 12, y: 3, h: 18 },
    { x: 16, y: 7, h: 10 },
    { x: 20, y: 9, h: 6 },
];

function icon(name, size = 18) {
    return svg`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;
}

/** Five bars; each is its own path so the live state can move them. */
function waveform(size = 18) {
    return svg`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
        ${WAVE_BARS.map((b, i) => svg`<path class="bar bar-${i}" d="M${b.x} ${b.y}v${b.h}"/>`)}
    </svg>`;
}

/**
 * The overlay's normal surface: a two-band composer. Top band is the
 * question, bottom band is the toolbar. Everything that is not a control is
 * a drag handle for the window.
 */
export class MainHeader extends LitElement {
    static properties = {
        shortcuts: { state: true },
        draft: { state: true },
        sending: { state: true },
        askState: { state: true },
        protection: { state: true },
        audioStatus: { state: true },
        audioPending: { state: true },
    };

    static styles = css`
        /* Tokens: one graphite ramp, three text roles, one accent (shared with Preferences). */
        :host {
            --font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
            --text: rgba(255, 255, 255, 0.92);
            --text-2: rgba(255, 255, 255, 0.56);
            --text-3: rgba(255, 255, 255, 0.36);
            --band-top: rgba(46, 46, 50, 0.74);
            --band-bottom: rgba(16, 16, 18, 0.84);
            --hover: rgba(255, 255, 255, 0.08);
            --pressed: rgba(255, 255, 255, 0.12);
            --control: rgba(255, 255, 255, 0.10);
            --control-hover: rgba(255, 255, 255, 0.15);
            --hairline: rgba(255, 255, 255, 0.07);
            --accent: #0a84ff;
            --live: #30d158;
            --radius-shell: 16px;
            --radius-tile: 8px;
            --ease: cubic-bezier(0.2, 0.7, 0.2, 1);
            --fast: 120ms;

            display: block;
            width: 100%;
            height: 100%;
            font-family: var(--font);
            color: var(--text);
            -webkit-font-smoothing: antialiased;
        }

        :host(.sliding-in) .shell {
            animation: rise 200ms var(--ease) both;
        }
        @keyframes rise {
            from { opacity: 0; transform: translateY(-6px); }
            to { opacity: 1; transform: none; }
        }

        *, *::before, *::after { box-sizing: border-box; }
        * { cursor: default; user-select: none; }

        .shell {
            -webkit-app-region: drag;
            display: flex;
            flex-direction: column;
            width: 100%;
            min-width: 480px;
            height: 100vh;
            min-height: 104px;
            border-radius: var(--radius-shell);
            overflow: hidden;
            backdrop-filter: blur(24px) saturate(1.2);
            box-shadow: 0 1px 0 rgba(255, 255, 255, 0.06) inset, 0 8px 24px rgba(0, 0, 0, 0.28);
        }

        .band { display: flex; align-items: center; flex-shrink: 0; }
        ask-view {
            flex: 1 1 auto; min-height: 0; overflow: hidden;
            background: rgba(16, 16, 18, .68); opacity: 0;
            transition: opacity 160ms ease-out;
        }
        .expanded ask-view { opacity: 1; transition-delay: 50ms; }
        .back { width: 40px; height: 40px; flex: 0 0 auto; border-radius: 14px; }
        .expanded .band.top { padding-left: 8px; gap: 4px; }
        .update { display: flex; align-items: center; gap: 5px; padding: 0 10px; height: 32px; border-radius: 12px; background: var(--control); font-size: 12px; }
        .update:hover:not(:disabled) { background: var(--control-hover); }
        .update:disabled { opacity: .5; }
        .keycaps { display: inline-flex; gap: 3px; }
        .keycap { min-width: 25px; height: 28px; padding: 0 6px; display: grid; place-items: center; border-radius: 8px; background: var(--control); font-size: 12px; }
        .update .keycap { min-width: 15px; height: 18px; padding: 0 3px; font-size: 11px; border-radius: 4px; }
        .resume { font-size: 12px; color: var(--text-2); white-space: nowrap; padding: 6px; border-radius: 6px; }
        @media (max-width: 580px) { .update .keycaps, .history .keycaps { display: none; } }
        .band.top {
            height: 56px;
            padding: 0 12px 0 20px;
            gap: 12px;
            background: var(--band-top);
        }
        .band.bottom {
            height: 48px;
            padding: 0 16px;
            gap: 8px;
            background: var(--band-bottom);
        }

        /* ── Top band ─────────────────────────────────────────── */
        .prompt {
            -webkit-app-region: no-drag;
            flex: 1 1 auto;
            min-width: 0;
            height: 40px;
            padding: 0 4px;
            border: none;
            outline: none;
            background: transparent;
            font: inherit;
            font-size: 15px;
            font-weight: 500;
            color: var(--text);
            cursor: text;
            user-select: text;
            border-radius: var(--radius-tile);
        }
        .prompt::placeholder { color: var(--text-2); font-weight: 500; }
        .prompt:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

        .attached {
            flex: 0 0 auto;
            font-size: 12px;
            color: var(--text-2);
            font-variant-numeric: tabular-nums;
        }

        /* ── Controls ─────────────────────────────────────────── */
        button {
            -webkit-app-region: no-drag;
            font: inherit;
            color: inherit;
            border: none;
            background: transparent;
            padding: 0;
            margin: 0;
            cursor: pointer;
            transition: background-color var(--fast) var(--ease), color var(--fast) var(--ease), opacity var(--fast) var(--ease), transform var(--fast) var(--ease);
        }
        button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
        button:active:not(:disabled) { transform: scale(0.97); }
        button:disabled { cursor: default; }

        .tile {
            display: grid;
            place-items: center;
            border-radius: var(--radius-tile);
            background: var(--control);
            color: var(--text);
        }
        .tile:hover:not(:disabled) { background: var(--control-hover); }

        .submit { width: 32px; height: 32px; flex: 0 0 auto; }
        .submit:disabled { opacity: 0.4; }

        .icon-button {
            display: grid;
            place-items: center;
            width: 40px;
            height: 40px;
            border-radius: var(--radius-tile);
            color: var(--text-2);
        }
        .icon-button:hover:not(:disabled) { background: var(--hover); color: var(--text); }
        .icon-button[aria-pressed="true"] { color: var(--text); }
        .icon-button[aria-pressed="true"]:hover { background: var(--hover); }
        .icon-button:active:not(:disabled) { background: var(--pressed); }

        .region { display: flex; align-items: center; min-width: 0; }
        .region.lead { flex: 1 1 0; justify-content: flex-start; }
        .region.center { flex: 0 0 auto; gap: 4px; }
        .region.trail { flex: 1 1 0; justify-content: flex-end; }

        .logo { color: var(--text-2); }
        .logo:hover { color: var(--text); }

        .modes {
            display: grid;
            place-items: center;
            width: 40px;
            height: 40px;
            color: var(--text-3);
        }

        .divider {
            width: 1px;
            height: 20px;
            margin: 0 8px;
            background: var(--hairline);
            flex: 0 0 auto;
        }

        /* Audio: idle is quiet, pending is dimmer, active is bright with a live dot. */
        .audio { position: relative; }
        .audio[data-status="active"] { color: var(--text); }
        .audio[data-status="ended"] { color: var(--text); }
        .audio[aria-busy="true"] { color: var(--text-3); cursor: progress; }
        .audio[data-status="active"]::after {
            content: '';
            position: absolute;
            top: 9px;
            right: 9px;
            width: 6px;
            height: 6px;
            border-radius: 3px;
            background: var(--live);
        }
        .audio .bar { transform-box: fill-box; transform-origin: center; }
        .audio[data-status="active"] .bar { animation: level 1.1s ease-in-out infinite alternate; }
        .audio[data-status="active"] .bar-0 { animation-delay: -0.2s; }
        .audio[data-status="active"] .bar-1 { animation-delay: -0.6s; }
        .audio[data-status="active"] .bar-2 { animation-delay: 0s; }
        .audio[data-status="active"] .bar-3 { animation-delay: -0.8s; }
        .audio[data-status="active"] .bar-4 { animation-delay: -0.4s; }
        @keyframes level {
            from { transform: scaleY(0.45); }
            to { transform: scaleY(1); }
        }

        .history {
            display: flex;
            align-items: center;
            gap: 12px;
            height: 40px;
            padding: 0 0 0 10px;
            border-radius: var(--radius-tile);
            font-size: 13px;
            font-weight: 500;
            color: var(--text);
        }
        .history .tile { width: 28px; height: 28px; }
        .history:hover .tile { background: var(--control-hover); }

        /* ── Preferences the OS tells us about ────────────────── */
        @media (prefers-reduced-motion: reduce) {
            :host(.sliding-in) .shell { animation: none; }
            .audio[data-status="active"] .bar { animation: none; }
            button { transition: none; }
            ask-view, .expanded ask-view { transition: none; }
            button:active:not(:disabled) { transform: none; }
        }
        @media (prefers-reduced-transparency: reduce) {
            :host {
                --band-top: rgba(46, 46, 50, 0.96);
                --band-bottom: rgba(16, 16, 18, 0.98);
            }
            .shell { backdrop-filter: none; }
        }

        /* ────────────────[ GLASS BYPASS ]─────────────── */
        :host-context(body.has-glass) .shell,
        :host-context(body.has-glass) .band {
            background: transparent !important;
            backdrop-filter: none !important;
            box-shadow: none !important;
        }
    `;

    constructor() {
        super();
        this.shortcuts = {};
        this.draft = '';
        this.sending = false;
        this.askState = { useScreenContext: true, hasPendingScreenshot: false, isLoading: false, isStreaming: false };
        this.protection = true;
        this.audioStatus = 'idle';
        this.audioPending = false;
        this.hasSlidIn = false;
        this.dragState = null;
        this.wasJustDragged = false;
        // Conversation height as measured by ask-view; the window follows it.
        this.contentHeight = 0;
        this.lastRequestedHeight = 104;
        this.handleMouseDown = this.handleMouseDown.bind(this);
        this.handleMouseMove = this.handleMouseMove.bind(this);
        this.handleMouseUp = this.handleMouseUp.bind(this);
    }

    /* ── Window drag: any empty part of the shell moves the window ───── */

    _isControl(e) {
        return e.composedPath().some(el => el instanceof HTMLElement && ['BUTTON', 'INPUT', 'ASK-VIEW'].includes(el.tagName));
    }

    async handleMouseDown(e) {
        if (e.button !== 0 || this._isControl(e)) return;
        e.preventDefault();

        const initialPosition = await window.api.mainHeader.getHeaderPosition();
        this.dragState = {
            initialMouseX: e.screenX,
            initialMouseY: e.screenY,
            initialWindowX: initialPosition.x,
            initialWindowY: initialPosition.y,
            moved: false,
        };
        window.addEventListener('mousemove', this.handleMouseMove, { capture: true });
        window.addEventListener('mouseup', this.handleMouseUp, { once: true, capture: true });
    }

    handleMouseMove(e) {
        if (!this.dragState) return;
        if (Math.abs(e.screenX - this.dragState.initialMouseX) > 3 || Math.abs(e.screenY - this.dragState.initialMouseY) > 3) {
            this.dragState.moved = true;
        }
        window.api.mainHeader.moveHeaderTo(
            this.dragState.initialWindowX + (e.screenX - this.dragState.initialMouseX),
            this.dragState.initialWindowY + (e.screenY - this.dragState.initialMouseY),
        );
    }

    handleMouseUp() {
        if (!this.dragState) return;
        const wasDragged = this.dragState.moved;
        window.removeEventListener('mousemove', this.handleMouseMove, { capture: true });
        this.dragState = null;
        if (wasDragged) {
            this.wasJustDragged = true;
            setTimeout(() => { this.wasJustDragged = false; }, 0);
        }
    }

    startSlideInAnimation() {
        if (this.hasSlidIn) return;
        this.hasSlidIn = true;
        this.classList.add('sliding-in');
    }

    /* ── Lifecycle ─────────────────────────────────────────────────── */

    connectedCallback() {
        super.connectedCallback();
        const api = window.api?.mainHeader;
        if (!api) return;

        this._onAskState = (event, state) => {
            this.askState = { ...this.askState, ...state };
            // The service took the question; the button may go again.
            if (state.isLoading || state.isStreaming) this.sending = false;
        };
        this._onProtection = (event, enabled) => { this.protection = Boolean(enabled); };
        this._onSessionResult = (event, { success, closed }) => {
            this.audioStatus = afterResult(this.audioStatus, success, Boolean(closed));
            this.audioPending = false;
        };
        this._onShortcuts = (event, keybinds) => { this.shortcuts = keybinds || {}; };
        this._onTriggerListen = () => this._handleAudioClick();
        // Shortcuts land here: Cmd+Enter sends the draft (or a screen-only
        // question), Cmd+R starts over with an empty draft, a manual capture
        // just wants the caret.
        this._onSubmitRequested = () => this._submitFromShortcut();
        this._onNewChat = () => { this.draft = ''; this.sending = false; this._focusPrompt(); };
        this._onFocusComposer = () => this._focusPrompt();
        this._onEscape = e => {
            if (e.key === 'Escape' && this.expanded) { e.preventDefault(); this._collapse(); }
        };
        window.addEventListener('keydown', this._onEscape);

        api.onSubmitRequested(this._onSubmitRequested);
        api.onNewChat(this._onNewChat);
        api.onFocusComposer(this._onFocusComposer);
        api.onAskStateUpdate(this._onAskState);
        api.onContentProtectionChanged(this._onProtection);
        api.onListenChangeSessionResult(this._onSessionResult);
        api.onShortcutsUpdated(this._onShortcuts);
        api.onTriggerListen(this._onTriggerListen);

        // Authoritative state comes from main; the defaults above only cover the first paint.
        api.getAskState().then(state => { if (state) this.askState = { ...this.askState, ...state }; }).catch(() => {});
        api.getContentProtectionStatus().then(on => { this.protection = Boolean(on); }).catch(() => {});
        api.isListenSessionActive().then(active => { this.audioStatus = initialStatus(active); }).catch(() => {});
        api.getShortcuts().then(keybinds => { if (keybinds) this.shortcuts = keybinds; }).catch(() => {});
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        const api = window.api?.mainHeader;
        if (!api) return;
        api.removeOnAskStateUpdate(this._onAskState);
        api.removeOnContentProtectionChanged(this._onProtection);
        api.removeOnListenChangeSessionResult(this._onSessionResult);
        api.removeOnShortcutsUpdated(this._onShortcuts);
        api.removeOnTriggerListen(this._onTriggerListen);
        api.removeOnSubmitRequested(this._onSubmitRequested);
        api.removeOnNewChat(this._onNewChat);
        api.removeOnFocusComposer(this._onFocusComposer);
        window.removeEventListener('keydown', this._onEscape);
        if (this._sizeFrame) cancelAnimationFrame(this._sizeFrame);
        window.removeEventListener('mousemove', this.handleMouseMove, { capture: true });
        window.removeEventListener('mouseup', this.handleMouseUp, { capture: true });
    }

    get expanded() { return Boolean(this.askState.isVisible); }

    /** Window height for the current state: the two bands plus the conversation, within limits. */
    get targetHeight() {
        if (!this.expanded) return 104;
        const measured = this.contentHeight > 0 ? this.contentHeight : 216;
        return Math.max(280, Math.min(600, 104 + measured));
    }

    updated(changed) {
        if (!changed.has('askState')) return;
        const before = Boolean(changed.get('askState')?.isVisible);
        if (before === this.expanded) return;
        this._resizeWindow(this.expanded ? 320 : 220);
    }

    _resizeWindow(duration) {
        const height = this.targetHeight;
        if (height === this.lastRequestedHeight) return;
        this.lastRequestedHeight = height;
        window.api?.headerController.resizeHeaderWindow({
            width: 692,
            height,
            duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : duration,
        }).catch(error => console.error('[MainHeader] Chat resize failed:', error));
    }

    /** ask-view reports its content height; grow or shrink to fit while expanded. */
    _onContentSize(e) {
        this.contentHeight = Math.ceil(e.detail.height);
        if (!this.expanded || this._sizeFrame) return;
        this._sizeFrame = requestAnimationFrame(() => {
            this._sizeFrame = null;
            this._resizeWindow(160);
        });
    }

    async _stop() {
        try {
            await window.api?.mainHeader.stopResponse();
        } catch (error) {
            console.error('[MainHeader] Stop failed:', error);
        }
        this._focusPrompt();
    }

    async _collapse() {
        await window.api?.mainHeader.collapseConversation();
        this._focusPrompt();
    }

    _newChat() { return window.api?.mainHeader.startNewChat(); }
    _resume() { return window.api?.mainHeader.expandConversation(); }

    _focusPrompt() {
        this.updateComplete.then(() => this.shadowRoot?.querySelector('.prompt')?.focus());
    }

    /** Cmd+Enter: send what is typed; with nothing typed, ask about the screen alone when Use screen is on. */
    async _submitFromShortcut() {
        if (this.draft.trim()) return this._send();
        if (this.askState.useScreenContext && !this.sending && !this.askState.isLoading && !this.askState.isStreaming) {
            this.sending = true;
            try {
                await window.api.mainHeader.sendMessage('');
            } catch (error) {
                console.error('[MainHeader] Screen-only question failed:', error);
            } finally {
                this.sending = false;
            }
            return;
        }
        this._focusPrompt();
    }

    /* ── Actions ───────────────────────────────────────────────────── */

    get canSend() {
        return this.draft.trim().length > 0 && !this.sending && !this.askState.isLoading && !this.askState.isStreaming;
    }

    async _send() {
        if (!this.canSend || !window.api) return;
        const text = this.draft.trim();
        this.sending = true;
        this.draft = '';
        try {
            const result = await window.api.mainHeader.sendMessage(text);
            if (result?.success === false && result.error !== 'superseded') this.draft = text;
        } catch (error) {
            console.error('[MainHeader] Send failed:', error);
            this.draft = text;
        } finally {
            this.sending = false;
        }
    }

    _onPromptKeydown(e) {
        if (e.isComposing) return;
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            this._send();
        }
    }

    _openPreferences() {
        if (this.wasJustDragged || !window.api) return;
        window.api.mainHeader.openPreferences();
    }

    async _toggleUseScreen() {
        if (this.wasJustDragged || !window.api) return;
        const next = !this.askState.useScreenContext;
        this.askState = { ...this.askState, useScreenContext: next, hasPendingScreenshot: next && this.askState.hasPendingScreenshot };
        try {
            const confirmed = await window.api.mainHeader.setUseScreenContext(next);
            this.askState = { ...this.askState, useScreenContext: Boolean(confirmed) };
        } catch (error) {
            console.error('[MainHeader] Use screen toggle failed:', error);
            this.askState = { ...this.askState, useScreenContext: !next };
        }
    }

    async _toggleProtection() {
        if (this.wasJustDragged || !window.api) return;
        const next = !this.protection;
        this.protection = next;
        try {
            this.protection = Boolean(await window.api.mainHeader.setContentProtection(next));
        } catch (error) {
            console.error('[MainHeader] Protection toggle failed:', error);
            this.protection = !next;
        }
    }

    async _handleAudioClick() {
        if (this.wasJustDragged || this.audioPending || !window.api) return;
        this.audioPending = true;
        try {
            const result = await window.api.mainHeader.sendListenButtonClick(commandFor(this.audioStatus));
            // The service also answers on listen:changeSessionResult; a failed
            // invoke never gets there, so settle the button here.
            if (result && result.success === false) {
                this.audioStatus = afterResult(this.audioStatus, false);
                this.audioPending = false;
            }
        } catch (error) {
            console.error('[MainHeader] Audio session change failed:', error);
            this.audioPending = false;
        }
    }

    _openHistory() {
        if (this.wasJustDragged || !window.api) return;
        window.api.mainHeader.openActivityPage();
    }

    /* ── Render ────────────────────────────────────────────────────── */

    _shortcutHint(id) {
        const glyphs = accelGlyphs(this.shortcuts[id]);
        return glyphs.length ? ` (${glyphs.join(' ')})` : '';
    }

    _keycaps(id) {
        return html`<span class="keycaps" aria-hidden="true">${accelGlyphs(this.shortcuts[id]).map(key => html`<span class="keycap">${key}</span>`)}</span>`;
    }

    render() {
        const useScreen = Boolean(this.askState.useScreenContext);
        const attached = useScreen && Boolean(this.askState.hasPendingScreenshot);
        const audioLabel = labelFor(this.audioStatus, this.audioPending);

        return html`
            <div class="shell ${this.expanded ? 'expanded' : ''}" @mousedown=${this.handleMouseDown}>
                <div class="band top">
                    ${this.expanded ? html`<button class="tile back" aria-label="Back to compact chat" title="Back (Esc)" @click=${this._collapse}>${icon('back', 18)}</button>` : nothing}
                    <input
                        class="prompt"
                        type="text"
                        placeholder=${this.expanded ? 'Ask follow-up' : PROMPT_PLACEHOLDER}
                        aria-label=${this.expanded ? 'Ask follow-up' : PROMPT_PLACEHOLDER}
                        autocomplete="off"
                        spellcheck="false"
                        .value=${this.draft}
                        @input=${e => (this.draft = e.target.value)}
                        @keydown=${this._onPromptKeydown}
                    />
                    ${attached ? html`<span class="attached" title="Captured with the screenshot shortcut; goes with the next question">Screen attached</span>` : nothing}
                    ${!this.expanded && (this.askState.currentQuestion || this.askState.currentResponse || this.askState.isLoading || this.askState.isStreaming) ? html`<button class="resume" @click=${this._resume}>Resume chat</button>` : nothing}
                    ${this.askState.isLoading || this.askState.isStreaming
                        ? html`<button class="tile submit" aria-label="Stop answering" title="Stop" @click=${this._stop}>${icon('stop', 16)}</button>`
                        : html`<button class="tile submit" aria-label="Send" title="Send (↵)" ?disabled=${!this.canSend} @click=${this._send}>${icon('send', 16)}</button>`}
                </div>

                <ask-view .state=${this.askState} ?inert=${!this.expanded} aria-hidden=${this.expanded ? 'false' : 'true'} @content-size=${this._onContentSize}></ask-view>

                <div class="band bottom">
                    <div class="region lead">
                        <button class="icon-button logo" aria-label="Preferences" title="Preferences${this._shortcutHint('toggleSettings')}" @click=${this._openPreferences}>
                            ${icon('epsilon', 22)}
                        </button>
                        ${this.expanded ? html`<button class="update" title="Update${this._shortcutHint('nextStep')}" ?disabled=${this.sending || this.askState.isLoading || this.askState.isStreaming || (!this.draft.trim() && !useScreen)} @click=${this._submitFromShortcut}>Update ${this._keycaps('nextStep')}</button>` : nothing}
                    </div>

                    <div class="region center">
                        <button
                            class="icon-button"
                            aria-pressed=${useScreen ? 'true' : 'false'}
                            aria-label="Use screen"
                            title="Use screen: ${useScreen ? 'On' : 'Off'}"
                            @click=${this._toggleUseScreen}
                        >${icon('image')}</button>
                        <button
                            class="icon-button"
                            aria-pressed=${this.protection ? 'true' : 'false'}
                            aria-label="Undetectability"
                            title="Undetectability: ${this.protection ? 'On' : 'Off'}"
                            @click=${this._toggleProtection}
                        >${icon(this.protection ? 'eyeOff' : 'eye')}</button>
                        <span class="modes" role="img" aria-label="Modes, coming later" title="Modes, coming later">${icon('modes')}</span>
                        <span class="divider" role="separator" aria-orientation="vertical"></span>
                        <button
                            class="icon-button audio"
                            data-status=${this.audioStatus}
                            aria-busy=${this.audioPending ? 'true' : 'false'}
                            aria-label=${audioLabel}
                            title="${audioLabel}${this._shortcutHint('toggleListen')}"
                            ?disabled=${this.audioPending}
                            @click=${this._handleAudioClick}
                        >${waveform()}</button>
                    </div>

                    <div class="region trail">
                        ${this.expanded ? html`<button class="history" aria-label="New Chat" title="New Chat${this._shortcutHint('newChat')}" @click=${this._newChat}><span>New Chat</span>${this._keycaps('newChat')}</button>` : html`
                            <button class="history" aria-label="History" title="History" @click=${this._openHistory}>
                                <span>History</span><span class="tile">${icon('down', 16)}</span>
                            </button>`}
                    </div>
                </div>
            </div>
        `;
    }
}

customElements.define('main-header', MainHeader);
