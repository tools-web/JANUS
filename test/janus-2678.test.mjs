import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PATHS } from '../src/config.js';
import { SHIPPED_COPIES_DIR, checkPortableKb, listShippedCopies, PortableCheckTool } from '../src/tools/portable.js';

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

function writeTree(root, files) {
    for (const [rel, content] of Object.entries(files)) {
        const dst = path.join(root, ...rel.split('/'));
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, content);
    }
}

test('listShippedCopies reports parked kb-updates sorted by version and detects prefix-merged copies', () => {
    assert.equal(SHIPPED_COPIES_DIR, 'kb-updates');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2678-kb-'));
    try {
        assert.deepEqual(listShippedCopies(root), []);
        writeTree(root, {
            'skills/ctf-kb/SKILL.md': 'base\nmy appended note\n',
            'skills/ctf-kb/tools/helper.py': 'shipped v2\n# local tweak\n',
            'kb-updates/2.6.78/skills/ctf-kb/SKILL.md': 'base\nshipped v2 note\n',
            'kb-updates/2.6.78/skills/ctf-kb/tools/helper.py': 'shipped v2\n',
            'kb-updates/2.6.79/skills/ctf-kb/deleted.md': 'shipped replacement\n',
        });
        assert.deepEqual(listShippedCopies(root), [
            { version: '2.6.78', path: 'skills/ctf-kb/SKILL.md', copy: 'kb-updates/2.6.78/skills/ctf-kb/SKILL.md', merged: false },
            { version: '2.6.78', path: 'skills/ctf-kb/tools/helper.py', copy: 'kb-updates/2.6.78/skills/ctf-kb/tools/helper.py', merged: true },
            { version: '2.6.79', path: 'skills/ctf-kb/deleted.md', copy: 'kb-updates/2.6.79/skills/ctf-kb/deleted.md', merged: false },
        ]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('checkPortableKb ignores kb-updates and rejects manifest path traversal', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2678-chk-'));
    try {
        const base = Buffer.from('baseline\n', 'utf8');
        writeTree(root, {
            'manifest.json': JSON.stringify({
                version: 1,
                skill: 'ctf-kb',
                files: [
                    { path: 'skills/ctf-kb/SKILL.md', sha256: sha(base) },
                    { path: 'skills/ctf-kb/missing.md', sha256: sha(base) },
                ],
            }),
            'skills/ctf-kb/SKILL.md': 'baseline\nagent note\n',
            'kb-updates/2.6.78/skills/ctf-kb/SKILL.md': 'shipped\n',
        });
        const res = checkPortableKb(root);
        assert.deepEqual(res.missing, ['skills/ctf-kb/missing.md']);
        assert.deepEqual(res.changed, ['skills/ctf-kb/SKILL.md']);

        writeTree(root, {
            'manifest.json': JSON.stringify({
                version: 1,
                skill: 'ctf-kb',
                files: [{ path: '../escape.txt', sha256: sha(base) }],
            }),
        });
        assert.throws(() => checkPortableKb(root), /越界/);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('PortableCheckTool surfaces pending and merged shippedUpdates in payload and display label', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2678-tool-'));
    const prevPortable = PATHS.portableSkills;
    try {
        const shippedSkill = Buffer.from('# KB v2\n', 'utf8');
        writeTree(root, {
            'manifest.json': JSON.stringify({
                version: 1,
                skill: 'ctf-kb',
                files: [{ path: 'skills/ctf-kb/SKILL.md', sha256: sha(shippedSkill) }],
            }),
            'skills/ctf-kb/SKILL.md': '# KB v1\nagent addition\n',
            'kb-updates/2.6.78/skills/ctf-kb/SKILL.md': shippedSkill,
        });
        PATHS.portableSkills = path.join(root, 'skills');

        const pendingRes = await PortableCheckTool.run();
        const pendingData = JSON.parse(pendingRes.content);
        assert.equal(pendingData.checked, 1);
        assert.deepEqual(pendingData.missing, []);
        assert.deepEqual(pendingData.changed, ['skills/ctf-kb/SKILL.md']);
        assert.equal(pendingData.shippedUpdates.length, 1);
        assert.equal(pendingData.shippedUpdates[0].merged, false);
        assert.equal(pendingData.shippedUpdates[0].version, '2.6.78');
        assert.match(pendingData.shippedUpdatesNote, /shippedCopy/);
        assert.match(pendingRes.display, /随包新版 1 份待合并/);

        // Once the local file starts with the full shipped text, merged flips to true and pending disappears.
        fs.writeFileSync(path.join(root, 'skills', 'ctf-kb', 'SKILL.md'), '# KB v2\nagent addition\n');
        const mergedRes = await PortableCheckTool.run();
        const mergedData = JSON.parse(mergedRes.content);
        assert.equal(mergedData.shippedUpdates[0].merged, true);
        assert.doesNotMatch(mergedRes.display, /待合并/);
    } finally {
        PATHS.portableSkills = prevPortable;
        fs.rmSync(root, { recursive: true, force: true });
    }
});

const publicBuildScript = path.resolve(import.meta.dirname, '..', 'scripts', 'build-public-installer.ps1');
test('build-public-installer enforces Cargo metadata and build-user path privacy gate', { skip: !fs.existsSync(publicBuildScript) }, () => {
    const ps = fs.readFileSync(publicBuildScript, 'utf8');
    assert.match(ps, /\.rustc_info\.json/);
    assert.match(ps, /\$_\.Extension -eq '\.d'/);
    assert.match(ps, /\[Environment\]::UserName/);
    assert.match(ps, /Users\(\?:\\\\\\\\\|\\\\\|\/\)\|\/home\//);
    assert.match(ps, /portable-data\/kb-updates/);
});
