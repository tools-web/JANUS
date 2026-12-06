import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDraftFiles } from '../desktop/main/draft-files.js';

async function fixture(t) {
    const parent = await fs.realpath(os.tmpdir());
    const dir = await fs.mkdtemp(path.join(parent, 'janus-drafts-'));
    t.after(async () => {
        assert.equal(path.dirname(await fs.realpath(dir)), parent);
        assert.ok(path.basename(dir).startsWith('janus-drafts-'));
        await fs.rm(dir, { recursive: true, force: true });
    });
    const file = name => path.join(dir, name);
    return { dir, file, db: createDraftFiles(dir), reopen: () => createDraftFiles(dir) };
}
const edit = (key, text, expected = null) => ({ key, text, expected });

test('complete originals including boundary emoji, whitespace and CRLF survive a fresh store', async t => {
    const { db, reopen } = await fixture(t);
    const samples = ['a'.repeat(49_999), 'b'.repeat(50_000), 'c'.repeat(50_001),
        'd'.repeat(128_488) + 'END', 'a'.repeat(49_999) + '😀END', ' \r\n\t ', '  正文\r\n\n '];
    const ack = await db.write(samples.map((text, i) => edit(String(i), text)));
    const read = await reopen().read();
    assert.deepEqual(read, ack);
    for (const [i, text] of samples.entries()) {
        assert.equal(read[i].text, text);
        assert.ok(read[i].text.isWellFormed());
        assert.ok(!read[i].legacyLimit);
    }
});

test('old file remains intact, migration is lazy, stable and never resurrects deleted drafts', async t => {
    const { dir, file, db, reopen } = await fixture(t);
    const raw = JSON.stringify({ home: { text: 'a'.repeat(49_999) + '\ud83d', at: 1 } });
    await fs.writeFile(file('drafts.json'), raw);
    const before = await db.read();
    assert.equal(before.home.legacyLimit, true);
    assert.deepEqual(before, await reopen().read());
    assert.deepEqual((await fs.readdir(dir)).sort(), ['drafts-v2.lock', 'drafts.json']);
    const after = await db.write([edit('second', '完整')]);
    assert.deepEqual(after.home, before.home);
    assert.deepEqual(after, await reopen().read());
    await db.write([edit('home', '', after.home.revision), edit('second', '', after.second.revision)]);
    assert.deepEqual(await reopen().read(), {});
    assert.equal(await fs.readFile(file('drafts.json'), 'utf8'), raw);
});

test('two windows serialize, independent updates merge, stale batch fails as a unit', async t => {
    const { db, reopen } = await fixture(t);
    const second = reopen();
    const [a, both] = await Promise.all([db.write([edit('a', 'first')]), second.write([edit('b', 'second')])]);
    assert.deepEqual(a.a, both.a);
    const next = await db.write([edit('a', 'newer', a.a.revision)]);
    assert.deepEqual(await second.write([edit('a', 'newer', a.a.revision)]), next);
    await assert.rejects(second.write([edit('c', 'not committed'), edit('a', 'stale', a.a.revision)]), /另一窗口/);
    await assert.rejects(second.write([edit('a', '', a.a.revision)]), /另一窗口/);
    assert.deepEqual(await db.read(), next);
    assert.equal((await second.write([edit('a', 'final', next.a.revision)])).a.text, 'final');
});

test('more than four million characters use external immutable bodies; only superseded owned bodies removed', async t => {
    const { dir, file, db, reopen } = await fixture(t);
    const foreign = file('draft-v2-unrelated.json');
    await fs.writeFile(foreign, 'untouched');
    const body = '甲'.repeat(2_000_001);
    const ack = await db.write([edit('a', body), edit('b', body)]);
    assert.deepEqual(await reopen().read(), ack);
    assert.ok((await fs.stat(file('drafts-v2.json'))).size < 1024);
    const old = file('draft-v2-' + ack.a.revision + '.json');
    await fs.access(old);
    const next = await db.write([edit('a', 'short', ack.a.revision)]);
    await assert.rejects(fs.access(old), { code: 'ENOENT' });
    assert.deepEqual(await reopen().read(), next);
    assert.equal(await fs.readFile(foreign, 'utf8'), 'untouched');
    assert.deepEqual((await fs.readdir(dir)).sort(), [path.basename(foreign), 'draft-v2-' + next.b.revision + '.json', 'drafts-v2.json', 'drafts-v2.lock', 'drafts-v2.required'].sort());
});

test('failed index replacement preserves old large body, reports failure, cleans staging and permits retry', async t => {
    const { dir, file, db, reopen } = await fixture(t);
    const before = await db.write([edit('home', 'a'.repeat(128_491))]);
    const files = (await fs.readdir(dir)).sort();
    const real = fs.rename.bind(fs);
    const stub = t.mock.method(fs, 'rename', async (from, to) => {
        if (to === file('drafts-v2.json')) throw Object.assign(new Error('simulated disk full'), { code: 'ENOSPC' });
        return real(from, to);
    });
    const change = edit('home', 'b'.repeat(128_491), before.home.revision);
    await assert.rejects(db.write([change]), { code: 'ENOSPC' });
    stub.mock.restore();
    assert.deepEqual((await fs.readdir(dir)).sort(), files);
    assert.deepEqual(await reopen().read(), before);
    const after = await db.write([change]);
    assert.equal(after.home.text, change.text);
    assert.deepEqual(await reopen().read(), after);
});

