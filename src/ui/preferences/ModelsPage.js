import { html, css, LitElement, nothing } from '../assets/lit-core-2.7.4.min.js';
import { baseStyles } from './components.js';
import { providerRows, groupProviderRows, providerStatus } from '../../features/settings/providerRows.js';

/**
 * Models: which model answers and which one transcribes, and the providers
 * behind them. Cloud providers take a key; local ones are switched on.
 * Installing local models (Ollama pulls, Whisper downloads) still happens
 * in the overlay's model menu, reachable from the button at the bottom.
 */
export class PreferencesModelsPage extends LitElement {
    static properties = {
        config: { state: true },
        keys: { state: true },
        llm: { state: true },
        stt: { state: true },
        selected: { state: true },
        loaded: { state: true },
        loadError: { state: true },
        editing: { state: true },   // provider id with the key field open
        busy: { state: true },      // provider id or 'llm' | 'stt' while a write runs
        notes: { state: true },     // provider id -> error text
        ollama: { state: true },    // { installed, running, models: [{name, size}] }
        whisperModels: { state: true },  // [{ id, name, size, installed }]
        installing: { state: true },     // model id -> progress 0..100
        pullName: { state: true },
    };

    static styles = [baseStyles, css`
        :host { display: block; }
        h2 { margin: 24px 4px 8px; font-size: 13px; font-weight: 400; color: var(--pref-text-2); }
        h2:first-of-type { margin-top: 0; }
        .status { font-size: 13px; color: var(--pref-text-2); }
        .status.on { color: var(--pref-text); }
        .keyform { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
        .keyform input {
            width: min(240px, 34vw);
            height: 28px;
            padding: 0 12px;
            border: none;
            border-radius: 14px;
            background: var(--pref-control);
            color: var(--pref-text);
            font: inherit;
            font-size: 13px;
            outline: none;
        }
        .keyform input:focus-visible { outline: 2px solid var(--pref-accent); outline-offset: 2px; }
        .keyform input::placeholder { color: var(--pref-text-3); }
        .stack { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
        .progress {
            position: relative;
            width: 120px; height: 4px;
            border-radius: 2px;
            background: var(--pref-control);
            overflow: hidden;
        }
        .progress > span { position: absolute; inset: 0; background: var(--pref-accent); border-radius: 2px; transform-origin: left; transition: transform 300ms ease-out; }
        .pct { font-size: 12px; color: var(--pref-text-2); font-variant-numeric: tabular-nums; min-width: 3ch; text-align: right; }
        .meta { font-size: 13px; color: var(--pref-text-2); font-variant-numeric: tabular-nums; }
        .hint { margin: 8px 4px 0; font-size: 13px; color: var(--pref-text-2); }
    `];

    constructor() {
        super();
        this.config = {};
        this.keys = {};
        this.llm = [];
        this.stt = [];
        this.selected = { llm: null, stt: null };
        this.loaded = false;
        this.loadError = '';
        this.editing = null;
        this.busy = null;
        this.notes = {};
        this.ollama = { installed: false, running: false, models: [] };
        this.whisperModels = [];
        this.installing = {};
        this.pullName = '';
        this._onModelState = () => this.load();
        this._onProgress = (event, data) => {
            if (!data || !data.model) return;
            if (this.installing[data.model] === undefined) return;
            this.installing = { ...this.installing, [data.model]: Math.max(0, Math.min(100, Math.round(data.progress || 0))) };
        };
    }

    connectedCallback() {
        super.connectedCallback();
        this.load();
        window.api?.preferences.onModelStateUpdated(this._onModelState);
        window.api?.preferences.onLocalAIInstallProgress(this._onProgress);
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        window.api?.preferences.removeOnModelStateUpdated(this._onModelState);
        window.api?.preferences.removeOnLocalAIInstallProgress(this._onProgress);
    }

    async load() {
        const api = window.api?.preferences;
        if (!api) return;
        try {
            const result = await api.getModelSettings();
            if (!result?.success) throw new Error(result?.error || 'Could not read model settings');
            const { config, storedKeys, availableLlm, availableStt, selectedModels } = result.data;
            this.config = config || {};
            this.keys = storedKeys || {};
            this.llm = availableLlm || [];
            this.stt = availableStt || [];
            this.selected = selectedModels || { llm: null, stt: null };
            this.loadError = '';
        } catch (error) {
            this.loadError = 'Could not read model settings';
        } finally {
            this.loaded = true;
        }
        this.loadLocal();
    }

