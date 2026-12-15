import test from 'node:test';
import assert from 'node:assert/strict';
import { turnPreview } from '../desktop/main/turn-preview.js';
import { markTurn } from '../desktop/renderer/src/turn-marks.js';

const sid = 'A-01';
const question = (text = '文档格式') => ({ kind: 'user', id: 'u1', ts: 100, text,
    images: [{data: 'not-for-preview'}], files: ['private-folder/name.md'] });
const read = items => () => ({ items, current: item => items.includes(item) });

test('only the matching question and attachment count are returned, using the current ordinal', async () => {
    const message = question();
    const mark = await markTurn(sid, [message], message);
    const items = [{ ...question('wrong'), id: 'initial', ts: 50 }, message,
        { kind: 'tool', id: 'outside', output: 'not-for-preview' },
        { kind: 'assistant', id: 'after', text: 'not-for-preview' }];
    const result = await turnPreview(mark, read(items));
    assert.deepEqual(result, { text: '文档格式', turn: 2, truncated: false, attachments: 2 });
    assert.equal(await turnPreview(mark, read([message, { ...message, id: 'duplicate' }])), null);
    assert.equal(await turnPreview(mark, read([question('edited')])), null);
    assert.equal(await turnPreview(mark, () => null), null);
    assert.equal(await turnPreview(mark, () => ({ items, current: () => false })), null);
});

test('a malformed locator cannot request a session', async () => {
    const message = question();
    const mark = await markTurn(sid, [message], message);
    for (const bad of [{sid:'../invalid'}, {sid: '-invalid'}, {ts: '100'}, {ts: -4}, {digest: 'raw'}])
        assert.equal(await turnPreview({...mark, ...bad}, () => assert.fail('unexpected read')), null);
});

test('preview applies existing masking and avoids splitting an astral character at the cutoff', async () => {
    const long = question('文'.repeat(479) + '📘' + '续'.repeat(1000));
    const summary = await turnPreview(await markTurn(sid, [long], long), read([long]));
    assert.equal(summary.truncated, true);
    assert.equal(summary.text, '文'.repeat(479));
    const sample = question('password = "only-a-synthetic-test"');
    const result = await turnPreview(await markTurn(sid, [sample], sample), read([sample]));
    assert.doesNotMatch(result.text, /only-a-synthetic-test/);
});
