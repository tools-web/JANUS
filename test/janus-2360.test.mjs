import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2360-'));
process.env.SOLO_HOME = path.join(scratch, 'solo-home');
fs.mkdirSync(process.env.SOLO_HOME, { recursive: true });
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const {
    buildCapabilitySnapshot,
    filterCapabilitiesByDomain,
    isSnapshotStale,
} = await import('../src/capability-fusion.js');
const { makeLocalCapabilitiesTool } = await import('../src/tools/capabilities.js');
const {
    auditEvidenceManifest,
    buildHarnessRunSpec,
    buildMutekiHandoff,
    validateMutekiHandoff,
} = await import('../src/muteki-bridge.js');
const { makeMutekiBridgeTool } = await import('../src/tools/muteki.js');
const { collectEnvCockpitSnapshot } = await import('../src/env-cockpit.js');
const {
    analyzeEntropyAndStats,
    atbash,
    caesarBruteforce,
    decodeBase58Smart,
    decodeBase85Smart,
    decodeMorseSmart,
    encodeBase58Utf8,
    encodeMorse,
    magicPeel,
    railFenceBruteforce,
    railFenceDecrypt,
    repeatingKeyXor,
} = await import('../desktop/renderer/src/codec-lab.js');
const { detectInputArtifact, redactInputSecrets } = await import('../desktop/renderer/src/input-triage.js');

test('2.36.0 CapabilityFusion & LocalCapabilities support domain filtering, staleness checks, and live fallback', async () => {
    const snap = buildCapabilitySnapshot({
        platform: 'win32',
        wsl: { at: Date.now(), distros: [{ name: 'Ubuntu-24.04', state: 'Running', version: 2, isDefault: true }], tools: ['gdb', 'tshark'] },
        windowsTools: [
            { id: 'ghidra', label: 'Ghidra', domain: 'reverse', found: true },
            { id: 'nuclei', label: 'Nuclei', domain: 'web', found: true },
            { id: 'vol', label: 'Volatility', domain: 'memory', found: false },
            { id: 'git', label: 'Git', domain: 'dev', found: true },
        ],
        muteki: { configured: true, enabled: true, available: false, baseUrl: 'http://127.0.0.1:8100', reason: 'offline' },
    });
    assert.equal(snap.version, 2);
    assert.equal(snap.muteki.configured, true);
    assert.equal(isSnapshotStale(snap, 60_000, snap.at + 5000), false);
    assert.equal(isSnapshotStale(snap, 60_000, snap.at + 120_000), true);

    const secView = filterCapabilitiesByDomain(snap, 'attack-defense');
    assert.equal(secView.ready, 2);
    assert.equal(secView.total, 2);
    const dfirWithMissing = filterCapabilitiesByDomain(snap, 'forensics', { includeMissing: true });
    assert.equal(dfirWithMissing.ready, 0);
    assert.equal(dfirWithMissing.total, 1);

    // LocalCapabilities tool works even when cache file does not exist yet (live-fallback) and rejects unknown args
    const tool = makeLocalCapabilitiesTool({ platform: 'win32' });
    const res = await tool.run({ domain: 'attack-defense' });
    const parsed = JSON.parse(res.content);
    assert.equal(parsed.source, 'live-fallback');
    assert.equal(parsed.domainView.domain, 'attack-defense');
    await assert.rejects(() => tool.run({ badArg: 1 }), /Unexpected LocalCapabilities parameter/);
});

