// 2.10.3（参考 Claude Code 2.1.340）
//   · MCP：stdio / 旧版 SSE 收到解析不了的 JSON 回复，以前直接丢掉，对应的调用要等到超时（外部 3 分钟、取证 10 分钟）
//   · 消息一发出就存盘：以前要等第一批工具结果或这一轮结束，模型还在想时 JANUS 被结束，刚发的这条就没了
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-2103-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 2 }));
const { McpClient, unparsableReplyId } = await import('../src/mcp.js');
const { Manager } = await import('../desktop/main/manager.js');

test('unparsableReplyId: only the outermost id of a reply counts', () => {
    const cases = [
        ['{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"x"}]},}', 3],
        ['{"id":7,"jsonrpc":"2.0","result":{bad}', 7],
        ['{"jsonrpc":"2.0","result":{"x":{"id":42}, bad},"id":9}', 9],
        ['{"result":{"a":1,},"jsonrpc":"2.0","id":"5"}', '5'],
        ['{"jsonrpc":"2.0","id":4,"error":{"code":-1,"message":"x",}}', 4],
        // not claimable: the only id is nested, a server request, a notification, a log line
        ['{"jsonrpc":"2.0","result":{"x":{"id":42}, bad', undefined],
        ['{"jsonrpc":"2.0","id":3,"method":"sampling/createMessage","params":{bad}', undefined],
        ['{"jsonrpc":"2.0","method":"notifications/progress","params":{"id":3,}}', undefined],
        ['{"level":"info","msg":"log line, not rpc",}', undefined],
    ];
    for (const [text, want] of cases)
        assert.equal(unparsableReplyId(text), want, text);
});

function stdioServer(name, body) {
    const file = path.join(scratch, `${name}.mjs`);
    fs.writeFileSync(file, `
import readline from 'node:readline';
const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
const raw = s => process.stdout.write(s + '\\n');
readline.createInterface({ input: process.stdin }).on('line', line => {
    const m = JSON.parse(line);
    if (m.id === undefined) return;
    if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'x' } } });
    if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: ['a', 'b', 'c', 'd'].map(n => ({ name: n, description: n, inputSchema: { type: 'object' } })) } });
    ${body}
});
`);
    return { command: process.execPath, args: [file] };
}