    /** Ollama and Whisper state, read after the fast part so the page paints first. */
    async loadLocal() {
        const api = window.api?.preferences;
        if (!api) return;
        try {
            const status = await api.getOllamaStatus();
            if (status) this.ollama = { installed: Boolean(status.installed), running: Boolean(status.running), models: status.models || [] };
        } catch (error) {
            console.warn('[ModelsPage] Ollama status:', error.message);
        }
        try {
            const result = await api.getWhisperInstalledModels();
            if (result?.success) this.whisperModels = result.models || [];
        } catch (error) {
            console.warn('[ModelsPage] Whisper models:', error.message);
        }
    }

    async ollamaAction() {
        if (this.busy) return;
        this.busy = 'ollama-service';
        this._note('ollama', '');
        try {
            if (this.ollama.running) {
                const result = await window.api.preferences.shutdownOllama();
                if (result && result.success === false) throw new Error(result.error);
            } else {
                const result = await window.api.preferences.ensureOllamaReady();
                if (result && result.success === false) throw new Error(result.error);
            }
            await this.loadLocal();
        } catch (error) {
            this._note('ollama', error.message || 'Ollama did not respond');
        } finally {
            this.busy = null;
        }
    }

    async pullOllama() {
        const name = this.pullName.trim();
        if (!name || this.installing[name] !== undefined) return;
        this.installing = { ...this.installing, [name]: 0 };
        this._note('ollama', '');
        try {
            const result = await window.api.preferences.pullOllamaModel(name);
            if (result && result.success === false) throw new Error(result.error || `Could not pull ${name}`);
            this.pullName = '';
            await this.loadLocal();
            await this.load();
        } catch (error) {
            this._note('ollama', error.message || `Could not pull ${name}`);
        } finally {
            const next = { ...this.installing };
            delete next[name];
            this.installing = next;
        }
    }

    async downloadWhisper(id) {
        if (this.installing[id] !== undefined) return;
        this.installing = { ...this.installing, [id]: 0 };
        this._note('whisper', '');
        try {
            const result = await window.api.preferences.downloadWhisperModel(id);
            if (result && result.success === false) throw new Error(result.error || `Could not download ${id}`);
            await this.loadLocal();
            await this.load();
        } catch (error) {
            this._note('whisper', error.message || `Could not download ${id}`);
        } finally {
            const next = { ...this.installing };
            delete next[id];
            this.installing = next;
        }
    }

    renderProgress(id) {
        const pct = this.installing[id];
        return html`<span class="progress" role="progressbar" aria-valuenow=${pct} aria-valuemin="0" aria-valuemax="100"><span style="transform:scaleX(${pct / 100})"></span></span><span class="pct">${pct}%</span>`;
    }

    renderOllamaModels() {
        const o = this.ollama;
        const serviceLabel = !o.installed ? 'Install Ollama' : o.running ? 'Stop' : 'Start';
        const serviceSubtitle = !o.installed ? 'Not installed on this Mac' : o.running ? 'Running' : 'Installed, not running';
        return html`
            <h2>Ollama models</h2>
            <pref-card>
                <pref-row icon="laptop" heading="Ollama service" subtitle=${serviceSubtitle}>
                    <div class="stack">
                        <pref-button ?disabled=${this.busy === 'ollama-service'} @click=${() => this.ollamaAction()}>${this.busy === 'ollama-service' ? 'Working' : serviceLabel}</pref-button>
                        ${this.notes.ollama ? html`<pref-note kind="error">${this.notes.ollama}</pref-note>` : nothing}
                    </div>
                </pref-row>
                ${o.models.map(m => html`
                    <pref-row dense heading=${m.name} subtitle=${m.size && m.size !== 'Unknown' ? String(m.size) : ''}>
                        <span class="meta">${m.installed === false ? 'Installing' : 'Installed'}</span>
                    </pref-row>`)}
                ${Object.keys(this.installing).filter(id => !o.models.some(m => m.name === id) && !this.whisperModels.some(w => w.id === id)).map(id => html`
                    <pref-row dense heading=${id} subtitle="Pulling">${this.renderProgress(id)}</pref-row>`)}
                <pref-row dense heading="Pull a model" subtitle="A name from the Ollama library, like llama3.2:3b">
                    <form class="keyform" @submit=${e => { e.preventDefault(); this.pullOllama(); }}>
                        <input type="text" placeholder="model:tag" aria-label="Ollama model name" .value=${this.pullName} @input=${e => (this.pullName = e.target.value)} ?disabled=${!o.running} />
                        <pref-button ?disabled=${!o.running || !this.pullName.trim()} @click=${() => this.pullOllama()}>Pull</pref-button>
                    </form>
                </pref-row>
            </pref-card>
            ${!o.running ? html`<p class="hint">Start Ollama to pull models and use them for answers</p>` : nothing}
        `;
    }

