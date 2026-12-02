/**
 * Pure rules for the "Use screen" toggle. No Electron, so they can be unit
 * tested, and every Ask entry point goes through them so none can attach a
 * capture while the toggle says off.
 */

/**
 * What to attach to the next question.
 * @param {{ useScreenContext: boolean, pendingScreenshot: object|null }} state
 * @returns {{ source: 'pending'|'capture'|'none', pendingScreenshot: object|null }}
 *   `pendingScreenshot` is what remains after the decision: a pending capture
 *   is consumed when used and dropped when the toggle is off.
 */
function decideScreenAttachment({ useScreenContext, pendingScreenshot }) {
    if (!useScreenContext) return { source: 'none', pendingScreenshot: null };
    if (pendingScreenshot) return { source: 'pending', pendingScreenshot: null };
    return { source: 'capture', pendingScreenshot: null };
}

/**
 * State after the toggle changes. Turning it off drops any pending capture so
 * the UI never shows an attachment while it says the screen is not used.
 * @param {boolean} enabled
 * @param {object|null} pendingScreenshot
 */
function applyScreenContextToggle(enabled, pendingScreenshot) {
    const useScreenContext = Boolean(enabled);
    return {
        useScreenContext,
        pendingScreenshot: useScreenContext ? pendingScreenshot : null,
        hasPendingScreenshot: useScreenContext && Boolean(pendingScreenshot),
    };
}

/**
 * A question is worth sending when it has text, or when the screen will be
 * attached (the screen-only shortcut sends an empty prompt on purpose).
 */
function canSubmit({ text, useScreenContext }) {
    return String(text || '').trim().length > 0 || Boolean(useScreenContext);
}

module.exports = { decideScreenAttachment, applyScreenContextToggle, canSubmit };