test('MCP stdio: a reply that is not valid JSON fails its call at once instead of waiting for the timeout', async t => {
    const c = new McpClient('bad-json', stdioServer('bad-json', `
    if (m.params.name === 'a') return raw('{"jsonrpc":"2.0","id":' + m.id + ',"result":{"content":[{"type":"text","text":"x"}]},}');
    if (m.params.name === 'b') return raw('{"jsonrpc":"2.0","result":{"content":[{"type":"text","text":"x","meta":{"id":' + m.id + '}}],');
    if (m.params.name === 'c') { raw('{"jsonrpc":"2.0","id":' + m.id + ',"method":"sampling/createMessage","params":{bad}'); return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'real reply' }] } }); }
    return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'still fine' }] } });
    `));
    c.callTimeoutMs = 60_000;
    t.after(() => c.close());
    await c.start();
    const t0 = Date.now();
    await assert.rejects(c.callTool('a', {}), /not valid JSON: \{"jsonrpc":"2\.0","id":\d+,"result"/);
    assert.ok(Date.now() - t0 < 5000, `failed at once (${Date.now() - t0} ms), not after the 60 s timeout`);
    assert.equal((await c.callTool('c', {})).content[0].text, 'real reply', 'a broken server REQUEST with the same id is not taken for the reply');
    assert.equal((await c.callTool('d', {})).content[0].text, 'still fine', 'the connection keeps working');
    assert.match(c.t.detail(), /收到无法解析的 JSON/, 'the broken line shows up in the server details');
    // the only id is nested inside the result: nothing to claim, but the timeout now says what came back
    c.callTimeoutMs = 1500;
    await assert.rejects(c.callTool('b', {}), /超时（2s）；期间收到过解析不了的回复/);
});

function sseServer(onRpc) {
    let stream;
    const srv = http.createServer((req, res) => {
        if (req.method === 'GET') {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            res.write('event: endpoint\ndata: /messages\n\n');
            stream = res;
            return;
        }
        let body = '';
        req.on('data', d => (body += d));
        req.on('end', () => {
            res.writeHead(202).end();
            const m = JSON.parse(body);
            if (m.id === undefined)
                return;
            for (const data of [].concat(onRpc(m) ?? []))
                stream?.write(`event: message\ndata: ${data}\n\n`);
        });
    });
    return new Promise(resolve => srv.listen(0, '127.0.0.1', () => resolve({
        url: `http://127.0.0.1:${srv.address().port}/sse`,
        close: () => {
            stream?.end();
            srv.closeAllConnections?.();
            srv.close();
        },
    })));
}

test('MCP legacy SSE: a broken event fails its call at once too', async t => {
    const rpc = (id, result) => JSON.stringify({ jsonrpc: '2.0', id, result });
    const s = await sseServer(m => {
        if (m.method === 'initialize')
            return rpc(m.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'x' } });
        if (m.method === 'tools/list')
            return rpc(m.id, { tools: ['a', 'd'].map(n => ({ name: n, description: n, inputSchema: { type: 'object' } })) });
        if (m.params?.name === 'a')
            return `{"jsonrpc":"2.0","id":${m.id},"result":{"content":[]},}`;
        return rpc(m.id, { content: [{ type: 'text', text: 'sse fine' }] });
    });
    const c = new McpClient('bad-sse', { type: 'sse', url: s.url });
    c.callTimeoutMs = 60_000;
    t.after(() => {
        c.close();
        s.close();
    });
    await c.start();
    const t0 = Date.now();
    await assert.rejects(c.callTool('a', {}), /not valid JSON/);
    assert.ok(Date.now() - t0 < 5000, `failed at once (${Date.now() - t0} ms)`);
    assert.equal((await c.callTool('d', {})).content[0].text, 'sse fine');
});

function sendFixture() {
    const saved = [];
    const m = Object.create(Manager.prototype);
    m.isBusy = () => false;
    m.emitState = () => { };
    m.hooks = { emit() { } };
    m.save = (l, o) => saved.push({ async: o?.async, last: structuredClone(l.agent.messages.at(-1)), items: l.items.length });
    const messages = [];
    const agent = {
        messages,
        checkpoints: [],
        provider: { r: { name: 'F', model: 'fake', type: 'anthropic' } },
        // the reply never comes: JANUS is killed while the model is still thinking
        send(blocks) {
            messages.push({ role: 'user', ts: Date.now(), content: blocks });
            return new Promise(() => { });
        },
        takeUnsentSteer: () => [],
    };
    const l = { id: 's1', data: {}, agent, items: [], byId: new Map(), todos: [], steerItems: [] };
    l.ui = { add: it => l.items.push(it), flush() { }, error() { }, endStream() { } };
    return { m, l, saved };
}

test('a sent message is saved right away, before the reply arrives', () => {
    const { m, l, saved } = sendFixture();
    Manager.prototype.sendBlocks.call(m, l, [{ type: 'text', text: 'hello' }]);
    assert.equal(saved.length, 1, 'saved once as soon as it was sent');
    assert.equal(saved[0].async, true, 'written asynchronously, sending is not held up');
    assert.equal(saved[0].last.role, 'user');
    assert.deepEqual(saved[0].last.content, [{ type: 'text', text: 'hello' }]);
    assert.equal(saved[0].items, 1, 'the user bubble is in the saved transcript too');
});

test('saveSent skips a session that is being deleted', () => {
    const { m, l, saved } = sendFixture();
    l.deleting = true;
    Manager.prototype.saveSent.call(m, l);
    Manager.prototype.saveSent.call(m, undefined);
    assert.equal(saved.length, 0);
});