    renderWhisperModels() {
        const models = this.whisperModels;
        if (!models.length) return nothing;
        return html`
            <h2>Whisper models</h2>
            <pref-card>
                ${models.map(m => html`
                    <pref-row dense heading=${m.name} subtitle=${m.size ? String(m.size) : ''}>
                        ${this.installing[m.id] !== undefined
                            ? this.renderProgress(m.id)
                            : m.installed
                                ? html`<span class="meta">Downloaded</span>`
                                : html`<pref-button @click=${() => this.downloadWhisper(m.id)}>Download</pref-button>`}
                    </pref-row>`)}
                ${this.notes.whisper ? html`<pref-row dense heading=""><pref-note kind="error">${this.notes.whisper}</pref-note></pref-row>` : nothing}
            </pref-card>
        `;
    }

    _note(id, text) { this.notes = { ...this.notes, [id]: text }; }

    async saveKey(id) {
        const input = this.shadowRoot.querySelector(`#key-${id}`);
        const key = (input?.value || '').trim();
        if (!key || this.busy) return;
        this.busy = id;
        this._note(id, '');
        try {
            const result = await window.api.preferences.saveApiKey(id, key);
            if (result && result.success === false) throw new Error(result.error || 'The key was not accepted');
            this.editing = null;
            await this.load();
        } catch (error) {
            this._note(id, error.message || 'The key was not accepted');
        } finally {
            this.busy = null;
        }
    }

    async enableLocal(id, on) {
        if (this.busy) return;
        this.busy = id;
        this._note(id, '');
        try {
            if (on) {
                const result = await window.api.preferences.saveApiKey(id, 'local');
                if (result && result.success === false) throw new Error(result.error || `Could not turn on ${id}`);
            } else {
                await window.api.preferences.removeApiKey(id);
            }
            await this.load();
        } catch (error) {
            this._note(id, error.message || 'Could not change this provider');
        } finally {
            this.busy = null;
        }
    }

    async removeKey(id) {
        if (this.busy) return;
        this.busy = id;
        this._note(id, '');
        try {
            await window.api.preferences.removeApiKey(id);
            await this.load();
        } catch (error) {
            this._note(id, 'Could not remove the key');
        } finally {
            this.busy = null;
        }
    }

    async select(type, e) {
        const modelId = e.detail.value;
        if (!modelId || this.busy) return;
        const previous = this.selected[type];
        this.busy = type;
        this.selected = { ...this.selected, [type]: modelId };
        try {
            const result = await window.api.preferences.setSelectedModel(type, modelId);
            if (result && result.success === false) throw new Error();
        } catch (error) {
            this.selected = { ...this.selected, [type]: previous };
            this._note(type, 'Could not change the model');
        } finally {
            this.busy = null;
        }
    }

