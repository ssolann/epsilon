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
const { renderSessionMarkdown, exportFileName, hasExportContent, sessionStartMs } = require('./sessionMarkdown');
const { writeExport, within, failureText } = require('./exportFiles');

const MESSAGES = {
    noSession: 'No session to export yet',
    empty: 'Nothing to export: this session is empty',
    transcriptOff: 'Nothing to export: the transcript is switched off in Preferences',
    noFolder: 'Choose an export folder in Preferences first',
};

// How long "Export session to folder" waits for the folder before it says so: the palette is waiting for a line to show.
const EXPORT_WAIT_MS = 5000;
// How long an auto-export waits before it records that the folder is not answering. Nobody is waiting on this
// one (the close path gives up on it sooner), so it can be patient with a share that is waking up.
const AUTO_EXPORT_WAIT_MS = 10000;

// The file each session's last export wrote, for as long as the app runs. A session's title follows the live
// summary, so a later export can carry a new name: writeExport is told about the earlier file and removes it.
const lastExportPath = new Map();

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

function renderOptions(parts, settings) {
    return {
        now: new Date(),
        // This machine's time zone as it stood when the meeting started, so a DST change since then cannot move the date.
        utcOffsetMinutes: -new Date(sessionStartMs(parts.session)).getTimezoneOffset(),
        includeTranscript: settings.exportIncludeTranscript !== false,
    };
}

/** Why there is nothing to write, or null when there is something. */
function nothingToExport(parts, options) {
    if (hasExportContent(parts, options)) return null;
    return hasExportContent(parts, { ...options, includeTranscript: true }) ? MESSAGES.transcriptOff : MESSAGES.empty;
}

function render(parts, options) {
    return {
        markdown: renderSessionMarkdown(parts, options),
        fileName: exportFileName(parts.session, parts.summary, options),
    };
}

/** Writes a session's file, in place of the one its last export wrote. */
async function writeToFolder(folder, fileName, markdown, id) {
    const written = await writeExport(folder, fileName, markdown, id, lastExportPath.get(id));
    lastExportPath.set(id, written.path);
    return written;
}

/** @returns {Promise<{ message: string } | { id: string, settings: object, markdown: string, fileName: string }>} */
async function prepare(liveSessionId) {
    const id = await resolveSessionId(liveSessionId);
    if (!id) return { message: MESSAGES.noSession };
    const parts = await loadParts(id);
    if (!parts) return { message: MESSAGES.noSession };
    const settings = await settingsService.getSettings();
    const options = renderOptions(parts, settings);
    const nothing = nothingToExport(parts, options);
    if (nothing) return { message: nothing };
    return { id, settings, ...render(parts, options) };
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
        const written = await within(EXPORT_WAIT_MS, writeToFolder(ready.settings.exportFolder, ready.fileName, ready.markdown, ready.id));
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
 * records how the write ended for the preferences page: after
 * AUTO_EXPORT_WAIT_MS at the latest, so a folder that never answers leaves a
 * failure to read and not the last success. Never throws.
 */
async function autoExport(id) {
    let parts;
    let settings;
    let options;
    try {
        settings = await settingsService.getSettings();
        if (!settings.exportAutoEnabled || !settings.exportFolder) return { success: false, error: 'off' };
        parts = await loadParts(id);
        options = parts && renderOptions(parts, settings);
        if (!parts || nothingToExport(parts, options)) return { success: false, error: 'empty' };
    } catch (error) {
        // Nothing was attempted, so the last result on the preferences page stays as it is.
        console.error('[Export] auto-export failed:', error);
        return { success: false, error: failureText(error) };
    }

    const attempt = ++autoExportAttempts;
    let result;
    let writing = null;
    try {
        const { markdown, fileName } = render(parts, options);
        writing = writeToFolder(settings.exportFolder, fileName, markdown, id);
        const written = await within(AUTO_EXPORT_WAIT_MS, writing);
        result = { success: true, path: written.path };
    } catch (error) {
        console.error('[Export] auto-export failed:', error);
        result = { success: false, error: failureText(error) };
        // The wait ran out, but the write goes on. If the folder answers after all, the file is there: say so.
        if (writing && error.code === 'ETIMEDOUT') {
            writing.then(written => recordLastResult({ success: true, path: written.path }, attempt), () => {});
        }
    }
    await recordLastResult(result, attempt);
    return result;
}

module.exports = { resolveSessionId, loadParts, copyCurrentSession, exportCurrentSession, autoExport, MESSAGES };
