import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { autoTriageFile, triageWebSourceSample } from '../src/ctf-autotriage.js';
import { splitClosedThink, thinkSplitter } from '../src/providers/think.js';
import { OpenAIProvider } from '../src/providers/openai.js';
import { formatAllChangesDiff, formatDiffText } from '../desktop/renderer/src/panel.js';
import { SHORTCUT_GROUPS } from '../desktop/renderer/src/shortcuts-modal.js';
import { collectTranscriptErrors } from '../desktop/renderer/src/transcript.js';

test('CTF autotriage: detects Web sinks, Dockerfile flag hints, Solidity hotspots, AES modes, and Lattice scripts', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2670-ctf-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    // 1. Web source sample (Flask SSTI + hardcoded SECRET_KEY)
    const webOut = triageWebSourceSample('app.py', '.py', 'SECRET_KEY = "dev123"\nreturn render_template_string(user_input)\n');
    assert.match(webOut, /SSTI/);
    assert.match(webOut, /JWT \/ 硬编码密钥/);

    // 2. Dockerfile
    const dockerFile = path.join(dir, 'Dockerfile');
    fs.writeFileSync(dockerFile, 'FROM python:3.12-slim\nCOPY flag.txt /flag\nRUN chmod 4755 /readflag\nEXPOSE 8080\n');
    const dockerOut = autoTriageFile(dockerFile);
    assert.match(dockerOut, /CTF Container Spec/);
    assert.match(dockerOut, /\/flag/);
    assert.match(dockerOut, /8080/);

    // 3. Solidity contract
    const solFile = path.join(dir, 'Vault.sol');
    fs.writeFileSync(solFile, 'pragma solidity ^0.8.0;\ncontract Vault { function f() external { (bool ok,) = msg.sender.call{value: 1 ether}(""); require(tx.origin == owner); } }\n');
    const solOut = autoTriageFile(solFile);
    assert.match(solOut, /Solidity Contract/);
    assert.match(solOut, /重入/);
    assert.match(solOut, /tx\.origin/);

    // 4. AES CBC challenge
    const aesFile = path.join(dir, 'chal.py');
    fs.writeFileSync(aesFile, 'from Crypto.Cipher import AES\nc = AES.new(key, AES.MODE_CBC, iv)\n');
    const aesOut = autoTriageFile(aesFile);
    assert.match(aesOut, /MODE_CBC/);
    assert.match(aesOut, /padding oracle/i);

    // 5. Lattice / Coppersmith script
    const latFile = path.join(dir, 'lat.sage');
    fs.writeFileSync(latFile, 'M = Matrix(ZZ, rows)\nR = M.LLL()\n');
    const latOut = autoTriageFile(latFile);
    assert.match(latOut, /Lattice/);
});

test('Local models: thinkSplitter supports <thought>/<reasoning>/<seed:think> with strict paired closing', () => {
    for (const [open, close] of [['<thought>', '</thought>'], ['<reasoning>', '</reasoning>'], ['<seed:think>', '</seed:think>']]) {
        const sp = thinkSplitter();
        const a = sp.push(open + 'step 1 ');
        const b = sp.push('step 2' + close + '\n\nFinal answer');
        const c = sp.flush();
        assert.equal((a.thinking + b.thinking + c.thinking).trim(), 'step 1 step 2');
        assert.equal((a.text + b.text + c.text).trim(), 'Final answer');
        assert.equal(sp.tagged, true);
    }

    // Strict pairing: mentioning </thought> inside <think> must NOT close early
    const sp2 = thinkSplitter();
    const p1 = sp2.push('<think>Wait, do not emit </thought> here.');
    const p2 = sp2.push(' Still thinking.</think>Done!');
    const p3 = sp2.flush();
    assert.match(p1.thinking + p2.thinking + p3.thinking, /Still thinking/);
    assert.equal((p1.text + p2.text + p3.text).trim(), 'Done!');

    // Prompt-prefilled closing tag fallback
    const closed = splitClosedThink('internal reasoning\n</thought>\nVisible reply');
    assert.deepEqual(closed, { thinking: 'internal reasoning', text: 'Visible reply' });
});

