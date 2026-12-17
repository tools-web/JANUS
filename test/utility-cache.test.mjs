import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { ensureUtility, utilityCatalog, utilityPath } from '../src/utility-cache.js';

const windows = process.platform === 'win32' && process.arch === 'x64';
const spec = utilityCatalog.find(s => s.id === 'jq');

async function sandbox(t) {
    const parent = await fs.realpath(tmpdir());
    const root = await fs.mkdtemp(path.join(parent, 'janus-cli-'));
    t.after(async () => {
        assert.equal(path.dirname(root), parent);
        assert.equal(await fs.realpath(root), root);
        await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
    });
    return root;
}

// Pin a deterministic non-executable fixture in a separate test module; never
// expose a runtime switch that overrides an expected digest or a release URL.
const sample = Buffer.alloc(spec.size, 42);
const fixtureHash = createHash('sha256').update(sample).digest('hex');
async function fixture() {
    const source = await fs.readFile(new URL('../src/utility-cache.js', import.meta.url), 'utf8');
    const adjusted = source.replace(spec.sha256, fixtureHash)
        .replace('./solo-home.js', new URL('../src/solo-home.js', import.meta.url).href);
    return import('data:text/javascript;base64,' + Buffer.from(adjusted).toString('base64'));
}
const redirect = location => new Response(null, { status: 302, headers: { location } });
const asset = 'https://release-assets.githubusercontent.com/github-production-release-asset/1/file';

test('the frozen catalog pins the exact GitHub asset per executable and rejects arbitrary IDs', async t => {
    const home = await sandbox(t);
    assert.ok(Object.isFrozen(utilityCatalog));
    assert.equal(new Set(utilityCatalog.map(x => x.id)).size, utilityCatalog.length);
    for (const entry of utilityCatalog) {
        assert.ok(Object.isFrozen(entry));
        assert.match(entry.id, /^[a-z]+$/);
        assert.match(entry.url, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[\w.-]+\/[\w.-]+(?:\.exe|\.zip)$/);
        assert.match(entry.url.split('/').at(-1), /(?:windows.*amd64|x86_64.*windows|windows.*x86_64)/i);
        assert.equal(!!entry.zip, entry.url.endsWith('.zip'));
        if (entry.zip) {
            assert.ok(Object.isFrozen(entry.zip));
            const { size, sha256, offset, length } = entry.zip;
            assert.ok([size, offset, length].every(Number.isSafeInteger));
            assert.ok(size < 20_000_000 && offset >= 30 && length > 0 && offset + length <= size);
            assert.match(sha256, /^[0-9a-f]{64}$/);
            assert.notEqual(sha256, entry.sha256);
        }
        assert.ok(entry.url.includes(entry.version));
        assert.ok(Number.isSafeInteger(entry.size) && entry.size > 0 && entry.size < 20_000_000);
        assert.match(entry.sha256, /^[0-9a-f]{64}$/);
        if (windows) assert.equal(utilityPath(entry.id, home), path.join(home, 'helpers', 'cli',
            entry.id + '-' + entry.sha256, entry.id + '.exe'));
        assert.equal(await ensureUtility(entry.id, { home, allowDownload: false }), null);
    }
    for (const id of ['__proto__', 'constructor', '../../jq', 'jq.exe', 'jq/other', '', ['jq'], {}])
        await assert.rejects(ensureUtility(id, { home }), /未知/);
    if (windows) {
        for (const bad of ['.', 'C:relative', home + '/../../else', home + ':alternate', '//server/share'])
            assert.throws(() => utilityPath('jq', bad), /目录/);
    }
    assert.deepEqual(await fs.readdir(home), []);
});

test('ZIP payloads require independent archive and program hashes before writing one executable', { skip: !windows }, async t => {
    const home = await sandbox(t);
    const entry = utilityCatalog.find(t => t.id === 'fd');
    const exe = Buffer.alloc(entry.size, 42);
    const hash = bytes => createHash('sha256').update(bytes).digest('hex');
    const source = await fs.readFile(new URL('../src/utility-cache.js', import.meta.url), 'utf8');
    const fixture = async (program, corrupt = false) => {
        const compressed = deflateRawSync(program);
        // Deliberately not a real ZIP. Only the pinned DEFLATE range is used.
        const archive = Buffer.alloc(entry.zip.size, 43);
        assert.ok(compressed.length < entry.zip.length);
        compressed.copy(archive, entry.zip.offset);
        archive.write('../untrusted.dll');
        const adjusted = source.replace(entry.sha256, hash(exe)).replace(entry.zip.sha256, hash(archive))
            .replace('./solo-home.js', new URL('../src/solo-home.js', import.meta.url).href);
        const cache = await import('data:text/javascript;base64,' + Buffer.from(adjusted).toString('base64'));
        if (corrupt) archive[0] ^= 1;
        return cache.ensureUtility(entry.id, { home, fetchImpl: async url => {
            assert.equal(url, entry.url);
            return new Response(archive, { headers: { 'content-length': entry.zip.size } });
        } });
    };
    await assert.rejects(fixture(exe, true), /校验/);
    await assert.rejects(fixture(Buffer.alloc(entry.size, 1)), /校验/);
    await assert.rejects(fixture(exe.subarray(1)), /校验/);
    await assert.rejects(fixture(Buffer.alloc(entry.size + 1, 42)), /校验/);
    assert.deepEqual(await fs.readdir(home), []);
    const file = await fixture(exe);
    assert.equal(file, path.join(home, 'helpers', 'cli', 'fd-' + hash(exe), 'fd.exe'));
    assert.deepEqual(await fs.readdir(path.dirname(file)), ['fd.exe']);
    assert.deepEqual(await fs.readFile(file), exe);
});

