const { BrowserWindow } = require('electron');
const SttService = require('./stt/sttService');
const SummaryService = require('./summary/summaryService');
const authService = require('../common/services/authService');
const sessionRepository = require('../common/repositories/session');
const sttRepository = require('./stt/repositories');
const summaryRepository = require('./summary/repositories');
const { topicFromSummaryText, isPlaceholderTitle } = require('../export/sessionMarkdown');
const internalBridge = require('../../bridge/internalBridge');

// How long closing a session waits for the auto-export before moving on.
const FINISH_EXPORT_TIMEOUT_MS = 3000;

class ListenService {
    constructor() {
        this.sttService = new SttService();
        this.summaryService = new SummaryService();
        this.currentSessionId = null;
        this.isInitializingSession = false;
        this.captureFailing = false;
        // Settles once every completed turn so far is in the database; closeSession waits for it.
        this.turnSaves = Promise.resolve();

        this.setupServiceCallbacks();
        // The sidecar getter is lazy: subscribing spawns nothing.
        if (process.platform === 'darwin') this.watchCaptureSidecar();
        console.log('[ListenService] Service instance created.');
    }

    setupServiceCallbacks() {
        // STT service callbacks
        this.sttService.setCallbacks({
            onTranscriptionComplete: (speaker, text, timing) => {
                const save = this.handleTranscriptionComplete(speaker, text, timing).catch(error => {
                    console.error('[ListenService] Failed to handle a completed turn:', error);
                });
                // Every save so far, as one promise with no value: it stays flat however long the meeting.
                this.turnSaves = Promise.all([this.turnSaves, save]).then(() => {});
            },
            onStatusUpdate: (status) => {
                this.sendToRenderer('update-status', status);
            }
        });

        // Summary service callbacks
        this.summaryService.setCallbacks({
            onAnalysisComplete: (data) => {
                console.log('📊 Analysis completed:', data);
            },
            onStatusUpdate: (status) => {
                this.sendToRenderer('update-status', status);
            }
        });
    }

    sendToRenderer(channel, data) {
        const { windowPool } = require('../../window/windowManager');
        const listenWindow = windowPool?.get('listen');
        
        if (listenWindow && !listenWindow.isDestroyed()) {
            listenWindow.webContents.send(channel, data);
        }
    }

    /**
     * Closes the session because capture is gone (the sidecar never became
     * ready, the supervisor gave up, or macOS refused a permission) and tells
     * the header, which shows the session as ended with `error`.
     *
     * Runs at most once per session: `closeSession` empties the STT sessions
     * before its first await, so a second call in the same tick already sees
     * an inactive session; `captureFailing` covers the rest of the close, and
     * makes a concurrent Stop click stand aside. Never rejects.
     */
    async failSession(error) {
        if (this.captureFailing || !this.sttService.isSessionActive()) return;
        this.captureFailing = true;
        console.error('[ListenService] capture failed, closing session:', error);
        try {
            await this.closeSession();
            this.sendToRenderer('session-state-changed', { isActive: false });
            const { windowPool } = require('../../window/windowManager');
            const header = windowPool.get('header');
            if (header && !header.isDestroyed()) {
                header.webContents.send('listen:changeSessionResult', { success: false, closed: true, error });
            }
        } catch (err) {
            // Fire-and-forget from a sync listener: never an unhandled rejection.
            console.error('[ListenService] closing the session after a capture failure threw:', err);
        } finally {
            this.captureFailing = false;
        }
    }

