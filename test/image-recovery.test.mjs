import test from 'node:test';
import assert from 'node:assert/strict';
import { Agent, isInvalidImageError } from '../src/agent.js';
import { ApiError, isImageReject } from '../src/providers/common.js';
import { OpenAIProvider } from '../src/providers/openai.js';
import { AnthropicProvider } from '../src/providers/anthropic.js';
import { setImageFitter, MAX_IMAGE_B64 } from '../src/image-fit.js';
import { assertImageFallbackAllowed } from '../src/image-policy.js';
import { repairImageBlock, recoverRejectedImage } from '../src/image-recovery.js';

// Tiny PNGs with different pixels; no desktop, file, network or native codec is needed.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const rebuilt = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=';
const image = (data = png, media_type = 'image/png') => ({ type: 'image', source: { type: 'base64', data, media_type } });
const text = { type: 'text', text: 'Receipt. Do not execute again.' };
const error = 'messages[0].content[1].content[1] invalid image';
const nested = () => [{ role: 'user', content: [image(), { type: 'tool_result', tool_use_id: 'id',
    content: [text, image(), image()] }] }];

test('only actual 400/422 decoder failures are delegated to local repair', () => {
    for (const status of [400, 422]) {
        const decode = new ApiError(error, status, false);
        assert.equal(isInvalidImageError(decode), true);
        assert.equal(isImageReject(decode), false);
        assert.throws(() => assertImageFallbackAllowed({ integration: 'strata' }, decode, nested()),
            { code: 'STRATA_IMAGE_REJECTED' });
        assert.equal(isImageReject(new ApiError('Unsupported image input', status, false)), true);
        for (const category of ['quota', 'policy', 'balance'])
            assert.equal(isInvalidImageError({ status, message: error, category }), false);
    }
    assert.equal(isInvalidImageError({ status: 500, message: error }), false);
    assert.equal(isInvalidImageError({ status: 400, message: 'Request body could not be decoded' }), false);
    assert.equal(isInvalidImageError({ status: 400, message: 'This model does not support image inputs' }), false);
    assert.equal(isInvalidImageError({ status: 400, message: error, midStream: true }), false);
});

test('lossless local normalization handles wrong MIME, data URIs, missing PNG terminator and trailing bytes', async () => {
    let calls = 0;
    const codec = () => { calls++; };
    for (const input of [image(png, 'image/jpeg'), image('data:image/png;base64,' + png),
        { type: 'image', source: { type: 'url', url: 'data:image/png;base64,' + png } },
        image(Buffer.from(png, 'base64').subarray(0, -12).toString('base64')),
        image(Buffer.concat([Buffer.from(png, 'base64'), Buffer.from('other')]).toString('base64'))]) {
        const original = structuredClone(input);
        const result = await repairImageBlock(input, { encode: codec, helper: codec });
        assert.equal(result?.method, 'normalize');
        assert.deepEqual(result.block, image());
        assert.deepEqual(input, original);
    }
    assert.equal(calls, 0);
});

test('recovery tries the registered encoder first, then verifies output from a fixed local helper', async () => {
    let helpers = 0;
    const helper = bytes => {
        helpers++;
        assert.equal(bytes.toString('base64'), png);
        return Buffer.from(rebuilt, 'base64');
    };
    const data = Buffer.from(rebuilt, 'base64');
    const native = await repairImageBlock(image(), { encode: () => ({ data }), helper });
    assert.deepEqual(native, { method: 'native', block: image(rebuilt) });
    assert.equal(helpers, 0);
    for (const encode of [() => { throw Error('no codec'); }, () => null, () => ({ data: Buffer.from('invalid') }),
        bytes => ({ data: bytes })]) {
        assert.deepEqual(await repairImageBlock(image(), { encode, helper }),
            { method: 'helper', block: image(rebuilt) });
    }
    assert.equal(helpers, 4);
    assert.equal(await repairImageBlock(image(), { encode: () => null, helper: () => Buffer.from('fake') }), null);
});

test('an intact zlib stream with a damaged PNG chunk checksum is recovered without touching the original', async () => {
    const damaged = Buffer.from(png, 'base64');
    damaged[52] ^= 1;
    const original = image(damaged.toString('base64'));
    const before = JSON.stringify(original);
    const unexpected = () => assert.fail('no external codec needed');
    const result = await repairImageBlock(original, { encode: unexpected, helper: unexpected });
    assert.equal(result.method, 'normalize');
    assert.deepEqual(result.block, image());
    assert.equal(JSON.stringify(original), before);
    damaged[45] ^= 0x20;
    assert.equal(await repairImageBlock(image(damaged.toString('base64'))), null);
});

test('oversize, unrelated, malformed and remote input never reach a decoder or helper', async () => {
    let calls = 0;
    const codec = () => { calls++; };
    const huge = Buffer.from(png, 'base64');
    huge.writeUInt32BE(8192, 16);
    huge.writeUInt32BE(8192, 20);
    const corrupt = Buffer.from(png, 'base64');
    corrupt[43] ^= 1;
    for (const block of [null, {}, image('AAAA'), image('A'.repeat(MAX_IMAGE_B64 + 129)), image(png + '!!'),
        image(huge.toString('base64')), image(corrupt.toString('base64')),
        { type: 'image', source: { type: 'url', url: 'https://mock.invalid/never' } }]) {
        assert.equal(await repairImageBlock(block, { encode: codec, helper: codec }), null);
    }
    assert.equal(calls, 0);
});