test('failed migration cannot replace legacy; corrupt v2 never falls back to obsolete legacy', async t => {
    const { file, db, reopen } = await fixture(t);
    await fs.writeFile(file('drafts.json'), JSON.stringify({ old: { text: 'keep', at: 1 } }));
    const before = await db.read();
    const stub = t.mock.method(fs, 'rename', async () => { throw new Error('migration failure'); });
    await assert.rejects(db.write([edit('b', 'new')]), /migration failure/);
    stub.mock.restore();
    assert.deepEqual(await reopen().read(), before);
    await fs.writeFile(file('drafts-v2.json'), '{');
    await assert.rejects(db.read(), /不完整/);
    await assert.rejects(db.write([edit('b', 'new')]), /不完整/);
    assert.equal(await fs.readFile(file('drafts-v2.json'), 'utf8'), '{');
});

test('damaged large body fails closed even if valid JSON', async t => {
    const { file, db } = await fixture(t);
    const ack = await db.write([edit('home', 'a'.repeat(128_491))]);
    await fs.writeFile(file('draft-v2-' + ack.home.revision + '.json'), '"incomplete"');
    await assert.rejects(db.read(), /不完整/);
    await assert.rejects(db.write([edit('other', 'new')]), /不完整/);
});

test('capacity is explicit, old records survive, removing a draft frees a slot', async t => {
    const { db } = await fixture(t);
    const full = await db.write(Array.from({ length: 40 }, (_, i) => edit(String(i), 'x')));
    await assert.rejects(db.write([edit('extra', 'y')]), /40/);
    assert.deepEqual(await db.read(), full);
    const swapped = await db.write([edit('extra', 'y'), edit('0', '', full[0].revision)]);
    assert.equal(Object.keys(swapped).length, 40);
    assert.equal(swapped.extra.text, 'y');
    await assert.rejects(db.write([edit('extra', 'x'.repeat(4 * 1024 * 1024 + 1), swapped.extra.revision)]), /上限/);
    assert.deepEqual(await db.read(), swapped);
});

test('special keys are data only; malformed requests do not commit', async t => {
    const { db, reopen } = await fixture(t);
    const ack = await db.write([edit('__proto__', 'one'), edit('constructor', 'two')]);
    assert.equal(ack.__proto__.text, 'one');
    assert.deepEqual(await reopen().read(), ack);
    await assert.rejects(db.write([edit('duplicate', 'a'), edit('duplicate', 'b')]));
    await assert.rejects(db.write([{ key: 'missing-revision', text: 'a' }]));
    assert.deepEqual(await db.read(), ack);
});

test('missing committed index never revives old drafts, including after clearing all', async t => {
    const { file, db, reopen } = await fixture(t);
    const old = JSON.stringify({ home: { text: 'obsolete', at: 1 } });
    await fs.writeFile(file('drafts.json'), old);
    await db.write([edit('home', '', (await db.read()).home.revision)]);
    await fs.unlink(file('drafts-v2.json'));
    await assert.rejects(reopen().read(), /索引缺失/);
    await assert.rejects(reopen().write([edit('new', 'not committed')]), /索引缺失/);
    assert.equal(await fs.readFile(file('drafts.json'), 'utf8'), old);
    await assert.rejects(fs.access(file('drafts-v2.json')), { code: 'ENOENT' });
});

test('existing v2 installations gain the guard on first open, including damaged indexes', async t => {
    const { file, reopen } = await fixture(t);
    const index = file('drafts-v2.json');
    const guard = file('drafts-v2.required');
    await fs.writeFile(index, JSON.stringify({ version: 2, records: {} }));
    assert.deepEqual(await reopen().read(), {});
    await fs.unlink(index);
    await assert.rejects(reopen().read(), /索引缺失/);
    await fs.unlink(guard); // simulate another old installation, without a marker
    await fs.writeFile(index, '{');
    await assert.rejects(reopen().read(), /不完整/);
    await fs.unlink(index);
    await assert.rejects(reopen().read(), /索引缺失/);
});

test('first failed index write rolls back the guard, preserves legacy and permits retry', async t => {
    const { dir, file, db, reopen } = await fixture(t);
    await fs.writeFile(file('drafts.json'), JSON.stringify({ home: { text: 'keep', at: 1 } }));
    const original = await db.read();
    const real = fs.rename.bind(fs);
    let guarded = false;
    const stub = t.mock.method(fs, 'rename', async (from, to) => {
        if (to === file('drafts-v2.json')) {
            await fs.access(file('drafts-v2.required'));
            guarded = true;
            throw Object.assign(new Error('simulated first index failure'), { code: 'ENOSPC' });
        }
        return real(from, to);
    });
    const changes = [edit('long', '中'.repeat(128491))];
    await assert.rejects(db.write(changes), { code: 'ENOSPC' });
    stub.mock.restore();
    assert.ok(guarded);
    assert.deepEqual((await fs.readdir(dir)).sort(), ['drafts-v2.lock', 'drafts.json']);
    assert.deepEqual(await reopen().read(), original);
    const saved = await reopen().write(changes);
    assert.deepEqual(await reopen().read(), saved);
    await fs.access(file('drafts-v2.required'));
});

test('interruption with just a guard is ambiguous: do not create an empty replacement', async t => {
    const { file, db } = await fixture(t);
    await fs.writeFile(file('drafts-v2.required'), 'interrupted');
    await assert.rejects(db.read(), /索引缺失/);
    await assert.rejects(db.write([edit('new', 'text')]), /索引缺失/);
    await assert.rejects(fs.access(file('drafts-v2.json')), { code: 'ENOENT' });
});
