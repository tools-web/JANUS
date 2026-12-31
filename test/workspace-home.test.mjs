import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { recentSessions } from '../desktop/renderer/src/start-model.js';
import { inboxEntries, inboxResults, inboxSnapshot, projectKey, isActiveSession, needsAttention } from '../desktop/renderer/src/inbox-model.js';
import { deferredDialogs } from '../desktop/renderer/src/deferred-dialogs.js';
import { parseReleases } from '../desktop/renderer/src/release-history.js';

test('recent sessions match stable full sorting for archives, ties, attention and local or remote projects', () => {
    const cwd = ['D:\\Work\\', 'd:/work', '/Work', '/work', 'ssh://host/git', 'ssh://host/Git', ''];
    const rows = Array.from({ length: 2048 }, (_, i) => Object.freeze({
        id: i % 31 ? String(i) : '', cwd: cwd[i % cwd.length], updated: i * 11 % 17, archivedAt: i % 9 ? 0 : i,
        running: i % 5 === 0, waiting: i % 11 === 0, activity: { refine: i % 23 === 0, background: i % 13 === 0 },
    }));
    for (const items of [[], rows.slice(0, 3), rows, rows.toReversed()]) {
        Object.freeze(items);
        for (const loc of [...cwd, 'missing']) for (const filter of ['all', 'active', 'project']) {
            const expected = items.filter(s => s.id && !s.archivedAt && (filter === 'active' ? isActiveSession(s)
                : filter === 'all' || projectKey(s.cwd) === projectKey(loc)))
                .sort((a, b) => (filter === 'active' ? Number(needsAttention(b)) - Number(needsAttention(a)) : 0)
                    || b.updated - a.updated).slice(0, 4);
            assert.deepEqual(recentSessions(items, loc, filter), expected);
        }
    }
});

test('home and rail keep full inbox counts, with only the reminders each view needs', () => {
    const now = 1_800_000_000_000, recent = 72 * 3600_000;
    const extras = {
        now, unread: new Set(['news']), interrupted: [{ id: 'recover', updated: now, pendingTools: 1 }],
        held: new Map([['draft', 1]]), queued: new Map([['draft', 2]]),
    };
    const sessions = [
        { id: 'draft' }, { id: 'draft', running: true }, { id: 'archived', waiting: true, archivedAt: now },
        { id: 'recover', updated: now - 10 }, { id: 'news' }, { id: 'background', activity: { background: 1 } },
        { id: 'old', activity: { outcome: 'failed' }, updated: now - recent - 1 },
        { id: 'edge', activity: { outcome: 'failed' }, updated: now - recent },
        { id: 'question', waiting: true, running: true }, { id: 'ignored' },
    ];
    const all = inboxEntries(sessions, extras);
    const { counts } = inboxResults(all);
    assert.deepEqual(counts, { all: 7, waiting: 2, recover: 3, running: 1, finished: 1 });
    const home = inboxSnapshot(sessions, extras, 'home');
    assert.deepEqual(home.counts, counts);
    assert.deepEqual(home.entries, all.filter(r => ['question', 'draft', 'edge', 'recover'].includes(r.id)));
    assert.deepEqual(inboxSnapshot(sessions, extras, 'rail'), { counts, entries: [] });
});

test('the on-demand release list has one entry per heading and matches both runtimes', () => {
    const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    const { version } = JSON.parse(read('package.json'));
    const lock = JSON.parse(read('package-lock.json'));
    assert.equal(lock.version, version);
    assert.equal(lock.packages[''].version, version);
    const history = parseReleases(read('CHANGELOG.md'));
    assert.ok(history.length >= 211 && history.every(r => r.detail.length > 0));
    const versions = history.map(r => r.title.match(/^\d+\.\d+\.\d+/)[0]);
    assert.equal(versions[0], version);
    assert.equal(new Set(versions).size, versions.length);
    assert.ok(versions.includes('2.57.0') && versions.includes('0.96.0'));
    for (const file of ['src/main.js', 'desktop/main/main.js'])
        assert.equal(read(file).match(/const VERSION = '([^']+)'/)[1], version);
    const [sample] = parseReleases('# Title\r\n\r\n## 1.2.3 · ADDED\r\n\r\n**Note**\r\n\r\n### Details\r\nok');
    assert.ok(sample.search.includes('added') && sample.detail.includes('### Details\nok'));
});

test('first-load dialogs honor Escape, latest intent, navigation and a failed import retry', async () => {
    const shown = [], errors = [];
    let page = 1, fail = true;
    const dialogs = deferredDialogs(() => page, err => errors.push(err.message));
    const target = { show: id => shown.push(id) };
    const pending = Promise.withResolvers();
    const open = dialogs.bind(() => pending.promise, 'show');
    const a = open('first'), b = open('second');
    pending.resolve(target);
    await Promise.all([a, b]);
    assert.deepEqual(shown, ['second']);
    const other = dialogs.bind(async () => target, 'show');
    const cancelled = other('dismissed');
    dialogs.cancel();
    await cancelled;
    const moved = dialogs.bind(async () => target, 'show')('previous project');
    page++;
    await moved;
    const flaky = dialogs.bind(async () => {
        if (fail) throw Error('unavailable');
        return target;
    }, 'show');
    await flaky('missing');
    fail = false;
    await flaky('retry');
    assert.deepEqual(errors, ['unavailable']);
    assert.deepEqual(shown, ['second', 'retry']);
});
