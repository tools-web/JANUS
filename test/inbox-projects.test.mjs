import test from 'node:test';
import assert from 'node:assert/strict';
import { inboxProjects } from '../desktop/renderer/src/inbox-projects.js';

test('project counts, short names and the current folder survive status or query changes', () => {
    const entries = [
        { cwd: 'd:\\North\\Research\\Atlas', bucket: 'waiting' },
        { cwd: 'D:/North/Research/ATLAS/', bucket: 'running' },
        { cwd: 'C:/South/Research/Atlas', bucket: 'recover' },
        { cwd: '/docs/Paper', bucket: 'finished' }, { cwd: '' },
    ];
    const { projects, index } = inboxProjects(entries, [{ cwd: 'D:/North/Research/Atlas' }], 'C:/Comments', '/Other');
    assert.equal(projects.length, 5);
    assert.equal(projects[0].current, true);
    assert.equal(projects[0].total, 0);
    assert.equal(projects[1].name, 'North/Research/Atlas');
    assert.equal(projects[1].total, 2);
    assert.equal(projects[1].marks, 1);
    assert.equal(projects[1].waiting, 1);
    assert.equal(projects[1].running, 1);
    assert.equal(projects[2].name, 'South/Research/Atlas');
    assert.equal(projects[2].recover, 1);
    assert.equal(index.get('/docs/Paper').name, 'Paper');
    assert.ok(index.has('/Other'));
});
test('remote folder IDs remain exact, opaque host spellings cannot collapse the choices', () => {
    const entries = ['ssh://Office/docs', 'ssh://office/docs', 'ssh://Office/Docs',
        'ssh://a%40Office/docs', 'ssh://%xx/docs', 'ssh://x%0ay/guide', '/'].map(cwd => ({ cwd }));
    const { projects } = inboxProjects(entries, [], '', '');
    assert.equal(projects.length, entries.length);
    assert.equal(new Set(projects.map(p => p.name)).size, entries.length);
    assert.ok(projects.every(p => !/[\n@]/.test(p.name)));
    assert.ok(projects.find(p => p.name === '/'));
    assert.equal(projects.filter(p => p.remote).length, 6);
});
test('inactive sessions never inflate task counts just because their turns are marked', () => {
    const { projects } = inboxProjects([], [{ cwd: '/Books' }, { cwd: '/Books' }, { cwd: '' }], '', '');
    assert.equal(projects.length, 1);
    assert.equal(projects[0].marks, 2);
    assert.equal(projects[0].total, 0);
});
