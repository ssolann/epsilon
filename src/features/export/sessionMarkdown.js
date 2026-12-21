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
const MAX_TITLE_LENGTH = 80;

const pad2 = n => String(n).padStart(2, '0');
const oneLine = text => String(text == null ? '' : text).replace(/\s+/g, ' ').trim();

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

/** `X` from the `**Key Topic: X**` line the live analysis writes, else ''. */
function topicFromSummaryText(text) {
    const match = /\*\*Key Topic:\s*(.+?)\*\*/.exec(String(text || ''));
    return match ? match[1].trim().replace(/:$/, '').trim() : '';
}

const sessionStartMs = session => (Number(session && session.started_at) || 0) * 1000;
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

/** Safe on macOS, Windows and inside an Obsidian wikilink. Never empty. */
function sanitizeFileName(text) {
    let name = String(text || '')
        .normalize('NFC')
        .replace(/[/\\:*?"<>|#^[\]\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[.\s]+/, '')
        .replace(/[.\s]+$/, '');
    if (name.length > MAX_TITLE_LENGTH) {
        const cut = name.slice(0, MAX_TITLE_LENGTH + 1);
        const lastSpace = cut.lastIndexOf(' ');
        name = (lastSpace > 0 ? cut.slice(0, lastSpace) : cut.slice(0, MAX_TITLE_LENGTH)).replace(/[.\s]+$/, '');
    }
    return name || 'Meeting';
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
    const overview = String(summary.tldr || '').split('\n').map(oneLine).filter(Boolean);
    const bullets = parseList(summary.bullet_json).map(oneLine).filter(Boolean);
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
        .map(item => oneLine(item.slice(FOLLOW_UP_PREFIX.length)))
        .filter(Boolean);
    if (!questions.length) return null;
    return ['## Suggested follow-ups', '', ...questions.map(q => `- ${q}`)].join('\n');
}

function askSection(aiMessages, startMs) {
    const ordered = aiMessages
        .map((message, index) => ({ message, index }))
        .sort((a, b) => (a.message.sent_at || 0) - (b.message.sent_at || 0) || a.index - b.index)
        .map(entry => entry.message);
    const pairs = [];
    let open = null;
    for (const message of ordered) {
        if (message.role === 'user') {
            open = { atMs: (Number(message.sent_at) || 0) * 1000, question: message.content, answer: null };
            pairs.push(open);
        } else if (message.role === 'assistant' && open) {
            open.answer = message.content;
            open = null;
        }
    }
    if (!pairs.length) return null;
    const blocks = pairs.map(pair => {
        const answer = String(pair.answer || '').trim() || '(no answer recorded)';
        const quoted = answer.split(/\r?\n/).map(line => (line ? `> ${line}` : '>')).join('\n');
        return `**[${formatOffset(pair.atMs - startMs)}] ${oneLine(pair.question)}**\n\n${quoted}`;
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
    const lastActivityMs = Math.max(
        startMs,
        ...transcripts.map(turnEndMs),
        ...aiMessages.map(m => (Number(m.sent_at) || 0) * 1000),
    );
    const title = displayTitle(session, summary, { utcOffsetMinutes });

    const blocks = [
        frontMatter(session, title, startMs, lastActivityMs, now, utcOffsetMinutes),
        `# ${title}`,
        summarySection(summary),
        followUpsSection(summary),
        askSection(aiMessages, startMs),
        options.includeTranscript === false ? null : transcriptSection(transcripts, startMs),
    ];
    return blocks.filter(Boolean).join('\n\n') + '\n';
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
};
