import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { measureWorkspace, workspaceRoot, workspaceUsage, workspaceAllowance } from '../src/workspace-size.js';
import { configureNativeProfiles } from '../desktop/main/local-profile.js';

function temp(t) {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-budget-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
    return dir;
}

test('decimal GB boundary includes dependencies, profile, ignored files and Git, without following links', async t => {
    const root = temp(t);
    const app = path.join(root, 'resources', 'app');
    const profile = path.join(root, 'profile', 'home');
    for (const dir of [app, profile, path.join(app, '.git'), path.join(app, 'node_modules')])
        fs.mkdirSync(dir, { recursive: true });
    assert.equal(workspaceRoot(app), app);
    fs.writeFileSync(path.join(root, 'JANUS.exe'), 'fake');
    fs.writeFileSync(path.join(app, '.git', 'index'), 'git');
    fs.writeFileSync(path.join(app, 'node_modules', 'fixture'), 'dep');
    fs.writeFileSync(path.join(profile, 'data'), 'data');
    fs.symlinkSync(root, path.join(app, 'loop'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(workspaceRoot(app), root);
    assert.deepEqual(await measureWorkspace(root), workspaceUsage(14, 4, 1));
    assert.equal(workspaceUsage(1_000_000_000).ok, true);
    assert.equal(workspaceUsage(1_000_000_001).ok, false);
    await assert.rejects(measureWorkspace(root, { signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('a plugin import inside the installation charges raw bytes and UTF-8 metadata before writing', async t => {
    const root = temp(t);
    fs.writeFileSync(path.join(root, 'seed'), 'abc');
    const charge = await workspaceAllowance(root, path.join(root, 'profile', 'skills'));
    charge(999_999_994);
    charge(Buffer.byteLength('图'));
    assert.throws(() => charge(1), /1 GB/);
    const external = await workspaceAllowance(root, root + '-other');
    assert.doesNotThrow(() => external(1_000_000_001));
    assert.deepEqual(fs.readdirSync(root), ['seed']);
});

test('single-folder startup uses only a complete local profile, preserves explicit and legacy choices', t => {
    const root = temp(t);
    const exeDir = path.join(root, 'JANUS最新版', 'JANUS');
    const profile = path.join(exeDir, 'profile');
    const legacy = path.join(root, 'Solo-2.6.0-profile');
    const execPath = path.join(exeDir, 'JANUS.exe');
    fs.mkdirSync(exeDir, { recursive: true });
    fs.writeFileSync(execPath, 'fixture');
    function configure(env = {}, argv = [], custom = false) {
        const paths = {};
        configureNativeProfiles({
            commandLine: { hasSwitch: name => name === 'user-data-dir' && custom },
            getPath: () => root, setPath: (k, v) => { paths[k] = v; },
        }, { platform: 'win32', env, execPath, argv });
        return { env, paths };
    }
    fs.mkdirSync(path.join(profile, 'home'), { recursive: true });
    assert.deepEqual(configure().env, {});
    for (const name of ['home', 'chromium']) fs.mkdirSync(path.join(legacy, name), { recursive: true });
    assert.equal(configure().env.SOLO_HOME, path.join(legacy, 'home'));
    fs.mkdirSync(path.join(profile, 'chromium'));
    const desktop = configure();
    assert.equal(desktop.env.SOLO_HOME, path.join(profile, 'home'));
    assert.equal(desktop.paths.userData, path.join(profile, 'chromium'));
    assert.equal(desktop.paths.sessionData, desktop.paths.userData);
    assert.deepEqual(configure({ ...desktop.env }).paths, desktop.paths, 'relaunch inherits the same browser profile');
    assert.notEqual(configure({ SOLO_HOME: 'custom' }).paths.userData, desktop.paths.userData);
    assert.equal(configure({}, ['--review-only']).paths.userData, path.join(profile, 'review-chromium'));
    assert.deepEqual(configure({}, ['--text-chat']).env, {});
    assert.deepEqual(configure({ SOLO_HOME: 'custom' }, [], true), { env: { SOLO_HOME: 'custom' }, paths: {} });
});
