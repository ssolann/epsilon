import { html, css, LitElement, nothing } from '../assets/lit-core-2.7.4.min.js';
import { baseStyles } from './components.js';
import { updateStatusCopy } from '../../features/settings/updateCopy.js';

/**
 * Each switch on this page is one of these. `value` is the last confirmed
 * state from main, `pending` holds the switch while a write is in flight,
 * and `error` is shown under the control until the next attempt.
 */
const SETTING = {
    contentProtection: { get: api => api.getContentProtectionStatus(), set: (api, v) => api.setContentProtection(v) },
    loginItem:         { get: api => api.getLoginItem(),               set: (api, v) => api.setLoginItem(v) },
    autoHide:          { get: api => api.getAutoHide(),                set: (api, v) => api.setAutoHide(v) },
    autoUpdate:        { get: api => api.getAutoUpdate(),              set: async (api, v) => {
        const result = await api.setAutoUpdate(v);
        if (result && result.success === false) throw new Error(result.error || 'Could not save');
        return v;
    } },
};

const isMac = window.api?.platform?.isMacOS ?? true;

export class PreferencesGeneralPage extends LitElement {
    static properties = {
        info: { state: true },
        settings: { state: true },   // id -> { value, loaded, pending, error }
        updateStatus: { state: true },
        checking: { state: true },
    };

    static styles = [baseStyles, css`
        :host { display: block; }
        h2 {
            margin: 24px 4px 8px;
            font-size: 13px;
            font-weight: 400;
            color: var(--pref-text-2);
        }
        h2:first-of-type { margin-top: 0; }
        .version { font-variant-numeric: tabular-nums; }
        .stack { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
        .retry {
            border: none; background: none; padding: 0; margin-left: 6px;
            font-size: 13px; color: var(--pref-text);
            text-decoration: underline; text-underline-offset: 2px;
            cursor: pointer;
        }
    `];

    constructor() {
        super();
        this.info = null;
        this.settings = Object.fromEntries(Object.keys(SETTING).map(id => [id, { value: false, loaded: false, pending: false, error: '' }]));
        this.updateStatus = null;
        this.checking = false;
        this._onSettingsUpdated = () => this.load();
        // The overlay's eye toggle changes the same state; follow it live.
        this._onProtectionChanged = (event, enabled) => this._confirm('contentProtection', Boolean(enabled));
    }

    connectedCallback() {
        super.connectedCallback();
        this.load();
        window.api?.preferences.onSettingsUpdated(this._onSettingsUpdated);
        window.api?.preferences.onContentProtectionChanged(this._onProtectionChanged);
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        window.api?.preferences.removeOnSettingsUpdated(this._onSettingsUpdated);
        window.api?.preferences.removeOnContentProtectionChanged(this._onProtectionChanged);
    }

    _patch(id, patch) {
        this.settings = { ...this.settings, [id]: { ...this.settings[id], ...patch } };
    }

    _confirm(id, value) {
        this._patch(id, { value: Boolean(value), loaded: true, pending: false, error: '' });
    }

    /** Every value loads on its own; one failed read does not blank the others. */
    async load() {
        const api = window.api?.preferences;
        if (!api) return;
        api.getAppInfo().then(info => { this.info = info; }).catch(() => {});
        await Promise.all(Object.entries(SETTING).map(async ([id, def]) => {
            try {
                this._confirm(id, await def.get(api));
            } catch (error) {
                this._patch(id, { loaded: true, error: 'Could not read this setting.' });
            }
        }));
    }

    /** Write one switch. The switch stays where it was until main confirms. */
    async change(id, e) {
        const api = window.api?.preferences;
        const entry = this.settings[id];
        if (!api || entry.pending) return;
        const next = Boolean(e.detail.checked);
        this._patch(id, { pending: true, error: '' });
        try {
            const confirmed = await SETTING[id].set(api, next);
            this._confirm(id, confirmed === undefined ? next : confirmed);
        } catch (error) {
            this._patch(id, { pending: false, error: 'Could not save.' });
        }
    }

    async checkForUpdates() {
        if (this.checking) return;
        this.checking = true;
        this.updateStatus = null;
        try {
            const result = await window.api.preferences.checkForUpdates();
            this.updateStatus = updateStatusCopy(result, { autoUpdate: this.settings.autoUpdate.value });
        } catch (error) {
            this.updateStatus = updateStatusCopy(null, {});
        } finally {
            this.checking = false;
        }
    }

    renderToggle(id, label) {
        const s = this.settings[id];
        return html`
            <div class="stack">
                <pref-toggle label=${label} .checked=${s.value} ?pending=${s.pending} ?disabled=${!s.loaded} @change=${e => this.change(id, e)}></pref-toggle>
                ${s.error ? html`<pref-note kind="error">${s.error}<button class="retry" @click=${() => this.load()}>Retry</button></pref-note>` : nothing}
            </div>`;
    }

    _goToModels() {
        this.dispatchEvent(new CustomEvent('navigate', { detail: { page: 'models' }, bubbles: true, composed: true }));
    }

    render() {
        const version = this.info?.version || '';
        const loginSubtitle = isMac ? 'Start Epsilon when you log in to your Mac' : 'Start Epsilon when you sign in';
        return html`
            <h2>Models</h2>
            <pref-card>
                <pref-row icon="key" heading="API keys and models" subtitle="Add provider keys, run local models, and choose which model answers">
                    <pref-button @click=${this._goToModels}>Open Models</pref-button>
                </pref-row>
            </pref-card>

            <h2>Software update</h2>
            <pref-card>
                <pref-row icon="download" heading="Epsilon" subtitle=${version ? `Version ${version}` : 'Reading version'} class="version">
                    ${this.updateStatus ? html`<pref-note kind=${this.updateStatus.kind}>${this.updateStatus.text}</pref-note>` : nothing}
                    <pref-button ?disabled=${this.checking} @click=${this.checkForUpdates}>${this.checking ? 'Checking' : 'Check for updates'}</pref-button>
                </pref-row>
            </pref-card>

            <h2>Preferences</h2>
            <pref-card>
                <pref-row icon="eye" heading="Undetectability" subtitle="Hide Epsilon from screen sharing and recordings">
                    ${this.renderToggle('contentProtection', 'Undetectability')}
                </pref-row>
                <pref-row icon="power" heading="Open at login" subtitle=${loginSubtitle}>
                    ${this.renderToggle('loginItem', 'Open at login')}
                </pref-row>
            </pref-card>

            <h2>Epsilon</h2>
            <pref-card>
                <pref-row icon="monitorOff" heading="Auto-hide on screen share" subtitle="Hide the overlay while a screen share is running, show it again after">
                    ${this.renderToggle('autoHide', 'Auto-hide on screen share')}
                </pref-row>
                <pref-row icon="refresh" heading="Automatic updates" subtitle="Download updates in the background and install on quit">
                    ${this.renderToggle('autoUpdate', 'Automatic updates')}
                </pref-row>
            </pref-card>
        `;
    }
}
customElements.define('preferences-general-page', PreferencesGeneralPage);
