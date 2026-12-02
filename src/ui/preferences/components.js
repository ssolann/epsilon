import { html, css, LitElement, nothing } from '../assets/lit-core-2.7.4.min.js';
import { icon } from './icons.js';
import { accelGlyphs } from '../../features/shortcuts/accelerator.js';

/** Shared resets. Colour and type tokens are custom properties set on <preferences-view>. */
export const baseStyles = css`
    *, *::before, *::after { box-sizing: border-box; }
    :host {
        font-family: var(--pref-font);
        color: var(--pref-text);
        font-size: 15px;
        line-height: 1.33;
        -webkit-font-smoothing: antialiased;
    }
    button { font: inherit; color: inherit; }
    button:focus-visible, [tabindex]:focus-visible {
        outline: 2px solid var(--pref-accent);
        outline-offset: 2px;
    }
    ::selection { background: var(--pref-accent-soft); }
    @media (prefers-reduced-motion: reduce) {
        *, *::before, *::after { transition: none !important; animation: none !important; }
    }
`;

/** A rounded group of rows. Dividers are inset to the row's text, as in the reference. */
export class PrefCard extends LitElement {
    static styles = [baseStyles, css`
        :host { display: block; }
        .card {
            background: var(--pref-surface);
            border-radius: 16px;
            overflow: hidden;
        }
        ::slotted(*) { position: relative; }
        ::slotted(*:not(:last-child))::after {
            content: '';
            position: absolute;
            left: 16px; right: 16px; bottom: 0;
            height: 1px;
            background: var(--pref-hairline);
        }
    `];
    render() { return html`<div class="card"><slot></slot></div>`; }
}
customElements.define('pref-card', PrefCard);

/** Icon tile, title, subtitle, and a trailing slot for the control. */
export class PrefRow extends LitElement {
    static properties = {
        icon: { type: String },
        heading: { type: String },
        subtitle: { type: String },
        dense: { type: Boolean },
    };
    static styles = [baseStyles, css`
        :host { display: block; }
        .row {
            display: flex;
            align-items: center;
            gap: 12px;
            min-height: 64px;
            padding: 12px 16px;
        }
        :host([dense]) .row { min-height: 52px; padding: 8px 16px; }
        .tile {
            flex: 0 0 auto;
            width: 28px; height: 28px;
            border-radius: 7px;
            display: grid; place-items: center;
            background: var(--pref-surface-2);
            color: var(--pref-text-2);
        }
        .text { flex: 1 1 auto; min-width: 0; }
        .title { font-size: 15px; font-weight: 500; color: var(--pref-text); }
        .subtitle { margin-top: 2px; font-size: 13px; color: var(--pref-text-2); }
        .trailing { flex: 0 1 auto; display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; max-width: 64%; min-width: 0; }
    `];
    render() {
        return html`
            <div class="row">
                ${this.icon ? html`<div class="tile">${icon(this.icon, 15)}</div>` : nothing}
                <div class="text">
                    <div class="title">${this.heading}</div>
                    ${this.subtitle ? html`<div class="subtitle">${this.subtitle}</div>` : nothing}
                </div>
                <div class="trailing"><slot></slot></div>
            </div>`;
    }
}
customElements.define('pref-row', PrefRow);

/** macOS-style switch. Fires `change` with `detail.checked`. */
export class PrefToggle extends LitElement {
    static properties = {
        checked: { type: Boolean, reflect: true },
        disabled: { type: Boolean, reflect: true },
        pending: { type: Boolean, reflect: true },
        label: { type: String },
    };
    static styles = [baseStyles, css`
        :host { display: inline-block; }
        button {
            position: relative;
            width: 34px; height: 20px;
            border-radius: 10px;
            border: none;
            padding: 0;
            background: var(--pref-switch-off);
            cursor: pointer;
            transition: background-color 160ms ease-out, opacity 160ms ease-out;
        }
        button[aria-checked="true"] { background: var(--pref-accent); }
        button:disabled { opacity: .45; cursor: default; }
        :host([pending]) button { cursor: progress; }
        .knob {
            position: absolute; top: 2px; left: 2px;
            width: 16px; height: 16px;
            border-radius: 8px;
            background: #fff;
            box-shadow: 0 1px 2px rgba(0,0,0,.35);
            transition: transform 160ms ease-out;
        }
        button[aria-checked="true"] .knob { transform: translateX(14px); }
    `];
    _toggle() {
        if (this.disabled || this.pending) return;
        this.dispatchEvent(new CustomEvent('change', { detail: { checked: !this.checked }, bubbles: true, composed: true }));
    }
    render() {
        return html`<button role="switch" aria-checked=${this.checked ? 'true' : 'false'} aria-label=${this.label || nothing}
            aria-busy=${this.pending ? 'true' : nothing} ?disabled=${this.disabled} @click=${this._toggle}><span class="knob"></span></button>`;
    }
}
customElements.define('pref-toggle', PrefToggle);