test('2.36.0 MutekiBridge validates schema invariants, blocks secret leakage, audits evidence SHA-256, and generates Harness specs', async () => {
    const clean = buildMutekiHandoff({ domain: 'dfir', goal: 'inspect supplied disk image', runId: 'run-2360' }, {});
    const okReport = validateMutekiHandoff(clean);
    assert.equal(okReport.valid, true);
    assert.equal(okReport.errors.length, 0);
    assert.equal(okReport.summary.runId, 'run-2360');

    // Tampered invariants and leaked credentials are rejected deterministically
    const bad = structuredClone(clean);
    bad.evidence.appendOnly = false;
    bad.policy.destructiveActions = 'auto-approve';
    bad.goal = 'use token sk-ant-api03-1234567890abcdefghijklmnop for run';
    const badReport = validateMutekiHandoff(bad);
    assert.equal(badReport.valid, false);
    assert.ok(badReport.errors.some(e => e.includes('appendOnly')));
    assert.ok(badReport.errors.some(e => e.includes('approval-required')));
    assert.ok(badReport.errors.some(e => e.includes('API Secret Key')));

    // Embedded URL credentials rejected
    const urlLeak = structuredClone(clean);
    urlLeak.transport.baseUrl = 'http://admin:secretpass@127.0.0.1:8100';
    assert.equal(validateMutekiHandoff(urlLeak).valid, false);

    // MutekiBridge tool validate action
    const bridgeTool = makeMutekiBridgeTool();
    const valRes = await bridgeTool.run({ action: 'validate', manifest: clean });
    assert.match(valRes.display, /校验通过/);
    assert.equal(JSON.parse(valRes.content).valid, true);

    // Read-only evidence bundle SHA-256 audit
    const evDir = path.join(scratch, 'evidence-case');
    fs.mkdirSync(path.join(evDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(evDir, 'a.txt'), 'alpha\n', 'utf8');
    fs.writeFileSync(path.join(evDir, 'sub', 'b.bin'), Buffer.from([1, 2, 3, 4]));
    const audit1 = auditEvidenceManifest(evDir);
    const audit2 = auditEvidenceManifest(evDir);
    assert.equal(audit1.fileCount, 2);
    assert.equal(audit1.bundleSha256, audit2.bundleSha256);
    assert.equal(audit1.entries[0].path, 'a.txt');
    assert.match(audit1.entries[0].sha256, /^[0-9a-f]{64}$/);

    // Harness spec & cockpit snapshot integration
    const spec = buildHarnessRunSpec({ version: '2.36.0', domain: 'forensics', enableMuteki: true });
    assert.equal(spec.imageTag, 'janus-harness:2.36.0');
    assert.match(spec.buildCmd, /Dockerfile\.harness/);
    assert.ok(spec.envKeys.includes('MUTEKI_ENABLE'));

    const snap = await collectEnvCockpitSnapshot({
        cfg: {},
        refreshWsl: false,
        deps: {
            resolveForensicsTools: () => [],
            readWslEnvCache: () => null,
            probePort: async () => false,
            probeGpu: async () => ({ available: false, gpus: [] }),
            probeWslProxy: async () => ({ applicable: false }),
            inspectMuteki: async () => ({ configured: false, enabled: false, available: false, reason: 'unconfigured' }),
        },
    });
    assert.equal(snap.muteki.configured, false);
    assert.equal(snap.harness.version, '2.36.0');
    assert.ok(Object.hasOwn(snap, 'capabilities'));
});

test('2.36.0 codec-lab v2 handles Base58, ASCII85, Morse, Atbash, Caesar, Rail Fence, Multi-byte XOR, and Shannon entropy', () => {
    // Base58 roundtrip & magicPeel
    const b58 = encodeBase58Utf8('flag{base58_clean_2360}');
    assert.equal(decodeBase58Smart(b58).text, 'flag{base58_clean_2360}');
    assert.equal(magicPeel(b58).final, 'flag{base58_clean_2360}');

    // ASCII85 (<~...~>) for "flag{a85}" -> <~7W36f@qT8kB~> check with standard "Man " = "9jqo^"
    assert.equal(decodeBase85Smart('<~9jqo^~>').text, 'Man ');
    assert.equal(magicPeel('<~9jqo^~>').final, 'Man ');

    // Morse encode/decode & magicPeel
    const morse = encodeMorse('FLAG TEST');
    assert.equal(decodeMorseSmart(morse), 'FLAG TEST');
    assert.equal(magicPeel(morse).final, 'FLAG TEST');

    // Atbash & Caesar 25-shift
    assert.equal(atbash('uozt{gvhg}'), 'flag{test}');
    const caesarHits = caesarBruteforce('iodj{fdhvdu_2360}', { topN: 3 });
    assert.equal(caesarHits[0].text, 'flag{caesar_2360}');

    // Rail Fence (3 rails of "WEAREDISCOVERED" -> "WECRUOERDSOEERNTNEAIVDAC" classic check)
    assert.equal(railFenceDecrypt('WECRLTEERDSOEEFEAOCAIVDEN', 3), 'WEAREDISCOVEREDFLEEATONCE');
    const railHits = railFenceBruteforce('WECRLTEERDSOEEFEAOCAIVDEN', { minRails: 2, maxRails: 5, topN: 5 });
    assert.ok(railHits.some(h => h.rails === 3 && h.text === 'WEAREDISCOVEREDFLEEATONCE'));

    // Multi-byte repeating XOR (ASCII key and 0x hex key)
    const pt = 'flag{multi_xor_2360}';
    const enc = repeatingKeyXor(pt, 'key');
    assert.ok(enc && enc.hex.length === pt.length * 2);
    const dec = repeatingKeyXor(enc.hex, 'key');
    assert.equal(dec.text, pt);
    const decHexKey = repeatingKeyXor(enc.hex, '0x6b6579');
    assert.equal(decHexKey.text, pt);

    // Shannon entropy & stats
    const low = analyzeEntropyAndStats('aaaaaaaaaaaaaaa');
    assert.equal(low.shannonEntropy, 0);
    const hexStats = analyzeEntropyAndStats('deadbeefcafebabe0123456789abcdef');
    assert.match(hexStats.verdict, /十六进制/);
    const high = analyzeEntropyAndStats('aB3$kL9!mN2@pQ7#rS5%tU8^vW1&xY4*zZ6(0)+=-_[]{}<>/?;:|~`');
    assert.ok(high.shannonEntropy > 5.5);
});

test('2.36.0 input-triage v2 guards pasted secrets with 1-click redaction and detects cURL, raw HTTP, SSH, and shellcode bytes', () => {
    const leaked = '请帮我看这个报错，key 是 sk-ant-api03-1234567890abcdefghijklmnop 谢谢';
    const red = redactInputSecrets(leaked);
    assert.equal(red.changed, true);
    assert.doesNotMatch(red.redacted, /sk-ant-api03/);
    assert.match(red.redacted, /<REDACTED_API_KEY>/);

    const guard = detectInputArtifact(leaked);
    assert.equal(guard.kind, 'pem-secret');
    assert.equal(guard.tone, 'warn');
    assert.equal(guard.actions[0].mode, 'replace');
    assert.doesNotMatch(guard.actions[0].value, /sk-ant-api03/);

    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAtest\n-----END RSA PRIVATE KEY-----';
    assert.equal(detectInputArtifact(pem).kind, 'pem-secret');

    assert.equal(detectInputArtifact("curl -X POST https://target.local/api/login -d 'u=admin'").kind, 'http-raw');
    assert.equal(detectInputArtifact('GET /admin/export?id=1 HTTP/1.1\r\nHost: 10.10.1.5\r\nCookie: sid=abc').kind, 'http-raw');
    assert.equal(detectInputArtifact('ssh -p 2222 ctf@10.10.1.5').kind, 'ssh-target');
    assert.equal(detectInputArtifact('\\x48\\x31\\xc0\\x50\\x48\\x89\\xe2\\x0f\\x05').kind, 'hex-bytes');
    assert.equal(detectInputArtifact('48 31 c0 50 48 89 e2 0f 05').kind, 'hex-bytes');

    // Ordinary questions stay quiet
    assert.equal(detectInputArtifact('帮我解释一下 Linux epoll 的水平触发和边缘触发区别'), null);
});

test('2.36.0 Muteki cockpit tab, IPCs, /muteki command, and codec v2 upgrades are wired into desktop entry points', () => {
    const mainMain = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'main', 'main.js'), 'utf8');
    const renMain = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'main.js'), 'utf8');
    const composer = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'composer.js'), 'utf8');
    const cockpitModal = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'env-cockpit-modal.js'), 'utf8');
    const codecModal = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'codec-modal.js'), 'utf8');

    assert.match(mainMain, /'envCockpit\.mutekiHandoff'/);
    assert.match(mainMain, /'envCockpit\.validateHandoff'/);
    assert.match(mainMain, /'envCockpit\.refreshCapabilities'/);
    assert.match(renMain, /cmd\[1\] === 'muteki'/);
    assert.match(composer, /name: 'muteki'/);
    assert.match(composer, /'\/muteki '/);
    assert.match(cockpitModal, /\['muteki',/);
    assert.match(codecModal, /analyzeEntropyAndStats/);
    assert.match(codecModal, /repeatingKeyXor/);
    assert.match(codecModal, /caesarBruteforce/);
});
