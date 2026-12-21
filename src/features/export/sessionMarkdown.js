/**
 * A session as one Markdown document, and the file name it is saved under.
 *
 * Pure: no Electron, no filesystem, no clock of its own. The caller passes
 * the rows the repositories return and the time zone to print local times in.
 *
 * @typedef {object} SessionParts
 * @property {object} session            row from `sessions`
 * @property {object[]} [transcripts]    rows from `transcripts`
 * @property {object[]} [aiMessages]     rows from `ai_messages`
 * @property {object|null} [summary]     row from `summaries`
 *
 * @typedef {object} RenderOptions
 * @property {Date} [now]                    export time, default new Date()
 * @property {number} [utcOffsetMinutes]     minutes east of UTC for local times, default 0
 * @property {boolean} [includeTranscript]   default true
 */

const PLACEHOLDER_TITLE = /^Session @ /;
const FOLLOW_UP_PREFIX = '❓';
// A title in a file name: at most this many characters as a reader counts them...
const MAX_TITLE_LENGTH = 80;
// ...and this many bytes. Most volumes allow 255 for a whole file name, which
// also has to hold the date, " (99)", ".md" and the affixes of a temp file.
const MAX_TITLE_BYTES = 200;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const UTF8 = new TextEncoder();
// Zero-width space, byte-order mark and the bidirectional overrides. They can
// make a file name look empty or read backwards. The zero-width joiners stay:
// emoji and several scripts need them.
const INVISIBLE = /[\u200b\u202a-\u202e\u2066-\u2069\ufeff]/g;
// What would start a heading, quote, list or rule if a line began with it.
const BLOCK_START = /^(?:#{1,6}(?=\s|$)|>|[-+*](?=\s|$)|(?:[-*_]\s*){3,}$)/;

const pad2 = n => String(n).padStart(2, '0');
const oneLine = text => String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
/** One line that stays inside its `- ` list item: a leading block marker is escaped. */
const listItem = text => oneLine(text).replace(BLOCK_START, '\\$&').replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
// A run of backticks, what it encloses, and the same run again: a code span.
const CODE_SPAN = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g;
// A star, a backslash, or an underscore that is not inside a word: what can open or close emphasis.
const EMPHASIS = /[\\*]|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g;

/**
 * One line that stays inside `**…**`. Outside a code span, a star or a
 * backslash of its own would end the bold early, and `__name__` would lose
 * its underscores. Inside one nothing can, and an escape would be shown as
 * typed, so a code span is left as it is.
 */
function insideBold(text) {
    const line = oneLine(text);
    let out = '';
    let end = 0;
    for (const span of line.matchAll(CODE_SPAN)) {
        out += line.slice(end, span.index).replace(EMPHASIS, '\\$&') + span[0];
        end = span.index + span[0].length;
    }
    return out + line.slice(end).replace(EMPHASIS, '\\$&');
}

/** True for an empty title or the `Session @ <time>` one a new session is created with. */
function isPlaceholderTitle(title) {
    const text = String(title || '').trim();
    return !text || PLACEHOLDER_TITLE.test(text);
}

/** Wall-clock fields of an instant at a fixed UTC offset. */
function localParts(ms, utcOffsetMinutes) {
    const d = new Date(ms + utcOffsetMinutes * 60000);
    return {
        year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
        hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
    };
}

/** `2026-12-20T14:02:11-05:00` */
function isoLocal(ms, utcOffsetMinutes) {
    const p = localParts(ms, utcOffsetMinutes);
    const abs = Math.abs(utcOffsetMinutes);
    const zone = `${utcOffsetMinutes < 0 ? '-' : '+'}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
    return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}${zone}`;
}

/** `mm:ss`, or `h:mm:ss` from one hour. Negative input clamps to zero. */
function formatOffset(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

/**
 * `X` from the `**Key Topic: X**` line the live analysis writes, else ''.
 * A model that copies the prompt's own example writes `[Topic Name]`, which is
 * no topic. A long one is cut the way a file-name title is: it becomes the
 * session's title.
 */
function topicFromSummaryText(text) {
    const match = /\*\*Key Topic:\s*(.+?)\*\*/.exec(String(text || ''));
    const topic = match ? match[1].trim().replace(/:$/, '').trim() : '';
    return /^\[[^\[\]]*\]$/.test(topic) ? '' : fitTitle(topic);
}

/**
 * When the meeting began, in milliseconds. An Ask can open a session hours
 * before listening starts, so the session's own start is only the fallback,
 * for a session from before the listen start was recorded.
 */
function sessionStartMs(session) {
    const listenStartMs = Number(session && session.listen_started_at_ms);
    return listenStartMs > 0 ? listenStartMs : (Number(session && session.started_at) || 0) * 1000;
}
const turnStartMs = t => (t.started_at_ms != null ? Number(t.started_at_ms) : (Number(t.start_at) || 0) * 1000);
const turnEndMs = t => (t.ended_at_ms != null ? Number(t.ended_at_ms) : turnStartMs(t));

function parseList(json) {
    try {
        const value = JSON.parse(json || '[]');
        return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
    } catch {
        return [];
    }
}

/** Stored title, else the summary's topic, else `Meeting HH.mm` from the local start time. */
function displayTitle(session, summary, options = {}) {
    if (!isPlaceholderTitle(session && session.title)) return oneLine(session.title);
    const topic = topicFromSummaryText(summary && summary.text);
    if (topic) return oneLine(topic);
    const p = localParts(sessionStartMs(session), options.utcOffsetMinutes || 0);
    return `Meeting ${pad2(p.hour)}.${pad2(p.minute)}`;
}

/**
 * The start of `name` that fits both limits. It never splits what a reader
 * sees as one character (an emoji, a letter with its accent), and it ends at
 * a word boundary when the part that fits has one.
 */
function fitTitle(name) {
    const kept = [];
    let bytes = 0;
    for (const { segment } of GRAPHEMES.segment(name)) {
        const size = UTF8.encode(segment).length;
        if (kept.length === MAX_TITLE_LENGTH || bytes + size > MAX_TITLE_BYTES) {
            // `segment` is the first character that does not fit.
            const lastSpace = segment === ' ' ? kept.length : kept.lastIndexOf(' ');
            return kept.slice(0, lastSpace > 0 ? lastSpace : kept.length).join('').replace(/[.\s]+$/, '');
        }
        kept.push(segment);
        bytes += size;
    }
    return name;
}

/**
 * Safe on macOS, Windows and inside an Obsidian wikilink. Never empty.
 * Not a whole file name on its own: `CON` and `NUL` are reserved on Windows,
 * and `exportFileName` keeps clear of them by putting the date in front.
 */
function sanitizeFileName(text) {
    const name = String(text || '')
        .normalize('NFC')
        .replace(INVISIBLE, '')
        .replace(/[/\\:*?"<>|#^[\]\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[.\s]+/, '')
        .replace(/[.\s]+$/, '');
    return fitTitle(name) || 'Meeting';
}

/** `YYYY-MM-DD <title>.md`, dated by the local session start. */
function exportFileName(session, summary, options = {}) {
    const p = localParts(sessionStartMs(session), options.utcOffsetMinutes || 0);
    const title = sanitizeFileName(displayTitle(session, summary, options));
    return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${title}.md`;
}

/**
 * Reads the front matter of a file this module wrote. Tolerates a notes app
 * that rewrote the quoting.
 * @returns {{ sessionId: string, exportedAtMs: number|null } | null}  null when it is not an Epsilon export
 */
function readExportHeader(text) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(String(text || ''));
    if (!match) return null;
    const fields = {};
    for (const line of match[1].split(/\r?\n/)) {
        const colon = line.indexOf(':');
        if (colon <= 0) continue;
        const raw = line.slice(colon + 1).trim();
        let value;
        try {
            value = JSON.parse(raw);
        } catch {
            value = raw.replace(/^['"]|['"]$/g, '');
        }
        fields[line.slice(0, colon).trim()] = value;
    }
    if (typeof fields.epsilon_session !== 'string' || !fields.epsilon_session) return null;
    const exportedAtMs = Date.parse(fields.exported_at);
    return { sessionId: fields.epsilon_session, exportedAtMs: Number.isNaN(exportedAtMs) ? null : exportedAtMs };
}

function frontMatter(session, title, startMs, lastActivityMs, now, utcOffsetMinutes) {
    return [
        '---',
        `epsilon_session: ${JSON.stringify(String(session.id))}`,
        `title: ${JSON.stringify(title)}`,
        `date: ${JSON.stringify(isoLocal(startMs, utcOffsetMinutes))}`,
        `duration_minutes: ${Math.max(1, Math.round((lastActivityMs - startMs) / 60000))}`,
        `exported_at: ${JSON.stringify(isoLocal(now.getTime(), utcOffsetMinutes))}`,
        '---',
    ].join('\n');
}

function summarySection(summary) {
    if (!summary) return null;
    const overview = String(summary.tldr || '').split('\n').map(listItem).filter(Boolean);
    const bullets = parseList(summary.bullet_json).map(listItem).filter(Boolean);
    if (!overview.length && !bullets.length) return null;
    const lines = ['## Live summary', '', '_Rolling summary, weighted to the end of the call._'];
    if (overview.length) lines.push('', ...overview.map(point => `- ${point}`));
    if (bullets.length) {
        lines.push('', `### ${topicFromSummaryText(summary.text) || 'Current topic'}`, '', ...bullets.map(point => `- ${point}`));
    }
    return lines.join('\n');
}

function followUpsSection(summary) {
    const questions = parseList(summary && summary.action_json)
        .filter(item => item.startsWith(FOLLOW_UP_PREFIX))
        .map(item => listItem(item.slice(FOLLOW_UP_PREFIX.length)))
        .filter(Boolean);
    if (!questions.length) return null;
    return ['## Suggested follow-ups', '', ...questions.map(q => `- ${q}`)].join('\n');
}

/** The meeting's questions, each with the answer that followed it: `atMs` when it was asked, `lastMs` when it was last heard of. */
function askPairs(aiMessages, startMs) {
    const ordered = aiMessages
        .map((message, index) => ({ message, index }))
        .sort((a, b) => (a.message.sent_at || 0) - (b.message.sent_at || 0) || a.index - b.index)
        .map(entry => entry.message);
    const pairs = [];
    let open = null;
    for (const message of ordered) {
        const atMs = (Number(message.sent_at) || 0) * 1000;
        if (message.role === 'user') {
            open = { atMs, lastMs: atMs, question: message.content, answer: null };
            pairs.push(open);
        } else if (message.role === 'assistant' && open) {
            open.answer = message.content;
            open.lastMs = Math.max(open.lastMs, atMs);
            open = null;
        }
    }
    // A question from before listening began belongs to the chat before the meeting, and so does
    // its answer. `sent_at` is in whole seconds, so the second in which listening began counts as after.
    // A question with no time stays: there is nothing to judge it by.
    return pairs.filter(pair => !pair.atMs || pair.atMs >= Math.floor(startMs / 1000) * 1000);
}

function askSection(aiMessages, startMs) {
    const inMeeting = askPairs(aiMessages, startMs);
    if (!inMeeting.length) return null;
    const blocks = inMeeting.map(pair => {
        const answer = String(pair.answer || '').trim() || '(no answer recorded)';
        const quoted = answer.split(/\r?\n/).map(line => (line ? `> ${line}` : '>')).join('\n');
        return `**[${formatOffset(pair.atMs - startMs)}] ${insideBold(pair.question)}**\n\n${quoted}`;
    });
    return ['## Ask', ...blocks].join('\n\n');
}

function transcriptSection(transcripts, startMs) {
    const turns = transcripts
        .map((turn, index) => ({ turn, index, atMs: turnStartMs(turn) }))
        .sort((a, b) => a.atMs - b.atMs || a.index - b.index)
        .filter(entry => oneLine(entry.turn.text));
    if (!turns.length) return null;
    const lines = turns.map(({ turn, atMs }) => `- **${oneLine(turn.speaker) || 'Speaker'}** [${formatOffset(atMs - startMs)}]: ${oneLine(turn.text)}`);
    return ['## Transcript', '', ...lines].join('\n');
}

/** The sections that go under the title, in order. None when there is nothing to say about the meeting. */
function bodySections(parts, options = {}) {
    const startMs = sessionStartMs(parts.session);
    const summary = parts.summary || null;
    return [
        summarySection(summary),
        followUpsSection(summary),
        askSection(parts.aiMessages || [], startMs),
        options.includeTranscript === false ? null : transcriptSection(parts.transcripts || [], startMs),
    ].filter(Boolean);
}

/**
 * True when the document would hold more than its header and its title.
 * @param {SessionParts} parts
 * @param {RenderOptions} [options]
 */
function hasExportContent(parts, options = {}) {
    return bodySections(parts, options).length > 0;
}

/**
 * @param {SessionParts} parts
 * @param {RenderOptions} [options]
 * @returns {string} the document, ending in exactly one newline
 */
function renderSessionMarkdown(parts, options = {}) {
    const { session } = parts;
    const transcripts = parts.transcripts || [];
    const aiMessages = parts.aiMessages || [];
    const summary = parts.summary || null;
    const utcOffsetMinutes = options.utcOffsetMinutes || 0;
    const now = options.now || new Date();

    const startMs = sessionStartMs(session);
    // A loop, not Math.max(...times): a long session has more turns than a call takes arguments.
    // Only what is in the document counts: an answer to a question from before the meeting is not part of it.
    const lastActivityMs = [...transcripts.map(turnEndMs), ...askPairs(aiMessages, startMs).map(pair => pair.lastMs)]
        .reduce((latest, ms) => Math.max(latest, ms), startMs);
    const title = displayTitle(session, summary, { utcOffsetMinutes });

    const blocks = [
        frontMatter(session, title, startMs, lastActivityMs, now, utcOffsetMinutes),
        `# ${title}`,
        ...bodySections(parts, options),
    ];
    return blocks.join('\n\n') + '\n';
}

module.exports = {
    renderSessionMarkdown,
    displayTitle,
    exportFileName,
    sanitizeFileName,
    topicFromSummaryText,
    isPlaceholderTitle,
    readExportHeader,
    formatOffset,
    sessionStartMs,
    hasExportContent,
};
