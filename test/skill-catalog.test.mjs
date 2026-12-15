import test from 'node:test';
import assert from 'node:assert/strict';
import { filterSkills, scopeName, skillChanges, skillScope } from '../desktop/renderer/src/skill-catalog.js';

const a = { name: 'notes', label: '每周纪要', source: 'user', origin: 'shared', description: 'Summarize meeting notes', enabled: true };
const b = { name: 'check', label: '文档校对', source: 'user', origin: 'user', enabled: true, backup: { name: 'check' }, path: 'hidden-location' };
const c = { name: 'intro', source: 'project', category: 'daily', description: 'Review project docs', enabled: true };
const d = { name: 'draft', source: 'builtin', category: 'daily', enabled: false };
const e = { name: 'write', source: 'builtin', category: 'daily', enabled: true };
const f = { name: 'tools', source: 'portable', enabled: true };
const entries = [a, b, c, d, e, f];

test('scope, name, slash, label, category, status and description combine without searching filesystem paths', () => {
    const rows = filters => filterSkills(entries, filters).rows;
    assert.deepEqual(rows({ source: 'shared', query: '/NOTES   每周  Meeting' }), [a]);
    assert.deepEqual(rows({ query: '共享 纪要' }), [a]);
    assert.deepEqual(rows({ source: 'user', state: 'backup' }), [b]);
    assert.deepEqual(rows({ query: 'hidden-location' }), []);
    assert.deepEqual(rows({ source: 'builtin', category: 'daily', state: 'enabled' }), [e]);
    assert.deepEqual(rows({ category: 'daily', state: 'disabled' }), [d]);
    assert.deepEqual(rows({ category: 'daily', state: 'enabled' }), [c, e]);
    assert.equal(scopeName(f), '便携');
    assert.equal(skillScope(a), 'shared');
});

test('filtered-out skills still count, other tabs ignore hidden controls', () => {
    const hit = filterSkills(entries, { query: '校对' });
    assert.equal(hit.rows.length, 1);
    assert.equal(hit.scopes.get('shared'), 1);
    assert.equal(hit.scopes.get('builtin'), 2);
    assert.equal(hit.categories.get('daily'), 3);
    assert.deepEqual([hit.enabled, hit.disabled, hit.restorable], [5, 1, 1]);
    const filters = { state: 'disabled', category: 'daily', source: 'shared' };
    assert.deepEqual(filterSkills([a,b], { ...filters, tab: 'archived' }).rows, [a]);
    assert.deepEqual(filterSkills([c], { ...filters, tab: 'commands' }).rows, [c]);
});

test('batch choices are explicit and independent of the current search or page', () => {
    const selected = new Set(entries.map(i => i.name));
    selected.add('missing');
    assert.deepEqual(skillChanges(entries, selected, true), [{ name: d.name, enabled: true }]);
    assert.deepEqual(skillChanges(entries, selected, false), [{ name: e.name, enabled: false }]);
    assert.deepEqual(skillChanges(entries, new Set(), true), []);
    assert.equal(selected.size, 7);
    assert.equal(d.enabled, false);
});
