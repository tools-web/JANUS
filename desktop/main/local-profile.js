import fs from 'node:fs';
import path from 'node:path';

// Use an existing portable profile only. Resolve junctions before checking the
// single-folder layout or the legacy sibling layout. Never invent a new home.
function existingPortableProfile(platform, execPath) {
    if (platform !== 'win32' || path.basename(execPath).toLowerCase() !== 'janus.exe') return null;
    try {
        const dir = path.dirname(fs.realpathSync.native(execPath)), release = path.dirname(dir);
        const profiles = [path.join(dir, 'profile')];
        if (path.basename(dir).toLowerCase() === 'janus' && path.basename(release).toLowerCase() === 'janus最新版')
            profiles.push(path.join(path.dirname(release), 'Solo-2.6.0-profile'));
        return profiles.find(folder => ['home', 'chromium'].every(name =>
            fs.statSync(path.join(folder, name), { throwIfNoEntry: false })?.isDirectory())) ?? null;
    } catch { return null; }
}

export function configureNativeProfiles(app, {
    platform = process.platform, execPath = process.execPath, env = process.env, argv = process.argv,
} = {}) {
    const standaloneText = argv.includes('--text-chat');
    const customChrome = app.commandLine.hasSwitch('user-data-dir');
    let profile = standaloneText || customChrome ? null : existingPortableProfile(platform, execPath);
    if (profile && env.SOLO_HOME && path.relative(path.join(profile, 'home'), env.SOLO_HOME)) profile = null;
    if (profile) {
        env.SOLO_HOME = path.join(profile, 'home');
        if (!app.commandLine.hasSwitch('disk-cache-size'))
            app.commandLine.appendSwitch?.('disk-cache-size', String(64 * 1024 * 1024));
        if (env.SOLO_PREVIEW_PROFILE === undefined) env.SOLO_PREVIEW_PROFILE = '1';
    }
    if (customChrome) return;
    const chrome = profile
        ? path.join(profile, argv.includes('--review-only') ? 'review-chromium' : 'chromium')
        : path.join(app.getPath('appData'), 'solo');
    if (profile && argv.includes('--review-only')) fs.mkdirSync(chrome, {recursive:true});
    app.setPath('userData', chrome);
    app.setPath('sessionData', chrome);
}
