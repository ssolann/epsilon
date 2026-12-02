const { BrowserWindow } = require('electron');
const { createStreamingLLM } = require('../common/ai/factory');
const modelRegistry = require('../common/ai/modelRegistry');
// Lazy require helper to avoid circular dependency issues
const getWindowManager = () => require('../../window/windowManager');

const getWindowPool = () => {
    try {
        return getWindowManager().windowPool;
    } catch {
        return null;
    }
};

const sessionRepository = require('../common/repositories/session');
const askRepository = require('./repositories');
const { getSystemPrompt } = require('../common/prompts/promptBuilder');
const path = require('node:path');
const fs = require('node:fs');
const os = require('os');
const util = require('util');
const execFile = util.promisify(require('child_process').execFile);
const { desktopCapturer } = require('electron');
const modelStateService = require('../common/services/modelStateService');
const { decideScreenAttachment, applyScreenContextToggle, canSubmit } = require('./screenContext');
// Lazy: settingsService requires windowManager, which requires this module.
const getSettingsService = () => require('../settings/settingsService');

// Try to load sharp, but don't fail if it's not available
let sharp;
try {
    sharp = require('sharp');
    console.log('[AskService] Sharp module loaded successfully');
} catch (error) {
    console.warn('[AskService] Sharp module not available:', error.message);
    console.warn('[AskService] Screenshot functionality will work with reduced image processing capabilities');
    sharp = null;
}
let lastScreenshot = null;

async function captureScreenshot(options = {}) {
    if (process.platform === 'darwin') {
        try {
            const tempPath = path.join(os.tmpdir(), `screenshot-${Date.now()}.jpg`);

            await execFile('screencapture', ['-x', '-t', 'jpg', tempPath]);

            const imageBuffer = await fs.promises.readFile(tempPath);
            await fs.promises.unlink(tempPath);

            if (sharp) {
                try {
                    // Try using sharp for optimal image processing
                    const resizedBuffer = await sharp(imageBuffer)
                        .resize({ height: 384 })
                        .jpeg({ quality: 80 })
                        .toBuffer();

                    const base64 = resizedBuffer.toString('base64');
                    const metadata = await sharp(resizedBuffer).metadata();

                    lastScreenshot = {
                        base64,
                        width: metadata.width,
                        height: metadata.height,
                        timestamp: Date.now(),
                    };

                    return { success: true, base64, width: metadata.width, height: metadata.height };
                } catch (sharpError) {
                    console.warn('Sharp module failed, falling back to basic image processing:', sharpError.message);
                }
            }
            
            // Fallback: Return the original image without resizing
            console.log('[AskService] Using fallback image processing (no resize/compression)');
            const base64 = imageBuffer.toString('base64');
            
            lastScreenshot = {
                base64,
                width: null, // We don't have metadata without sharp
                height: null,
                timestamp: Date.now(),
            };

            return { success: true, base64, width: null, height: null };
        } catch (error) {
            console.error('Failed to capture screenshot:', error);
            return { success: false, error: error.message };
        }
    }

    try {
        const sources = await desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: {
                width: 1920,
                height: 1080,
            },
        });

        if (sources.length === 0) {
            throw new Error('No screen sources available');
        }
        const source = sources[0];
        const buffer = source.thumbnail.toJPEG(70);
        const base64 = buffer.toString('base64');
        const size = source.thumbnail.getSize();

        return {
            success: true,
            base64,
            width: size.width,
            height: size.height,
        };
    } catch (error) {
        console.error('Failed to capture screenshot using desktopCapturer:', error);
        return {
            success: false,
            error: error.message,
        };
    }
}

/**
 * @class
 * @description
 */
class AskService {
    constructor() {
        this.abortController = null;
        // Set by the "Take screenshot" shortcut; consumed by the next sendMessage
        // instead of the automatic capture, so the user gets the screen as it was
        // before the Ask window appeared over it.
        this.pendingScreenshot = null;
        // Session the current thread writes to; cleared by startNewChat.
        this.currentSessionId = null;
        // Whether questions carry a capture of the screen. Persisted in the
        // settings store; `loadPreferences` reads it once windows exist.
        this.useScreenContext = true;
        this.state = {
            isVisible: false,
            isLoading: false,
            isStreaming: false,
            currentQuestion: '',
            currentResponse: '',
            history: [],
            error: '',
            showTextInput: true,
            hasPendingScreenshot: false,
            useScreenContext: true,
        };
        console.log('[AskService] Service instance created.');
    }

