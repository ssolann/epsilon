/**
 * Where an export goes on disk, and writing it there.
 *
 * Node's `fs`, `path` and `crypto` only. Everything is async so a slow or
 * hung volume cannot block the main process; a caller bounds its wait with
 * `within`, and turns a failure into words with `failureText`.
 *
 * Three rules protect the user's notes folder:
 *  - a file is only ever replaced if it is our own export of the same session
 *    and nobody has changed it since;
 *  - the folder is never created: a missing folder is an unmounted disk or a
 *    moved vault, not a request to write somewhere new;
 *  - one piece of work per folder at a time, so two exports cannot pick the
 *    same name or write through each other.
 */
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { readExportHeader } = require('./sessionMarkdown');

// Enough of a file to hold its front matter, with a long title and whatever
// properties a notes app has added to it.
const HEADER_BYTES = 64 * 1024;
// An export's modified time is set to its export time. Some volumes keep
// times only to the nearest two seconds.
const EDIT_TOLERANCE_MS = 2000;
const MAX_CANDIDATES = 99;
// How long work waits for earlier work on the same folder before it gives up.
const BUSY_WAIT_MS = 2000;

// The file each session's last export wrote, for as long as the app runs. A session's title follows the live
// summary until the session closes, and the file name follows the title: the next export under another name
// removes this file, so a session keeps one. Read and set inside the folder's turn only.
const lastWritten = new Map();

function exportError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

/** Folder -> a promise that settles when the work queued for it has ended. It never rejects. */
const queues = new Map();

/**
 * Runs `work` once earlier work on the same folder has ended.
 *
 * If that takes longer than BUSY_WAIT_MS the volume has most likely stopped
 * answering. This call then fails with `folder_busy` and touches no file:
 * each call that hangs holds one of the four threads Node has for file
 * access, and four of them would stop file access in the whole process.
 */
function inTurn(dir, work) {
    const key = path.resolve(String(dir || ''));
    const earlier = queues.get(key);
    let timer;
    const turn = !earlier ? Promise.resolve(true) : Promise.race([
        earlier.then(() => true),
        new Promise(resolve => { timer = setTimeout(resolve, BUSY_WAIT_MS, false); }),
    ]);
    const result = turn.then(mine => {
        clearTimeout(timer);
        if (!mine) throw exportError('folder_busy', `Export folder is not answering: ${dir}`);
        return work();
    });
    // What comes next waits for this work or, if this call gave up, for the work it gave up on.
    const settled = result.then(() => {}, () => {}).then(() => earlier);
    queues.set(key, settled);
    settled.then(() => { if (queues.get(key) === settled) queues.delete(key); });
    return result;
}

/** Throws `folder_missing` unless `dir` is a folder. Other trouble reaching it is thrown as it is. */
async function requireFolder(dir) {
    let stat = null;
    try {
        if (dir) stat = await fs.stat(dir);
    } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
    if (!stat || !stat.isDirectory()) throw exportError('folder_missing', `Export folder not found: ${dir}`);
}

/**
 * What is at `file` itself (a link is not followed), or null when nothing is.
 * Any other error is thrown: failing to look does not make a name free.
 */
