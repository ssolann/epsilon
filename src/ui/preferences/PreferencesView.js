import { html, css, LitElement, nothing } from '../assets/lit-core-2.7.4.min.js';
import { baseStyles } from './components.js';
import { icon, filledIcon } from './icons.js';
import './KeyboardPage.js';
import './GeneralPage.js';
import './ModelsPage.js';
import './ModesPage.js';
import './AboutPage.js';

/**
 * Pages in sidebar order. `hero` pages open with an icon, title and blurb;
 * the others put their title in the top bar.
 */
const PAGES = [
    { id: 'general',  label: 'General',            icon: 'gear',     tint: 'gray',   hero: true,
      blurb: 'How Epsilon behaves on this Mac: updates, undetectability, and what happens when you share your screen.' },
    { id: 'models',   label: 'Models',             icon: 'cpu',      tint: 'indigo', hero: true,
      blurb: 'API keys for cloud providers, models that run on this Mac, and which model answers and transcribes.' },
    { id: 'modes',    label: 'Modes',              icon: 'sliders',  tint: 'purple', hero: true,
      blurb: 'Prompt presets that shape how Epsilon answers in different kinds of meetings.' },
    { id: 'keyboard', label: 'Keyboard Shortcuts', icon: 'keyboard', tint: 'gray',   hero: false },
    { id: 'privacy',  label: 'Privacy',            icon: 'key',      tint: 'gray',   hero: true,
      blurb: 'What stays on this Mac, what is redacted, and what leaves only when you choose a cloud model.' },
    { id: 'about',    label: 'About',              icon: 'info',     tint: 'blue',   hero: true,
      blurb: 'Version, licence and source.' },
];

/** Pages that are not built yet, with the truthful place their settings live today. */
const PENDING_COPY = {
    privacy: { text: 'Undetectability and auto-hide are on the General page. The redaction policy and data folder arrive here in the next update.' },
};

export class PreferencesView extends LitElement {
    static properties = {
        page: { state: true },
        history: { state: true },
        cursor: { state: true },
        query: { state: true },
        flip: { state: true },
    };

