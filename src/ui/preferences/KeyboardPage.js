import { html, css, LitElement, nothing } from '../assets/lit-core-2.7.4.min.js';
import { baseStyles } from './components.js';
import { icon, ACTION_ICONS } from './icons.js';
import { parseKeyEvent, findConflict } from '../../features/shortcuts/accelerator.js';

/**
 * The Keyboard Shortcuts table. Click a hotkey to rebind it, Esc cancels,
 * Delete clears, the arrow restores that row's default. Every change saves
 * on its own; there is no Save button.
 */
export class PreferencesKeyboardPage extends LitElement {
    static properties = {
        rows: { state: true },
        capturingId: { state: true },
        notes: { state: true },   // id -> { kind: 'error'|'info', text }
    };

    static styles = [baseStyles, css`
        :host { display: block; }
        .table {
            background: var(--pref-surface);
            border-radius: 16px;
            overflow: hidden;
        }
        .head, .row {
            display: grid;
            grid-template-columns: 28px 1fr auto 28px;
            align-items: center;
            column-gap: 12px;
            padding: 0 16px 0 16px;
        }
        .head {
            height: 40px;
            font-size: 13px;
            color: var(--pref-text-2);
            border-bottom: 1px solid var(--pref-hairline);
        }
        .head .hotkey { text-align: right; padding-right: 8px; }
        .group {
            height: 40px;
            padding: 0 16px;
            display: flex; align-items: center;
            font-size: 13px;
            color: var(--pref-text-2);
            background: var(--pref-surface-2);
            border-top: 1px solid var(--pref-hairline);
            border-bottom: 1px solid var(--pref-hairline);
        }
        .row {
            min-height: 52px;
            padding-top: 8px; padding-bottom: 8px;
            border-bottom: 1px solid var(--pref-hairline);
            transition: background-color 120ms ease-out;
        }
        .row:last-child { border-bottom: none; }
        .row:hover { background: var(--pref-row-hover); }
        .tile {
            width: 28px; height: 28px;
            border-radius: 7px;
            display: grid; place-items: center;
            color: var(--pref-text-2);
            background: var(--pref-surface-2);
            border: 1px solid var(--pref-hairline);
        }
        .label { font-size: 15px; }
        .note { margin-top: 2px; font-size: 12px; color: var(--pref-text-2); }
        .note.error { color: var(--pref-danger); }
        .hotkey {
            justify-self: end;
            display: inline-flex; align-items: center; gap: 4px;
            min-height: 32px;
            padding: 2px;
            border-radius: 8px;
            border: 1px solid transparent;
            background: transparent;
            cursor: pointer;
            transition: border-color 120ms ease-out, background-color 120ms ease-out;
        }
        .hotkey:hover { background: var(--pref-control); }
        .hotkey.capturing {
            border-color: var(--pref-accent);
            background: var(--pref-accent-soft);
            cursor: text;
        }
        .hotkey:focus-visible { outline: none; border-color: var(--pref-accent); }
        .placeholder {
            padding: 0 10px;
            font-size: 13px;
            color: var(--pref-text-2);
            min-width: 92px; text-align: center;
        }
        .capturing .placeholder { color: var(--pref-text); }
        .reset {
            width: 28px; height: 28px;
            border-radius: 7px;
            border: none;
            background: transparent;
            color: var(--pref-text-2);
            display: grid; place-items: center;
            cursor: pointer;
            transition: background-color 120ms ease-out, color 120ms ease-out, opacity 120ms ease-out;
        }
        .reset:hover { background: var(--pref-control); color: var(--pref-text); }
        .reset[disabled] { opacity: .28; cursor: default; }
        .reset[disabled]:hover { background: transparent; color: var(--pref-text-2); }
        .hint {
            margin: 16px 4px 0;
            font-size: 13px;
            color: var(--pref-text-2);
        }
        .hint kbd {
            font: inherit; font-size: 12px;
            padding: 1px 5px;
            border-radius: 4px;
            background: var(--pref-keycap);
            border: 1px solid var(--pref-hairline);
        }
    `];

    constructor() {
        super();
        this.rows = [];
        this.capturingId = null;
        this.notes = {};
        this._onShortcutsUpdated = () => this.loadRows();
        this._onWindowBlur = () => { if (this.capturingId) this.cancelCapture(); };
    }

    connectedCallback() {
        super.connectedCallback();
        this.loadRows();
        window.api?.preferences.onShortcutsUpdated(this._onShortcutsUpdated);
        window.addEventListener('blur', this._onWindowBlur);
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        window.api?.preferences.removeOnShortcutsUpdated(this._onShortcutsUpdated);
        window.removeEventListener('blur', this._onWindowBlur);
        if (this.capturingId) this.cancelCapture();
    }

