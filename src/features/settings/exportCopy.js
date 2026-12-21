/**
 * What the General page says about the last automatic export. Pure, so the
 * wording is tested. Plain CommonJS: the renderer bundle and the tests both
 * load it.
 *
 * @param {{ok?: boolean, path?: string, error?: string, at?: number}|null|undefined} last  the stored `exportLastResult`
 * @param {(ms: number) => string} [formatTime]  defaults to local HH:mm
 * @returns {{ text: string, kind: 'info'|'error' } | null}  null when nothing has been exported yet
 */
function exportStatusCopy(last, formatTime = localTime) {
    if (!last || typeof last !== 'object') return null;
    const when = Number.isFinite(last.at) ? `, ${formatTime(last.at)}` : '';
    if (last.ok) {
        const name = String(last.path || '').split(/[\\/]/).pop();
        return { text: `Last export: ${name || 'saved'}${when}`, kind: 'info' };
    }
    return { text: `Last export failed: ${last.error || 'unknown error'}${when}`, kind: 'error' };
}

function localTime(ms) {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

module.exports = { exportStatusCopy };
