import test from 'node:test';
import assert from 'node:assert/strict';
import { describeSkills, archiveImpact } from '../desktop/main/skill-index.js';
import { filterSkills } from '../desktop/renderer/src/skill-catalog.js';

const copies = ['builtin', 'user', 'shared', 'project'].map(from => ({
    name: 'notes', description: 'private ' + from, label: from, source: from === 'shared' ? 'user' : from,
    path: from + '/notes/SKILL.md', extra: 'ignored',
}));
const origin = p => p.split('/')[0];
const load = rows => visit => {
    const visible = new Map();
    for (const row of rows) {
        visit(row);
        visible.set(row.name, row);
    }
    return [...visible.values()];
};
const describe = (rows, off = []) => describeSkills(load(rows), off, origin);

test('show the effective skill once with the remaining source metadata in reverse precedence order', () => {
    const other = { name: 'another', source: 'builtin', path: 'builtin/another/SKILL.md' };
    const catalog = describe([copies[0], other, ...copies.slice(1)], ['notes']);
    assert.deepEqual(catalog.map(s => s.name), ['notes', 'another']);
    const [skill] = catalog;
    assert.equal(skill.source, 'project');
    assert.equal(skill.enabled, true);
    assert.deepEqual(skill.others.map(s => s.origin || s.source), ['shared', 'user', 'builtin']);
    assert.deepEqual(skill.others.map(s => s.enabled), [true, true, false]);
    assert.doesNotMatch(JSON.stringify(skill.others), /private|ignored/);
    assert.equal('extra' in skill, false);
    const inspection = filterSkills(catalog, { state: 'overlap' });
    assert.equal(inspection.overlapping, 1);
    assert.deepEqual(inspection.rows, [skill]);
    assert.equal(describe([copies[1], copies[1]])[0].others.length, 0);
});

test('fallback notice skips disabled entries and invalidates after a change in precedence or state', () => {
    const personal = { name: 'notes', source: 'user', revision: 'r1' };
    const shared = { ...personal, source: 'shared' };
    const file = copies[1].path;
    const original = archiveImpact(personal, file, describe(copies.slice(0, 2)));
    assert.equal(original.fallback.source, 'builtin');
    const disabled = archiveImpact(personal, file, describe(copies.slice(0, 2), ['notes']));
    assert.notEqual(disabled.scope, original.scope);
    assert.equal(disabled.fallback, undefined);
    const next = describe(copies.slice(0, 3));
    assert.throws(() => archiveImpact(personal, file, next), /来源已变化/);
    assert.equal(archiveImpact(shared, copies[2].path, next).fallback.origin, 'user');
    assert.throws(() => archiveImpact(personal, copies[2].path, next), /来源已变化/);
    assert.throws(() => archiveImpact(shared, copies[2].path, describe(copies)), /来源已变化/);
});
