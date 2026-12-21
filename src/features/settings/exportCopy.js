/**
 * What the General page says about automatic export. Pure, so the wording
 * and the rules are tested. Plain CommonJS: the renderer bundle and the
 * tests both load it.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = n => String(n).padStart(2, '0');

/**
 * Local HH:mm, with the day in front when it is not today: a line that is
 * read days later must not look like today's.
 */
function timeLabel(ms, now = Date.now()) {
    const d = new Date(ms);
    const today = new Date(now);
    const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
    if (d.toDateString() === today.toDateString()) return time;
    const year = d.getFullYear() === today.getFullYear() ? '' : ` ${d.getFullYear()}`;
    return `${MONTHS[d.getMonth()]} ${d.getDate()}${year} at ${time}`;
}

/**
 * The last automatic export in one line.
 *
 * @param {{ok?: boolean, path?: string, error?: string, at?: number|null}|null|undefined} last  the stored `exportLastResult`
 * @param {(ms: number) => string} [formatTime]  defaults to timeLabel
 * @returns {{ text: string, kind: 'info'|'error' } | null}  null when nothing has been exported yet
 */
function exportStatusCopy(last, formatTime = timeLabel) {
    if (!last || typeof last !== 'object') return null;
    const when = Number.isFinite(last.at) ? `, ${formatTime(last.at)}` : '';
    if (last.ok) {
        const name = String(last.path || '').split(/[\\/]/).pop();
        return { text: `Last export: ${name || 'saved'}${when}`, kind: 'info' };
    }
    return { text: `Last export failed: ${last.error || 'unknown error'}${when}`, kind: 'error' };
}

const AUTO_EXPORT_HELP = 'Written to the export folder when you stop listening or quit';

/**
 * What the "Save a Markdown copy when a session ends" row shows. The switch
 * is on only when a copy will really be saved: without a folder nothing is
 * exported, whatever is stored. The last export is shown only while the
 * switch is on, so a failure does not stay on the page after it is turned off.
 *
 * @param {{ autoEnabled?: boolean, folder?: string, lastResult?: object|null }} state
 * @param {(ms: number) => string} [formatTime]  defaults to timeLabel
 * @returns {{ checked: boolean, disabled: boolean, subtitle: string, error: string }}
 */
function autoExportRow({ autoEnabled, folder, lastResult } = {}, formatTime) {
    if (!folder) return { checked: false, disabled: true, subtitle: 'Choose an export folder first', error: '' };
    const last = autoEnabled ? exportStatusCopy(lastResult, formatTime) : null;
    return {
        checked: Boolean(autoEnabled),
        disabled: false,
        subtitle: last && last.kind === 'info' ? last.text : AUTO_EXPORT_HELP,
        error: last && last.kind === 'error' ? last.text : '',
    };
}

module.exports = { exportStatusCopy, autoExportRow, timeLabel };
