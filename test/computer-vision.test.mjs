import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Agent } from '../src/agent.js';
import { hasImages, NO_IMAGE, ApiError } from '../src/providers/common.js';
import { OpenAIProvider, toResponses } from '../src/providers/openai.js';
import { AnthropicProvider } from '../src/providers/anthropic.js';
import { assertImageCapability, assertImageFallbackAllowed } from '../src/image-policy.js';

// Synthetic content only. No display, desktop input or model service is used.
const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aW1hZ2U=' } };
const receipt = 'Click delivered. Verify the active window.';
function history() {
    return [
        { role: 'user', content: [{ type: 'text', text: 'Check the dialog' }] },
        { role: 'assistant', content: [{ type: 'tool_use', name: 'Computer', id: 'toolu_check',
            input: { action: 'left_click', x: 22, y: 36, screenshot_after: true } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_check',
            content: [{ type: 'text', text: receipt }, structuredClone(image)] }] },
    ];
}

test('image detection covers user attachments and screenshot results but ignores arguments and prose', () => {
    assert.equal(hasImages(history()), true);
    assert.equal(hasImages([{ content: [image] }]), true);
    for (const value of [undefined, null, {}, [], [null], [{ content: 'image' }], [{ content: [
        null, { type: 'text', text: JSON.stringify(image) }, { type: 'tool_use', input: { content: [image] } },
        { type: 'tool_result', content: 'image' }, { type: 'tool_result', content: [null, { type: 'text' }] },
    ] }]]) assert.equal(hasImages(value), false);
});

test('the tool context follows the current model and preserves an unknown vision capability', async () => {
    const prior = process.env.SOLO_NO_AUDIT;
    process.env.SOLO_NO_AUDIT = '1';
    try {
        const observed = [];
        const tool = {
            name: 'VisionProbe', readOnly: true, schema: { type: 'object', properties: {} },
            run(_input, ctx) {
                observed.push(ctx.vision);
                return { content: 'checked' };
            },
        };
        const provider = { r: { model: 'demo', contextWindow: 8000 } };
        const agent = new Agent({
            provider, cwd: import.meta.dirname, host: { kind: 'local', path }, tools: [tool],
            mode: 'ask', ui: { toolStart() {}, toolEnd() {} },
        });
        for (const vision of [false, true, undefined]) {
            provider.r.vision = vision;
            const result = await agent.runOne({ type: 'tool_use', id: 'toolu_check', name: tool.name, input: {} },
                tool, new AbortController().signal, false);
            assert.equal(result.content, 'checked');
        }
        assert.deepEqual(observed, [false, true, undefined]);
    }
    finally {
        if (prior === undefined) delete process.env.SOLO_NO_AUDIT;
        else process.env.SOLO_NO_AUDIT = prior;
    }
});

function checkRetry(first, second) {
    assert.ok(first.includes(image.source.data));
    assert.ok(!second.includes(image.source.data));
    assert.ok(second.includes(receipt));
    assert.ok(second.includes(NO_IMAGE));
    assert.match(NO_IMAGE, /ui_tree/);
}

for (const [name, Provider, reply] of [
    ['Chat Completions', OpenAIProvider, { choices: [{ message: { role: 'assistant', content: 'checked' }, finish_reason: 'stop' }] }],
    ['Anthropic', AnthropicProvider, { type: 'message', content: [{ type: 'text', text: 'checked' }], stop_reason: 'end_turn' }],
]) {
    test(name + ' retries one rejected screenshot as text and preserves the action receipt', async t => {
        const attempts = [];
        t.mock.method(globalThis, 'fetch', async (_url, options) => {
            attempts.push(options.body);
            if (attempts.length === 1) return Response.json({ error: { message: 'Unsupported image input' } }, { status: 400 });
            return Response.json(reply);
        });
        const messages = history();
        const profile = { baseURL: 'https://mock.invalid/v1', model: 'demo', vision: true };
        const result = await new Provider(profile).call({
            system: 'test', messages, tools: [], signal: new AbortController().signal,
        }, { onText() {}, onThinking() {}, onRetry() {} });
        assert.equal(attempts.length, 2);
        checkRetry(...attempts);
        assert.ok(result.content.some(b => b.text === 'checked'));
        assert.deepEqual(messages, history());
        assert.equal(profile.vision, true);
    });
}

test('Responses text mode keeps the Computer receipt without a visual payload', () => {
    const serialize = vision => JSON.stringify(toResponses('test', history(), { model: 'demo', vision }));
    checkRetry(serialize(true), serialize(false));
});

test('strict local engines still reject unsupported tool images without silently stripping them', () => {
    for (const integration of ['strata', 'basalt']) {
        assert.throws(() => assertImageCapability({ integration, vision: false }, history()),
            { code: 'STRATA_IMAGE_UNSUPPORTED' });
        assert.throws(() => assertImageFallbackAllowed({ integration }, new ApiError('unsupported image', 400, false), history()),
            { code: 'STRATA_IMAGE_REJECTED' });
    }
});
