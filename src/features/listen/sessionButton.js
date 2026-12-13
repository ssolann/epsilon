/**
 * The audio-session button's state machine. Pure, shared by the header and
 * its tests. The listen service still speaks in button words
 * ('Listen' | 'Stop' | 'Done'), so this maps a status to the command it
 * sends and to the status that follows a result.
 *
 * Statuses: 'idle' (no session), 'active' (recording), 'ended' (session
 * closed, the summary is still on screen until dismissed).
 */

const COMMAND = { idle: 'Listen', active: 'Stop', ended: 'Done' };

const NEXT = { idle: 'active', active: 'ended', ended: 'idle' };

const LABEL = {
    idle: 'Start audio session',
    active: 'Stop audio session',
    ended: 'Dismiss session summary',
};

const PENDING_LABEL = {
    idle: 'Starting audio session',
    active: 'Stopping audio session',
    ended: 'Closing session summary',
};

/** The command to send for a click in `status`. */
function commandFor(status) {
    return COMMAND[status] || COMMAND.idle;
}

/**
 * Status after the service answers. A failure leaves the status as it was:
 * a session that failed to stop is still running. `closed` is the service
 * saying it shut the session itself (capture died), so the button moves to
 * 'ended' whatever it showed before.
 */
function afterResult(status, success, closed = false) {
    if (closed) return 'ended';
    if (!success) return COMMAND[status] ? status : 'idle';
    return NEXT[status] || 'idle';
}

/** Accessible name for the button. */
function labelFor(status, pending = false) {
    const table = pending ? PENDING_LABEL : LABEL;
    return table[status] || table.idle;
}

/** Status to show before the first click, from the service's own answer. */
function initialStatus(isSessionActive) {
    return isSessionActive ? 'active' : 'idle';
}

module.exports = { commandFor, afterResult, labelFor, initialStatus };
