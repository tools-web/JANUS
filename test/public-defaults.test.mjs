import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('public desktop: direct local commands on new chats, retain explicit choices, pair per profile', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-public-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    process.env.SOLO_HOME = root;
    const { loadPrefs } = await import('../desktop/main/store.js');
    const { configView } = await import('../desktop/main/services.js');
    const a = path.join(root, 'a.json');
    const b = path.join(root, 'b.json');
    const first = loadPrefs(a);
    assert.equal(first.defaultMode, 'ask');
    assert.equal(first.chromeControl, false);
    assert.match(first.chromeToken, /^[a-f0-9]{32}$/);
    assert.notEqual(loadPrefs(b).chromeToken, first.chromeToken);
    assert.equal(loadPrefs(a).chromeToken, first.chromeToken);
    // The stored fallback still applies to legacy sessions without a recorded mode.
    assert.equal(configView({}).permissionMode, 'direct');
    assert.equal(configView({ permissionMode: 'ask' }).permissionMode, 'ask');
    assert.equal(configView({ permissionMode: 'direct' }).permissionMode, 'direct');
    assert.equal(configView({permissionMode: 'plan'}).permissionMode, 'plan');
});
