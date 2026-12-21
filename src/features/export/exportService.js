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
const { writeExport } = require('./exportFiles');

const MESSAGES = {
    noSession: 'No session to export yet',
    empty: 'Nothing to export: this session is empty',
    noFolder: 'Choose an export folder in Preferences first',
};

// What went wrong, by the code on the error: the file writer's own codes, then Node's.
const FAILURES = new Map([
    ['folder_missing', 'folder not found'],
    // Earlier work on the folder has not ended: a slow volume, or one that has stopped answering.
    ['folder_busy', 'the folder is still busy'],
    ['too_many_collisions', 'too many files with this name'],
    ['ENOENT', 'folder not found'],
    ['ENOTDIR', 'folder not found'],
    ['EACCES', 'no permission to write to the folder'],
    ['EPERM', 'no permission to write to the folder'],
    ['EROFS', 'the folder is read-only'],
    ['ENOSPC', 'the disk is full'],
]);

function failureText(error) {
    return (error && (FAILURES.get(error.code) || error.message)) || 'unknown error';
}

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
        // Local time as it was when the session started, so a DST change in between cannot move the date.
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
        const written = await writeExport(ready.settings.exportFolder, ready.fileName, ready.markdown, ready.id);
        return { success: true, message: `Saved: ${path.basename(written.path)}`, path: written.path };
    } catch (error) {
        console.error('[Export] export failed:', error);
        return { success: false, message: `Export failed: ${failureText(error)}` };
    }
}

/**
 * Called when a listen session ends. Does nothing unless the user turned
 * auto-export on and chose a folder. Records what happened for the
 * preferences page. Never throws.
 */
async function autoExport(id) {
    let attempted = false;
    try {
        const settings = await settingsService.getSettings();
        if (!settings.exportAutoEnabled || !settings.exportFolder) return { success: false, error: 'off' };
        const parts = await loadParts(id);
        if (!parts || isEmpty(parts)) return { success: false, error: 'empty' };
        attempted = true;
        const { markdown, fileName } = render(parts, settings);
        const written = await writeExport(settings.exportFolder, fileName, markdown, id);
        await settingsService.saveSettings({ exportLastResult: { ok: true, path: written.path, error: '', at: Date.now() } });
        return { success: true, path: written.path };
    } catch (error) {
        console.error('[Export] auto-export failed:', error);
        const text = failureText(error);
        if (attempted) {
            try {
                await settingsService.saveSettings({ exportLastResult: { ok: false, path: '', error: text, at: Date.now() } });
            } catch (saveError) {
                console.error('[Export] could not record the failure:', saveError);
            }
        }
        return { success: false, error: text };
    }
}

module.exports = { resolveSessionId, loadParts, copyCurrentSession, exportCurrentSession, autoExport, MESSAGES };