    /** The composer and conversation share the header window. */
    _broadcastState() {
        this.state.useScreenContext = this.useScreenContext;
        const pool = getWindowPool();
        for (const name of ['header']) {
            const win = pool?.get(name);
            if (win && !win.isDestroyed()) {
                win.webContents.send('ask:stateUpdate', this.state);
            }
        }
    }

    getState() {
        return { ...this.state, useScreenContext: this.useScreenContext };
    }

    /** Read the persisted Use screen choice. Safe to call more than once. */
    async loadPreferences() {
        try {
            this.useScreenContext = await getSettingsService().getUseScreenContext();
        } catch (error) {
            console.warn('[AskService] Could not read the Use screen setting; keeping it on:', error.message);
            this.useScreenContext = true;
        }
        this._broadcastState();
        return this.useScreenContext;
    }

    getUseScreenContext() {
        return this.useScreenContext;
    }

    /**
     * Turn screen context on or off for the questions that follow. Turning it
     * off also drops a pending manual capture so nothing stale can go out.
     * The draft and the current thread are untouched.
     */
    async setUseScreenContext(enabled) {
        const next = applyScreenContextToggle(enabled, this.pendingScreenshot);
        this.useScreenContext = next.useScreenContext;
        this.pendingScreenshot = next.pendingScreenshot;
        this.state = { ...this.state, hasPendingScreenshot: next.hasPendingScreenshot };
        this._broadcastState();
        try {
            await getSettingsService().setUseScreenContext(this.useScreenContext);
        } catch (error) {
            console.warn('[AskService] Could not persist the Use screen setting:', error.message);
        }
        console.log(`[AskService] Use screen: ${this.useScreenContext ? 'on' : 'off'}`);
        return this.useScreenContext;
    }

    /**
     * The "Ask about your screen" shortcut. Text comes from the composer in
     * the header, so the header decides: send its draft, or a screen-only
     * question when the draft is empty and Use screen is on.
     */
    requestSubmitFromComposer() {
        const header = getWindowPool()?.get('header');
        if (header && !header.isDestroyed()) {
            if (!header.isVisible()) header.show();
            header.focus();
            header.webContents.send('header:submit');
        }
    }

    /**
     * "Take screenshot" shortcut: capture the screen now, open Ask with the input
     * visible, and attach the capture to the next question.
     */
    async captureManualScreenshot() {
        const result = await captureScreenshot({ quality: 'medium' });
        if (!result.success) {
            console.error('[AskService] Manual screenshot failed:', result.error);
            return result;
        }
        this.pendingScreenshot = { base64: result.base64, timestamp: Date.now() };
        console.log('[AskService] Manual screenshot captured; it will go with the next question');
        // A deliberate capture is the user saying "use the screen"; the badge
        // and the toggle must agree, so the toggle follows.
        if (!this.useScreenContext) await this.setUseScreenContext(true);

        this.state = { ...this.state, hasPendingScreenshot: true };
        this._broadcastState();
        const header = getWindowPool()?.get('header');
        if (header && !header.isDestroyed()) {
            if (!header.isVisible()) header.show();
            header.focus();
            header.webContents.send('header:focusComposer');
        }
        return { success: true };
    }

    /**
     * Start a fresh thread: stop any stream, drop the pending screenshot, end
     * the current ask session so the next question opens a new one, hide the
     * answer panel and hand focus to the composer with an empty draft. A
     * running listen session is left alone.
     */
    async startNewChat() {
        if (this.abortController) {
            this.abortController.abort('New chat started.');
            this.abortController = null;
        }
        this.pendingScreenshot = null;

        if (this.currentSessionId) {
            try {
                const session = await sessionRepository.getById(this.currentSessionId);
                if (session && session.session_type === 'ask' && !session.ended_at) {
                    await sessionRepository.end(this.currentSessionId);
                    console.log(`[AskService] Ended ask session ${this.currentSessionId} for a new chat.`);
                }
            } catch (error) {
                console.error('[AskService] Failed to end the current ask session:', error);
            }
            this.currentSessionId = null;
        }

        this.state = {
            isVisible      : false,
            isLoading      : false,
            isStreaming    : false,
            currentQuestion: '',
            currentResponse: '',
            history: [],
            error: '',
            showTextInput  : true,
            hasPendingScreenshot: false,
            useScreenContext: this.useScreenContext,
        };
        this._broadcastState();
        const header = getWindowPool()?.get('header');
        if (header && !header.isDestroyed()) {
            if (!header.isVisible()) header.show();
            header.focus();
            header.webContents.send('header:newChat');
        }
        return { success: true };
    }

