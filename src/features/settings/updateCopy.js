/**
 * What the General page says after Check for updates. Pure, so the wording
 * stays truthful under test: a version check never claims a download
 * finished, and it only promises a background download when automatic
 * updates are on.
 *
 * @param {{status?: string, version?: string}|null|undefined} result  from the update:check IPC; null when it rejected
 * @param {{autoUpdate: boolean}} prefs
 * @returns {{ text: string, kind: 'info'|'error' }}
 */
function updateStatusCopy(result, { autoUpdate } = {}) {
    if (!result || typeof result !== 'object') {
        return { text: 'Could not check for updates', kind: 'error' };
    }
    switch (result.status) {
        case 'unpackaged':
            return { text: 'Updates are checked in the packaged app, not in a dev build', kind: 'info' };
        case 'latest':
            return { text: 'Epsilon is up to date', kind: 'info' };
        case 'available': {
            const version = result.version ? `Version ${result.version}` : 'A new version';
            return autoUpdate
                ? { text: `${version} is available and will download in the background`, kind: 'info' }
                : { text: `${version} is available. Turn on automatic updates to download it`, kind: 'info' };
        }
        case 'error':
            return { text: 'Could not reach the update server', kind: 'error' };
        default:
            return { text: 'Could not check for updates', kind: 'error' };
    }
}

module.exports = { updateStatusCopy };
