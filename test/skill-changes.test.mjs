import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSkillChanges, readSkillSettings } from '../desktop/main/skill-changes.js';

const skills = [
    { name: 'notes', source: 'builtin', enabled: true },
    { name: 'writing', source: 'builtin', enabled: false },
    { name: 'slides', source: 'user', enabled: true },
    { name: 'tasks', source: 'project', enabled: true },
];
const updates = [{ name: 'notes', enabled: false }, { name: 'writing', enabled: true }];
const original = ['writing', 'currently-hidden', 'already-off'];

test('an unreadable setting never becomes an empty replacement and the error carries no raw content', () => {
    for (const input of [null, false, 1, 'bad', [], { disabledSkills: 'bad' }, { disabledSkills: [null] }])
        assert.throws(() => readSkillSettings(() => input), /无法读取技能配置/);
    assert.throws(() => readSkillSettings(() => { throw new Error('example of private content'); }),
        e => /已保留原文件/.test(e.message) && !e.message.includes('private'));
    assert.deepEqual(readSkillSettings(() => ({})), {});
    assert.deepEqual(readSkillSettings(() => ({ disabledSkills: original })), { disabledSkills: original });
});

test('apply and undo preserve unseen names and unrelated changes', () => {
    const before = [...original];
    const result = mergeSkillChanges(skills, before, updates);
    assert.deepEqual(result, ['currently-hidden', 'already-off', 'notes']);
    assert.deepEqual(before, original);
    const after = skills.map(s => ({ ...s, enabled: !result.includes(s.name) }));
    const undo = updates.map(x => ({ name: x.name, enabled: !x.enabled }));
    assert.deepEqual(mergeSkillChanges(after, [...result, 'another'], undo),
        ['currently-hidden', 'already-off', 'another', 'writing']);
});

test('reject the whole operation if one name is stale, shadowed, unknown or repeated', () => {
    for (const extra of [null, {}, ...['slides', 'tasks', 'hidden', 'notes'].map(name => ({ name, enabled: false })),
        { name: 'writing', enabled: false }, { name: 'writing', enabled: 'yes' }]) {
        const snapshot = [...original];
        assert.throws(() => mergeSkillChanges(skills, snapshot, [updates[0], extra]), /已变化/);
        assert.deepEqual(snapshot, original);
    }
    assert.throws(() => mergeSkillChanges(skills, [], updates), /已变化/);
    assert.throws(() => mergeSkillChanges(skills, original, []), /请选择/);
    assert.throws(() => mergeSkillChanges(skills, [false], updates), /保留/);
});