    async closeAskWindow () {
        // Back collapses the conversation without deleting it or interrupting a reply.
        this.state = { ...this.state, isVisible: false };
        this._broadcastState();
        return { success: true };
    }

    expandConversation() {
        this.state = { ...this.state, isVisible: true };
        this._broadcastState();
        return { success: true };
    }

    /**
     * Stop the answer in progress. What streamed so far stays on screen and
     * in the session; the composer is free again at once.
     */
    stopResponse() {
        if (!this.state.isLoading && !this.state.isStreaming) return { success: false, error: 'idle' };
        if (this.abortController) {
            this.abortController.abort('Stopped by user');
            this.abortController = null;
        }
        this.state = { ...this.state, isLoading: false, isStreaming: false };
        this._broadcastState();
        return { success: true };
    }
    

    /**
     * 
     * @param {string[]} conversationTexts
     * @returns {string}
     * @private
     */
    _formatConversationForPrompt(conversationTexts) {
        if (!conversationTexts || conversationTexts.length === 0) {
            return 'No conversation history available.';
        }
        return conversationTexts.slice(-30).join('\n');
    }

    /**
     * 
     * @param {string} userPrompt
     * @returns {Promise<{success: boolean, response?: string, error?: string}>}
     */
    async sendMessage(userPrompt, conversationHistoryRaw=[]) {
        if (this.state.isLoading || this.state.isStreaming) return { success: false, error: 'busy' };
        if (!canSubmit({ text: userPrompt, useScreenContext: this.useScreenContext })) {
            console.log('[AskService] Nothing to send: empty question and Use screen is off.');
            return { success: false, error: 'empty' };
        }
        const history = [...(this.state.history || [])];
        if (this.state.currentQuestion || this.state.currentResponse || this.state.error) {
            history.push({ question: this.state.currentQuestion, response: this.state.currentResponse, error: this.state.error });
        }
        this.state = {
            ...this.state,
            isVisible: true,
            history,
            error: '',
            isLoading: true,
            isStreaming: false,
            currentQuestion: userPrompt,
            currentResponse: '',
            showTextInput: false,
            hasPendingScreenshot: false,
        };
        this._broadcastState();

        if (this.abortController) {
            this.abortController.abort('New request received.');
        }
        this.abortController = new AbortController();
        const { signal } = this.abortController;


        let sessionId;

        try {
            console.log(`[AskService] 🤖 Processing message (${userPrompt.trim().length} chars)`);

            sessionId = await sessionRepository.getOrCreateActive('ask');
            if (signal.aborted) return { success: false, error: 'superseded' };
            this.currentSessionId = sessionId;
            await askRepository.addAiMessage({ sessionId, role: 'user', content: userPrompt.trim() });
            console.log(`[AskService] DB: Saved user prompt to session ${sessionId}`);
            
            const modelInfo = await modelStateService.getCurrentModelInfo('llm');
            if (signal.aborted) return { success: false, error: 'superseded' };
            if (!modelInfo || !modelInfo.apiKey) {
                throw new Error('AI model or API key not configured.');
            }
            console.log(`[AskService] Using model: ${modelInfo.model} for provider: ${modelInfo.provider}`);

            // The one place a capture can join a question. Every entry point
            // (Ask window, header composer, screen-only shortcut) lands here.
            let screenshotBase64 = null;
            const attachment = decideScreenAttachment({
                useScreenContext: this.useScreenContext,
                pendingScreenshot: this.pendingScreenshot,
            });
            if (attachment.source === 'pending') {
                screenshotBase64 = this.pendingScreenshot.base64;
                console.log('[AskService] Using the manually captured screenshot');
            } else if (attachment.source === 'capture') {
                const screenshotResult = await captureScreenshot({ quality: 'medium' });
                screenshotBase64 = screenshotResult.success ? screenshotResult.base64 : null;
                if (!screenshotResult.success) console.warn('[AskService] Screen capture failed; sending text only:', screenshotResult.error);
            } else {
                console.log('[AskService] Use screen is off; sending text only');
            }
            if (signal.aborted) return { success: false, error: 'superseded' };
            this.pendingScreenshot = attachment.pendingScreenshot;

            const conversationHistory = this._formatConversationForPrompt(conversationHistoryRaw);

            const systemPrompt = getSystemPrompt('epsilon_analysis', conversationHistory, false);

            const messages = [
                { role: 'system', content: systemPrompt },
                ...history.filter(turn => turn.response && !turn.error).slice(-15).flatMap(turn => [
                    { role: 'user', content: turn.question || 'What is on my screen?' },
                    { role: 'assistant', content: turn.response },
                ]),
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: `User Request: ${userPrompt.trim()}` },
                    ],
                },
            ];

            if (screenshotBase64) {
                messages[messages.length - 1].content.push({
                    type: 'image_url',
                    image_url: { url: `data:image/jpeg;base64,${screenshotBase64}` },
                });
            }
            
            const attempt = async (info) => {
                const streamingLLM = createStreamingLLM(info.provider, {
                    apiKey: info.apiKey,
                    model: info.model,
                    temperature: 0.7,
                    maxTokens: 2048,
                    purpose: 'ask',
                });

                try {
                    const response = await streamingLLM.streamChat(messages);
                    if (signal.aborted) {
                        console.log('[AskService] Request superseded before streaming started; discarding.');
                        try { response.body?.getReader?.().cancel?.(signal.reason); } catch { /* ignore */ }
                        return { success: false, error: 'superseded' };
                    }
                    const askWin = getWindowPool()?.get('header');

                    if (!askWin || askWin.isDestroyed()) {
                        console.error("[AskService] Ask window is not available to send stream to.");
                        response.body.getReader().cancel();
                        return { success: false, error: 'Ask window is not available.' };
                    }

                    const reader = response.body.getReader();
                    signal.addEventListener('abort', () => {
                        console.log(`[AskService] Aborting stream reader. Reason: ${signal.reason}`);
                        reader.cancel(signal.reason).catch(() => { /* 이미 취소된 경우의 오류는 무시 */ });
                    });

                    await this._processStream(reader, askWin, sessionId, signal, response.epsilon);
                    return { success: true };

                } catch (multimodalError) {
                    // 멀티모달 요청이 실패했고 스크린샷이 포함되어 있다면 텍스트만으로 재시도
                    if (screenshotBase64 && this._isMultimodalError(multimodalError)) {
                        console.log(`[AskService] Multimodal request failed, retrying with text-only: ${multimodalError.message}`);
                    
                        // 텍스트만으로 메시지 재구성
                        const textOnlyMessages = [
                            ...messages.slice(0, -1),
                            {
                                role: 'user',
                                content: `User Request: ${userPrompt.trim()}`
                            }
                        ];

                        const fallbackResponse = await streamingLLM.streamChat(textOnlyMessages);

                        if (signal.aborted) {

                            try { fallbackResponse.body?.getReader?.().cancel?.(signal.reason); } catch { /* ignore */ }

                            return { success: false, error: 'superseded' };

                        }
                        const askWin = getWindowPool()?.get('header');

                        if (!askWin || askWin.isDestroyed()) {
                            console.error("[AskService] Ask window is not available for fallback response.");
                            fallbackResponse.body.getReader().cancel();
                            return { success: false, error: 'Ask window is not available.' };
                        }

                        const fallbackReader = fallbackResponse.body.getReader();
                        signal.addEventListener('abort', () => {
                            console.log(`[AskService] Aborting fallback stream reader. Reason: ${signal.reason}`);
                            fallbackReader.cancel(signal.reason).catch(() => {});
                        });

                        await this._processStream(fallbackReader, askWin, sessionId, signal, fallbackResponse.epsilon);
                        return { success: true };
                    } else {
                        // 다른 종류의 에러이거나 스크린샷이 없었다면 그대로 throw
                        throw multimodalError;
                    }
                }
            };

            try {
                return await attempt(modelInfo);
            } catch (error) {
                if (!modelRegistry.isModelUnavailableError(error)) throw error;
                const fallback = await modelStateService.failoverModel('llm', modelInfo.model);
                if (!fallback) throw error;
                return await attempt(fallback);
            }

        } catch (error) {
            if (signal.aborted) return { success: false, error: 'superseded' };
            console.error('[AskService] Error during message processing:', error);
            this.state = {
                ...this.state,
                isLoading: false,
                isStreaming: false,
                showTextInput: true,
                error: error.message || 'Could not complete the response. Please try again.',
            };
            this._broadcastState();

            const askWin = getWindowPool()?.get('header');
            if (askWin && !askWin.isDestroyed()) {
                const streamError = error.message || 'Unknown error occurred';
                askWin.webContents.send('ask-response-stream-error', { error: streamError });
            }

            return { success: false, error: error.message };
        }
    }

    /**
     * 
     * @param {ReadableStreamDefaultReader} reader
     * @param {BrowserWindow} askWin
     * @param {number} sessionId 
     * @param {AbortSignal} signal
     * @returns {Promise<void>}
     * @private
     */
    async _processStream(reader, askWin, sessionId, signal, gateway = null) {
        const decoder = new TextDecoder();
        let fullResponse = '';
        let pendingLine = '';
        const rehydrate = gateway?.rehydrator ? (t) => gateway.rehydrator.push(t) : (t) => t;

        try {
            this.state.isLoading = false;
            this.state.isStreaming = true;
            if (gateway?.hits?.length) {
                const routeNote = gateway.routed === 'fallback' ? ` · routed to ${gateway.provider}` : '';
                fullResponse += `_Redacted before sending: ${gateway.summary}${routeNote}_\n\n`;
                this.state.currentResponse = fullResponse;
            }
            this._broadcastState();
            while (true) {
                if (signal.aborted) break;
                const { done, value } = await reader.read();
                if (signal.aborted) break;
                pendingLine += done ? decoder.decode() : decoder.decode(value, { stream: true });
                const lines = pendingLine.split('\n');
                pendingLine = done ? '' : lines.pop();

                for (const line of lines) {
                    if (line.startsWith('data: ')) {
                        const data = line.substring(6);
                        if (data.trim() === '[DONE]') {
                            return; 
                        }
                        try {
                            const json = JSON.parse(data);
                            const token = rehydrate(json.choices[0]?.delta?.content || '');
                            if (token) {
                                fullResponse += token;
                                this.state.currentResponse = fullResponse;
                                this._broadcastState();
                            }
                        } catch (error) {
                        }
                    }
                }
                if (done) break;
            }
        } catch (streamError) {
            if (signal.aborted) {
                console.log(`[AskService] Stream reading was intentionally cancelled. Reason: ${signal.reason}`);
            } else {
                console.error('[AskService] Error while processing stream:', streamError);
                this.state.error = streamError.message || 'The response was interrupted. Please try again.';
                if (askWin && !askWin.isDestroyed()) {
                    askWin.webContents.send('ask-response-stream-error', { error: streamError.message });
                }
            }
        } finally {
            if (gateway?.rehydrator) fullResponse += gateway.rehydrator.flush();
            if (!signal.aborted) {
                this.state.isStreaming = false;
                this.state.currentResponse = fullResponse;
                this._broadcastState();
            }
            if (fullResponse) {
                 try {
                    await askRepository.addAiMessage({ sessionId, role: 'assistant', content: fullResponse });
                    console.log(`[AskService] DB: Saved partial or full assistant response to session ${sessionId} after stream ended.`);
                } catch(dbError) {
                    console.error("[AskService] DB: Failed to save assistant response after stream ended:", dbError);
                }
            }
        }
    }

    /**
     * @param {string} error
     * @private
     */
    _isMultimodalError(error) {
        const errorMessage = error.message?.toLowerCase() || '';
        return (
            errorMessage.includes('vision') ||
            errorMessage.includes('image') ||
            errorMessage.includes('multimodal') ||
            errorMessage.includes('unsupported') ||
            errorMessage.includes('image_url') ||
            errorMessage.includes('400') ||  // Bad Request often for unsupported features
            errorMessage.includes('invalid') ||
            errorMessage.includes('not supported')
        );
    }

    /**
     * Public method to capture screenshot
     * @param {Object} options - Screenshot options
     * @returns {Promise<{success: boolean, base64?: string, width?: number, height?: number, error?: string}>}
     */
    async captureScreenshot(options = {}) {
        return await captureScreenshot(options);
    }

}

const askService = new AskService();

module.exports = askService;
