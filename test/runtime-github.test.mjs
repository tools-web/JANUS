import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { githubRepo, githubReport, githubViews, readGitHub } from '../mcp/github-client.mjs';
import { parseMcpImport } from '../desktop/renderer/src/mcp-import.js';

const home = mkdtempSync(join(tmpdir(), 'janus-plugins-'));
process.env.SOLO_HOME = home;
process.env.SOLO_NO_AUDIT = '1';
test.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 4 }));
const { McpClient, builtinMcpConfigs } = await import('../src/mcp.js');

test('GitHub uses a single settings-bound repo, fixed GET requests and bounded replies', async () => {
    const slug = 'demo/project';
    assert.equal(githubRepo('https://github.com/' + slug + '/'), slug);
    for (const value of ['', '..', 'a/..', '--host/a', 'a/b?q', 'a/b/pulls', 'a/b#x', 'a/猫', 'https://example.com/o/a'])
        assert.throws(() => githubRepo(value));
    for (const view of githubViews) {
        const text = await githubReport(slug, { view }, async (file, args, options) => {
            assert.match(file, /^gh(\.exe)?$/);
            assert.deepEqual(args.slice(0, 5), ['api', '--hostname', 'github.com', '--method', 'GET']);
            assert.match(args[5], /^repos\/demo\/project(\/(issues|pulls|commits|releases)\?|$)/);
            assert.equal(args[6], '--jq');
            assert.ok(!options.shell && options.timeout && options.maxBuffer);
            return { stdout: JSON.stringify(view === 'overview' ? { full_name: slug, private: false } : Array(14).fill({ number: 2 })) };
        });
        const report = JSON.parse(text);
        assert.equal(report.repository, slug);
        if (view !== 'overview') assert.equal(report[view].length, 10);
    }
});

test('GitHub rejects extra parameters, wrong repos, unsupported views and raw diagnostic output', async () => {
    const repo = 'demo/one';
    let calls = 0;
    const fail = () => { calls++; throw new Error('private command output'); };
    await assert.rejects(githubReport(repo, { view: 'pulls', repo: 'demo/two' }, fail), /view/);
    await assert.rejects(readGitHub(repo, 'constructor', fail), /视图/);
    assert.equal(calls, 0);
    await assert.rejects(readGitHub(repo, 'overview', fail), e => /gh auth login/.test(e.message) && !e.message.includes('private'));
    await assert.rejects(readGitHub(repo, 'overview', async () => ({ stdout: '{"full_name":"demo/two","private":false}' })), /变化/);
});

test('real stdio MCP handshake is opt-in and rejects unbound queries before starting gh', async () => {
    assert.equal(builtinMcpConfigs({})['github-local'], undefined);
    const cfg = builtinMcpConfigs({ builtinMcp: { 'github-local': { enabled: true } } })['github-local'];
    const client = new McpClient('github-local', cfg);
    try {
        await client.start();
        assert.deepEqual(client.tools.map(t => t.name), ['inspect']);
        const result = await client.callTool('inspect', { view: 'overview' });
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /owner\/repo/);
    } finally { client.close(); }
});

test('MCP imports accept standard clients and registry metadata; disable every entry and reject unsafe or ambiguous input', () => {
    const url = 'https://docs.example.org/mcp';
    const expected = { docs: { type: 'http', url, disabled: true } };
    for (const data of [
        { mcpServers: { docs: { url } } }, { servers: { docs: { type: 'http', url, disabled: false } } },
        { server: { name: 'org.example/docs', remotes: [{ type: 'streamable-http', url }] } },
    ]) assert.deepEqual(parseMcpImport(JSON.stringify(data)), expected);
    const parse = cfg => parseMcpImport(JSON.stringify({ mcpServers: { sample: cfg } }));
    assert.equal(parse({ url: 'https://docs.example.org/sse' }).sample.type, 'sse');
    for (const cfg of [{ command: 'npx' }, { url, env: {} }, { url, headers: {} }, { url, args: [] },
        ...['http://example.org/mcp', 'https://localhost', url + '?a=1', url + '#section', 'https://user@example.org/'].map(url => ({ url }))])
        assert.throws(() => parse(cfg));
    assert.throws(() => parseMcpImport('{"servers":{"__proto__":{}}}'));
    assert.throws(() => parseMcpImport(' '.repeat(65537)));
});

