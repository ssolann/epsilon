import { html, css, LitElement } from '../assets/lit-core-2.7.4.min.js';
import { baseStyles } from './components.js';
import { icon } from './icons.js';

const REPO_URL = 'https://github.com/ssolann/epsilon';

export class PreferencesAboutPage extends LitElement {
    static properties = { info: { state: true } };

    static styles = [baseStyles, css`
        :host { display: block; }
        h2 { margin: 24px 4px 8px; font-size: 13px; font-weight: 400; color: var(--pref-text-2); }
        h2:first-of-type { margin-top: 0; }
        .value { font-size: 13px; color: var(--pref-text-2); font-variant-numeric: tabular-nums; }
        .link { display: inline-flex; align-items: center; gap: 6px; }
    `];

    constructor() {
        super();
        this.info = null;
    }

    async connectedCallback() {
        super.connectedCallback();
        this.info = await window.api?.preferences.getAppInfo();
    }

    render() {
        const i = this.info || {};
        return html`
            <h2>This build</h2>
            <pref-card>
                <pref-row dense icon="info" heading="Version"><span class="value">${i.version || ''}</span></pref-row>
                <pref-row dense icon="cpu" heading="Electron"><span class="value">${i.electron || ''}</span></pref-row>
                <pref-row dense icon="key" heading="Licence"><span class="value">GPL-3.0</span></pref-row>
                <pref-row dense icon="external" heading="Source" subtitle="Epsilon is a local-only fork; nothing leaves this Mac unless you add a cloud model key">
                    <pref-button @click=${() => window.api?.preferences.openExternal(REPO_URL)}><span class="link">github.com/ssolann/epsilon ${icon('external', 13)}</span></pref-button>
                </pref-row>
            </pref-card>

            <h2>Application</h2>
            <pref-card>
                <pref-row dense icon="power" heading="Quit Epsilon" subtitle="Stops listening and closes every window">
                    <pref-button @click=${() => window.api?.preferences.quitApplication()}>Quit</pref-button>
                </pref-row>
            </pref-card>
        `;
    }
}
customElements.define('preferences-about-page', PreferencesAboutPage);