test('untrusted redirects, failed HTTP, oversized and wrong bytes fail closed before any write', { skip: !windows }, async t => {
    const home = await sandbox(t);
    for (const bad of ['http://release-assets.githubusercontent.com/github-production-release-asset/foo',
        'https://release-assets.githubusercontent.com.evil.invalid/github-production-release-asset/foo',
        'https://guest@release-assets.githubusercontent.com/github-production-release-asset/file',
        'https://release-assets.githubusercontent.com:8443/github-production-release-asset/id',
        'file:///test', '/other', 'https://127.0.0.1/', asset.replace('github-production-release-asset', 'other')]) {
        let calls = 0;
        await assert.rejects(ensureUtility('jq', { home, fetchImpl: async () => { calls++; return redirect(bad); } }), /来源/);
        assert.equal(calls, 1);
    }
    for (const response of [new Response('no', { status: 403 }), new Response('short'),
        new Response(sample, { headers: { 'content-length': spec.size + 1 } }),
        new Response(Buffer.alloc(spec.size + 1)), new Response(sample)])
        await assert.rejects(ensureUtility('jq', { home, fetchImpl: async () => response }), /失败/);
    let calls = 0;
    await assert.rejects(ensureUtility('jq', { home, fetchImpl: async () => { calls++; return redirect(asset); } }), /下载/);
    assert.equal(calls, 2);
    await assert.rejects(ensureUtility('jq', { home, fetchImpl: async () => { throw Error('private signed location'); } }),
        error => !error.message.includes('private'));
    assert.deepEqual(await fs.readdir(home), []);
});

test('concurrent requests share the download, cancel independently and repair only the pinned cache file', { skip: !windows }, async t => {
    const home = await sandbox(t);
    const cache = await fixture();
    const file = cache.utilityPath('jq', home);
    const controller = new AbortController();
    const urls = [];
    const fetchImpl = async (url, options) => {
        urls.push(url);
        assert.equal(options.redirect, 'manual');
        assert.equal(options.credentials, 'omit');
        if (options.signal.aborted) throw Error();
        return url === spec.url ? redirect(asset) : new Response(sample);
    };
    const first = cache.ensureUtility('jq', { home, fetchImpl, signal: controller.signal });
    const second = cache.ensureUtility('jq', { home, fetchImpl });
    controller.abort();
    await assert.rejects(first, { name: 'AbortError' });
    assert.equal(await second, file);
    assert.deepEqual(urls, [spec.url, asset]);
    assert.equal(await cache.ensureUtility('jq', { home, allowDownload: false }), file);
    await fs.writeFile(file, Buffer.alloc(sample.length));
    assert.equal(await cache.ensureUtility('jq', { home, allowDownload: false }), null);
    assert.equal(await cache.ensureUtility('jq', { home, fetchImpl }), file);
    assert.equal(await cache.ensureUtility('jq', { home, fetchImpl }), file);
    assert.deepEqual(urls, [spec.url, asset, spec.url, asset]);
    assert.deepEqual(await fs.readFile(file), sample);
    assert.deepEqual(await fs.readdir(path.dirname(file)), ['jq.exe']);
    await fs.writeFile(path.join(path.dirname(file), 'injected.dll'), '');
    await assert.rejects(cache.ensureUtility('jq', { home, allowDownload: false }), /目录/);
});

test('a deadline or last cancellation stops a stalled response, without starting a pre-cancelled download', { skip: !windows }, async t => {
    const home = await sandbox(t);
    let calls = 0;
    let cancelled = 0;
    const fetchImpl = async () => {
        calls++;
        return new Response(new ReadableStream({ cancel() { cancelled++; } }));
    };
    await assert.rejects(ensureUtility('jq', { home, fetchImpl, signal: AbortSignal.abort() }), { name: 'AbortError' });
    assert.equal(calls, 0);
    const hold = setTimeout(() => {}, 5000);
    try {
        await assert.rejects(ensureUtility('jq', { home, fetchImpl, timeoutMs: 20 }), { name: 'TimeoutError' });
        const before = cancelled;
        const controller = new AbortController();
        const { promise, resolve } = Promise.withResolvers();
        const job = ensureUtility('jq', { home, signal: controller.signal, fetchImpl: async () => {
            setImmediate(resolve);
            return fetchImpl();
        } });
        await promise;
        controller.abort();
        await assert.rejects(job, { name: 'AbortError' });
        assert.equal(cancelled, before + 1);
    } finally { clearTimeout(hold); }
    assert.deepEqual(await fs.readdir(home), []);
});

test('cache refuses Windows junctions, directories and hardlinked files even when a digest matches', { skip: !windows }, async t => {
    const home = await sandbox(t);
    const other = await sandbox(t);
    const cache = await fixture();
    const junction = path.join(home, 'helpers');
    await fs.symlink(other, junction, 'junction');
    const reject = () => assert.rejects(cache.ensureUtility('jq', { home, fetchImpl: async () => new Response(sample) }), /目录/);
    await reject();
    assert.deepEqual(await fs.readdir(other), []);
    await fs.unlink(junction);
    const file = cache.utilityPath('jq', home);
    await fs.mkdir(file, { recursive: true });
    await reject();
    await fs.rmdir(file);
    const original = path.join(other, 'original');
    await fs.writeFile(original, sample);
    await fs.link(original, file);
    await reject();
    assert.deepEqual(await fs.readFile(original), sample);
});
