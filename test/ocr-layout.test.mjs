import test from 'node:test';
import assert from 'node:assert/strict';
import { checkOcr, decodeOcrLayout, recognizeLayout, recognizeText } from '../src/local-ocr.js';

const blank = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAFAAAAA8CAAAAADUTGJQAAAALElEQVR4nO3MMQEAAAwCIPuX1hI7dkAA0mMRCoVCoVAoFAqFQqFQKBQKf4QD/EquT7o/WkYAAAAASUVORK5CYII=', 'base64');
const word = (text, x = 5) => ({ text, x, y: 7, width: 10, height: 12 });
const line = { text: '导 出 PDF', words: [word('导'), word('出', 15), word('PDF', 30)] };
const raw = { width: 80, height: 60, angle: null, lines: [line], truncated: false };
const decode = (values = {}) => decodeOcrLayout({ ...raw, ...values }, 80, 60);

test('layout keeps duplicate labels, whole words and only trusted geometry fields', () => {
    const second = { ...line, metadata: 'private', words: line.words.map(w => ({ ...w, y: 42, extra: 'omit' })) };
    const out = decode({ lines: [line, second], truncated: true });
    assert.deepEqual(out, {
        width: 80, height: 60, truncated: true, lines: [
            { text: '导出 PDF', words: line.words },
            { text: '导出 PDF', words: line.words.map(w => ({ ...w, y: 42 })) },
        ],
    });
});

test('Windows text angle is applied around the original image centre, including fractional coordinates', () => {
    const lines = [{ text: 'Preview', words: [{ text: 'Preview', x: 44.5, y: 31, width: 20, height: 10 }] }];
    const clockwise = decode({ lines, angle: 90 }).lines[0].words[0];
    for (const [field, expected] of Object.entries({ x: 29, y: 34.5, width: 10, height: 20 }))
        assert.ok(Math.abs(clockwise[field] - expected) < 1e-6);
    const counter = decode({ lines, angle: -90 }).lines[0].words[0];
    assert.ok(Math.abs(counter.x - 41) < 1e-6 && Math.abs(counter.y - 5.5) < 1e-6);
    const tilted = decode({ lines, angle: 7 }).lines[0].words[0];
    assert.ok(tilted.width > 20 && tilted.height > 10);
});

test('malformed, oversized or conflicting OCR responses cannot become a single usable match', () => {
    const invalid = [null, { width: undefined }, { x: 75 }, { y: 59 }, { width: -1 }, { height: 0 }, { x: -1 },
        { x: '4' }, { y: NaN }, { height: Infinity }, { text: '' }, { text: ' ' }, { text: 'private' }];
    const badLines = invalid.map(fields => ({ lines: [line, { text: 'X', words: [fields === null ? null :
        { ...word('X'), ...fields }] }] }));
    for (const values of [
        { width: 81 }, { height: 61 }, { angle: '0' }, { angle: Infinity }, { angle: 361 }, { truncated: 1 },
        { lines: null }, { lines: [null] }, { lines: Array(513).fill(line) },
        { lines: [{ text: 'x'.repeat(8001), words: [word('x'.repeat(8001))] }] },
        { lines: [{ text: 'x'.repeat(2049), words: Array(2049).fill(word('x')) }] },
        { lines: [{ text: 'X', words: [] }] }, { lines: [line], angle: 90 },
        ...badLines,
    ]) {
        assert.throws(() => decode(values), error => /位置/.test(error.message) && !/private/.test(error.message));
    }
    assert.throws(() => decodeOcrLayout(null, 80, 60), /位置/);
});

test('layout checks PNG integrity and cancellation before invoking the local helper', async () => {
    const damaged = Buffer.from(blank);
    damaged[48] ^= 1;
    await assert.rejects(recognizeLayout(damaged), /PNG/);
    await assert.rejects(recognizeLayout('private'), error => /PNG/.test(error.message) && !/private/.test(error.message));
    const huge = Buffer.from(blank);
    huge.writeUInt32BE(4097, 16);
    await assert.rejects(recognizeLayout(huge), /尺寸过大/);
    const controller = new AbortController();
    controller.abort(new Error('private'));
    await assert.rejects(recognizeLayout(null, controller.signal),
        error => error.name === 'AbortError' && !/private/.test(error.message));
});

test('local OCR can read the same in-memory PNG as a layout or plain text without mixing modes', async () => {
    if (!(await checkOcr()).available) {
        await assert.rejects(recognizeLayout(blank), /Windows/);
        return;
    }
    const [layout, plain] = await Promise.all([recognizeLayout(blank), recognizeText(blank)]);
    assert.deepEqual(layout, { width: 80, height: 60, lines: [], truncated: false });
    assert.equal(plain.text, '');
    assert.equal(plain.truncated, false);
    assert.ok(!('lines' in plain));
});