test('targets IDs reported by the provider, retaining sibling images, receipt, source object and retry bound', async () => {
    const messages = nested();
    const original = messages[0];
    const repaired = new WeakSet();
    let attempts = 0;
    const options = { encode: () => { attempts++; return { data: Buffer.from(rebuilt, 'base64') }; } };
    assert.equal(await recoverRejectedImage(messages, error, repaired, options), 'native');
    assert.deepEqual(messages[0].content[1].content, [text, image(rebuilt), image()]);
    assert.equal(await recoverRejectedImage(messages, error, repaired, options), 'omit');
    const result = messages[0].content[1];
    assert.equal(result.tool_use_id, 'id');
    assert.equal(result.content[1].type, 'text');
    assert.equal(result.content[0], text);
    assert.equal(result.content[2], original.content[1].content[2]);
    assert.equal(messages[0].content[0], original.content[0]);
    assert.equal(attempts, 1);
    assert.deepEqual(original, nested()[0]);
});

test('an unindexed failure favors malformed data over a newer, healthy screenshot', async () => {
    const valid = image();
    const messages = [{ role: 'user', content: [image('AAAA'), text, valid] }];
    assert.equal(await recoverRejectedImage(messages, 'invalid image', new WeakSet()), 'omit');
    assert.equal(messages[0].content[0].type, 'text');
    assert.equal(messages[0].content[2], valid);
});

test('abort and a changed history while decoding leave the active history untouched', async () => {
    const messages = nested();
    const ac = new AbortController();
    const encode = () => { ac.abort(); return null; };
    await assert.rejects(recoverRejectedImage(messages, error, new WeakSet(), { signal: ac.signal, encode }),
        { name: 'AbortError' });
    assert.deepEqual(messages, nested());
    const next = { role: 'user', content: [text] };
    const changed = () => { messages[0] = next; return { data: Buffer.from(rebuilt, 'base64') }; };
    assert.equal(await recoverRejectedImage(messages, error, new WeakSet(), { encode: changed }), null);
    assert.deepEqual(messages, [next]);
});

test('one re-encode, then one text retry if rejected again, and no automatic replay of a partial response', async t => {
    let encoded = 0;
    setImageFitter(() => {
        encoded++;
        return { data: Buffer.from(rebuilt, 'base64'), mediaType: 'image/png' };
    });
    t.after(() => setImageFitter(null));
    for (const partial of [false, true]) {
        const requests = [];
        const provider = {
            r: { name: 'test', model: 'demo', contextWindow: 128000, maxTokens: 8192 },
            async call(req, handlers) {
                const blocks = req.messages[0].content;
                requests.push(blocks);
                if (partial) handlers.onText('already shown');
                if (blocks.some(b => b.type === 'image'))
                    throw new ApiError('messages.0.content.1: invalid image', 400, false);
                return { content: [{ type: 'text', text: 'done' }], usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, stopReason: 'end_turn' };
            },
        };
        const ui = new Proxy({}, { get: () => () => {} });
        const agent = new Agent({ provider, cwd: import.meta.dirname, tools: [], system: 'test', ui, mode: 'ask' });
        await agent.send([text, image()]);
        assert.equal(requests.length, partial ? 1 : 3);
        assert.equal(agent.lastOutcome.status, partial ? 'error' : 'done');
        if (!partial) {
            assert.equal(requests[1][1].source.data, rebuilt);
            assert.equal(requests[2][1].type, 'text');
        }
    }
    assert.equal(encoded, 1);
});

for (const [name, Provider, reply] of [
    ['Chat Completions', OpenAIProvider, { choices: [{ message: { role: 'assistant', content: 'received' }, finish_reason: 'stop' }] }],
    ['Anthropic', AnthropicProvider, { type: 'message', content: [{ type: 'text', text: 'received' }], stop_reason: 'end_turn' }],
]) {
    test(name + ' recovers the rejected PNG before the provider can drop all images', async t => {
        const attempts = [], warnings = [];
        t.mock.method(globalThis, 'fetch', async (_url, options) => {
            attempts.push(options.body);
            if (attempts.length === 1)
                return Response.json({ error: { message: 'messages.0.content.1: could not decode image' } }, { status: 400 });
            return Response.json(reply);
        });
        setImageFitter(() => ({ data: Buffer.from(rebuilt, 'base64'), mediaType: 'image/png' }));
        t.after(() => setImageFitter(null));
        const profile = { baseURL: 'https://mock.invalid/v1', name: 'demo', model: 'demo', vision: true,
            contextWindow: 128000, maxTokens: 8192 };
        const ui = new Proxy({ warn: s => warnings.push(s) }, { get: (o, k) => o[k] ?? (() => {}) });
        const agent = new Agent({ provider: new Provider(profile), cwd: import.meta.dirname, tools: [], system: 'test', ui, mode: 'ask' });
        const input = [text, image()];
        await agent.send(input);
        assert.equal(attempts.length, 2);
        assert.ok(attempts[0].includes(png));
        assert.ok(attempts[1].includes(rebuilt));
        assert.ok(attempts[1].includes(text.text));
        assert.deepEqual(input, [text, image()]);
        assert.ok(warnings.some(w => /内置编码器/.test(w)));
    });
}
