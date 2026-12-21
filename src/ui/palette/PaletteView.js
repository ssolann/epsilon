import { html, css, LitElement } from '../assets/lit-core-2.7.4.min.js';
import { accelGlyphs } from '../../features/shortcuts/accelerator.js';
import { feedbackText, createRunTracker, dismissesNotice, applyKeybinds } from '../../features/shortcuts/paletteFeedback.js';
import { overlayTokens, overlayPanel, overlayControls } from '../styles/tokens.js';

/** Pure filter, duplicated from src/features/shortcuts/actions.js (renderer has no require). */
function filterItems(items, query) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return items;
    return items.filter(item => {
        const label = item.label.toLowerCase();
        return words.every(w => label.includes(w));
    });
}

/** How long the result of a command stays on screen before the palette closes. */
const NOTICE_MS = 1200;

/** The command palette: one search field over the shortcut table. */
export class PaletteView extends LitElement {
    static styles = [overlayTokens, overlayPanel, overlayControls, css`
        * { user-select: none; }
        /* 100vh, not 100%: the host page gives body no definite height, so a percentage
           resolves to auto, the container grows to its content, and the whole document
           scrolls instead of .list (search bar scrolls away, wrap-around lands short). */
        :host { display: block; width: 100%; height: 100vh; }

        .panel { display: flex; flex-direction: column; height: 100%; }
        .search {
            display: flex; align-items: center; gap: 8px;
            height: 48px;
            padding: 0 12px 0 16px;
            background: var(--band-top);
        }
        .search input {
            flex: 1; min-width: 0;
            background: transparent; border: none; outline: none;
            color: var(--text); font: inherit; font-size: 14px; font-weight: 500;
            cursor: text; user-select: text;
        }
        .search input::placeholder { color: var(--text-2); }
        .hint { display: flex; gap: 4px; }

        .list { flex: 1; min-height: 0; overflow-y: auto; padding: 8px; }
        .row {
            display: flex; align-items: center; justify-content: space-between; gap: 12px;
            height: 36px;
            padding: 0 10px;
            border-radius: var(--radius-tile);
            font-size: 13px;
            color: var(--text);
            cursor: default;
        }
        .row.selected { background: var(--control); }
        .row:hover:not(.selected) { background: var(--hover); }
        .row span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .keys { display: flex; gap: 4px; flex: 0 0 auto; }
        .empty { padding: 20px; text-align: center; font-size: 13px; color: var(--text-2); }
        .notice { padding: 20px; text-align: center; font-size: 13px; color: var(--text); overflow-wrap: anywhere; }
    `];

    static properties = {
        items: { type: Array, state: true },
        query: { type: String, state: true },
        selectedIndex: { type: Number, state: true },
        notice: { type: String, state: true },
    };

    constructor() {
        super();
        this.items = [];
        this.query = '';
        this.selectedIndex = 0;
        this.notice = '';
        this._runs = createRunTracker();
        this._noticeTimer = null;
        this._noticeAt = 0;
        this._onLoad = (_event, items) => {
            this._clearNotice();
            this.items = Array.isArray(items) ? items : [];
            this.query = '';
            this.selectedIndex = 0;
            this._focusInput();
        };
        this._onShortcutsUpdated = (_event, keybinds) => {
            if (!keybinds) return;
            // A palette-only command never has a key, whatever is stored under its id.
            this.items = applyKeybinds(this.items, keybinds);
        };
        this._onWindowFocus = () => this._focusInput();
    }

    connectedCallback() {
        super.connectedCallback();
        if (window.api?.palette) {
            window.api.palette.onLoad(this._onLoad);
            window.api.palette.onShortcutsUpdated(this._onShortcutsUpdated);
        }
        window.addEventListener('focus', this._onWindowFocus);
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        if (window.api?.palette) {
            window.api.palette.removeOnLoad(this._onLoad);
            window.api.palette.removeOnShortcutsUpdated(this._onShortcutsUpdated);
        }
        window.removeEventListener('focus', this._onWindowFocus);
        this._clearNotice();
    }

