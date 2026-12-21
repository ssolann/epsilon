import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { TurnClock } = require('../src/features/listen/stt/turnClock');

describe('TurnClock', () => {
    it('starts a turn at the first note and only moves the end after that', () => {
        const clock = new TurnClock();
        clock.note('Me', 1000);
        clock.note('Me', 1400);
        clock.note('Me', 2100);
        expect(clock.take('Me', 5000)).toEqual({ startedAtMs: 1000, endedAtMs: 2100 });
    });

    it('take closes the turn, so the next note starts a new one', () => {
        const clock = new TurnClock();
        clock.note('Me', 1000);
        clock.take('Me', 3000);
        clock.note('Me', 9000);
        expect(clock.take('Me', 9500)).toEqual({ startedAtMs: 9000, endedAtMs: 9000 });
    });

    it('keeps the two speakers apart', () => {
        const clock = new TurnClock();
        clock.note('Me', 1000);
        clock.note('Them', 1200);
        expect(clock.take('Me', 4000)).toEqual({ startedAtMs: 1000, endedAtMs: 1000 });
        clock.note('Them', 1800);
        expect(clock.take('Them', 4000)).toEqual({ startedAtMs: 1200, endedAtMs: 1800 });
    });

    it('forget drops a turn that came to nothing, so the next note starts a new one', () => {
        const clock = new TurnClock();
        clock.note('Me', 1000);
        clock.note('Them', 1100);
        clock.forget('Me');
        clock.note('Me', 60000);
        expect(clock.take('Me', 61000)).toEqual({ startedAtMs: 60000, endedAtMs: 60000 });
        expect(clock.take('Them', 61000)).toEqual({ startedAtMs: 1100, endedAtMs: 1100 });
    });

    it('returns now for both when nothing was noted', () => {
        expect(new TurnClock().take('Me', 7000)).toEqual({ startedAtMs: 7000, endedAtMs: 7000 });
    });
});
