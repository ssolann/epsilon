/**
 * Where an export goes on disk, and writing it there.
 *
 * `fs` and `path` only. Everything is async so a slow or hung volume cannot
 * block the main process; callers race these against a timeout.
 *
 * Two rules protect the user's notes folder:
 *  - a file is only ever replaced if it is our own export of the same session
 *    and nobody has edited it since;
 *  - the folder is never created: a missing folder is an unmounted disk or a
 *    moved vault, not a request to write somewhere new.
 */
const fs = require('fs/promises');
const path = require('path');
const { readExportHeader } = require('./sessionMarkdown');

// Enough of a file to hold its front matter, with a long title and whatever
// properties a notes app has added to it.
const HEADER_BYTES = 64 * 1024;
const EDIT_TOLERANCE_MS = 2000;
const MAX_CANDIDATES = 99;

function exportError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

async function isDirectory(dir) {
    if (!dir) return false;
    try {
        return (await fs.stat(dir)).isDirectory();
    } catch {
        return false;
    }
}

async function exists(file) {
    try {
        await fs.access(file);
        return true;
    } catch {
        return false;
    }
}

async function readHead(file) {
    const handle = await fs.open(file, 'r');
    try {
        const buffer = Buffer.alloc(HEADER_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
        return buffer.toString('utf8', 0, bytesRead);
    } finally {
        await handle.close();
    }
}

/** True when `file` is an export of `sessionId` that has not been modified since it was written. */
async function isOursAndUntouched(file, sessionId) {
    try {
        const header = readExportHeader(await readHead(file));
        if (!header || header.sessionId !== sessionId || header.exportedAtMs === null) return false;
        return (await fs.stat(file)).mtimeMs <= header.exportedAtMs + EDIT_TOLERANCE_MS;
    } catch {
        return false;
    }
}

/**
 * `name.md`, then `name (2).md` … `name (99).md`: the first that is free, or
 * that is our own untouched export of this session.
 */
async function pickTargetPath(dir, fileName, sessionId) {
    const ext = path.extname(fileName);
    const base = path.basename(fileName, ext);
    for (let n = 1; n <= MAX_CANDIDATES; n++) {
        const candidate = path.join(dir, n === 1 ? fileName : `${base} (${n})${ext}`);
        if (!(await exists(candidate))) return candidate;
        if (await isOursAndUntouched(candidate, sessionId)) return candidate;
    }
    throw exportError('too_many_collisions', `More than ${MAX_CANDIDATES} files are named like ${fileName}`);
}

/**
 * Writes `markdown` into `dir`. The target is whole or absent: the text goes
 * to a dot-prefixed temp file (which notes apps ignore) and is renamed over.
 * @returns {Promise<{ path: string }>}
 */
async function writeExport(dir, fileName, markdown, sessionId) {
    if (!(await isDirectory(dir))) throw exportError('folder_missing', `Export folder not found: ${dir}`);
    const target = await pickTargetPath(dir, fileName, sessionId);
    const temp = path.join(dir, `.${path.basename(target)}.tmp`);
    try {
        await fs.writeFile(temp, markdown, 'utf8');
        await fs.rename(temp, target);
    } catch (error) {
        await fs.rm(temp, { force: true }).catch(() => {});
        throw error;
    }
    return { path: target };
}

/** Throws unless a file can be created and removed in `dir`. */
async function probeFolder(dir) {
    if (!(await isDirectory(dir))) throw exportError('folder_missing', `Export folder not found: ${dir}`);
    const probe = path.join(dir, `.epsilon-probe-${process.pid}.tmp`);
    await fs.writeFile(probe, '');
    await fs.rm(probe, { force: true });
}

module.exports = { pickTargetPath, writeExport, probeFolder };