    /**
     * The native capture sidecar respawns itself after a crash and retries a
     * dead source on its own; the UI only hears about it when the supervisor
     * gives up or when macOS refused a permission. Reconnects and recoverable
     * device errors are logged only: `update-status` has no renderer listener.
     */
    watchCaptureSidecar() {
        const { getCaptureSidecar } = require('./capture/captureSidecar');
        const { captureFailureReason } = require('./captureFailure');
        const sidecar = getCaptureSidecar();

        // A `running: false, reconnecting: false` state also arrives on a
        // normal stop, so the session is never failed from here; the
        // supervisor says `gave_up` explicitly.
        let wasReconnecting = false;
        sidecar.on('state', (state) => {
            if (state.reconnecting) {
                if (!wasReconnecting) console.warn('[ListenService] capture sidecar restarting');
                wasReconnecting = true;
            } else if (state.running && wasReconnecting) {
                wasReconnecting = false;
                console.log('[ListenService] capture sidecar back after a restart');
            } else if (!state.running) {
                wasReconnecting = false;
            }
        });

        sidecar.on('event', (ev) => {
            if (!ev) return;
            if (ev.event === 'error') {
                console.error('[ListenService] capture sidecar error:', ev.code, ev.source || '', ev.message || '');
            }
            const reason = captureFailureReason(ev, { audioRunning: this.sttService.isMacOSAudioRunning() });
            if (reason) void this.failSession(reason);
        });
    }

    async handleListenRequest(listenButtonText) {
        const { windowPool, ensureFeatureWindow } = require('../../window/windowManager');
        let listenWindow = windowPool.get('listen');
        const header = windowPool.get('header');

        try {
            switch (listenButtonText) {
                case 'Listen':
                    console.log('[ListenService] changeSession to "Listen"');
                    // The listen renderer has to be loaded first: initializeSession
                    // ends by sending it `change-listen-capture-state`, and the
                    // renderer answers that with `listen:startMacosSystemAudio`,
                    // which is what starts the capture sidecar.
                    listenWindow = await ensureFeatureWindow('listen');
                    internalBridge.emit('window:requestVisibility', { name: 'listen', visible: true });
                    await this.initializeSession();
                    if (listenWindow && !listenWindow.isDestroyed()) {
                        listenWindow.webContents.send('session-state-changed', { isActive: true });
                    }
                    break;
        
                case 'Stop':
                    console.log('[ListenService] changeSession to "Stop"');
                    if (this.captureFailing) {
                        // A capture failure is already closing the session and
                        // will answer the header with closed:true; a second
                        // close would land the button on 'idle' over the summary.
                        console.log('[ListenService] Stop during a capture failure: letting the failure close the session');
                        return;
                    }
                    await this.closeSession();
                    if (listenWindow && !listenWindow.isDestroyed()) {
                        listenWindow.webContents.send('session-state-changed', { isActive: false });
                    }
                    break;
        
                case 'Done':
                    console.log('[ListenService] changeSession to "Done"');
                    internalBridge.emit('window:requestVisibility', { name: 'listen', visible: false });
                    if (listenWindow && !listenWindow.isDestroyed()) {
                        listenWindow.webContents.send('session-state-changed', { isActive: false });
                    }
                    break;
        
                default:
                    throw new Error(`[ListenService] unknown listenButtonText: ${listenButtonText}`);
            }
            
            header.webContents.send('listen:changeSessionResult', { success: true });

        } catch (error) {
            console.error('[ListenService] error in handleListenRequest:', error);
            header.webContents.send('listen:changeSessionResult', { success: false });
            throw error; 
        }
    }

    async handleTranscriptionComplete(speaker, text, timing) {
        console.log(`[ListenService] Transcription complete: ${speaker} - ${text}`);
        
        // Save to database
        await this.saveConversationTurn(speaker, text, timing);
        
        // Add to summary service for analysis
        this.summaryService.addConversationTurn(speaker, text);
    }

    async saveConversationTurn(speaker, transcription, timing = {}) {
        // Read once: the session can end while the writes below are awaited.
        const sessionId = this.currentSessionId;
        if (!sessionId) {
            console.error('[DB] Cannot save turn, no active session ID.');
            return;
        }
        if (transcription.trim() === '') return;

        try {
            await sessionRepository.touch(sessionId);
            await sttRepository.addTranscript({
                sessionId,
                speaker: speaker,
                text: transcription.trim(),
                startedAtMs: timing.startedAtMs,
                endedAtMs: timing.endedAtMs,
            });
            console.log(`[DB] Saved transcript for session ${sessionId}: (${speaker})`);
        } catch (error) {
            console.error('Failed to save transcript to DB:', error);
        }
    }

