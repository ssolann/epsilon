import { html, css, LitElement, nothing } from '../assets/lit-core-2.7.4.min.js';
import { baseStyles } from './components.js';
import { icon } from './icons.js';

/**
 * Modes: the prompt presets. Built-in presets are read-only; your own can
 * be added, edited and removed. Choosing which preset shapes an answer is
 * not wired yet, and the page says so rather than pretending.
 */
export class PreferencesModesPage extends LitElement {
    static properties = {
        presets: { state: true },
        loaded: { state: true },
        editing: { state: true },   // preset id, 'new', or null
        draft: { state: true },     // { title, prompt }
        busy: { state: true },
        error: { state: true },
    };

    static styles = [baseStyles, css`
        :host { display: block; }
        h2 { margin: 24px 4px 8px; font-size: 13px; font-weight: 400; color: var(--pref-text-2); }
        h2:first-of-type { margin-top: 0; }
        .toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 4px 8px; }
        .toolbar p { margin: 0; font-size: 13px; color: var(--pref-text-2); }
        .excerpt { font-size: 13px; color: var(--pref-text-2); max-width: 36ch; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .editor { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
        .editor label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--pref-text-2); }
        .editor input, .editor textarea {
            width: 100%;
            padding: 8px 12px;
            border: none;
            border-radius: 10px;
            background: var(--pref-control);
            color: var(--pref-text);
            font: inherit;
            font-size: 14px;
            outline: none;
            resize: vertical;
        }
        .editor input { height: 32px; padding: 0 12px; }
        .editor textarea { min-height: 120px; line-height: 1.45; }
        .editor input:focus-visible, .editor textarea:focus-visible { outline: 2px solid var(--pref-accent); outline-offset: 2px; }
        .editor .actions { display: flex; justify-content: flex-end; gap: 8px; }
        .empty { padding: 20px; font-size: 15px; color: var(--pref-text-2); }
        .reset { color: var(--pref-text-3); }
    `];

    constructor() {
        super();
        this.presets = [];
        this.loaded = false;
        this.editing = null;
        this.draft = { title: '', prompt: '' };
        this.busy = false;
        this.error = '';
        this._onPresetsUpdated = () => this.load();
    }

    connectedCallback() {
        super.connectedCallback();
        this.load();
        window.api?.preferences.onPresetsUpdated(this._onPresetsUpdated);
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        window.api?.preferences.removeOnPresetsUpdated(this._onPresetsUpdated);
    }

    async load() {
        try {
            this.presets = (await window.api?.preferences.getPresets()) || [];
            this.error = '';
        } catch (error) {
            this.error = 'Could not read presets';
        } finally {
            this.loaded = true;
        }
    }

    startNew() {
        this.editing = 'new';
        this.draft = { title: '', prompt: '' };
        this.error = '';
        this._focusTitle();
    }

    startEdit(preset) {
        this.editing = preset.id;
        this.draft = { title: preset.title || '', prompt: preset.prompt || '' };
        this.error = '';
        this._focusTitle();
    }

    cancel() {
        this.editing = null;
        this.error = '';
    }

    _focusTitle() {
        this.updateComplete.then(() => this.shadowRoot?.querySelector('.editor input')?.focus());
    }

    async save() {
        const title = this.draft.title.trim();
        const prompt = this.draft.prompt.trim();
        if (!title || !prompt || this.busy) return;
        this.busy = true;
        this.error = '';
        try {
            const result = this.editing === 'new'
                ? await window.api.preferences.createPreset(title, prompt)
                : await window.api.preferences.updatePreset(this.editing, title, prompt);
            if (result && result.success === false) throw new Error(result.error || 'Could not save');
            this.editing = null;
            await this.load();
        } catch (error) {
            this.error = error.message || 'Could not save the preset';
        } finally {
            this.busy = false;
        }
    }

    async remove(preset) {
        if (this.busy) return;
        this.busy = true;
        this.error = '';
        try {
            const result = await window.api.preferences.deletePreset(preset.id);
            if (result && result.success === false) throw new Error(result.error || 'Could not delete');
            if (this.editing === preset.id) this.editing = null;
            await this.load();
        } catch (error) {
            this.error = error.message || 'Could not delete the preset';
        } finally {
            this.busy = false;
        }
    }

    renderEditor() {
        return html`
            <pref-card>
                <div class="editor">
                    <label>Name
                        <input type="text" placeholder="Interview" .value=${this.draft.title} @input=${e => (this.draft = { ...this.draft, title: e.target.value })} />
                    </label>
                    <label>Prompt
                        <textarea placeholder="How Epsilon should answer in this mode" .value=${this.draft.prompt} @input=${e => (this.draft = { ...this.draft, prompt: e.target.value })}></textarea>
                    </label>
                    ${this.error ? html`<pref-note kind="error">${this.error}</pref-note>` : nothing}
                    <div class="actions">
                        <pref-button ?disabled=${this.busy} @click=${this.cancel}>Cancel</pref-button>
                        <pref-button primary ?disabled=${this.busy || !this.draft.title.trim() || !this.draft.prompt.trim()} @click=${this.save}>${this.busy ? 'Saving' : 'Save'}</pref-button>
                    </div>
                </div>
            </pref-card>`;
    }

    renderRow(preset, builtIn) {
        if (this.editing === preset.id) return this.renderEditor();
        return html`
            <pref-row dense icon=${builtIn ? 'sliders' : 'messageCircle'} heading=${preset.title} subtitle=${preset.prompt || ''}>
                ${builtIn
                    ? html`<span class="excerpt">Built in</span>`
                    : html`
                        <pref-button ?disabled=${this.busy} @click=${() => this.startEdit(preset)}>Edit</pref-button>
                        <pref-button ?disabled=${this.busy} @click=${() => this.remove(preset)}>Delete</pref-button>`}
            </pref-row>`;
    }

    render() {
        const mine = this.presets.filter(p => p.is_default === 0);
        const builtIn = this.presets.filter(p => p.is_default !== 0);
        return html`
            <div class="toolbar">
                <p>Presets are saved on this Mac. Picking one per conversation arrives in a later update.</p>
                <pref-button primary ?disabled=${this.editing === 'new' || this.busy} @click=${this.startNew}>New preset</pref-button>
            </div>

            <h2>Your presets</h2>
            ${this.editing === 'new' ? this.renderEditor() : nothing}
            ${mine.length || this.editing === 'new'
                ? html`<pref-card>${mine.map(p => this.renderRow(p, false))}</pref-card>`
                : html`<pref-card><div class="empty">${this.loaded ? 'No presets of your own yet' : 'Reading presets'}</div></pref-card>`}
            ${this.error && !this.editing ? html`<pref-note kind="error">${this.error}</pref-note>` : nothing}

            ${builtIn.length ? html`
                <h2>Built in</h2>
                <pref-card>${builtIn.map(p => this.renderRow(p, true))}</pref-card>` : nothing}
        `;
    }
}
customElements.define('preferences-modes-page', PreferencesModesPage);
