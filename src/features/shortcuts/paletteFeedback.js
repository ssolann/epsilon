/**
 * What the palette needs for a command that reports back: the line to show,
 * and which command it is still waiting for.
 *
 * Pure, so both are tested. Plain CommonJS: the renderer bundle and the
 * tests both load it.
 */

/**
 * The line the palette shows after a command that reports back.
 *
 * @param {{success?: boolean, message?: string, error?: string}|null|undefined} result  what `shortcut:runAction` returned
 * @returns {string}
 */
function feedbackText(result) {
    if (result && typeof result.message === 'string' && result.message) return result.message;
    if (result && typeof result.error === 'string' && result.error) return result.error;
    return result && result.success ? 'Done' : 'Something went wrong';
}

/**
 * Keeps track of the one command the palette is waiting for.
 *
 * A command can take seconds, and its answer can arrive after the palette
 * has closed or been opened again. `begin()` hands out a ticket.
 * `settle(ticket)` is true only if that command is still the one waited for.
 * `reset()`, called whenever the palette closes or loads, stops the wait.
 * So a command that never answers cannot keep the palette busy past a close,
 * and a late answer is never shown as the result of a newer command.
 */
function createRunTracker() {
    let last = 0; // the newest ticket handed out
    let awaited = 0; // the ticket still waited for, 0 for none
    return {
        /** True while a command is waited for. */
        get busy() {
            return awaited !== 0;
        },
        begin() {
            awaited = ++last;
            return awaited;
        },
        settle(ticket) {
            if (!ticket || ticket !== awaited) return false;
            awaited = 0;
            return true;
        },
        reset() {
            awaited = 0;
        },
    };
}

module.exports = { feedbackText, createRunTracker };
