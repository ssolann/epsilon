import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { updateStatusCopy } = require('../src/features/settings/updateCopy');
const { providerRows, groupProviderRows, providerStatus } = require('../src/features/settings/providerRows');

describe('updateStatusCopy', () => {
    it('reports a rejected check as an error, never as up to date', () => {
        expect(updateStatusCopy(null, { autoUpdate: true })).toEqual({ text: 'Could not check for updates', kind: 'error' });
        expect(updateStatusCopy(undefined, { autoUpdate: true }).kind).toBe('error');
    });

    it('promises a background download only when automatic updates are on', () => {
        expect(updateStatusCopy({ status: 'available', version: '0.3.0' }, { autoUpdate: true }).text)
            .toBe('Version 0.3.0 is available and will download in the background');
        expect(updateStatusCopy({ status: 'available', version: '0.3.0' }, { autoUpdate: false }).text)
            .toBe('Version 0.3.0 is available. Turn on automatic updates to download it');
    });

    it('keeps the dev-build limitation truthful', () => {
        expect(updateStatusCopy({ status: 'unpackaged' }, {}).text).toMatch(/dev build/);
        expect(updateStatusCopy({ status: 'latest' }, {}).text).toBe('Epsilon is up to date');
        expect(updateStatusCopy({ status: 'error' }, {}).kind).toBe('error');
    });
});

describe('providerRows', () => {
    const config = {
        openai: { name: 'OpenAI', llmModels: [{ id: 'a' }], sttModels: [{ id: 'b' }] },
        anthropic: { name: 'Anthropic', llmModels: [{ id: 'c' }], sttModels: [] },
        ollama: { name: 'Ollama', llmModels: [], sttModels: [] },
        whisper: { name: 'Whisper', llmModels: [], sttModels: [{ id: 'w' }] },
    };
    const keys = { openai: 'sk-1', ollama: 'local' };

    it('marks local providers and whether each is configured', () => {
        const rows = providerRows(config, keys);
        expect(rows.find(r => r.id === 'openai')).toMatchObject({ local: false, configured: true, llmCount: 1, sttCount: 1 });
        expect(rows.find(r => r.id === 'anthropic')).toMatchObject({ local: false, configured: false });
        expect(rows.find(r => r.id === 'ollama')).toMatchObject({ local: true, configured: true });
        expect(rows.find(r => r.id === 'whisper')).toMatchObject({ local: true, configured: false });
    });

    it('groups cloud before local, keeping table order', () => {
        const groups = groupProviderRows(providerRows(config, keys));
        expect(groups.cloud.map(r => r.id)).toEqual(['openai', 'anthropic']);
        expect(groups.local.map(r => r.id)).toEqual(['ollama', 'whisper']);
    });

    it('words the status by kind', () => {
        const rows = providerRows(config, keys);
        expect(providerStatus(rows.find(r => r.id === 'openai'))).toBe('Key saved');
        expect(providerStatus(rows.find(r => r.id === 'anthropic'))).toBe('No key');
        expect(providerStatus(rows.find(r => r.id === 'ollama'))).toBe('On');
        expect(providerStatus(rows.find(r => r.id === 'whisper'))).toBe('Off');
    });
});
