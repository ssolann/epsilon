import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
    renderSessionMarkdown, displayTitle, exportFileName, sanitizeFileName,
    topicFromSummaryText, isPlaceholderTitle, readExportHeader, formatOffset,
} = require('../src/features/export/sessionMarkdown');

// 2026-12-20 14:02:11 at UTC-5.
const START = Date.UTC(2026, 11, 20, 19, 2, 11) / 1000;
const START_MS = START * 1000;
const OPTIONS = { now: new Date(Date.UTC(2026, 11, 20, 19, 50, 3)), utcOffsetMinutes: -300 };

const session = (over = {}) => ({ id: '3f6c1e0a-0000-4000-8000-000000000001', title: 'Session @ 2:02:11 PM', started_at: START, ...over });
const turn = (speaker, text, startSec, endSec = startSec) => ({
    speaker, text, start_at: START + startSec, started_at_ms: START_MS + startSec * 1000, ended_at_ms: START_MS + endSec * 1000,
});
const summary = (over = {}) => ({
    text: '**Summary Overview**\n- New tiers launch in March\n\n**Key Topic: Pricing changes**\n- Three tiers replace two.',
    tldr: 'New tiers launch in March\nEnterprise keeps its current price',
    bullet_json: JSON.stringify(['Three tiers replace two.']),
    action_json: JSON.stringify(['❓ What is the rollout date for the new tiers?', '✨ What should I say next?', '💬 Suggest follow-up questions']),
    ...over,
});
const fullParts = () => ({
    session: session(),
    transcripts: [
        turn('Me', 'Thanks for joining.', 12, 14),
        turn('Them', 'Happy to be here.', 15, 17),
        turn('Them', 'Let us wrap up.', 46 * 60 + 30, 47 * 60),
    ],
    aiMessages: [
        { role: 'user', content: 'What did they say about pricing?', sent_at: START + 723 },
        { role: 'assistant', content: 'Three tiers.\n\n- Starter\n- Team', sent_at: START + 725 },
    ],
    summary: summary(),
});

const EXPECTED = `---
epsilon_session: "3f6c1e0a-0000-4000-8000-000000000001"
title: "Pricing changes"
date: "2026-12-20T14:02:11-05:00"
duration_minutes: 47
exported_at: "2026-12-20T14:50:03-05:00"
---

# Pricing changes

## Live summary

_Rolling summary, weighted to the end of the call._

- New tiers launch in March
- Enterprise keeps its current price

### Pricing changes

- Three tiers replace two.

## Suggested follow-ups

- What is the rollout date for the new tiers?

## Ask

**[12:03] What did they say about pricing?**

> Three tiers.
>
> - Starter
> - Team

## Transcript

- **Me** [00:12]: Thanks for joining.
- **Them** [00:15]: Happy to be here.
- **Them** [46:30]: Let us wrap up.
`;