    async loadRows() {
        if (!window.api) return;
        this.rows = await window.api.preferences.getShortcutRows();
    }

    labelFor(id) {
        const row = this.rows.find(r => r.id === id);
        return row ? row.label : id;
    }

    setNote(id, kind, text) {
        this.notes = { ...this.notes, [id]: text ? { kind, text } : undefined };
    }

    async startCapture(id) {
        if (this.capturingId === id) return;
        if (this.capturingId) await window.api.preferences.endCapture();
        this.capturingId = id;
        this.setNote(id, 'info', 'Press the new keys');
        await window.api.preferences.beginCapture();
        await this.updateComplete;
        this.renderRoot.querySelector(`[data-hotkey="${id}"]`)?.focus();
    }

    async cancelCapture() {
        const id = this.capturingId;
        this.capturingId = null;
        if (id) this.setNote(id, 'info', '');
        await window.api.preferences.endCapture();
    }

    async commit(id, accelerator) {
        this.capturingId = null;
        const result = await window.api.preferences.saveShortcut(id, accelerator);
        if (!result?.success) {
            this.setNote(id, 'error', result?.error || 'Could not save');
            return;
        }
        this.rows = result.rows;
        if (result.refused) {
            this.setNote(id, 'error', 'macOS refused this key. Another app may own it.');
        } else {
            this.setNote(id, 'info', accelerator ? '' : 'Off');
        }
    }

    async handleKeydown(e, id) {
        if (this.capturingId !== id) return;
        e.preventDefault();
        e.stopPropagation();
        const parsed = parseKeyEvent(e);
        if (parsed.pending) return;
        if (parsed.cancel) return this.cancelCapture();
        if (parsed.clear) return this.commit(id, '');
        if (parsed.error) return this.setNote(id, 'error', parsed.error);
        const conflict = findConflict(this.rows, id, parsed.accelerator);
        if (conflict) return this.setNote(id, 'error', `Already used by “${this.labelFor(conflict)}”`);
        return this.commit(id, parsed.accelerator);
    }

    async reset(id) {
        if (this.capturingId) await this.cancelCapture();
        const result = await window.api.preferences.resetShortcut(id);
        if (result?.success) {
            this.rows = result.rows;
            this.setNote(id, result.refused ? 'error' : 'info', result.refused ? 'macOS refused this key. Another app may own it.' : '');
        }
    }

    renderRow(row) {
        const capturing = this.capturingId === row.id;
        const note = this.notes[row.id];
        return html`
            <div class="row">
                <div class="tile">${icon(ACTION_ICONS[row.id] || 'keyboard', 15)}</div>
                <div>
                    <div class="label">${row.label}</div>
                    ${note?.text ? html`<div class="note ${note.kind}">${note.text}</div>`
                        : (!row.accelerator && !capturing ? html`<div class="note">Off</div>` : nothing)}
                </div>
                <div class="hotkey ${capturing ? 'capturing' : ''}"
                     data-hotkey=${row.id}
                     role="button" tabindex="0"
                     aria-label="Change shortcut for ${row.label}"
                     @click=${() => this.startCapture(row.id)}
                     @keydown=${(e) => capturing ? this.handleKeydown(e, row.id) : (e.key === 'Enter' || e.key === ' ' ? (e.preventDefault(), this.startCapture(row.id)) : null)}
                     @blur=${() => { if (capturing) this.cancelCapture(); }}>
                    ${capturing
                        ? html`<span class="placeholder">Type shortcut</span>`
                        : (row.accelerator
                            ? html`<pref-keycaps .accelerator=${row.accelerator}></pref-keycaps>`
                            : html`<span class="placeholder">None</span>`)}
                </div>
                <button class="reset" title=${row.isDefault ? 'Already the default' : 'Restore default'}
                        aria-label="Restore default for ${row.label}"
                        ?disabled=${row.isDefault}
                        @click=${() => this.reset(row.id)}>${icon('reset', 15)}</button>
            </div>`;
    }

    render() {
        const core = this.rows.filter(r => r.group === 'core');
        const extras = this.rows.filter(r => r.group !== 'core');
        return html`
            <div class="table" role="table" aria-label="Keyboard shortcuts">
                <div class="head"><span></span><span>Name</span><span class="hotkey">Hotkey</span><span></span></div>
                ${core.map(r => this.renderRow(r))}
                ${extras.length ? html`<div class="group">More</div>${extras.map(r => this.renderRow(r))}` : nothing}
            </div>
            <p class="hint">Click a hotkey to change it. Press <kbd>esc</kbd> to cancel or <kbd>delete</kbd> to clear. Use the arrow to restore its default.</p>
        `;
    }
}
customElements.define('preferences-keyboard-page', PreferencesKeyboardPage);