    async initializeNewSession() {
        try {
            // The UID is no longer passed to the repository method directly.
            // The adapter layer handles UID injection. We just ensure a user is available.
            const user = authService.getCurrentUser();
            if (!user) {
                // This case should ideally not happen as authService initializes a default user.
                throw new Error("Cannot initialize session: auth service not ready.");
            }
            
            this.currentSessionId = await sessionRepository.getOrCreateActive('listen');
            console.log(`[DB] New listen session ensured: ${this.currentSessionId}`);

            // Set session ID for summary service
            this.summaryService.setSessionId(this.currentSessionId);
            
            // Reset conversation history
            this.summaryService.resetConversationHistory();

            console.log('New conversation session started:', this.currentSessionId);
            return true;
        } catch (error) {
            console.error('Failed to initialize new session in DB:', error);
            this.currentSessionId = null;
            return false;
        }
    }

    async initializeSession(language = 'en') {
        if (this.isInitializingSession) {
            console.log('Session initialization already in progress.');
            return false;
        }

        this.isInitializingSession = true;
        this.sendToRenderer('session-initializing', true);
        this.sendToRenderer('update-status', 'Initializing sessions...');

        try {
            // Initialize database session
            const sessionInitialized = await this.initializeNewSession();
            if (!sessionInitialized) {
                throw new Error('Failed to initialize database session');
            }

            /* ---------- STT Initialization Retry Logic ---------- */
            const MAX_RETRY = 10;
            const RETRY_DELAY_MS = 300;   // 0.3 seconds

            let sttReady = false;
            for (let attempt = 1; attempt <= MAX_RETRY; attempt++) {
                try {
                    await this.sttService.initializeSttSessions(language);
                    sttReady = true;
                    break;                         // Exit on success
                } catch (err) {
                    console.warn(
                        `[ListenService] STT init attempt ${attempt} failed: ${err.message}`
                    );
                    if (attempt < MAX_RETRY) {
                        await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
                    }
                }
            }
            if (!sttReady) throw new Error('STT init failed after retries');
            /* ------------------------------------------- */

            console.log('✅ Listen service initialized successfully.');
            
            this.sendToRenderer('update-status', 'Connected. Ready to listen.');
            
            return true;
        } catch (error) {
            console.error('❌ Failed to initialize listen service:', error);
            this.sendToRenderer('update-status', 'Initialization failed.');
            return false;
        } finally {
            this.isInitializingSession = false;
            this.sendToRenderer('session-initializing', false);
            this.sendToRenderer('change-listen-capture-state', { status: "start" });
        }
    }

    async sendMicAudioContent(data, mimeType) {
        return await this.sttService.sendMicAudioContent(data, mimeType);
    }

    async startMacOSAudioCapture() {
        if (process.platform !== 'darwin') {
            throw new Error('macOS audio capture only available on macOS');
        }
        return await this.sttService.startMacOSAudioCapture();
    }

    async stopMacOSAudioCapture() {
        this.sttService.stopMacOSAudioCapture();
    }

    isSessionActive() {
        return this.sttService.isSessionActive();
    }

    async closeSession() {
        try {
            this.sendToRenderer('change-listen-capture-state', { status: "stop" });
            // Close STT sessions
            await this.sttService.closeSessions();
            // closeSessions flushes turns still waiting on the debounce. Let them reach the database.
            await this.turnSaves;

            await this.stopMacOSAudioCapture();

            // End database session
            const endedSessionId = this.currentSessionId;
            if (endedSessionId) {
                await sessionRepository.end(endedSessionId);
                console.log(`[DB] Session ${endedSessionId} ended.`);
            }

            // Reset state
            this.currentSessionId = null;
            this.summaryService.resetConversationHistory();

            // Title and auto-export come last and cannot fail the close.
            if (endedSessionId) await this.finishSession(endedSessionId);

            console.log('Listen service session closed.');
            return { success: true };
        } catch (error) {
            console.error('Error closing listen service session:', error);
            return { success: false, error: error.message };
        }
    }