describe('renderSessionMarkdown', () => {
    it('renders a full session exactly', () => {
        expect(renderSessionMarkdown(fullParts(), OPTIONS)).toBe(EXPECTED);
    });

    it('leaves out each empty section together with its heading', () => {
        const bare = renderSessionMarkdown({ session: session(), transcripts: [turn('Me', 'Hello there.', 5)], aiMessages: [], summary: null }, OPTIONS);
        expect(bare).not.toContain('## Live summary');
        expect(bare).not.toContain('## Suggested follow-ups');
        expect(bare).not.toContain('## Ask');
        expect(bare).toContain('## Transcript');

        const askOnly = renderSessionMarkdown({ ...fullParts(), transcripts: [], summary: null }, OPTIONS);
        expect(askOnly).toContain('## Ask');
        expect(askOnly).not.toContain('## Transcript');
    });

    it('ends with exactly one newline and has no blank runs', () => {
        const out = renderSessionMarkdown(fullParts(), OPTIONS);
        expect(out.endsWith('\n')).toBe(true);
        expect(out.endsWith('\n\n')).toBe(false);
        expect(out).not.toMatch(/\n{3,}/);
    });

    it('drops the transcript when includeTranscript is false', () => {
        const out = renderSessionMarkdown(fullParts(), { ...OPTIONS, includeTranscript: false });
        expect(out).not.toContain('## Transcript');
        expect(out).toContain('## Ask');
    });

    it('orders turns by when they started, not by the order they were saved', () => {
        const parts = { session: session(), transcripts: [turn('Them', 'Second.', 20), turn('Me', 'First.', 10)] };
        const out = renderSessionMarkdown(parts, OPTIONS);
        expect(out.indexOf('First.')).toBeLessThan(out.indexOf('Second.'));
    });

    it('falls back to start_at in seconds for rows saved before the ms columns, keeping ties in input order', () => {
        const old = (speaker, text, sec) => ({ speaker, text, start_at: START + sec });
        const out = renderSessionMarkdown({ session: session(), transcripts: [old('Me', 'One.', 30), old('Them', 'Two.', 30)] }, OPTIONS);
        expect(out).toContain('- **Me** [00:30]: One.\n- **Them** [00:30]: Two.');
    });

    it('puts a turn on one line whatever whitespace it holds', () => {
        const out = renderSessionMarkdown({ session: session(), transcripts: [turn('Me', 'line one\nline  two', 1)] }, OPTIONS);
        expect(out).toContain('- **Me** [00:01]: line one line two\n');
    });

    it('never lists the two fixed prompts as follow-ups', () => {
        const out = renderSessionMarkdown(fullParts(), OPTIONS);
        expect(out).not.toContain('What should I say next?');
        expect(out).not.toContain('Suggest follow-up questions');
        const none = renderSessionMarkdown({ ...fullParts(), summary: summary({ action_json: JSON.stringify(['✨ What should I say next?']) }) }, OPTIONS);
        expect(none).not.toContain('## Suggested follow-ups');
    });

    it('names the topic section "Current topic" when the analysis text has no topic line', () => {
        const out = renderSessionMarkdown({ ...fullParts(), session: session({ title: 'Weekly sync' }), summary: summary({ text: '' }) }, OPTIONS);
        expect(out).toContain('### Current topic\n\n- Three tiers replace two.');
    });

    it('survives summary columns that are not valid JSON', () => {
        const out = renderSessionMarkdown({ ...fullParts(), summary: summary({ bullet_json: 'oops', action_json: null }) }, OPTIONS);
        expect(out).toContain('## Live summary');
        expect(out).not.toContain('## Suggested follow-ups');
    });

    it('marks a question that never got an answer', () => {
        const parts = { session: session(), aiMessages: [{ role: 'user', content: 'Still there?', sent_at: START + 5 }] };
        expect(renderSessionMarkdown(parts, OPTIONS)).toContain('**[00:05] Still there?**\n\n> (no answer recorded)');
    });

    it('keeps a heading inside an answer inside the quote', () => {
        const parts = {
            session: session(),
            aiMessages: [
                { role: 'user', content: 'Outline it', sent_at: START + 1 },
                { role: 'assistant', content: '## Plan\nStep one', sent_at: START + 2 },
            ],
        };
        const out = renderSessionMarkdown(parts, OPTIONS);
        expect(out).toContain('> ## Plan\n> Step one');
        expect(out).not.toMatch(/^## Plan/m);
    });

    it('measures duration to the last activity, with a floor of one minute', () => {
        const short = renderSessionMarkdown({ session: session(), transcripts: [turn('Me', 'Hi.', 3, 4)] }, OPTIONS);
        expect(short).toContain('duration_minutes: 1\n');
        const askLate = renderSessionMarkdown({ session: session(), aiMessages: [{ role: 'user', content: 'q', sent_at: START + 600 }] }, OPTIONS);
        expect(askLate).toContain('duration_minutes: 10\n');
    });

    it('keeps the front matter readable when the title holds a colon and quotes', () => {
        const out = renderSessionMarkdown({ session: session({ title: 'He said: "go"' }), transcripts: [turn('Me', 'Hi.', 1)] }, OPTIONS);
        expect(out).toContain('title: "He said: \\"go\\""');
        expect(readExportHeader(out)).toEqual({
            sessionId: '3f6c1e0a-0000-4000-8000-000000000001',
            exportedAtMs: Date.UTC(2026, 11, 20, 19, 50, 3),
        });
    });
});

describe('formatOffset', () => {
    it('prints mm:ss, switches to h:mm:ss at one hour, and clamps below zero', () => {
        expect(formatOffset(0)).toBe('00:00');
        expect(formatOffset(59_999)).toBe('00:59');
        expect(formatOffset(3_599_000)).toBe('59:59');
        expect(formatOffset(3_600_000)).toBe('1:00:00');
        expect(formatOffset(3_723_000)).toBe('1:02:03');
        expect(formatOffset(-5000)).toBe('00:00');
    });
});

describe('titles', () => {
    it('recognises the placeholder a new session is created with', () => {
        expect(isPlaceholderTitle('Session @ 2:02:11 PM')).toBe(true);
        expect(isPlaceholderTitle('')).toBe(true);
        expect(isPlaceholderTitle(null)).toBe(true);
        expect(isPlaceholderTitle('Pricing changes')).toBe(false);
    });

    it('reads the topic out of the analysis text', () => {
        expect(topicFromSummaryText('**Key Topic: Pricing changes**\n- a')).toBe('Pricing changes');
        expect(topicFromSummaryText('**Key Topic:   Hiring plan:**')).toBe('Hiring plan');
        expect(topicFromSummaryText('no topic here')).toBe('');
        expect(topicFromSummaryText(null)).toBe('');
    });

    it('uses the stored title, then the topic, then the local start time', () => {
        expect(displayTitle(session({ title: 'Weekly sync' }), summary(), OPTIONS)).toBe('Weekly sync');
        expect(displayTitle(session(), summary(), OPTIONS)).toBe('Pricing changes');
        expect(displayTitle(session(), null, OPTIONS)).toBe('Meeting 14.02');
        expect(displayTitle(session({ title: '' }), summary({ text: '' }), OPTIONS)).toBe('Meeting 14.02');
    });
});

describe('file names', () => {
    it('dates the file by the local start and uses the display title', () => {
        expect(exportFileName(session(), summary(), OPTIONS)).toBe('2026-12-20 Pricing changes.md');
        expect(exportFileName(session(), null, OPTIONS)).toBe('2026-12-20 Meeting 14.02.md');
        // 02:30 UTC on the 21st is still the 20th at UTC-5.
        const late = session({ started_at: Date.UTC(2026, 11, 21, 2, 30, 0) / 1000 });
        expect(exportFileName(late, summary(), OPTIONS)).toBe('2026-12-20 Pricing changes.md');
    });

    it('turns every forbidden character into a space', () => {
        expect(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j#k^l[m]n')).toBe('a b c d e f g h i j k l m n');
        expect(sanitizeFileName('tab\tand\nnewline')).toBe('tab and newline');
    });

    it('strips leading dots and trailing dots or spaces', () => {
        expect(sanitizeFileName('..hidden')).toBe('hidden');
        expect(sanitizeFileName('  Q4 plan. ')).toBe('Q4 plan');
    });

    it('cuts a long title at a word boundary within 80 characters', () => {
        const long = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau';
        const out = sanitizeFileName(long);
        expect(out.length).toBeLessThanOrEqual(80);
        expect(long.startsWith(out)).toBe(true);
        expect(long[out.length]).toBe(' ');
        expect(sanitizeFileName('x'.repeat(200))).toBe('x'.repeat(80));
    });

    it('never returns an empty name', () => {
        expect(sanitizeFileName('')).toBe('Meeting');
        expect(sanitizeFileName('///')).toBe('Meeting');
        expect(sanitizeFileName(null)).toBe('Meeting');
    });
});

describe('readExportHeader', () => {
    it('returns null for text that is not an Epsilon export', () => {
        expect(readExportHeader('# Just a note')).toBeNull();
        expect(readExportHeader('---\ntitle: "x"\n---\n')).toBeNull();
        expect(readExportHeader('')).toBeNull();
    });

    it('still recognises a header whose quotes a notes app removed', () => {
        const text = '---\nepsilon_session: abc-123\nexported_at: 2026-12-20T14:50:03-05:00\ntags: [a, b]\n---\n\n# x\n';
        expect(readExportHeader(text)).toEqual({ sessionId: 'abc-123', exportedAtMs: Date.UTC(2026, 11, 20, 19, 50, 3) });
    });

    it('reports a missing export time as null', () => {
        expect(readExportHeader('---\nepsilon_session: "abc"\n---\n')).toEqual({ sessionId: 'abc', exportedAtMs: null });
    });
});