    static styles = [baseStyles, css`
        :host {
            /* Tokens: the reference's warm charcoal ramp, three text roles, one accent. */
            --pref-font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
            --pref-bg: #272424;
            --pref-sidebar: #2c2a2a;
            --pref-surface: #2f2d2d;
            --pref-surface-2: #383636;
            --pref-row-hover: rgba(255, 255, 255, 0.03);
            --pref-control: #3a3838;
            --pref-control-hover: #454343;
            --pref-selected: #403e3e;
            --pref-switch-off: #484646;
            --pref-keycap: #3a3838;
            --pref-hairline: #3a3838;
            --pref-text: #f5f5f5;
            --pref-text-2: #9e9d9d;
            --pref-text-3: #6f6e6e;
            --pref-accent: #00a2e8;
            --pref-accent-soft: rgba(0, 162, 232, 0.25);
            --pref-danger: #ff6961;
            --tint-gray: #929299;
            --tint-red: #f65961;
            --tint-indigo: #5e5ce6;
            --tint-purple: #a970ff;
            --tint-green: #30d158;
            --tint-blue: #0a84ff;

            /* The sidebar takes about a quarter of the window, as in the reference,
               within limits; the gutters breathe with the window too. */
            --gutter: clamp(12px, 2.2vw, 20px);
            box-sizing: border-box;
            display: grid;
            grid-template-columns: clamp(176px, 23vw, 220px) minmax(0, 1fr);
            gap: var(--gutter);
            padding: 8px var(--gutter) 8px 8px;
            width: 100vw;
            height: 100vh;
            background: var(--pref-bg);
            color: var(--pref-text);
            overflow: hidden;
            user-select: none;
            cursor: default;
        }

        /* ── Sidebar: an inset, rounded panel ─────────────────── */
        .sidebar {
            display: flex;
            flex-direction: column;
            min-height: 0;
            background: var(--pref-sidebar);
            border-radius: 12px;
            padding: 44px 12px 12px;
            -webkit-app-region: drag;
        }
        .sidebar > * { -webkit-app-region: no-drag; }
        .search {
            display: flex; align-items: center; gap: 8px;
            height: 28px;
            padding: 0 12px;
            border-radius: 14px;
            background: var(--pref-control);
            color: var(--pref-text-2);
            transition: background-color 120ms ease-out, box-shadow 120ms ease-out;
        }
        .search:focus-within { box-shadow: 0 0 0 2px var(--pref-accent); }
        .search input {
            flex: 1; min-width: 0;
            border: none; outline: none; background: transparent;
            font: inherit; font-size: 13px; color: var(--pref-text);
        }
        .search input::placeholder { color: var(--pref-text-2); }
        .account {
            display: flex; align-items: center; gap: 12px;
            padding: 20px 8px 20px;
        }
        .avatar {
            width: 36px; height: 36px;
            border-radius: 18px;
            display: grid; place-items: center;
            background: var(--pref-control);
            color: var(--pref-text);
        }
        .account .name { font-size: 15px; font-weight: 500; }
        .account .sub { font-size: 13px; color: var(--pref-text-2); margin-top: 1px; }
        nav { display: flex; flex-direction: column; gap: 2px; }
        .nav-item {
            display: flex; align-items: center; gap: 12px;
            height: 36px;
            padding: 0 8px;
            border-radius: 8px;
            border: none;
            background: transparent;
            text-align: left;
            font-size: 14px;
            white-space: nowrap;
            cursor: pointer;
            transition: background-color 120ms ease-out;
        }
        .nav-item > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
        .nav-item:hover { background: rgba(255,255,255,.04); }
        .nav-item[aria-current="page"] { background: var(--pref-selected); }
        .nav-icon {
            flex: 0 0 auto;
            width: 22px; height: 22px;
            border-radius: 6px;
            display: grid; place-items: center;
            color: #fff;
            box-shadow: inset 0 1px 0 rgba(255,255,255,.22), 0 1px 1px rgba(0,0,0,.25);
        }
        .nav-icon.gray { background: var(--tint-gray); }
        .nav-icon.red { background: var(--tint-red); }
        .nav-icon.indigo { background: var(--tint-indigo); }
        .nav-icon.purple { background: var(--tint-purple); }
        .nav-icon.green { background: var(--tint-green); }
        .nav-icon.blue { background: var(--tint-blue); }
        .nav-empty { padding: 12px 8px; font-size: 13px; color: var(--pref-text-3); }
        .sidebar-foot {
            margin-top: auto;
            padding: 12px 8px 4px;
            border-top: 1px solid var(--pref-hairline);
            display: flex; align-items: center; gap: 8px;
            font-size: 13px;
            color: var(--pref-text-2);
        }

        /* ── Content ─────────────────────────────────────────── */
        .content { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
        .topbar {
            display: flex; align-items: center; gap: 16px;
            height: 52px;
            flex: 0 0 auto;
            -webkit-app-region: drag;
        }
        .topbar > * { -webkit-app-region: no-drag; }
        .nav-arrows {
            display: inline-flex;
            align-items: center;
            height: 36px;
            border-radius: 18px;
            background: var(--pref-control);
            padding: 0 4px;
        }
        .nav-arrows button {
            width: 36px; height: 28px;
            border: none; background: transparent;
            border-radius: 14px;
            color: var(--pref-text);
            display: grid; place-items: center;
            cursor: pointer;
            transition: background-color 120ms ease-out;
        }
        .nav-arrows button:hover:not(:disabled) { background: var(--pref-control-hover); }
        .nav-arrows button:disabled { color: var(--pref-text-3); cursor: default; }
        .nav-arrows .sep { width: 1px; height: 16px; background: var(--pref-text-3); opacity: .6; }
        .topbar h1 { margin: 0; font-size: 17px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
        .to-chat {
            margin-left: auto;
            flex: 0 0 auto;
            display: inline-flex; align-items: center; gap: 8px;
            height: 28px;
            padding: 0 14px 0 12px;
            border: none;
            border-radius: 14px;
            background: var(--pref-control);
            color: var(--pref-text);
            font-size: 13px;
            font-weight: 500;
            cursor: pointer;
            transition: background-color 120ms ease-out;
        }
        .to-chat:hover { background: var(--pref-control-hover); }
        @media (max-width: 880px) {
            .to-chat { padding: 0 8px; }
            .to-chat span { display: none; }
            .account .sub { display: none; }
        }

        .scroll {
            flex: 1 1 auto;
            overflow-y: auto;
            padding: 8px 0 32px;
            scrollbar-width: thin;
            scrollbar-color: rgba(255,255,255,.18) transparent;
        }
        .scroll::-webkit-scrollbar { width: 10px; }
        .scroll::-webkit-scrollbar-thumb { background: rgba(255,255,255,.18); border-radius: 5px; border: 3px solid var(--pref-bg); }
        .page { max-width: 760px; min-width: 0; }
        .page-enter-a { animation: rise-a 220ms cubic-bezier(0.2, 0.7, 0.2, 1); }
        .page-enter-b { animation: rise-b 220ms cubic-bezier(0.2, 0.7, 0.2, 1); }
        @keyframes rise-a { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
        @keyframes rise-b { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }

        .hero {
            display: flex; flex-direction: column; align-items: center; text-align: center;
            padding: 24px 32px 28px;
            margin-bottom: 24px;
            border-radius: 18px;
            background: var(--pref-surface);
        }
        .hero .tile {
            width: 56px; height: 56px;
            border-radius: 14px;
            display: grid; place-items: center;
            color: #fff;
            box-shadow: inset 0 1px 0 rgba(255,255,255,.22), 0 4px 12px rgba(0,0,0,.3);
            margin-bottom: 16px;
        }
        .hero .tile.gray { background: linear-gradient(180deg, #a9a9ae, #7d7c83); }
        .hero .tile.indigo { background: linear-gradient(180deg, #6e6cf0, #5250d0); }
        .hero .tile.purple { background: linear-gradient(180deg, #bb8cff, #9a5cf0); }
        .hero .tile.blue { background: linear-gradient(180deg, #2b96ff, #0a78e8); }
        .hero h1 { margin: 0 0 8px; font-size: 24px; font-weight: 600; }
        .hero p { margin: 0; max-width: 52ch; font-size: 13px; line-height: 1.45; color: var(--pref-text-2); }

        .pending { display: flex; align-items: center; gap: 16px; padding: 20px; font-size: 15px; color: var(--pref-text-2); }
        .pending p { flex: 1 1 auto; margin: 0; }
    `];