    /**
     * One provider's key. A provider without a key shows its field straight
     * away, as the old menu did; a saved key shows its status with Replace
     * and Remove, and Replace opens the same field.
     */
    renderCloud(row) {
        const open = !row.configured || this.editing === row.id;
        const busy = this.busy === row.id;
        const models = [row.llmCount ? `${row.llmCount} answer model${row.llmCount === 1 ? '' : 's'}` : '', row.sttCount ? `${row.sttCount} transcription model${row.sttCount === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
        return html`
            <pref-row icon="cloud" heading=${row.name} subtitle=${row.configured ? `Key saved on this Mac. ${models}` : models}>
                <div class="stack">
                    ${open ? html`
                        <form class="keyform" @submit=${e => { e.preventDefault(); this.saveKey(row.id); }}>
                            <input id="key-${row.id}" type="password" placeholder="${row.name} API key" autocomplete="off" aria-label="${row.name} API key" ?disabled=${busy} />
                            <pref-button primary ?disabled=${busy} @click=${() => this.saveKey(row.id)}>${busy ? 'Checking' : 'Save'}</pref-button>
                            ${row.configured ? html`<pref-button ?disabled=${busy} @click=${() => { this.editing = null; this._note(row.id, ''); }}>Cancel</pref-button>` : nothing}
                        </form>` : html`
                        <div class="keyform">
                            <span class="status on">${providerStatus(row)}</span>
                            <pref-button ?disabled=${busy} @click=${() => { this.editing = row.id; this.updateComplete.then(() => this.shadowRoot.querySelector(`#key-${row.id}`)?.focus()); }}>Replace</pref-button>
                            <pref-button ?disabled=${busy} @click=${() => this.removeKey(row.id)}>Remove</pref-button>
                        </div>`}
                    ${this.notes[row.id] ? html`<pref-note kind="error">${this.notes[row.id]}</pref-note>` : nothing}
                </div>
            </pref-row>`;
    }

    renderLocal(row) {
        const busy = this.busy === row.id;
        const subtitle = row.id === 'ollama' ? 'Language models that run on this Mac' : 'Transcription that runs on this Mac';
        return html`
            <pref-row icon="laptop" heading=${row.name} subtitle=${subtitle}>
                <div class="stack">
                    <pref-toggle label=${row.name} .checked=${row.configured} ?pending=${busy} ?disabled=${!this.loaded} @change=${e => this.enableLocal(row.id, e.detail.checked)}></pref-toggle>
                    ${this.notes[row.id] ? html`<pref-note kind="error">${this.notes[row.id]}</pref-note>` : nothing}
                </div>
            </pref-row>`;
    }

    render() {
        const groups = groupProviderRows(providerRows(this.config, this.keys));
        const noProviders = this.loaded && !this.llm.length && !this.stt.length;
        return html`
            ${this.loadError ? html`<pref-card><pref-row icon="info" heading=${this.loadError}><pref-button @click=${() => this.load()}>Retry</pref-button></pref-row></pref-card>` : nothing}

            <h2>API keys</h2>
            <pref-card>${groups.cloud.map(row => this.renderCloud(row))}</pref-card>
            <p class="hint">Keys stay on this Mac, encrypted with a key from your keychain, and go only to the provider they belong to</p>

            <h2>In use</h2>
            <pref-card>
                <pref-row icon="messageCircle" heading="Answers" subtitle=${noProviders ? 'Add a provider below to choose a model' : 'The model that answers your questions'}>
                    <div class="stack">
                        <pref-select label="Answer model" .options=${this.llm} .value=${this.selected.llm || ''} placeholder="None" ?disabled=${!this.loaded || !this.llm.length || this.busy === 'llm'} @change=${e => this.select('llm', e)}></pref-select>
                        ${this.notes.llm ? html`<pref-note kind="error">${this.notes.llm}</pref-note>` : nothing}
                    </div>
                </pref-row>
                <pref-row icon="mic" heading="Transcription" subtitle=${noProviders ? 'Add a provider below to choose a model' : 'The model that turns speech into text'}>
                    <div class="stack">
                        <pref-select label="Transcription model" .options=${this.stt} .value=${this.selected.stt || ''} placeholder="None" ?disabled=${!this.loaded || !this.stt.length || this.busy === 'stt'} @change=${e => this.select('stt', e)}></pref-select>
                        ${this.notes.stt ? html`<pref-note kind="error">${this.notes.stt}</pref-note>` : nothing}
                    </div>
                </pref-row>
            </pref-card>

            <h2>On this Mac</h2>
            <pref-card>${groups.local.map(row => this.renderLocal(row))}</pref-card>

            ${this.keys.ollama ? this.renderOllamaModels() : nothing}
            ${this.keys.whisper ? this.renderWhisperModels() : nothing}
        `;
    }
}
customElements.define('preferences-models-page', PreferencesModelsPage);
