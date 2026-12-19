import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2350-'));
process.env.SOLO_HOME = path.join(scratch, 'solo-home');
fs.mkdirSync(process.env.SOLO_HOME, { recursive: true });
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const {
    diagnoseWslRuntimeFailure,
    findWslPythonFallback,
} = await import('../src/wsl-env.js');
const {
    collectEnvCockpitSnapshot,
    parseWindowsProxyServer,
    probeGpuHardware,
    probeWslNetworkProxy,
    recommendLocalModelTier,
} = await import('../src/env-cockpit.js');
const { makeShellTool } = await import('../src/tools/bash.js');
const {
    decodeJwt,
    digestAllHashes,
    encodeBase64Utf8,
    encodeHexUtf8,
    magicPeel,
    parseTimestamp,
    rot13,
    singleByteXorBruteforce,
} = await import('../desktop/renderer/src/codec-lab.js');
const { detectInputArtifact } = await import('../desktop/renderer/src/input-triage.js');

test('2.35.0 WSL Python fallback & ELF/CRLF/NAT-proxy diagnostics integrate into Bash failure hints', async () => {
    const cache = {
        at: Date.now(),
        distros: [{ name: 'Ubuntu-24.04', state: 'Running', version: 2, isDefault: true }],
        tools: ['python3', 'gdb'],
        wslPy: { version: '3.12.3', libs: ['pwn', 'Crypto', 'z3', 'angr', 'volatility3'] },
    };
    fs.writeFileSync(path.join(process.env.SOLO_HOME, 'wsl-env.json'), JSON.stringify(cache), 'utf8');

    const pyHit = findWslPythonFallback("Traceback...\nModuleNotFoundError: No module named 'pwn'", 'python exp.py', cache);
    assert.ok(pyHit);
    assert.equal(pyHit.matchedLib, 'pwn');
    assert.match(pyHit.en, /WSL Python Fallback.*wsl python3/);

    const cryptoAlias = findWslPythonFallback("ModuleNotFoundError: No module named 'Cryptodome.Cipher'", 'python solve.py', cache);
    assert.ok(cryptoAlias);
    assert.equal(cryptoAlias.matchedLib, 'Crypto');

    assert.equal(findWslPythonFallback("ModuleNotFoundError: No module named 'pwn'", 'wsl python3 exp.py', cache), null);
    assert.equal(findWslPythonFallback("ModuleNotFoundError: No module named 'nonexistent_pkg'", 'python a.py', cache), null);

    // Runtime diagnostics for ELF on Windows, CRLF in WSL, and NAT proxy failure
    assert.equal(diagnoseWslRuntimeFailure('bash: ./chal: cannot execute binary file: Exec format error', { isWslCmd: false, platform: 'win32' }).code, 'elf-on-windows');
    assert.equal(diagnoseWslRuntimeFailure('/bin/bash^M: bad interpreter: No such file or directory', { isWslCmd: true, platform: 'win32' }).code, 'wsl-crlf');
    assert.equal(diagnoseWslRuntimeFailure('curl: (7) Failed to connect to 127.0.0.1 port 7897: Connection refused', { isWslCmd: true, platform: 'win32' }).code, 'wsl-nat-proxy');

    // End-to-end via makeShellTool
    const makeHost = (stderrText) => ({
        kind: 'local',
        platform: 'win32',
        shell: { kind: 'bash', desc: 'Git Bash' },
        path,
        tmpDir: async () => scratch,
        writeFile: async (f, s) => fs.writeFileSync(f, s),
        run: async () => ({ code: 1, all: Buffer.from(stderrText, 'utf8'), timedOut: false, aborted: false, overflow: false, lost: false, signal: null }),
    });
    const ui = new Proxy({}, { get: () => () => {} });
    const pyRes = await makeShellTool(makeHost("ModuleNotFoundError: No module named 'angr'\n"), scratch, { localUtilities: false })
        .run({ command: 'python solve.py' }, { cwd: scratch, signal: new AbortController().signal, ui });
    assert.match(pyRes.content, /\[WSL Python Fallback\]/);
    assert.match(pyRes.display, /WSL Python 已装 angr/);

    const crlfRes = await makeShellTool(makeHost("/bin/bash^M: bad interpreter: No such file or directory\n"), scratch, { localUtilities: false })
        .run({ command: 'wsl ./patch.sh' }, { cwd: scratch, signal: new AbortController().signal, ui });
    assert.match(crlfRes.content, /sed -i/);
});