/** Key caps for an accelerator, one cap per key, macOS order. */
export class PrefKeycaps extends LitElement {
    static properties = { accelerator: { type: String } };
    static styles = [baseStyles, css`
        :host { display: inline-flex; gap: 4px; }
        .cap {
            min-width: 28px; height: 28px;
            padding: 0 7px;
            border-radius: 6px;
            display: grid; place-items: center;
            background: var(--pref-keycap);
            box-shadow: inset 0 -1px 0 rgba(0,0,0,.25);
            font-size: 13px;
            font-weight: 500;
            font-variant-numeric: tabular-nums;
            color: var(--pref-text);
        }
        .cap.glyph { font-size: 14px; }
    `];
    render() {
        const caps = accelGlyphs(this.accelerator);
        return html`${caps.map(c => html`<span class="cap ${/^[A-Z0-9]$/.test(c) ? '' : 'glyph'}">${c}</span>`)}`;
    }
}
customElements.define('pref-keycaps', PrefKeycaps);

/** Quiet pill button, the reference's control shape. */
export class PrefButton extends LitElement {
    static properties = { primary: { type: Boolean, reflect: true }, disabled: { type: Boolean, reflect: true } };
    static styles = [baseStyles, css`
        :host { display: inline-block; }
        button {
            height: 28px;
            padding: 0 14px;
            border-radius: 14px;
            border: none;
            background: var(--pref-control);
            font-size: 13px;
            font-weight: 500;
            white-space: nowrap;
            cursor: pointer;
            transition: background-color 120ms ease-out;
        }
        button:hover:not(:disabled) { background: var(--pref-control-hover); }
        button:active:not(:disabled) { transform: translateY(0.5px); }
        button:disabled { opacity: .45; cursor: default; }
        :host([primary]) button { background: var(--pref-text); color: var(--pref-bg); }
        :host([primary]) button:hover:not(:disabled) { background: #fff; }
    `];
    render() { return html`<button ?disabled=${this.disabled}><slot></slot></button>`; }
}
customElements.define('pref-button', PrefButton);

/** A one-line note under a row's control: status, or an error with a retry. */
export class PrefNote extends LitElement {
    static properties = { kind: { type: String, reflect: true } };
    static styles = [baseStyles, css`
        :host {
            display: block;
            font-size: 13px;
            color: var(--pref-text-2);
            max-width: 32ch;
            text-align: right;
            line-height: 1.3;
        }
        :host([kind="error"]) { color: var(--pref-danger); }
    `];
    render() { return html`<slot></slot>`; }
}
customElements.define('pref-note', PrefNote);

/** A labelled native select, styled to sit in a row's trailing slot. */
export class PrefSelect extends LitElement {
    static properties = {
        value: { type: String },
        options: { type: Array },
        label: { type: String },
        disabled: { type: Boolean, reflect: true },
        placeholder: { type: String },
    };
    static styles = [baseStyles, css`
        :host { display: inline-block; position: relative; }
        select {
            appearance: none;
            -webkit-appearance: none;
            height: 28px;
            padding: 0 30px 0 12px;
            border: none;
            border-radius: 14px;
            background: var(--pref-control);
            color: var(--pref-text);
            font: inherit;
            font-size: 13px;
            font-weight: 500;
            max-width: 240px;
            text-overflow: ellipsis;
            cursor: pointer;
            transition: background-color 120ms ease-out;
        }
        select:hover:not(:disabled) { background: var(--pref-control-hover); }
        select:disabled { opacity: .45; cursor: default; }
        select:focus-visible { outline: 2px solid var(--pref-accent); outline-offset: 2px; }
        .chevron {
            position: absolute; right: 10px; top: 50%;
            transform: translateY(-50%);
            pointer-events: none;
            color: var(--pref-text-2);
            display: grid;
        }
    `];
    constructor() {
        super();
        this.options = [];
        this.value = '';
        this.placeholder = 'None';
    }
    _change(e) {
        this.dispatchEvent(new CustomEvent('change', { detail: { value: e.target.value }, bubbles: true, composed: true }));
    }
    render() {
        const hasValue = this.options.some(o => o.id === this.value);
        return html`
            <select aria-label=${this.label || nothing} ?disabled=${this.disabled} .value=${hasValue ? this.value : ''} @change=${this._change}>
                ${hasValue ? nothing : html`<option value="" disabled selected>${this.placeholder}</option>`}
                ${this.options.map(o => html`<option value=${o.id} ?selected=${o.id === this.value}>${o.name}</option>`)}
            </select>
            <span class="chevron">${icon('chevronDown', 12)}</span>`;
    }
}
customElements.define('pref-select', PrefSelect);
