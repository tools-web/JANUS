import test from 'node:test';
import assert from 'node:assert/strict';
import { wellFormedJSON } from '../src/providers/common.js';
import { OpenAIProvider, OpenAIResponsesProvider } from '../src/providers/openai.js';
import { AnthropicProvider } from '../src/providers/anthropic.js';

test('repair truncated UTF-16 on the wire in one serialization, keeping literal escapes and key names', () => {
    let calls = 0;
    const values = [];
    for (let n = 0; n < 12; n++) {
        for (const tail of ['\ud800', '\udfff', '𠮷', '🚦', 'ud800', 'uDfff', '\udfff\ud800', '\n"\\ud800'])
            values.push('\\'.repeat(n) + tail);
    }
    const body = { toJSON() { calls++; return { ['key\ud800']: values }; } };
    const output = JSON.parse(wellFormedJSON(body));
    assert.equal(calls, 1);
    assert.deepEqual(output, { 'key�': values.map(v => v.toWellFormed()) });
    const raw = JSON.parse('{"__proto__":"abc","value":"\\udfff"}');
    assert.deepEqual(JSON.parse(wellFormedJSON(raw)), { ['__proto__']: 'abc', value: '�' });
    assert.equal(wellFormedJSON(undefined), undefined);
});

const profile = { model: 'test', baseURL: 'https://fixture.invalid/v1', family: 'deepseek', headers: { 'x-case': 'demo' } };
const input = { purpose: 'compaction', system: 'review', tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: '版本\ud800' }] }] };
const hooks = { onText() {}, onThinking() {} };

for (const [Provider, route, unsupported] of [
    [OpenAIResponsesProvider, 'responses', 'prompt_cache_key'],
    [OpenAIProvider, 'chat/completions', 'stream_options'],
    [AnthropicProvider, 'messages', 'max_tokens must be <= 1024'],
]) {
    test(`${route}: reject HTML, retain byte count on 413, and carry rate information across an adapted retry`, async t => {
        let reply, sent, count = 0;
        t.mock.method(globalThis, 'fetch', async (url, init) => {
            count++;
            assert.equal(url, profile.baseURL + '/' + route);
            assert.equal(init.method, 'POST');
            assert.equal(init.headers['x-case'], 'demo');
            assert.equal(init.headers['x-deepseek-harness-compact'], '1');
            assert.equal(init.headers['anthropic-version'], route === 'messages' ? '2023-06-01' : undefined);
            sent = init.body;
            assert.ok(sent.includes('版本�'));
            return reply();
        });
        const run = signal => new Provider(profile).call({ ...input, signal }, hooks);
        reply = () => new Response('<html>demo</html>', { headers: { 'content-type': 'text/html' } });
        await assert.rejects(run(), /接口地址/);
        reply = () => Response.json({ error: { message: 'request too large' } }, { status: 413 });
        await assert.rejects(run(), err => err.status === 413 && err.requestBytes === Buffer.byteLength(sent));
        assert.equal(count, 2);
        reply = () => {
            if (count === 3) return Response.json({ error: { message: unsupported } }, {
                status: 400, headers: { 'x-ratelimit-limit-requests': '99', 'x-ratelimit-remaining-requests': '56' },
            });
            if (route === 'chat/completions') return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
            if (route === 'messages') return Response.json({ type: 'message', content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' });
            const response = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] };
            return new Response('data: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n',
                { headers: { 'content-type': 'text/event-stream' } });
        };
        const res = await run();
        assert.equal(res.content[0].text, 'OK');
        assert.equal(res.rateLimit.requests.remaining, 56);
        assert.equal(count, 4);
        await run(AbortSignal.abort()).catch(err => assert.equal(err.name, 'AbortError'));
        assert.equal(count, 4);
    });
}
