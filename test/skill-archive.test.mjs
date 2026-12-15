import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSkillArchive } from '../desktop/main/skill-archive.js';

function fixture(t) {
    const temp = fs.realpathSync.native(os.tmpdir());
    const base = fs.mkdtempSync(path.join(temp, 'janus-archive-'));
    t.after(() => {
        assert.equal(path.dirname(fs.realpathSync.native(base)), temp);
        assert.match(path.basename(base), /^janus-archive-/);
        fs.rmSync(base, { recursive: true, force: true });
    });
    const home = path.join(base, 'profile'), sharedHome = path.join(base, '.claude');
    const create = (where = home, leaf = 'demo', name = 'demo') => {
        const dir = path.join(where, 'skills', leaf);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'SKILL.md');
        fs.writeFileSync(file, name + '\nread me');
        return file;
    };
    const init = (shared = sharedHome) => createSkillArchive({
        home, sharedHome: shared,
        readSkill: dir => ({ name: fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').split('\n')[0] }),
    });
    fs.mkdirSync(home);
    return { base, home, sharedHome, create, init, archive: init() };
}

test('a complete directory moves out and back on restart, preserving its original source, name and nested files', t => {
    const { home, sharedHome, archive, create, init } = fixture(t);
    assert.deepEqual(archive.list(), { items: [], unreadable: 0 });
    assert.equal(fs.existsSync(path.join(home, 'skill-archive')), false);
    for (const [root, source] of [[home, 'user'], [sharedHome, 'shared']]) {
        const file = create(root, 'notes.v1', 'meeting-notes');
        const dir = path.dirname(file);
        const data = path.join(dir, 'refs', '原件.bin');
        fs.mkdirSync(path.dirname(data));
        fs.writeFileSync(data, Buffer.from([0, 255, 1, 2]));
        const preview = archive.preview(file);
        assert.equal(preview.source, source);
        assert.equal(preview.name, 'meeting-notes');
        const id = archive.put(file, preview.revision);
        assert.equal(fs.existsSync(dir), false);
        const item = init().list().items[0];
        assert.equal(item.id, id);
        assert.equal(item.source, source);
        assert.equal(item.target, dir);
        assert.equal(item.occupied, false);
        assert.doesNotMatch(JSON.stringify(item), /read me|原件\.bin/);
        assert.throws(() => archive.restore(id, preview.revision), /变化/);
        init().restore(id, item.revision);
        assert.equal(fs.readFileSync(file, 'utf8'), 'meeting-notes\nread me');
        assert.deepEqual([...fs.readFileSync(data)], [0, 255, 1, 2]);
        assert.deepEqual(archive.list(), { items: [], unreadable: 0 });
        assert.throws(() => archive.restore(id, item.revision));
    }
});

test('stale confirmation, conflicting folders, source changes and malformed slots never overwrite data', t => {
    const { base, home, sharedHome, archive, create, init } = fixture(t);
    const file = create(sharedHome);
    const preview = archive.preview(file);
    fs.appendFileSync(file, ' updated');
    assert.throws(() => archive.put(file, preview.revision), /变化/);
    assert.equal(fs.existsSync(file), true);
    const id = archive.put(file, archive.preview(file).revision);
    const item = archive.list().items[0];
    const changed = init(path.join(base, 'other-shared'));
    assert.deepEqual(changed.list(), { items: [], unreadable: 1 });
    assert.throws(() => changed.restore(id, item.revision));
    create(sharedHome, 'demo', 'new-copy');
    assert.equal(archive.list().items[0].occupied, true);
    assert.throws(() => archive.restore(id, item.revision), /已被占用/);
    assert.match(fs.readFileSync(file, 'utf8'), /new-copy/);
    assert.match(fs.readFileSync(path.join(item.dir, 'SKILL.md'), 'utf8'), /updated/);
    const extra = path.join(home, 'skill-archive', id, 'extra');
    fs.writeFileSync(extra, 'keep');
    assert.throws(() => archive.restore(id, item.revision));
    assert.deepEqual(archive.list(), { items: [], unreadable: 1 });
    assert.equal(fs.readFileSync(extra, 'utf8'), 'keep');
});

test('only a direct SKILL.md in a known user root may move, and invalid archive IDs cannot select folders', t => {
    const { archive, base, home, create } = fixture(t);
    const file = create();
    const nested = create(home, 'demo/sub');
    const project = create(path.join(base, 'project'));
    const revision = archive.preview(file).revision;
    for (const wrong of [null, '', 'SKILL.md', '..', {}, path.dirname(file), nested, project,
        path.join(path.dirname(file), 'other.md'), file + '/../../other/SKILL.md']) {
        assert.throws(() => archive.put(wrong, revision));
        assert.throws(() => archive.restore(wrong, revision));
    }
    assert.ok([file, nested, project].every(p => fs.existsSync(p)));
});

test('junctions cannot redirect a move or replace an archive slot', t => {
    const { base, home, archive, create } = fixture(t);
    const outside = create(path.join(base, 'outside'));
    const file = create();
    const link = path.join(home, 'skills', 'linked');
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(path.dirname(outside), link, type);
    assert.throws(() => archive.preview(path.join(link, 'SKILL.md')));
    const root = path.join(home, 'skill-archive');
    fs.symlinkSync(path.dirname(outside), root, type);
    assert.throws(() => archive.put(file, archive.preview(file).revision));
    assert.throws(() => archive.list());
    assert.equal(fs.existsSync(file), true);
    assert.deepEqual(fs.readdirSync(path.dirname(outside)), ['SKILL.md']);
});
