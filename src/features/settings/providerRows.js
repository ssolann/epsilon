/**
 * Rows for the Preferences Models page, from the provider table and the
 * stored keys. Pure so the page's grouping is testable.
 *
 * Local providers run on this machine and are "configured" when switched
 * on (their stored key is the word `local`); cloud providers need a key.
 */

const LOCAL_PROVIDERS = new Set(['ollama', 'whisper']);

/**
 * @param {Record<string, {name: string, llmModels?: object[], sttModels?: object[]}>} config  provider id -> definition
 * @param {Record<string, string|null>} keys  provider id -> stored key
 * @returns {{id: string, name: string, local: boolean, configured: boolean, llmCount: number, sttCount: number}[]}
 */
function providerRows(config = {}, keys = {}) {
    return Object.entries(config).map(([id, def]) => ({
        id,
        name: def.name || id,
        local: LOCAL_PROVIDERS.has(id),
        configured: Boolean(keys[id]),
        llmCount: (def.llmModels || []).length,
        sttCount: (def.sttModels || []).length,
    }));
}

/** Cloud providers first (they need a key), local ones after. Table order inside each group. */
function groupProviderRows(rows) {
    return {
        cloud: rows.filter(r => !r.local),
        local: rows.filter(r => r.local),
    };
}

/** Short, truthful status for a provider row. */
function providerStatus(row) {
    if (row.local) return row.configured ? 'On' : 'Off';
    return row.configured ? 'Key saved' : 'No key';
}

module.exports = { providerRows, groupProviderRows, providerStatus, LOCAL_PROVIDERS };
