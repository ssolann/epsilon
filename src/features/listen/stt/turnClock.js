/**
 * When each speaker's current turn began and when it last produced text.
 *
 * Pure: the caller supplies the clock. A turn opens at the first `note` and
 * closes at `take`, which is what the completion debounce calls when it
 * decides the speaker has finished. `forget` drops a turn whose text was
 * taken back before it could be saved.
 */
class TurnClock {
    constructor() {
        this.turns = new Map();
    }

    /** `speaker` produced text at `nowMs`. The first call of a turn sets its start. */
    note(speaker, nowMs) {
        const turn = this.turns.get(speaker);
        if (turn) turn.endedAtMs = nowMs;
        else this.turns.set(speaker, { startedAtMs: nowMs, endedAtMs: nowMs });
    }

    /** Close `speaker`'s turn and return its times. With nothing noted, both are `nowMs`. */
    take(speaker, nowMs) {
        const turn = this.turns.get(speaker);
        this.turns.delete(speaker);
        return turn ? { ...turn } : { startedAtMs: nowMs, endedAtMs: nowMs };
    }

    /** `speaker`'s turn came to nothing. Drop it, so the next `note` starts a new one. */
    forget(speaker) {
        this.turns.delete(speaker);
    }
}

module.exports = { TurnClock };