    constructor() {
        super();
        const params = new URLSearchParams(window.location.search);
        const first = PAGES.some(p => p.id === params.get('page')) ? params.get('page') : 'general';
        this.page = first;
        this.history = [first];
        this.cursor = 0;
        this.query = '';
        this.flip = false;
        this._onNavigate = (event, page) => this.go(page);
        this._onKeydown = (e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'w') { e.preventDefault(); window.api?.preferences.close(); }
            if ((e.metaKey || e.ctrlKey) && e.key === '[') { e.preventDefault(); this.back(); }
            if ((e.metaKey || e.ctrlKey) && e.key === ']') { e.preventDefault(); this.forward(); }
        };
    }

    connectedCallback() {
        super.connectedCallback();
        document.title = 'Epsilon Preferences';
        window.api?.preferences.onNavigate(this._onNavigate);
        window.addEventListener('keydown', this._onKeydown);
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        window.api?.preferences.removeOnNavigate(this._onNavigate);
        window.removeEventListener('keydown', this._onKeydown);
    }

    go(page) {
        if (!PAGES.some(p => p.id === page) || page === this.page) return;
        this.history = [...this.history.slice(0, this.cursor + 1), page];
        this.cursor = this.history.length - 1;
        this.page = page;
        this.flip = !this.flip;
    }
    back() { if (this.cursor > 0) { this.cursor -= 1; this.page = this.history[this.cursor]; this.flip = !this.flip; } }
    forward() { if (this.cursor < this.history.length - 1) { this.cursor += 1; this.page = this.history[this.cursor]; this.flip = !this.flip; } }

    renderPage(def) {
        switch (def.id) {
            case 'general': return html`<preferences-general-page></preferences-general-page>`;
            case 'models': return html`<preferences-models-page></preferences-models-page>`;
            case 'modes': return html`<preferences-modes-page></preferences-modes-page>`;
            case 'keyboard': return html`<preferences-keyboard-page></preferences-keyboard-page>`;
            case 'about': return html`<preferences-about-page></preferences-about-page>`;
            default: {
                const pending = PENDING_COPY[def.id] || {};
                return html`<pref-card><div class="pending"><p>${pending.text || ''}</p></div></pref-card>`;
            }
        }
    }

    render() {
        const def = PAGES.find(p => p.id === this.page);
        const q = this.query.trim().toLowerCase();
        const visible = q ? PAGES.filter(p => p.label.toLowerCase().includes(q)) : PAGES;
        return html`
            <aside class="sidebar">
                <label class="search">
                    ${icon('search', 14)}
                    <input type="search" placeholder="Search" .value=${this.query} @input=${e => (this.query = e.target.value)} />
                </label>
                <div class="account">
                    <div class="avatar">${icon('epsilon', 20)}</div>
                    <div>
                        <div class="name">Epsilon</div>
                        <div class="sub">Local, no account</div>
                    </div>
                </div>
                <nav aria-label="Preferences">
                    ${visible.map(p => html`
                        <button class="nav-item" title=${p.label} aria-current=${p.id === this.page ? 'page' : nothing} @click=${() => this.go(p.id)}>
                            <span class="nav-icon ${p.tint}">${filledIcon(p.icon, 14)}</span>
                            <span>${p.label}</span>
                        </button>`)}
                    ${visible.length === 0 ? html`<div class="nav-empty">Nothing matches “${this.query}”</div>` : nothing}
                </nav>
                <div class="sidebar-foot">${icon('epsilon', 16)} <span>Epsilon</span></div>
            </aside>

            <section class="content">
                <header class="topbar">
                    <div class="nav-arrows">
                        <button title="Back" aria-label="Back" ?disabled=${this.cursor === 0} @click=${this.back}>${icon('chevronLeft', 16)}</button>
                        <span class="sep"></span>
                        <button title="Forward" aria-label="Forward" ?disabled=${this.cursor >= this.history.length - 1} @click=${this.forward}>${icon('chevronRight', 16)}</button>
                    </div>
                    ${def.hero ? nothing : html`<h1>${def.label}</h1>`}
                    <button class="to-chat" title="Close Preferences and show the chat" @click=${() => window.api?.preferences.returnToChat()}>
                        ${icon('messageCircle', 16)}<span>Back to chat</span>
                    </button>
                </header>
                <div class="scroll">
                    <div class="page ${this.flip ? 'page-enter-b' : 'page-enter-a'}" @navigate=${e => this.go(e.detail?.page)}>
                        ${def.hero ? html`
                            <div class="hero">
                                <div class="tile ${def.tint}">${filledIcon(def.icon, 30)}</div>
                                <h1>${def.label}</h1>
                                <p>${def.blurb}</p>
                            </div>` : nothing}
                        ${this.renderPage(def)}
                    </div>
                </div>
            </section>
        `;
    }
}
customElements.define('preferences-view', PreferencesView);
