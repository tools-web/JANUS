import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2340-'));
process.env.SOLO_HOME = path.join(scratch, 'solo-home');
fs.mkdirSync(process.env.SOLO_HOME, { recursive: true });
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const {
    WSL_TOOLS,
    convertWindowsWslPath,
    findWslToolFallback,
    refreshWslEnv,
    wslSummary,
} = await import('../src/wsl-env.js');
const {
    collectEnvCockpitSnapshot,
    discoverLocalReverseMcps,
    validateLocalBridgeConfig,
} = await import('../src/env-cockpit.js');
const { makeShellTool } = await import('../src/tools/bash.js');
const { classifyAttachmentTriage } = await import('../desktop/renderer/src/attachment-triage.js');

test('2.34.0 WSL env probe captures ~/.local/bin paths, Pwn/RE binaries, path conversion, and zero-cost command fallback', async () => {
    for (const needed of ['patchelf', 'ROPgadget', 'one_gadget', 'seccomp-tools', 'readelf', 'objdump', 'uv', 'mdb-mcp']) {
        assert.ok(WSL_TOOLS.includes(needed), `WSL_TOOLS should include ${needed}`);
    }

    const runImpl = async (args) => {
        if (args[0] === '-l')
            return '  NAME            STATE           VERSION\n* Ubuntu-24.04    Running         2\n';
        assert.match(args.at(-1), /\$HOME\/\.local\/bin/);
        return [
            'gdb', '__WSL_PATH__=gdb=/usr/bin/gdb',
            'checksec', '__WSL_PATH__=checksec=/usr/local/bin/checksec',
            'ROPgadget', '__WSL_PATH__=ROPgadget=/usr/local/bin/ROPgadget',
            'uv', '__WSL_PATH__=uv=/home/alice/.local/bin/uv',
            'mdb-mcp', '__WSL_PATH__=mdb-mcp=/home/alice/.local/bin/mdb-mcp',
            '__WSL_LOCAL_BIN__=42',
            '__WSL_PY__=3.12.3:pwn,angr,z3',
        ].join('\n');
    };
    const cache = await refreshWslEnv({ force: true, runImpl, platform: 'win32', env: {} });
    assert.equal(cache.localBinCount, 42);
    assert.equal(cache.toolPaths['mdb-mcp'], '/home/alice/.local/bin/mdb-mcp');
    assert.ok(cache.tools.includes('ROPgadget'));
    assert.ok(cache.tools.includes('uv'));
    const summary = wslSummary(cache);
    assert.match(summary, /User-bin WSL tools \(uv, mdb-mcp\)/);

    // Bidirectional path conversion
    assert.equal(convertWindowsWslPath('D:\\work\\chal.elf').converted, '/mnt/d/work/chal.elf');
    assert.equal(convertWindowsWslPath('/mnt/d/work/chal.elf').converted, 'D:\\work\\chal.elf');
    assert.equal(convertWindowsWslPath('\\\\wsl.localhost\\Ubuntu-24.04\\home\\alice\\exp.py').converted, '/home/alice/exp.py');
    assert.equal(convertWindowsWslPath('/home/alice/exp.py', 'Ubuntu-24.04').converted, '\\\\wsl.localhost\\Ubuntu-24.04\\home\\alice\\exp.py');

    // Fallback matching for missing Windows commands
    const hitStd = findWslToolFallback('cd ./chal && ropgadget --binary a.out', cache);
    assert.ok(hitStd);
    assert.equal(hitStd.tool, 'ROPgadget');
    assert.equal(hitStd.invokeCmd, 'wsl ROPgadget');

    const hitLocal = findWslToolFallback('FOO=1 uv --version', cache);
    assert.ok(hitLocal);
    assert.equal(hitLocal.tool, 'uv');
    assert.equal(hitLocal.invokeCmd, 'wsl -d Ubuntu-24.04 -- /home/alice/.local/bin/uv');

    assert.equal(findWslToolFallback('wsl checksec a.out', cache), null);
    assert.equal(findWslToolFallback('nonexistent_xyz_tool --help', cache), null);
});

