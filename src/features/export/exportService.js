/**
 * Gets a session out of the app as Markdown: onto the clipboard, or into the
 * export folder, on demand or when a listen session ends.
 *
 * This module must not require listenService (which requires it at close);
 * callers pass the live session id.
 */
const path = require('path');
const { clipboard } = require('electron');
const sessionRepository = require('../common/repositories/session');
const sttRepository = require('../listen/stt/repositories');
const askRepository = require('../ask/repositories');
const summaryRepository = require('../listen/summary/repositories');
const settingsService = require('../settings/settingsService');
const { renderSessionMarkdown, exportFileName } = require('./sessionMarkdown');
const { writeExport, within, failureText } = require('./exportFiles');

const MESSAGES = {
    noSession: 'No session to export yet',
    empty: 'Nothing to export: this session is empty',
    noFolder: 'Choose an export folder in Preferences first',
};

// How long "Export session to folder" waits for the folder before it says so: the palette is waiting for a line to show.
const EXPORT_WAIT_MS = 5000;

/** The live listen session if there is one, else the most recent listen session. */
async function resolveSessionId(liveSessionId) {
    if (liveSessionId) return liveSessionId;
    const latest = await sessionRepository.getLatestListen();
    return latest ? latest.id : null;
}

async function loadParts(id) {
    const session = await sessionRepository.getById(id);
    if (!session) return null;
    const [transcripts, aiMessages, summary] = await Promise.all([
        sttRepository.getAllTranscriptsBySessionId(id),
        askRepository.getAllAiMessagesBySessionId(id),
        summaryRepository.getSummaryBySessionId(id),
    ]);
    return { session, transcripts: transcripts || [], aiMessages: aiMessages || [], summary: summary || null };
}

const isEmpty = parts => parts.transcripts.length === 0 && parts.aiMessages.length === 0;

function render(parts, settings) {
    const options = {
        now: new Date(),
        // This machine's time zone as it stood when the session started, so a DST change since then cannot move the date.
        utcOffsetMinutes: -new Date((Number(parts.session.started_at) || 0) * 1000).getTimezoneOffset(),
        includeTranscript: settings.exportIncludeTranscript !== false,
    };
    return {
        markdown: renderSessionMarkdown(parts, options),
        fileName: exportFileName(parts.session, parts.summary, options),
    };
}

/** @returns {Promise<{ message: string } | { id: string, settings: object, markdown: string, fileName: string }>} */
async function prepare(liveSessionId) {
    const id = await resolveSessionId(liveSessionId);
    if (!id) return { message: MESSAGES.noSession };
    const parts = await loadParts(id);
    if (!parts) return { message: MESSAGES.noSession };
    if (isEmpty(parts)) return { message: MESSAGES.empty };
    const settings = await settingsService.getSettings();
    return { id, settings, ...render(parts, settings) };
}

/** Palette: "Copy session as Markdown". */
async function copyCurrentSession(liveSessionId) {
    try {
        const ready = await prepare(liveSessionId);
        if (ready.message) return { success: false, message: ready.message };
        clipboard.writeText(ready.markdown);
        return { success: true, message: `Copied: ${ready.fileName.replace(/\.md$/, '')}` };
    } catch (error) {
        console.error('[Export] copy failed:', error);
        return { success: false, message: `Copy failed: ${failureText(error)}` };
    }
}

/** Palette: "Export session to folder". */
async function exportCurrentSession(liveSessionId) {
    try {
        const ready = await prepare(liveSessionId);
        if (ready.message) return { success: false, message: ready.message };
        if (!ready.settings.exportFolder) return { success: false, message: MESSAGES.noFolder };
        const written = await within(EXPORT_WAIT_MS, writeExport(ready.settings.exportFolder, ready.fileName, ready.markdown, ready.id));
        return { success: true, message: `Saved: ${path.basename(written.path)}`, path: written.path };
    } catch (error) {
        console.error('[Export] export failed:', error);
        return { success: false, message: `Export failed: ${failureText(error)}` };
    }
}

// Counts the auto-exports that got as far as writing. Only the newest one records its result.
let autoExportAttempts = 0;

/**
 * Saves how an auto-export ended, for the preferences page. Never throws:
 * the file is written or not whatever happens to this note about it.
 */
async function recordLastResult(result, attempt) {
    // An export that ends late (its volume hung) must not replace the result of one that started after it.
    if (attempt !== autoExportAttempts) return;
    try {
        const exportLastResult = { ok: result.success, path: result.path || '', error: result.error || '', at: Date.now() };
        const saved = await settingsService.saveSettings({ exportLastResult });
        if (saved && saved.success === false) console.error('[Export] could not record the result:', saved.error);
    } catch (error) {
        console.error('[Export] could not record the result:', error);
    }
}

/**
 * Called when a listen session ends. Does nothing unless the user turned
 * auto-export on and chose a folder. Once it has something to write, it
 * records how the write ended for the preferences page. Never throws.
 */
async function autoExport(id) {
    let parts;
    let settings;
    try {
        settings = await settingsService.getSettings();
        if (!settings.exportAutoEnabled || !settings.exportFolder) return { success: false, error: 'off' };
        parts = await loadParts(id);
        if (!parts || isEmpty(parts)) return { success: false, error: 'empty' };
    } catch (error) {
        // Nothing was attempted, so the last result on the preferences page stays as it is.
        console.error('[Export] auto-export failed:', error);
        return { success: false, error: failureText(error) };
    }

    const attempt = ++autoExportAttempts;
    let result;
    try {
        const { markdown, fileName } = render(parts, settings);
        const written = await writeExport(settings.exportFolder, fileName, markdown, id);
        result = { success: true, path: written.path };
    } catch (error) {
        console.error('[Export] auto-export failed:', error);
        result = { success: false, error: failureText(error) };
    }
    await recordLastResult(result, attempt);
    return result;
}

module.exports = { resolveSessionId, loadParts, copyCurrentSession, exportCurrentSession, autoExport, MESSAGES };