test('2.35.0 GPU VRAM sizing and WSL2 NAT proxy diagnostics parse cleanly and mask non-loopback proxies', async () => {
    const gpu = await probeGpuHardware({
        execFileImpl: async () => ({ stdout: 'NVIDIA GeForce RTX 5090 Laptop GPU, 24463, 21851, 621.47\n' }),
    });
    assert.equal(gpu.available, true);
    assert.equal(gpu.primary.totalMiB, 24463);
    assert.equal(gpu.recommendation.tier, '24GB+');
    assert.equal(gpu.recommendation.hashcatGpu, true);
    assert.equal(recommendLocalModelTier(8192, 7000).tier, '8GB');
    assert.equal(recommendLocalModelTier(0, 0).hashcatGpu, false);

    // Loopback vs external proxy parsing (never leaks external host or credentials)
    assert.deepEqual(parseWindowsProxyServer('http=127.0.0.1:7897;https=127.0.0.1:7897'), {
        host: '127.0.0.1', port: 7897, isLoopback: true, display: '127.0.0.1:7897',
    });
    const ext = parseWindowsProxyServer('http://alice:secret@corp-proxy.internal:8080');
    assert.equal(ext.isLoopback, false);
    assert.equal(ext.display, '<external-proxy>:8080');

    const mismatch = await probeWslNetworkProxy({
        platform: 'win32',
        execFileImpl: async () => ({ stdout: '    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    127.0.0.1:7897\n' }),
        existsSync: () => true,
        readFileImpl: () => '[wsl2]\nmemory=8GB\n',
        wslConfigPath: path.join(scratch, '.wslconfig'),
    });
    assert.equal(mismatch.proxyMismatch, true);
    assert.equal(mismatch.networkingMode, 'nat');
    assert.match(mismatch.natExportCmd, /7897/);
    assert.match(mismatch.mirroredSnippet, /networkingMode=mirrored/);

    const mirrored = await probeWslNetworkProxy({
        platform: 'win32',
        execFileImpl: async () => ({ stdout: '    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    127.0.0.1:7897\n' }),
        existsSync: () => true,
        readFileImpl: () => '[wsl2]\nnetworkingMode=mirrored\nautoProxy=true\n',
        wslConfigPath: path.join(scratch, '.wslconfig'),
    });
    assert.equal(mirrored.proxyMismatch, false);
    assert.equal(mirrored.networkingMode, 'mirrored');

    const snap = await collectEnvCockpitSnapshot({
        cfg: {},
        refreshWsl: false,
        deps: {
            resolveForensicsTools: () => [],
            readWslEnvCache: () => null,
            probePort: async () => false,
            probeGpu: async () => gpu,
            probeWslProxy: async () => mismatch,
        },
    });
    assert.equal(snap.gpu.primary.name, 'NVIDIA GeForce RTX 5090 Laptop GPU');
    assert.equal(snap.wslProxy.proxyMismatch, true);
});