    get visibleItems() {
        return filterItems(this.items, this.query);
    }

    _focusInput() {
        requestAnimationFrame(() => this.shadowRoot?.querySelector('input')?.focus());
    }

    /** Stops waiting for a command and takes its line off the screen. */
    _clearNotice() {
        clearTimeout(this._noticeTimer);
        this._noticeTimer = null;
        this._runs.reset();
        this.notice = '';
    }

    _close() {
        // A command still running is no longer waited for: its answer has nowhere to show.
        this._clearNotice();
        // Back to an empty search before the window hides, so the next opening cannot start on this one's last frame.
        this.query = '';
        this.selectedIndex = 0;
        window.api?.palette?.close();
    }

    async _run(item) {
        if (!item || this.notice || this._runs.busy) return;
        if (!item.feedback) {
            this._close();
            try {
                await window.api?.palette?.runAction(item.id);
            } catch (error) {
                console.error('[PaletteView] runAction failed:', error);
            }
            return;
        }
        // A command that reports back: stay open just long enough to show what it did.
        const ticket = this._runs.begin();
        let result = null;
        try {
            result = await window.api?.palette?.runAction(item.id);
        } catch (error) {
            console.error('[PaletteView] runAction failed:', error);
        }
        // Dropped if the palette was closed or opened again while the command ran. If the window was hidden
        // some other way (it lost focus), the line is set unseen and the next opening clears it.
        if (!this._runs.settle(ticket)) return;
        this.notice = feedbackText(result);
        this._noticeAt = performance.now();
        this._noticeTimer = setTimeout(() => this._close(), NOTICE_MS);
    }

    _onInput(e) {
        this.query = e.target.value;
        this.selectedIndex = 0;
    }

    _onKeyDown(e) {
        if (this.notice) {
            // The result is on screen: a key closes it or does nothing, and never reaches the list.
            e.preventDefault();
            if (dismissesNotice(e, performance.now() - this._noticeAt)) this._close();
            return;
        }
        const items = this.visibleItems;
        switch (e.key) {
            case 'ArrowDown':
                e.preventDefault();
                if (items.length) this.selectedIndex = (this.selectedIndex + 1) % items.length;
                break;
            case 'ArrowUp':
                e.preventDefault();
                if (items.length) this.selectedIndex = (this.selectedIndex - 1 + items.length) % items.length;
                break;
            case 'Enter':
                e.preventDefault();
                this._run(items[this.selectedIndex]);
                break;
            case 'Escape':
                e.preventDefault();
                this._close();
                break;
            default:
                return;
        }
    }

    updated(changed) {
        if (changed.has('selectedIndex') || changed.has('query')) {
            this.shadowRoot?.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
        }
    }

    _renderKeys(accelerator) {
        const caps = accelGlyphs(accelerator);
        if (!caps.length) return html``;
        return html`<div class="keys">${caps.map(k => html`<span class="keycap">${k}</span>`)}</div>`;
    }

    render() {
        const items = this.visibleItems;
        return html`
            <div class="panel" @keydown=${this._onKeyDown}>
                <div class="search">
                    <input type="text" placeholder="Search actions" aria-label="Search actions" .value=${this.query} @input=${this._onInput} autofocus />
                    <span class="hint" aria-hidden="true"><span class="keycap">↑</span><span class="keycap">↓</span><span class="keycap">↵</span></span>
                </div>
                <div class="list scroll" role="listbox">
                    ${this.notice
                        ? html`<div class="notice" role="status">${this.notice}</div>`
                        : items.length === 0
                        ? html`<div class="empty">No matching actions</div>`
                        : items.map((item, i) => html`
                            <div class="row ${i === this.selectedIndex ? 'selected' : ''}" role="option" aria-selected=${i === this.selectedIndex}
                                 @mouseenter=${() => { this.selectedIndex = i; }}
                                 @click=${() => this._run(item)}>
                                <span>${item.label}</span>
                                ${this._renderKeys(item.accelerator)}
                            </div>`)}
                </div>
            </div>
        `;
    }
}

customElements.define('palette-view', PaletteView);