test('Local models: OpenAIProvider enables cache_prompt on loopback, auto-drops on 400, and parses non-streaming JSON completions with tool_calls', async t => {
    const origFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = origFetch; });
    const seenBodies = [];
    let callCount = 0;
    globalThis.fetch = async (_url, init) => {
        callCount++;
        const parsed = JSON.parse(init.body);
        seenBodies.push(parsed);
        if (callCount === 1) {
            // Simulate strict local server rejecting cache_prompt
            return new Response(JSON.stringify({ error: { message: 'Unknown parameter: cache_prompt' } }), {
                status: 400,
                headers: { 'content-type': 'application/json' },
            });
        }
        // Return a non-streaming application/json response (even though stream: true was sent)
        return new Response(JSON.stringify({
            choices: [{
                finish_reason: 'tool_calls',
                message: {
                    role: 'assistant',
                    reasoning_content: 'Check files first',
                    content: 'Running check.',
                    tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'Read', arguments: '{"file_path":"a.txt"}' } }],
                },
            }],
            usage: { prompt_tokens: 120, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 80 } },
            timings: { predicted_per_second: 42.3, prompt_per_second: 510, cache_n: 80, prompt_n: 40 },
        }), {
            status: 200,
            headers: { 'content-type': 'application/json; charset=utf-8' },
        });
    };

    const provider = new OpenAIProvider({
        name: 'local-lm',
        baseURL: 'http://127.0.0.1:1234/v1',
        model: 'qwen3-coder',
        authOptional: true,
        family: 'qwen',
    });
    const thoughts = [], texts = [];
    const res = await provider.call({
        system: 'sys',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [{ name: 'Read', description: 'read', schema: { type: 'object', properties: {} } }],
        signal: new AbortController().signal,
    }, {
        onThinking: s => thoughts.push(s),
        onText: s => texts.push(s),
    });

    assert.equal(seenBodies.length, 2);
    assert.equal(seenBodies[0].cache_prompt, true);
    assert.equal(seenBodies[1].cache_prompt, undefined);
    assert.equal(res.stopReason, 'tool_use');
    assert.equal(thoughts.join(''), 'Check files first');
    assert.equal(texts.join(''), 'Running check.');
    assert.equal(res.usage.cacheRead, 80);
    assert.equal(res.usage.input, 40);
    assert.equal(res.timings.decodeTps, 42);
    const tu = res.content.find(b => b.type === 'tool_use');
    assert.equal(tu.name, 'Read');
    assert.deepEqual(tu.input, { file_path: 'a.txt' });
});

test('Coding workflow: formatDiffText & formatAllChangesDiff build clean unified diff patches', () => {
    const patch = formatAllChangesDiff([
        {
            rel: 'src/a.js',
            status: 'modified',
            diff: { added: 1, removed: 1, lines: [{ t: ' ', s: 'const x = 1;' }, { t: '-', s: 'return x;' }, { t: '+', s: 'return x + 1;' }] },
        },
        {
            rel: 'src/b.js',
            status: 'added',
            diff: { added: 1, removed: 0, lines: [{ t: '+', s: 'export const ok = true;' }] },
        },
    ]);
    assert.match(patch, /^--- a\/src\/a\.js\n\+\+\+ b\/src\/a\.js/m);
    assert.match(patch, /-return x;\n\+return x \+ 1;/);
    assert.match(patch, /^--- \/dev\/null\n\+\+\+ b\/src\/b\.js/m);
    assert.equal(formatDiffText(null), '');
});

test('UI efficiency: SHORTCUT_GROUPS covers core shortcuts and collectTranscriptErrors finds real errors while ignoring GoalCheck unmet', () => {
    const allKeys = SHORTCUT_GROUPS.flatMap(g => g.items.flatMap(i => i.keys));
    assert.ok(allKeys.includes('/context'));
    assert.ok(allKeys.includes('/wp'));
    assert.ok(allKeys.includes('/'));

    const items = [
        { id: '1', kind: 'tool', name: 'Bash', status: 'done' },
        { id: '2', kind: 'tool', name: 'Bash', status: 'error' },
        { id: '3', kind: 'tool', name: 'GoalCheck', status: 'error', display: '还有 2 项未完成' },
        { id: '4', kind: 'tool', name: 'Edit', status: 'denied', approval: { denied: true } },
        { id: '5', kind: 'notice', level: 'info', text: 'ok' },
        { id: '6', kind: 'notice', level: 'error', text: 'boom' },
    ];
    assert.deepEqual(collectTranscriptErrors(items).map(x => x.id), ['2', '4', '6']);
});
