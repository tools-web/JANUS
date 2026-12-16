import test from 'node:test';
import assert from 'node:assert/strict';
import { ocrDraft } from '../desktop/renderer/src/attachment-ocr.js';

const photo = (media_type = 'image/png') => ({
    name: 'notes.png', path: 'C:/demo/notes.png', image: { media_type, data: 'synthetic' },
});

test('OCR is offered only for PNG and JPEG image attachments', () => {
    for (const type of ['image/png', 'image/jpeg']) {
        const file = photo(type);
        assert.equal(ocrDraft([file], file, () => true).restore, false);
    }
    for (const file of [{ name: 'file.png', path: 'file.png' }, { name: 'text.txt', text: '' }, photo('image/gif'), photo('image/webp')])
        assert.equal(ocrDraft([file], file, () => true), null);
});

test('the reviewed plain text is the entire payload and the original stays available for undo', () => {
    const file = photo(), list = [file];
    const preview = ocrDraft(list, file, () => true);
    assert.equal(preview.replace('  \n'), -1);
    assert.equal(preview.replace(null), -1);
    assert.equal(list[0], file);
    assert.equal(preview.replace('  修订稿\n2 < 4'), 0);
    assert.deepEqual(structuredClone(list[0]), { name: 'notes · 识别.txt', text: '  修订稿\n2 < 4' });
    assert.equal(preview.current(), false);
    const undo = ocrDraft(list, list[0], () => true);
    assert.equal(undo.restore, true);
    assert.equal(undo.replace(), 0);
    assert.equal(list[0], file);
    assert.equal(list[0].image.data, 'synthetic');
    assert.equal(undo.replace(), -1);
});

test('edits target attachment identity even when names match and order changes', () => {
    const a = photo(), b = photo(), list = [a, b];
    const draft = ocrDraft(list, b, () => true);
    list.reverse();
    assert.equal(draft.replace('notes'), 0);
    assert.equal(list[1], a);
    assert.equal(list[0].text, 'notes');
});

test('removed images, switched drafts, sent messages and stale undo cannot be modified', () => {
    const image = photo(), list = [image];
    let active = false;
    const draft = ocrDraft(list, image, () => active);
    assert.equal(draft.replace('late'), -1);
    assert.equal(list[0], image);
    active = true;
    const other = photo();
    list[0] = other;
    assert.equal(draft.replace('late'), -1);
    assert.equal(list[0], other);
    list[0] = image;
    assert.equal(draft.replace('ready'), 0);
    const undo = ocrDraft(list, list[0], () => active);
    active = false;
    assert.equal(undo.replace(), -1);
    assert.equal(list[0].text, 'ready');
});

test('a text attachment keeps only the image basename without markup delimiters', () => {
    const file = { ...photo(), name: 'C:\\demo\\note<2>"\n.jpg' };
    const list = [file];
    assert.equal(ocrDraft(list, file, () => true).replace('ok'), 0);
    assert.equal(list[0].name, 'note_2___ · 识别.txt');
});
