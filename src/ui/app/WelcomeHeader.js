import { html, css, LitElement } from '../assets/lit-core-2.7.4.min.js';
import { overlayTokens } from '../styles/tokens.js';

export class WelcomeHeader extends LitElement {
    static styles = [overlayTokens, css`
        :host { display: block; }
        .container {
            width: 100%;
            box-sizing: border-box;
            height: auto;
            padding: 24px 20px;
            background: var(--band-bottom);
            backdrop-filter: blur(24px) saturate(1.2);
            box-shadow: 0 1px 0 rgba(255, 255, 255, 0.06) inset, 0 8px 24px rgba(0, 0, 0, 0.28);
            border-radius: var(--radius-shell);
            flex-direction: column;
            justify-content: flex-start;
            align-items: flex-start;
            gap: 32px;
            display: inline-flex;
            -webkit-app-region: drag;
        }
        .close-button {
            -webkit-app-region: no-drag;
            position: absolute;
            top: 16px;
            right: 16px;
            width: 20px;
            height: 20px;
            background: transparent;
            border: none;
            border-radius: 6px;
            color: var(--text-2);
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: all 0.15s ease;
            z-index: 10;
            font-size: 16px;
            line-height: 1;
            padding: 0;
        }
        .close-button:hover { background: var(--hover); color: var(--text); }
        .header-section {
            flex-direction: column;
            justify-content: flex-start;
            align-items: flex-start;
            gap: 4px;
            display: flex;
        }
        .title { color: var(--text); font-size: 17px; font-weight: 600; }
        .subtitle { color: var(--text-2); font-size: 13px; font-weight: 400; }
        .option-card {
            width: 100%;
            justify-content: flex-start;
            align-items: flex-start;
            gap: 8px;
            display: inline-flex;
        }
        .divider {
            width: 1px;
            align-self: stretch;
            position: relative;
            background: var(--hairline);
            border-radius: 1px;
        }
        .option-content {
            flex: 1 1 0;
            flex-direction: column;
            justify-content: flex-start;
            align-items: flex-start;
            gap: 8px;
            display: inline-flex;
            min-width: 0;
        }
        .option-title { color: var(--text); font-size: 14px; font-weight: 500; }
        .option-description {
            color: var(--text-2);
            font-size: 12px;
            font-weight: 400;
            line-height: 18px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .action-button {
            -webkit-app-region: no-drag;
            height: 28px;
            padding: 0 12px;
            background: var(--text);
            border-radius: 14px;
            border: none;
            justify-content: center;
            align-items: center;
            gap: 6px;
            display: flex;
            cursor: pointer;
            transition: background-color 0.2s;
        }
        .action-button:hover { background: #fff; }
        .button-text { color: #111; font-size: 12px; font-weight: 500; }
        .button-icon {
            width: 12px;
            height: 12px;
            position: relative;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        .arrow-icon {
            border: solid #111;
            border-width: 0 1.5px 1.5px 0;
            display: inline-block;
            padding: 3px;
            transform: rotate(-45deg);
            -webkit-transform: rotate(-45deg);
        }
        .footer {
            align-self: stretch;
            text-align: center;
            color: var(--text-2);
            font-size: 12px;
            font-weight: 400;
            line-height: 18px;
        }
        .footer-link {
            text-decoration: underline;
            cursor: pointer;
            -webkit-app-region: no-drag;
        }
    `];

    static properties = {
        apiKeyCallback: { type: Function },
    };

    constructor() {
        super();
        this.apiKeyCallback = () => {};
        this.handleClose = this.handleClose.bind(this);
    }

    updated(changedProperties) {
        super.updated(changedProperties);
        this.dispatchEvent(new CustomEvent('content-changed', { bubbles: true, composed: true }));
    }

    handleClose() {
        if (window.api?.common) {
            window.api.common.quitApplication();
        }
    }

    render() {
        return html`
            <div class="container">
                <button class="close-button" @click=${this.handleClose}>×</button>
                <div class="header-section">
                    <div class="title">Welcome to Epsilon</div>
                    <div class="subtitle">Choose how to connect your AI model</div>
                </div>
                <div class="option-card">
                    <div class="divider"></div>
                    <div class="option-content">
                        <div class="option-title">Connect an AI provider</div>
                        <div class="option-description">
                            Use your own API key (Anthropic, OpenAI, Gemini, Deepgram)<br/>or run fully local with Ollama and Whisper<br/>Everything stays on this machine
                        </div>
                    </div>
                    <button class="action-button" @click=${this.apiKeyCallback}>
                        <div class="button-text">Connect a provider</div>
                        <div class="button-icon"><div class="arrow-icon"></div></div>
                    </button>
                </div>
                <div class="footer">
                    No telemetry. Transcripts and keys are stored locally.
                </div>
            </div>
        `;
    }

}

customElements.define('welcome-header', WelcomeHeader);