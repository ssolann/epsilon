import { html, css, svg, LitElement, nothing } from '../assets/lit-core-2.7.4.min.js';
import { overlayTokens, overlayControls, overlayMarkdown } from '../styles/tokens.js';

let highlightLibrary;
function loadHighlight() {
    if (!highlightLibrary) {
        highlightLibrary = window.hljs ? Promise.resolve() : new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = '../assets/highlight-11.9.0.min.js';
            script.onload = resolve;
            script.onerror = reject;
            document.head.appendChild(script);
        });
    }
    return highlightLibrary;
}

let markdownLibraries;
function loadMarkdown() {
    if (!markdownLibraries) {
        markdownLibraries = Promise.all([
            ['marked', '../assets/marked-4.3.0.min.js'],
            ['DOMPurify', '../assets/dompurify-3.0.7.min.js'],
        ].map(([global, src]) => window[global] ? Promise.resolve() : new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = src;
            script.onload = resolve;
            script.onerror = reject;
            document.head.appendChild(script);
        })));
    }
    return markdownLibraries;
}

const copyIcon = svg`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;

/** The conversation body inside MainHeader. It never owns or resizes a window. */
export class AskView extends LitElement {
    static properties = {
        state: { attribute: false },
        copied: { state: true },
        copyError: { state: true },
    };

    static styles = [overlayTokens, overlayControls, overlayMarkdown, css`
        :host { display: block; height: 100%; min-height: 0; -webkit-app-region: no-drag; }
        .conversation { height: 100%; overflow-y: auto; overscroll-behavior: contain; }
        .turns { padding: 18px 20px 24px; }
        .turn + .turn { margin-top: 28px; }
        .user { display: flex; justify-content: flex-end; margin-bottom: 14px; }
        .bubble {
            max-width: 80%; padding: 11px 15px; border-radius: 20px 20px 6px 20px;
            background: rgba(255,255,255,.13); color: var(--text); font-size: 14px;
            line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text;
        }
        .answer { overflow-wrap: anywhere; min-width: 0; }
        .copy { margin: 8px 0 0; width: 28px; height: 28px; }
        .copy.copied { width: auto; padding: 0 8px; font-size: 12px; }
        .status { display: flex; align-items: center; gap: 9px; min-height: 24px; color: rgba(255,255,255,.72); font-size: 13px; }
        .thinking-dots { display: inline-flex; gap: 4px; }
        .thinking-dots i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; animation: thinking 1.2s ease-in-out infinite; }
        .thinking-dots i:nth-child(2) { animation-delay: 150ms; }
        .thinking-dots i:nth-child(3) { animation-delay: 300ms; }
        @keyframes thinking { 0%, 75%, 100% { opacity: .35; transform: translateY(0); } 35% { opacity: 1; transform: translateY(-3px); } }
        .stream-status { margin-top: 8px; font-size: 12px; }
        .error { color: #ffd1cf; font-size: 13px; margin-top: 12px; }
        .markdown { white-space: normal; }
        .markdown:empty { display: none; }
        :host([inert]) .thinking-dots i { animation-play-state: paused; }
        @media (prefers-reduced-motion: reduce) { .thinking-dots i { animation: none; opacity: .75; } }
    `];

    constructor() {
        super();
        this.state = {};
        this.copied = -1;
        this.copyError = '';
        this.followLatest = true;
        this._scrollUp = () => this.scrollBy(-120);
        this._scrollDown = () => this.scrollBy(120);
    }

    connectedCallback() {
        super.connectedCallback();
        window.api?.askView.onScrollResponseUp(this._scrollUp);
        window.api?.askView.onScrollResponseDown(this._scrollDown);
        loadMarkdown().then(() => this.isConnected && this.renderAnswers(true)).catch(() => {
            // Plain text remains visible if optional Markdown libraries cannot load.
        });
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        window.api?.askView.removeOnScrollResponseUp(this._scrollUp);
        window.api?.askView.removeOnScrollResponseDown(this._scrollDown);
        clearTimeout(this.copyTimer);
        this.sizeObserver?.disconnect();
    }

    firstUpdated() {
        // The header sizes its window to the conversation; tell it whenever the content changes.
        const turns = this.shadowRoot?.querySelector('.turns');
        if (!turns || typeof ResizeObserver === 'undefined') return;
        this.sizeObserver = new ResizeObserver(entries => {
            const height = entries[0]?.contentRect?.height || 0;
            this.dispatchEvent(new CustomEvent('content-size', { detail: { height: height + 42 }, bubbles: true, composed: true }));
        });
        this.sizeObserver.observe(turns);
    }

    get turns() {
        const s = this.state;
        const current = s.currentQuestion || s.currentResponse || s.isLoading || s.isStreaming || s.error;
        return [...(s.history || []), ...(current ? [{ question: s.currentQuestion, response: s.currentResponse, error: s.error, current: true }] : [])];
    }

    scrollBy(amount) {
        const body = this.shadowRoot?.querySelector('.conversation');
        if (body) body.scrollTop += amount;
    }

    onScroll(e) {
        const el = e.currentTarget;
        this.followLatest = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    }

    updated(changed) {
        if (changed.has('state')) {
            const previous = changed.get('state');
            if (previous?.currentQuestion !== this.state.currentQuestion || (!previous?.isLoading && this.state.isLoading)) {
                this.followLatest = true;
            }
            this.renderAnswers();
        }
    }

    renderAnswers(force = false) {
        const turns = this.turns;
        this.shadowRoot?.querySelectorAll('.answer').forEach((el, index) => {
            const text = turns[index]?.response || '';
            if (!force && el._renderedText === text) return;
            el._renderedText = text;
            if (window.marked && window.DOMPurify) {
                el.innerHTML = window.DOMPurify.sanitize(window.marked.parse(text, { gfm: true, breaks: true }), { FORBID_TAGS: ['img', 'style'] });
            } else {
                el.textContent = text;
            }
        });
        const body = this.shadowRoot?.querySelector('.conversation');
        if (body && this.followLatest) body.scrollTop = body.scrollHeight;
        this.highlightFinished(turns);
    }

    /** Colour code blocks in answers that are no longer streaming. Once per block. */
    highlightFinished(turns) {
        const answers = this.shadowRoot?.querySelectorAll('.answer') || [];
        const pending = [];
        answers.forEach((el, index) => {
            const turn = turns[index];
            if (!turn || (turn.current && (this.state.isStreaming || this.state.isLoading))) return;
            el.querySelectorAll('pre code:not([data-highlighted])').forEach(block => pending.push(block));
        });
        if (!pending.length) return;
        loadHighlight().then(() => {
            if (!window.hljs) return;
            pending.forEach(block => {
                if (!block.isConnected || block.hasAttribute('data-highlighted')) return;
                try { window.hljs.highlightElement(block); } catch { /* leave it plain */ }
                block.setAttribute('data-highlighted', 'true');
            });
        }).catch(() => {});
    }

    async copyAnswer(index) {
        try {
            await navigator.clipboard.writeText(this.turns[index].response);
            this.copied = index;
            this.copyError = '';
            clearTimeout(this.copyTimer);
            this.copyTimer = setTimeout(() => { this.copied = -1; }, 1500);
        } catch {
            this.copyError = 'Could not copy. Select the answer text and copy it manually.';
        }
    }

    render() {
        const waiting = this.state.isLoading || (this.state.isStreaming && !this.state.currentResponse);
        return html`<div class="conversation scroll" role="region" aria-label="Conversation" tabindex="0" @scroll=${this.onScroll}><div class="turns">
            ${this.turns.map((turn, index) => html`<article class="turn">
                <div class="user"><div class="bubble">${turn.question || 'Ask about my screen'}</div></div>
                <div class="answer markdown"></div>
                ${turn.current && waiting ? html`<div class="status" role="status"><span class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span>Thinking…</div>` : nothing}
                ${turn.current && this.state.isStreaming && !waiting ? html`<div class="status stream-status" role="status">Responding…</div>` : nothing}
                ${turn.response && !(turn.current && this.state.isStreaming) ? html`<button class="icon-button copy ${this.copied === index ? 'copied' : ''}" aria-label="Copy answer" title="Copy answer" @click=${() => this.copyAnswer(index)}>${this.copied === index ? 'Copied' : copyIcon}</button>` : nothing}
                ${turn.error ? html`<div class="error" role="alert">${turn.error}</div>` : nothing}
            </article>`)}
            ${this.copyError ? html`<div class="error" role="status">${this.copyError}</div>` : nothing}
        </div></div>`;
    }
}

customElements.define('ask-view', AskView);