test('2.34.0 Bash surfaces WSL fallback guidance when a missing Windows command is cached in WSL', async () => {
    fs.writeFileSync(path.join(process.env.SOLO_HOME, 'wsl-env.json'), JSON.stringify({
        at: Date.now(),
        distros: [{ name: 'Ubuntu-24.04', state: 'Running', version: 2, isDefault: true }],
        tools: ['checksec', 'gdb'],
        toolPaths: { checksec: '/usr/local/bin/checksec', gdb: '/usr/bin/gdb' },
    }), 'utf8');
    const fakeHost = {
        kind: 'local',
        platform: 'win32',
        shell: { kind: 'bash', desc: 'Git Bash' },
        path,
        tmpDir: async () => scratch,
        writeFile: async (f, s) => fs.writeFileSync(f, s),
        run: async (cmd) => ({
            code: 127,
            all: Buffer.from(`bash: ${cmd.split(' ')[0]}: command not found\n`, 'utf8'),
            timedOut: false,
            aborted: false,
            overflow: false,
            lost: false,
            signal: null,
        }),
    };
    const bash = makeShellTool(fakeHost, scratch, { localUtilities: false });
    const ui = new Proxy({}, { get: () => () => {} });
    const res = await bash.run({ command: 'checksec --file=chal.elf' }, { cwd: scratch, signal: new AbortController().signal, ui });
    assert.equal(res.isError, true);
    assert.match(res.content, /\[WSL Fallback\].*checksec.*wsl checksec/);
    assert.match(res.display, /WSL\(Ubuntu-24\.04\) 可用/);

    const miss = await bash.run({ command: 'totally_missing_cmd_999' }, { cwd: scratch, signal: new AbortController().signal, ui });
    assert.doesNotMatch(miss.content, /\[WSL Fallback\]/);
});