test('MCP import checks conflicts at write time and never partially applies a batch', async () => {
    const { importMcpServers } = await import('../desktop/main/services.js');
    const url = 'https://docs.example.org/mcp';
    const add = (...names) => importMcpServers(JSON.stringify({ servers: Object.fromEntries(names.map(name => [name, { url }])) }));
    add('one', 'two');
    const snapshot = () => readFileSync(join(home, 'config.json'), 'utf8');
    const before = snapshot();
    assert.equal(JSON.parse(before).mcpServers.two.disabled, true);
    for (const name of ['ONE', 'github-local', 'time']) assert.throws(() => add('other', name), /同名/);
    assert.equal(snapshot(), before);
});

test('registry searches only on request and keeps compatible public metadata, never executable packages', async () => {
    const { searchMcpRegistry } = await import('../desktop/main/services.js');
    const make = (name, cfg, status = 'active') => ({ server: { name: 'org.example/' + name, remotes: [cfg] },
        _meta: { 'io.modelcontextprotocol.registry/official': { status } } });
    const good = { type: 'streamable-http', url: 'https://docs.example.org/mcp' };
    let calls = 0;
    const fetch = async (url, init) => {
        calls++;
        assert.equal(url.origin + url.pathname, 'https://registry.modelcontextprotocol.io/v0.1/servers');
        assert.equal(url.searchParams.get('search'), 'documentation');
        assert.equal(init.credentials, 'omit');
        assert.equal(init.redirect, 'error');
        return Response.json({ servers: [make('docs', good), make('gone', good, 'deleted'),
            make('custom', { ...good, headers: [{}] }), make('local', { command: 'npx' }),
            make('bad', { url: 'http://localhost/' }), { server: { packages: [] } }] });
    };
    for (const value of ['', 'a', 'a/b', 'https://example.org', 'x'.repeat(44), 'name=value'])
        assert.ok((await searchMcpRegistry(value, fetch)).error);
    assert.equal(calls, 0);
    const result = await searchMcpRegistry('documentation', fetch);
    assert.equal(calls, 1);
    assert.deepEqual(result.entries.map(e => [e.name, e.cfg.disabled]), [['docs', true]]);
    for (const response of [new Response('x'.repeat(1048577)), new Response('', { status: 429 }), new Response('not json')])
        assert.ok((await searchMcpRegistry('documentation', () => response)).error);
});

test('public skill lookup keeps gh optional, pins the tree and rejects non-public repositories', async t => {
    const { readPublicTree } = await import('../mcp/github-client.mjs');
    const repo = 'demo/workshop', commit = 'b'.repeat(40), calls = [];
    t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
    const exec = async (_file, args) => {
        const endpoint = args[5];
        calls.push(endpoint);
        assert.equal(args[4], 'GET');
        const reply = endpoint.endsWith('/commits/main') ? { sha: commit } : endpoint.includes('/git/trees/')
            ? { tree: [{ path: 'skills/readme/SKILL.md', type: 'blob' }] } : { full_name: repo, private: false, default_branch: 'main' };
        return { stdout: JSON.stringify(reply) };
    };
    await assert.rejects(readPublicTree(repo, 'main', { exec }));
    assert.deepEqual(calls, []);
    const tree = await readPublicTree(repo, undefined, { useCli: true, exec });
    assert.equal(tree.sha, commit);
    assert.equal(tree.tree.length, 1);
    assert.deepEqual(calls, ['repos/' + repo, 'repos/' + repo + '/commits/main', 'repos/' + repo + '/git/trees/' + commit + '?recursive=1']);
    const privateRepo = async () => ({ stdout: JSON.stringify({ full_name: repo, private: true }) });
    await assert.rejects(readPublicTree(repo, 'main', { useCli: true, exec: privateRepo }), /公开/);
});