test('2.35.0 codec-lab performs multi-layer magic peel, JWT decode, single-byte XOR bruteforce, timestamps, and Web Crypto SHA digests', async () => {
    // 3-layer onion: plain -> Hex -> Base64 -> URL-encode
    const flag = 'flag{zero_llm_codec_2350}';
    const onion = encodeURIComponent(encodeBase64Utf8(encodeHexUtf8(flag)));
    const peeled = magicPeel(onion);
    assert.equal(peeled.final, flag);
    assert.equal(peeled.hasFlag, true);
    assert.ok(peeled.steps.length >= 2);

    // JWT offline decode + alg=none warning
    const b64u = (obj) => encodeBase64Utf8(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const hdr = b64u({ alg: 'none', typ: 'JWT', kid: '../../etc/passwd' });
    const pay = b64u({ sub: 'admin', exp: 1600000000 });
    const jwt = decodeJwt(`${hdr}.${pay}.`);
    assert.ok(jwt);
    assert.equal(jwt.alg, 'none');
    assert.equal(jwt.expired, true);
    assert.ok(jwt.warnings.length >= 2);

    // Single-byte XOR bruteforce on hex-encoded ciphertext (key = 0x42)
    const pt = 'flag{xor_fast_local}';
    const ctHex = [...Buffer.from(pt, 'utf8')].map(b => (b ^ 0x42).toString(16).padStart(2, '0')).join('');
    const xorHits = singleByteXorBruteforce(ctHex, { topN: 3 });
    assert.equal(xorHits[0].keyHex, '0x42');
    assert.equal(xorHits[0].text, pt);

    // ROT13, Timestamp, and SHA-256
    assert.equal(rot13('synt{uryyb}'), 'flag{hello}');
    const ts = parseTimestamp('1700000000');
    assert.equal(ts.kind, 'unix-seconds');
    assert.equal(ts.iso, '2023-11-14T22:13:20.000Z');
    const hashes = await digestAllHashes('abc');
    assert.equal(hashes['SHA-256'], 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('2.35.0 input-triage recognizes JWT, Base64 flags, TCP nc targets, Web URLs, hashes, CVEs, and Win/WSL paths without false positives', () => {
    const hdr = encodeBase64Utf8(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).replace(/=+$/, '');
    const pay = encodeBase64Utf8(JSON.stringify({ sub: 'alice' })).replace(/=+$/, '');
    assert.equal(detectInputArtifact(`${hdr}.${pay}.sig123`).kind, 'jwt');

    const b64Flag = detectInputArtifact(encodeBase64Utf8('flag{instant_preview}'));
    assert.equal(b64Flag.kind, 'encoded');
    assert.equal(b64Flag.decoded, 'flag{instant_preview}');
    assert.match(b64Flag.badge, /秒解 Flag/);

    assert.equal(detectInputArtifact('nc 10.10.1.5 31337').kind, 'tcp-target');
    assert.equal(detectInputArtifact('http://10.10.1.5:8080/login').kind, 'web-target');
    assert.equal(detectInputArtifact('5d41402abc4b2a76b9719d911017c592').kind, 'hash');
    assert.equal(detectInputArtifact('分析一下 CVE-2025-48384 的利用链').kind, 'cve');
    const winPath = detectInputArtifact('D:\\ctf\\pwn.elf');
    assert.equal(winPath.kind, 'path');
    assert.equal(winPath.actions[0].value, '/mnt/d/ctf/pwn.elf');

    // Ordinary prose & slash commands stay quiet
    assert.equal(detectInputArtifact('/codec abc'), null);
    assert.equal(detectInputArtifact('帮我把这个函数重构一下'), null);
    assert.equal(detectInputArtifact('hi'), null);
});

test('2.35.0 /codec workbench and inputTriageEl are wired into composer and main desktop entry points', () => {
    const renMain = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'main.js'), 'utf8');
    const composer = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'composer.js'), 'utf8');
    const layout = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'composer-layout.js'), 'utf8');

    assert.match(renMain, /openCodecModal/);
    assert.match(renMain, /cmd\[1\] === 'codec'/);
    assert.match(composer, /renderInputTriageBar/);
    assert.match(composer, /'\/codec '/);
    assert.match(layout, /editor\.inputTriageEl/);
    assert.match(layout, /editor\.attsEl, editor\.attachmentStatus, ta, bar/);
});