async function entryAt(file) {
    try {
        return await fs.lstat(file);
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

/** The start of a file, and when that file was last modified. */
async function readHead(file) {
    const handle = await fs.open(file, 'r');
    try {
        const buffer = Buffer.alloc(HEADER_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
        const { mtimeMs } = await handle.stat();
        return { text: buffer.toString('utf8', 0, bytesRead), mtimeMs };
    } finally {
        await handle.close();
    }
}

/**
 * True when `file` is an export of `sessionId` that nobody has changed since
 * it was written: its modified time is still the export time in its header.
 * A file that cannot be read is not ours to replace.
 */
async function isOursAndUntouched(file, sessionId) {
    try {
        const { text, mtimeMs } = await readHead(file);
        const header = readExportHeader(text);
        if (!header || header.sessionId !== sessionId || header.exportedAtMs === null) return false;
        return Math.abs(mtimeMs - header.exportedAtMs) <= EDIT_TOLERANCE_MS;
    } catch {
        return false;
    }
}

/**
 * `name.md`, then `name (2).md` … `name (99).md`: the first that is free, or
 * that is our own untouched export of this session. `writeExport` calls this
 * inside the folder's turn; on its own it does not wait for other work.
 */
async function pickTargetPath(dir, fileName, sessionId) {
    const ext = path.extname(fileName);
    const base = path.basename(fileName, ext);
    for (let n = 1; n <= MAX_CANDIDATES; n++) {
        const candidate = path.join(dir, n === 1 ? fileName : `${base} (${n})${ext}`);
        const entry = await entryAt(candidate);
        if (!entry) return candidate;
        // Only a regular file is opened. A folder or a link is never ours, and a pipe would never answer.
        if (entry.isFile() && await isOursAndUntouched(candidate, sessionId)) return candidate;
    }
    throw exportError('too_many_collisions', `More than ${MAX_CANDIDATES} files are named like ${fileName}`);
}

/** A dot-prefixed name (notes apps ignore those) that no other write is using. */
const tempPath = (dir, kind) => path.join(dir, `.epsilon-${kind}-${crypto.randomBytes(6).toString('hex')}.tmp`);

/**
 * Gives `file` the export time in its own header as its modified time, so
 * "untouched" depends neither on how long the write took nor on the clock of
 * a file server. A volume that refuses keeps the time of the write.
 */
async function stampExportTime(file, markdown) {
    const header = readExportHeader(markdown);
    if (!header || header.exportedAtMs === null) return;
    const when = new Date(header.exportedAtMs);
    await fs.utimes(file, when, when).catch(() => {});
}

/** A name with no folder in it, so the write cannot land outside `dir`. */
const isPlainName = name => Boolean(name) && name === path.basename(name) && name !== '.' && name !== '..';

/**
 * True when the two paths name one file, or may. Comparing them as text is
 * not enough: a volume that ignores case (the default on a Mac) gives a file
 * as many spellings as its name has letters.
 */
async function isSameFile(a, b) {
    // Some network shares make up a file's number from its name. Two names that differ only in their capitals
    // are taken for one file whatever the numbers say: a wrong guess leaves a file behind and never removes one.
    if (a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase()) return true;
    const look = file => fs.lstat(file, { bigint: true }).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    // One after the other: on a volume that has stopped answering, each call in flight holds a file thread.
    const first = await look(a);
    const second = first && await look(b);
    return Boolean(first && second) && first.dev === second.dev && first.ino === second.ino;
}

/**
 * True when `previous` is this session's export under an earlier name: a file
 * in `dir`, ours and untouched, that is not the file `target` names. When the
 * two are one file (the name is unchanged, or changed only in its capitals on
 * a volume that ignores case), that file is about to be replaced in place and
 * must not be removed afterwards. Anything else, or a file that cannot be
 * looked at, is left alone.
 */
async function isSuperseded(previous, target, dir, sessionId) {
    try {
        if (!previous || path.resolve(path.dirname(previous)) !== path.resolve(dir)) return false;
        const entry = await entryAt(previous);
        if (!entry || !entry.isFile() || await isSameFile(previous, target)) return false;
        return await isOursAndUntouched(previous, sessionId);
    } catch {
        return false;
    }
}

/**
 * Writes `markdown` into `dir`. The target is whole or absent: the text goes
 * to a temp file of its own and is renamed over.
 *
 * A session's title can change between two exports (it follows the live
 * summary until the session closes), and the file name with it. Once the new
 * file is in place, the file this session's last export wrote is removed if
 * nobody has changed it, so the session keeps one file. A file the user has
 * edited stays.
 *
 * @returns {Promise<{ path: string }>}
 */
async function writeExport(dir, fileName, markdown, sessionId) {
    if (!isPlainName(fileName)) throw exportError('bad_file_name', `Not a file name: ${fileName}`);
    return inTurn(dir, async () => {
        await requireFolder(dir);
        const target = await pickTargetPath(dir, fileName, sessionId);
        // Read here, inside the folder's turn: an export of this session that was ahead in the queue has set it by now.
        const previous = lastWritten.get(sessionId);
        const superseded = await isSuperseded(previous, target, dir, sessionId);
        const temp = tempPath(dir, 'export');
        try {
            await fs.writeFile(temp, markdown, 'utf8');
            await stampExportTime(temp, markdown);
            await fs.rename(temp, target);
        } catch (error) {
            await fs.rm(temp, { force: true }).catch(() => {});
            throw error;
        }
        lastWritten.set(sessionId, target);
        // Looked at again: a write takes as long as the volume likes, and the user may have saved the earlier file meanwhile.
        if (superseded && await isSuperseded(previous, target, dir, sessionId)) {
            await fs.rm(previous, { force: true }).catch(() => {});
        }
        return { path: target };
    });
}

/** Throws unless a file can be created and removed in `dir`. */
async function probeFolder(dir) {
    return inTurn(dir, async () => {
        await requireFolder(dir);
        const probe = tempPath(dir, 'probe');
        try {
            await fs.writeFile(probe, '');
        } finally {
            await fs.rm(probe, { force: true }).catch(() => {});
        }
    });
}

/**
 * Waits for file work, but not for ever: a volume that has stopped answering
 * never settles it. The work cannot be cancelled. If it ends later, what it
 * did stands; if it fails later, nobody is waiting to be told.
 *
 * @template T
 * @param {number} ms
 * @param {Promise<T>} work
 * @returns {Promise<T>}  rejects with code `ETIMEDOUT` when `ms` pass first
 */
function within(ms, work) {
    let timer;
    const late = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(exportError('ETIMEDOUT', 'the export folder did not answer in time')), ms);
    });
    // race() listens to both, so work that fails after the wait is not an unhandled rejection.
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

// What went wrong, by the code on the error: this module's own codes, then Node's.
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
    ['EDQUOT', 'the disk is full'],
    ['ENAMETOOLONG', 'the file name is too long'],
    ['EBUSY', 'the folder is still busy'],
    ['EIO', 'the disk reported an error'],
    // What a sleeping network share or an unplugged disk answers, and what `within` says when the time is up.
    ['ETIMEDOUT', 'the folder is not answering'],
    ['EHOSTDOWN', 'the folder is not answering'],
    ['EHOSTUNREACH', 'the folder is not answering'],
    ['ENETDOWN', 'the folder is not answering'],
    ['ENETUNREACH', 'the folder is not answering'],
    ['ENOTCONN', 'the folder is not answering'],
    ['ESTALE', 'the folder is not answering'],
]);

const MAX_REASON_LENGTH = 120;

/**
 * A failure as a few words for a one-line status. A system error's own
 * message is never shown: it holds the full path of the user's folder.
 */
function failureText(error) {
    const code = error && error.code;
    if (FAILURES.has(code)) return FAILURES.get(code);
    if (typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)) return `the system reported ${code}`;
    const message = typeof error === 'string' ? error : error && error.message;
    return String(message || '').split('\n')[0].trim().slice(0, MAX_REASON_LENGTH) || 'unknown error';
}

module.exports = { pickTargetPath, writeExport, probeFolder, within, failureText };
