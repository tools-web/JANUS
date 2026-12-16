import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkOcr, recognizeText } from '../src/local-ocr.js';

// A synthetic 80 × 60 white, 8-bit grayscale PNG.
const blank = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAFAAAAA8CAAAAADUTGJQAAAALElEQVR4nO3MMQEAAAwCIPuX1hI7dkAA0mMRCoVCoVAoFAqFQqFQKBQKf4QD/EquT7o/WkYAAAAASUVORK5CYII=', 'base64');

test('rejects invalid and oversized captures before running the offline recognizer', async () => {
    const invalid = Buffer.from(blank);
    invalid[48] ^= 1;
    for (const input of [null, 'private-path', Buffer.from('sensitive'.repeat(8)), blank.subarray(0, -12), invalid])
        await assert.rejects(recognizeText(input), error => /PNG/.test(error.message) && !/private|sensitive/.test(error.message));
    const large = Buffer.alloc(8 * 1024 * 1024 + 1);
    blank.copy(large);
    await assert.rejects(recognizeText(large), /8 MB/);
    for (const [width, height] of [[4097, 80], [16, 4097], [4000, 2001]]) {
        const image = Buffer.from(blank);
        image.writeUInt32BE(width, 16);
        image.writeUInt32BE(height, 20);
        await assert.rejects(recognizeText(image), /尺寸过大/);
    }
});

test('cancellation takes priority over probing, decoding and errors without echoing the reason', async () => {
    const controller = new AbortController();
    controller.abort(new Error('irrelevant details'));
    for (const call of [() => checkOcr(controller.signal), () => recognizeText(null, controller.signal)])
        await assert.rejects(call, error => error.name === 'AbortError' && !error.message.includes('details'));
});

test('bundled OCR source fits the PowerShell encoded command line', () => {
    const source = readFileSync(new URL('../src/local-ocr.ps1', import.meta.url), 'utf8');
    assert.ok(Buffer.from(source, 'utf16le').toString('base64').length < 30000);
});

test('the offline engine checks languages and handles a blank image without writing it to the profile', async t => {
    const parent = realpathSync(tmpdir());
    const home = mkdtempSync(path.join(parent, 'janus-ocr-'));
    const previous = process.env.SOLO_HOME;
    process.env.SOLO_HOME = home;
    t.after(() => {
        if (previous === undefined) delete process.env.SOLO_HOME;
        else process.env.SOLO_HOME = previous;
        assert.equal(path.dirname(home), parent);
        assert.equal(realpathSync(home), home);
        rmSync(home, { recursive: true, maxRetries: 3 });
    });
    const status = await checkOcr();
    assert.ok(Array.isArray(status.languages));
    if (status.available) {
        assert.ok(status.languages.length);
        const result = await recognizeText(blank);
        assert.equal(result.text, '');
        assert.equal(result.truncated, false);
        assert.ok(status.languages.includes(result.language));
    } else {
        await assert.rejects(recognizeText(blank), /Windows/);
    }
    if (process.platform === 'win32') {
        const files = readdirSync(home, { recursive: true, withFileTypes: true }).filter(f => f.isFile());
        assert.equal(files.length, 1);
        assert.match(files[0].name, /^ocr-[0-9a-f]{64}\.ps1$/);
    } else assert.deepEqual(readdirSync(home), []);
});