test('2.34.0 env-cockpit discovers local reverse/debug MCPs, validates loopback/wsl safety, and never cold-starts WSL by default', async () => {
    const fakeGhidra = path.join(scratch, 'ghidra_12');
    const fakeIda = path.join(scratch, 'ida_83');
    fs.mkdirSync(path.join(fakeGhidra, 'support'), { recursive: true });
    fs.mkdirSync(path.join(fakeGhidra, 'Extensions', 'Ghidra'), { recursive: true });
    fs.writeFileSync(path.join(fakeGhidra, 'Extensions', 'Ghidra', 'GhidraMCP-2.0.zip'), 'zip');
    fs.mkdirSync(path.join(fakeIda, 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(fakeIda, 'plugins', 'ida_mcp.py'), '# plugin');

    const wslCache = {
        distros: [{ name: 'Ubuntu-24.04', state: 'Running', version: 2, isDefault: true }],
        tools: ['gdb', 'mdb-mcp', 'checksec', 'ROPgadget', 'uv', 'vol', 'binwalk', 'tshark', 'sqlmap', 'patchelf'],
        toolPaths: { 'mdb-mcp': '/home/alice/.local/bin/mdb-mcp', uv: '/home/alice/.local/bin/uv' },
        localBinCount: 15,
        toolsAt: Date.now(),
        wslPy: { version: '3.12.3', libs: ['pwn', 'z3'] },
    };
    const tools = [
        { id: 'ghidra', label: 'Ghidra', category: 'reverse', found: true, path: path.join(fakeGhidra, 'support', 'analyzeHeadless.bat') },
        { id: 'ida', label: 'IDA Pro', category: 'reverse', found: true, path: path.join(fakeIda, 'idat64.exe') },
        { id: 'nuclei', label: 'Nuclei', category: 'web', found: true, path: 'D:\\Tools\\nuclei.exe' },
        { id: 'tshark', label: 'TShark', category: 'traffic', found: false, path: '' },
    ];

    const mcps = await discoverLocalReverseMcps({
        wslCache,
        tools,
        existingMcpServers: { 'ghidra-mcp': { type: 'sse', url: 'http://127.0.0.1:8080/sse' } },
        probePort: async (port) => port === 13337,
    });
    const byId = Object.fromEntries(mcps.map(m => [m.id, m]));
    assert.equal(byId['gdb-mdb-mcp'].status, 'ready');
    assert.deepEqual(byId['gdb-mdb-mcp'].suggestedConfig, { command: 'wsl.exe', args: ['-d', 'Ubuntu-24.04', '--', '/home/alice/.local/bin/mdb-mcp'] });
    assert.equal(byId['ghidra-mcp'].status, 'installed_idle');
    assert.equal(byId['ghidra-mcp'].configured, true);
    assert.equal(byId['ida-pro-mcp'].status, 'live');
    assert.equal(byId['ida-pro-mcp'].suggestedConfig.url, 'http://127.0.0.1:13337/mcp');

    // Strict safety validation on bridge config writes
    assert.deepEqual(validateLocalBridgeConfig('gdb-mdb-mcp', byId['gdb-mdb-mcp'].suggestedConfig), byId['gdb-mdb-mcp'].suggestedConfig);
    assert.deepEqual(validateLocalBridgeConfig('ghidra-mcp', { type: 'sse', url: 'http://127.0.0.1:8080/sse' }), { type: 'sse', url: 'http://127.0.0.1:8080/sse' });
    assert.throws(() => validateLocalBridgeConfig('ghidra-mcp', { type: 'http', url: 'http://10.0.0.5:8080/mcp' }), /回环/);
    assert.throws(() => validateLocalBridgeConfig('ida-pro-mcp', { type: 'http', url: 'https://evil.example/mcp' }), /http:\/\//);
    assert.throws(() => validateLocalBridgeConfig('ida-pro-mcp', { type: 'http', url: 'http://user:pass@127.0.0.1:13337/mcp' }), /凭据/);
    assert.throws(() => validateLocalBridgeConfig('gdb-mdb-mcp', { command: 'cmd.exe', args: ['/c', 'calc'] }), /wsl\.exe/);
    assert.throws(() => validateLocalBridgeConfig('gdb-mdb-mcp', { command: 'wsl.exe', args: ['-d', 'Ubuntu-24.04', '--', '/home/alice/../etc/passwd'] }), /非法/);
    assert.throws(() => validateLocalBridgeConfig('arbitrary-mcp', { type: 'http', url: 'http://127.0.0.1:9999' }), /不支持/);

    // Snapshot respects refreshWsl=false (never invokes refreshWslEnv)
    let refreshCalled = 0;
    const snap = await collectEnvCockpitSnapshot({
        cfg: {},
        refreshWsl: false,
        deps: {
            resolveForensicsTools: () => tools,
            readWslEnvCache: () => wslCache,
            refreshWslEnv: async () => { refreshCalled++; return wslCache; },
            probePort: async () => false,
        },
    });
    assert.equal(refreshCalled, 0);
    assert.equal(snap.windows.ready, 3);
    assert.equal(snap.windows.total, 4);
    assert.equal(snap.windows.domains.length, 4);
    assert.ok(snap.readinessScore >= 0 && snap.readinessScore <= 100);
});

test('2.34.0 attachment-triage classifies security/reverse/forensics files accurately and ignores images', () => {
    const jar = classifyAttachmentTriage([{ name: 'spring-demo.jar' }]);
    assert.equal(jar.primaryId, 'java-archive');
    assert.ok(jar.chips.some(c => c.label.includes('MCP')));

    const elf = classifyAttachmentTriage([{ path: 'D:\\ctf\\pwn_chal.elf' }]);
    assert.equal(elf.primaryId, 'binary-elf-pe');
    assert.ok(elf.chips.some(c => c.label.includes('checksec')));

    const pcap = classifyAttachmentTriage([{ name: 'capture.pcapng' }]);
    assert.equal(pcap.primaryId, 'pcap-traffic');

    const mem = classifyAttachmentTriage([{ name: 'host.vmem' }]);
    assert.equal(mem.primaryId, 'forensics-image');

    const multi = classifyAttachmentTriage([{ name: 'app.apk' }, { name: 'dump.pcap' }, { name: 'secret.zip' }]);
    assert.ok(multi.chips.length <= 3, 'chip strip stays compact (<=3)');

    // Images are left for v2.29.0 OCR button; ordinary text files yield null
    assert.equal(classifyAttachmentTriage([{ name: 'shot.png', image: { media_type: 'image/png', data: 'x' } }]), null);
    assert.equal(classifyAttachmentTriage([{ name: 'notes.txt' }]), null);
});

test('2.34.0 /env workbench, IPCs, and attachment triage strip are wired into desktop entry points', () => {
    const mainMain = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'main', 'main.js'), 'utf8');
    const renMain = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'main.js'), 'utf8');
    const composer = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'composer.js'), 'utf8');
    const layout = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'composer-layout.js'), 'utf8');

    assert.match(mainMain, /'envCockpit\.snapshot'/);
    assert.match(mainMain, /'envCockpit\.convertPath'/);
    assert.match(mainMain, /'envCockpit\.wireMcp'/);
    assert.match(renMain, /openEnvCockpitModal/);
    assert.match(renMain, /cmd\[1\] === 'env'/);
    assert.match(composer, /renderAttachmentTriageBar/);
    assert.match(composer, /'\/env '/);
    assert.match(layout, /editor\.triageBarEl/);
});
