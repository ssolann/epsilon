const { BrowserWindow } = require('electron');
const { createStreamingLLM } = require('../common/ai/factory');
const modelRegistry = require('../common/ai/modelRegistry');
// Lazy require helper to avoid circular dependency issues
const getWindowManager = () => require('../../window/windowManager');
const internalBridge = require('../../bridge/internalBridge');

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
        this.state = {
            isVisible: false,
            isLoading: false,
            isStreaming: false,
            currentQuestion: '',
            currentResponse: '',
            showTextInput: true,
            hasPendingScreenshot: false,
        };
        console.log('[AskService] Service instance created.');
    }

    _broadcastState() {
        const askWindow = getWindowPool()?.get('ask');
        if (askWindow && !askWindow.isDestroyed()) {
            askWindow.webContents.send('ask:stateUpdate', this.state);
        }
    }

    async toggleAskButton(inputScreenOnly = false) {
        const askWindow = getWindowPool()?.get('ask');

        let shouldSendScreenOnly = false;
        if (inputScreenOnly && this.state.showTextInput && askWindow && askWindow.isVisible()) {
            shouldSendScreenOnly = true;
            await this.sendMessage('', []);
            return;
        }

        const hasContent = this.state.isLoading || this.state.isStreaming || (this.state.currentResponse && this.state.currentResponse.length > 0);

        if (askWindow && askWindow.isVisible() && hasContent) {
            this.state.showTextInput = !this.state.showTextInput;
            this._broadcastState();
        } else {
            if (askWindow && askWindow.isVisible()) {
                internalBridge.emit('window:requestVisibility', { name: 'ask', visible: false });
                this.state.isVisible = false;
            } else {
                console.log('[AskService] Showing hidden Ask window');
                internalBridge.emit('window:requestVisibility', { name: 'ask', visible: true });
                this.state.isVisible = true;
            }
            if (this.state.isVisible) {
                this.state.showTextInput = true;
                this._broadcastState();
            }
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

        const askWindow = getWindowPool()?.get('ask');
        if (!(askWindow && !askWindow.isDestroyed() && askWindow.isVisible())) {
            internalBridge.emit('window:requestVisibility', { name: 'ask', visible: true });
        }
        this.state = { ...this.state, isVisible: true, showTextInput: true, hasPendingScreenshot: true };
        this._broadcastState();
        return { success: true };
    }

    /**
     * Start a fresh thread: stop any stream, drop the pending screenshot, end
     * the current ask session so the next question opens a new one, and show
     * the window with an empty input. A running listen session is left alone.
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
            isVisible      : true,
            isLoading      : false,
            isStreaming    : false,
            currentQuestion: '',
            currentResponse: '',
            showTextInput  : true,
            hasPendingScreenshot: false,
        };
        this._broadcastState();
        internalBridge.emit('window:requestVisibility', { name: 'ask', visible: true });
        return { success: true };
    }

    async closeAskWindow () {
            if (this.abortController) {
                this.abortController.abort('Window closed by user');
                this.abortController = null;
            }
            this.pendingScreenshot = null;
    
            this.state = {
                isVisible      : false,
                isLoading      : false,
                isStreaming    : false,
                currentQuestion: '',
                currentResponse: '',
                showTextInput  : true,
                hasPendingScreenshot: false,
            };
            this._broadcastState();
    
            internalBridge.emit('window:requestVisibility', { name: 'ask', visible: false });
    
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
        internalBridge.emit('window:requestVisibility', { name: 'ask', visible: true });
        this.state = {
            ...this.state,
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
            this.currentSessionId = sessionId;
            await askRepository.addAiMessage({ sessionId, role: 'user', content: userPrompt.trim() });
            console.log(`[AskService] DB: Saved user prompt to session ${sessionId}`);
            
            const modelInfo = await modelStateService.getCurrentModelInfo('llm');
            if (!modelInfo || !modelInfo.apiKey) {
                throw new Error('AI model or API key not configured.');
            }
            console.log(`[AskService] Using model: ${modelInfo.model} for provider: ${modelInfo.provider}`);

            let screenshotBase64 = null;
            if (this.pendingScreenshot) {
                screenshotBase64 = this.pendingScreenshot.base64;
                this.pendingScreenshot = null;
                console.log('[AskService] Using the manually captured screenshot');
            } else {
                const screenshotResult = await captureScreenshot({ quality: 'medium' });
                screenshotBase64 = screenshotResult.success ? screenshotResult.base64 : null;
            }

            const conversationHistory = this._formatConversationForPrompt(conversationHistoryRaw);

            const systemPrompt = getSystemPrompt('epsilon_analysis', conversationHistory, false);

            const messages = [
                { role: 'system', content: systemPrompt },
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: `User Request: ${userPrompt.trim()}` },
                    ],
                },
            ];

            if (screenshotBase64) {
                messages[1].content.push({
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
                    const askWin = getWindowPool()?.get('ask');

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
                            { role: 'system', content: systemPrompt },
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
                        const askWin = getWindowPool()?.get('ask');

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
            console.error('[AskService] Error during message processing:', error);
            this.state = {
                ...this.state,
                isLoading: false,
                isStreaming: false,
                showTextInput: true,
            };
            this._broadcastState();

            const askWin = getWindowPool()?.get('ask');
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
                if (done) break;

                const chunk = decoder.decode(value);
                const lines = chunk.split('\n').filter(line => line.trim() !== '');

                for (const line of lines) {
                    if (line.startsWith('data: ')) {
                        const data = line.substring(6);
                        if (data === '[DONE]') {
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
            }
        } catch (streamError) {
            if (signal.aborted) {
                console.log(`[AskService] Stream reading was intentionally cancelled. Reason: ${signal.reason}`);
            } else {
                console.error('[AskService] Error while processing stream:', streamError);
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