    /**
     * After a session ends: give it a real title, then auto-export it.
     * Never throws, and never waits more than FINISH_EXPORT_TIMEOUT_MS for the export.
     */
    async finishSession(sessionId) {
        try {
            const session = await sessionRepository.getById(sessionId);
            if (session && isPlaceholderTitle(session.title)) {
                const summary = await summaryRepository.getSummaryBySessionId(sessionId);
                const topic = topicFromSummaryText(summary && summary.text);
                if (topic) await sessionRepository.updateTitle(sessionId, topic);
            }
        } catch (error) {
            console.error('[ListenService] Could not title the session:', error);
        }

        let timer = null;
        try {
            // Required here, not at the top: exportService pulls in the settings service.
            const exportService = require('../export/exportService');
            const timeout = new Promise(resolve => {
                timer = setTimeout(() => resolve({ success: false, error: 'timeout' }), FINISH_EXPORT_TIMEOUT_MS);
            });
            const result = await Promise.race([exportService.autoExport(sessionId), timeout]);
            if (result && result.success) console.log(`[ListenService] Session exported to ${result.path}`);
            else if (result && result.error === 'timeout') console.warn('[ListenService] Auto-export is taking too long; not waiting for it.');
        } catch (error) {
            console.error('[ListenService] Auto-export failed:', error);
        } finally {
            clearTimeout(timer);
        }
    }

    getCurrentSessionData() {
        return {
            sessionId: this.currentSessionId,
            conversationHistory: this.summaryService.getConversationHistory(),
            totalTexts: this.summaryService.getConversationHistory().length,
            analysisData: this.summaryService.getCurrentAnalysisData(),
        };
    }

    getConversationHistory() {
        return this.summaryService.getConversationHistory();
    }

    _createHandler(asyncFn, successMessage, errorMessage) {
        return async (...args) => {
            try {
                const result = await asyncFn.apply(this, args);
                if (successMessage) console.log(successMessage);
                // `startMacOSAudioCapture`는 성공 시 { success, error } 객체를 반환하지 않으므로,
                // 핸들러가 일관된 응답을 보내도록 여기서 success 객체를 반환합니다.
                // 다른 함수들은 이미 success 객체를 반환합니다.
                return result && typeof result.success !== 'undefined' ? result : { success: true };
            } catch (e) {
                console.error(errorMessage, e);
                return { success: false, error: e.message };
            }
        };
    }

    // `_createHandler`를 사용하여 핸들러들을 동적으로 생성합니다.
    handleSendMicAudioContent = this._createHandler(
        this.sendMicAudioContent,
        null,
        'Error sending user audio:'
    );

    handleStartMacosAudio = this._createHandler(
        async () => {
            if (process.platform !== 'darwin') {
                return { success: false, error: 'macOS audio capture only available on macOS' };
            }
            if (this.sttService.isMacOSAudioRunning?.()) {
                return { success: false, error: 'already_running' };
            }
            const started = await this.startMacOSAudioCapture();
            if (started === false) {
                // A session without capture is a dead session: close it and
                // answer the header, the same path a later capture failure
                // takes. Not awaited, so the IPC reply is not held up.
                void this.failSession('Audio capture failed to start');
                return { success: false, error: 'capture sidecar failed to start' };
            }
            return { success: true, error: null };
        },
        'macOS audio capture started.',
        'Error starting macOS audio capture:'
    );
    
    handleStopMacosAudio = this._createHandler(
        this.stopMacOSAudioCapture,
        'macOS audio capture stopped.',
        'Error stopping macOS audio capture:'
    );

    handleUpdateGoogleSearchSetting = this._createHandler(
        async (enabled) => {
            console.log('Google Search setting updated to:', enabled);
        },
        null,
        'Error updating Google Search setting:'
    );
}

const listenService = new ListenService();
module.exports = listenService;