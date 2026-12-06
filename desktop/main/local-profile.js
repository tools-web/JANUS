import fs from 'node:fs';
import path from 'node:path';

// Match this organized installation only. Resolve NTFS junctions so the old path and
// the new path refer to the same existing profile, not two copies of user data.
function existingPortableProfile(platform, execPath) {
    if (platform !== 'win32' || path.basename(execPath).toLowerCase() !== 'janus.exe') return null;
    try {
        const dir = path.dirname(fs.realpathSync.native(execPath)), release = path.dirname(dir);
        if (path.basename(dir).toLowerCase() !== 'janus' || path.basename(release).toLowerCase() !== 'janus最新版') return null;
        const profile = path.join(path.dirname(release), 'Solo-2.6.0-profile');
        return ['home', 'chromium'].every(p => fs.statSync(path.join(profile, p)).isDirectory()) ? profile : null;
    } catch { return null; }
}

export function configureNativeProfiles(app, {
    platform = process.platform, execPath = process.execPath, env = process.env, argv = process.argv,
} = {}) {
    const standaloneText = argv.includes('--text-chat');
    const profile = standaloneText ? null : existingPortableProfile(platform, execPath);
    if (profile) {
        if (!env.SOLO_HOME) env.SOLO_HOME = path.join(profile, 'home');
        if (env.SOLO_PREVIEW_PROFILE === undefined) env.SOLO_PREVIEW_PROFILE = '1';
    }
    if (app.commandLine.hasSwitch('user-data-dir')) return;
    const chrome = profile
        ? path.join(profile, argv.includes('--review-only') ? 'review-chromium' : 'chromium')
        : path.join(app.getPath('appData'), 'solo');
    if (profile && argv.includes('--review-only')) fs.mkdirSync(chrome, {recursive:true});
    app.setPath('userData', chrome);
    app.setPath('sessionData', chrome);
}
