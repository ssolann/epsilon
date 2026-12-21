const sqliteClient = require('../../../common/services/sqliteClient');

function addTranscript({ uid, sessionId, speaker, text, startedAtMs, endedAtMs }) {
    // uid is ignored in the SQLite implementation
    const db = sqliteClient.getDb();
    const transcriptId = require('crypto').randomUUID();
    const nowMs = Date.now();
    // Turn times come from the STT turn clock. A caller without them gets the
    // insert time for both, which is what start_at used to hold.
    const startMs = Number.isFinite(startedAtMs) ? startedAtMs : nowMs;
    const endMs = Number.isFinite(endedAtMs) ? Math.max(endedAtMs, startMs) : startMs;
    const query = `INSERT INTO transcripts (id, session_id, start_at, end_at, started_at_ms, ended_at_ms, speaker, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    try {
        db.prepare(query).run(
            transcriptId, sessionId,
            Math.floor(startMs / 1000), Math.floor(endMs / 1000),
            startMs, endMs,
            speaker, text,
            Math.floor(nowMs / 1000),
        );
        return { id: transcriptId };
    } catch (err) {
        console.error('Error adding transcript:', err);
        throw err;
    }
}

function getAllTranscriptsBySessionId(sessionId) {
    const db = sqliteClient.getDb();
    // By turn start, not by insert: a long turn is saved after a short reply
    // that began later. Rows from before the ms columns fall back to start_at.
    const query = "SELECT * FROM transcripts WHERE session_id = ? ORDER BY COALESCE(started_at_ms, start_at * 1000) ASC, rowid ASC";
    return db.prepare(query).all(sessionId);
}

module.exports = {
    addTranscript,
    getAllTranscriptsBySessionId,
};
