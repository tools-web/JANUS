import test from 'node:test';
import assert from 'node:assert/strict';
import { appendBriefToInput, briefsFor, createBriefEditor } from '../desktop/renderer/src/home-brief.js';
import { WORK_DOMAIN_MODES, CHAT_HOME_CARDS } from '../desktop/renderer/src/workspace-mode.js';

test('Each home Work domain has a brief and Chat retains its four distinct directions', () => {
    for (const { id } of WORK_DOMAIN_MODES.filter(item => item.id !== 'auto'))
        assert.deepEqual(briefsFor('work', id).map(x => x.group), [id]);
    const work = briefsFor('work', 'auto');
    assert.deepEqual(work.map(b => b.group), WORK_DOMAIN_MODES.map(item => item.id));
    assert.deepEqual(briefsFor('work', 'unknown'), work);
    const chat = briefsFor('chat', 'security');
    assert.deepEqual(chat.map(b => b.title), CHAT_HOME_CARDS.map(c => c.label));
    for (const { text } of [...work, ...chat])
        for (const section of ['目标：', '已有材料：', '范围与约束：', '验收标准：']) assert.ok(text.includes(section));
    assert.match(briefsFor('work', 'forensics')[0].text, /保留原件/);
    assert.match(briefsFor('work', 'ir')[0].text, /人工批准/);
});

test('Template changes keep edited and intentionally empty previews local to one dialog', () => {
    const choices = briefsFor('chat', 'auto');
    const model = createBriefEditor(choices);
    model.edit('我的读者是志愿者');
    model.select('research'); assert.match(model.text, /信息研读/);
    model.edit('');
    model.select('writing'); assert.equal(model.text, '我的读者是志愿者');
    model.select('unknown'); assert.equal(model.text, '我的读者是志愿者');
    model.select('research'); assert.equal(model.text, '');
    assert.notEqual(createBriefEditor(choices).text, '我的读者是志愿者');
});

function fakeInput(text) {
    return {
        value: text, events: [],
        setRangeText(piece, from, to, position) {
            assert.equal(from, this.value.length); assert.equal(to, from); assert.equal(position, 'end');
            this.value += piece;
        },
        dispatchEvent(event) { this.events.push([event.type, event.bubbles]); },
    };
}

test('Append never overwrites selected/existing text and participates once in normal input persistence', () => {
    const input = fakeInput('  我的草稿🔎\n保留尾空格  ');
    input.selectionStart = 1; input.selectionEnd = 5;
    const att = []; input.attachments = att;
    assert.equal(appendBriefToInput(input, '  复核要求  '), 'added');
    assert.equal(input.value, '  我的草稿🔎\n保留尾空格  \n\n复核要求');
    assert.equal(input.attachments, att);
    assert.equal(appendBriefToInput(input, '复核要求'), 'unchanged');
    assert.deepEqual(input.events, [['input', true]]);
});

test('Empty, read-only, disabled or displaced composer never writes or dispatches', () => {
    const input = fakeInput('old');
    assert.equal(appendBriefToInput(null, 'brief'), 'unavailable');
    assert.equal(appendBriefToInput(input, ' \n '), 'empty');
    input.readOnly = true; assert.equal(appendBriefToInput(input, 'brief'), 'unavailable');
    input.readOnly = false; input.disabled = true; assert.equal(appendBriefToInput(input, 'brief'), 'unavailable');
    assert.equal(input.value, 'old'); assert.deepEqual(input.events, []);
});

test('Handles blank draft, existing paragraphs and double-clicks without spurious separators', () => {
    for (const draft of ['', 'before', 'before\n', 'before\n\n']) {
        const input = fakeInput(draft);
        assert.equal(appendBriefToInput(input, 'text'), 'added');
        assert.equal(input.value, draft.length ? 'before\n\ntext' : 'text');
        assert.equal(appendBriefToInput(input, 'text'), 'unchanged');
        assert.equal(input.events.length, 1);
    }
});
