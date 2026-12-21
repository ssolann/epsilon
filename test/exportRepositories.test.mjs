// test/exportRepositories.test.mjs
// better-sqlite3 in node_modules is built for Electron, so it cannot load
// under vitest. These tests put a recording fake behind sqliteClient and
// check what the repositories send to it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const stub = (name, exports) => {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
};

const calls = [];
const record = (sql, method) => (...params) => { calls.push({ sql, method, params }); return method === 'all' ? [] : { changes: 1 }; };
const db = { prepare: sql => ({ run: record(sql, 'run'), all: record(sql, 'all'), get: record(sql, 'get') }) };

stub('../src/features/common/services/sqliteClient', { getDb: () => db });
stub('../src/features/common/services/authService', { getCurrentUserId: () => 'u1' });

const sttRepository = require('../src/features/listen/stt/repositories');
const sessionRepository = require('../src/features/common/repositories/session');
const askRepository = require('../src/features/ask/repositories');
const LATEST_SCHEMA = require('../src/features/common/config/schema');

/** Column name -> bound value for the last INSERT. */
function insertedRow() {
    const { sql, params } = calls.at(-1);
    const columns = /\(([^)]+)\)\s+VALUES/.exec(sql)[1].split(',').map(c => c.trim());
    return Object.fromEntries(columns.map((column, i) => [column, params[i]]));
}

beforeEach(() => { calls.length = 0; });
afterEach(() => { vi.useRealTimers(); });

describe('transcripts schema', () => {
    it('has the two millisecond columns', () => {
        const columns = LATEST_SCHEMA.transcripts.columns.map(c => c.name);
        expect(columns).toContain('started_at_ms');
        expect(columns).toContain('ended_at_ms');
    });
});

describe('sttRepository.addTranscript', () => {
    it('stores the turn start and end in milliseconds and in whole seconds', () => {
        sttRepository.addTranscript({ sessionId: 's1', speaker: 'Me', text: 'hi', startedAtMs: 1_797_793_343_250, endedAtMs: 1_797_793_345_900 });
        expect(insertedRow()).toMatchObject({
            session_id: 's1', speaker: 'Me', text: 'hi',
            started_at_ms: 1_797_793_343_250, ended_at_ms: 1_797_793_345_900,
            start_at: 1_797_793_343, end_at: 1_797_793_345,
        });
    });

    it('uses the insert time when the caller has no timing', () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_797_793_400_500);
        sttRepository.addTranscript({ sessionId: 's1', speaker: 'Them', text: 'hello' });
        expect(insertedRow()).toMatchObject({
            started_at_ms: 1_797_793_400_500, ended_at_ms: 1_797_793_400_500,
            start_at: 1_797_793_400, end_at: 1_797_793_400, created_at: 1_797_793_400,
        });
    });

    it('never stores an end before the start', () => {
        sttRepository.addTranscript({ sessionId: 's1', speaker: 'Me', text: 'x', startedAtMs: 5000, endedAtMs: 4000 });
        expect(insertedRow()).toMatchObject({ started_at_ms: 5000, ended_at_ms: 5000 });
    });
});

describe('sttRepository.getAllTranscriptsBySessionId', () => {
    it('reads turns back by turn start, oldest rows falling back to start_at', () => {
        sttRepository.getAllTranscriptsBySessionId('s1');
        expect(calls.at(-1).params).toEqual(['s1']);
        expect(calls.at(-1).sql).toMatch(/ORDER BY COALESCE\(started_at_ms, start_at \* 1000\) ASC, rowid ASC/);
    });
});

describe('sessionRepository.getLatestListen', () => {
    it('asks for the newest listen session of the current user', () => {
        sessionRepository.getLatestListen();
        const { sql, method, params } = calls.at(-1);
        expect(method).toBe('get');
        expect(params).toEqual(['default_user']);
        expect(sql).toMatch(/session_type = 'listen'/);
        expect(sql).toMatch(/ORDER BY started_at DESC, rowid DESC\s+LIMIT 1/);
    });
});

describe('askRepository.getAllAiMessagesBySessionId', () => {
    it('reads messages back in the order they were saved when two share a second', () => {
        askRepository.getAllAiMessagesBySessionId('s1');
        expect(calls.at(-1).params).toEqual(['s1']);
        expect(calls.at(-1).sql).toMatch(/ORDER BY sent_at ASC, rowid ASC/);
    });
});
