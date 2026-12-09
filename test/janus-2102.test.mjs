// 2.10.2：停下的搜索不再报“没匹配”、语法自检不再误报超时、结束 JANUS 自己先问、测试不再往系统临时目录留垃圾、知识库收回放错位置的工具
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';

const app = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2102-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { LocalHost } = await import('../src/host.js');
const { makeSearchTools, SEARCH_STOPPED } = await import('../src/tools/search.js');
const { syntaxProblem } = await import('../src/tools/check.js');
const { selfKillReason, dangerReason, SELF_KILL_REASON } = await import('../src/permissions.js');

const proj = path.join(scratch, 'proj');
fs.mkdirSync(proj, { recursive: true });
fs.writeFileSync(path.join(proj, 'a.txt'), 'hello needle\n');
const ctx = signal => ({ cwd: proj, signal: signal ?? new AbortController().signal, ui: { toolProgress() {} }, readState: new Map(), readCache: new Map() });
const tool = (host, name) => makeSearchTools(host).find(t => t.name === name);

/** 本机主机，但“ripgrep”换成一个永远不结束的进程——模拟大目录里搜到一半 */
class StuckRgHost extends LocalHost {
    get hasRg() { return true; }
    exec(file, args, o) {
        return super.exec(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], o);
    }
}
const stopAfter = ms => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), ms).unref?.();
    return ac.signal;
};

// ───────── 1. 停下的搜索 ─────────

test('the trap: a stopped process exits with code 1 on Windows — the same code ripgrep uses for "no matches"', async () => {
    const r = await new LocalHost().exec(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { signal: stopAfter(200) });
    assert.equal(r.aborted, true);
    if (process.platform === 'win32')
        assert.equal(r.code, 1, 'taskkill /F 结束的进程退出码是 1');
});

test('Grep stopped mid-search reports that it did not finish, never "No matches found"', async () => {
    const grep = tool(new StuckRgHost(), 'Grep');
    await assert.rejects(grep.run({ pattern: 'needle', path: proj }, ctx(stopAfter(200))), e => {
        assert.equal(e.message, SEARCH_STOPPED);
        assert.match(e.message, /NOT a "no matches" answer/);
        return true;
    });
});

test('Glob stopped mid-listing reports that it did not finish, never "No files found"', async () => {
    const glob = tool(new StuckRgHost(), 'Glob');
    await assert.rejects(glob.run({ pattern: '**/*.txt', path: proj }, ctx(stopAfter(200))), e => e.message === SEARCH_STOPPED);
});

test('a search that really finds nothing still says "No matches found" / "No files found"', async () => {
    const host = new LocalHost();
    if (!host.hasRg)
        return;
    const grep = await tool(host, 'Grep').run({ pattern: 'zzz-not-there-2102', path: proj }, ctx());
    assert.match(String(grep.content), /^No matches found/);
    const glob = await tool(host, 'Glob').run({ pattern: '*.nothere', path: proj }, ctx());
    assert.match(String(glob.content), /^No files found/);
});

/** 只实现搜索要用到的那几个方法的远程 / 假主机 */
function fakeHost({ kind = 'local', hasRg = true, exec, run }) {
    const P = kind === 'local' ? path : path.posix;
    return {
        kind, hasRg, rgBin: 'rg', platform: kind === 'local' ? process.platform : 'linux', path: P,
        resolve: (cwd, p) => P.resolve(cwd, p ?? '.'),
        display: (cwd, abs) => abs,
        stat: async () => ({ isDir: true, isFile: false }),
        exec: exec ?? (async () => { throw new Error('no exec'); }),
        run: run ?? (async () => { throw new Error('no run'); }),
    };
}
const res = (o) => ({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), all: Buffer.alloc(0), timedOut: false, aborted: false, ...o });

test('ripgrep killed by a signal (OOM killer, kill -9) is an error, not an empty result', async () => {
    const grep = tool(fakeHost({ exec: async () => res({ code: null, signal: 'SIGKILL' }) }), 'Grep');
    await assert.rejects(grep.run({ pattern: 'needle', path: proj }, ctx()), /ripgrep was terminated \(SIGKILL\).*NOT a "no matches" answer/);
});

test('remote search: a dropped SSH connection is reported, not "No matches found" / "No files found"', async () => {
    const lost = async () => res({ code: null, lost: true, stdout: Buffer.from('src/a.txt:1:needle\n') });
    const grep = tool(fakeHost({ kind: 'ssh', hasRg: false, run: lost }), 'Grep');
    await assert.rejects(grep.run({ pattern: 'needle', path: '/srv/app' }, { ...ctx(), cwd: '/srv/app' }), /connection to the server dropped/);
    const glob = tool(fakeHost({ kind: 'ssh', hasRg: false, run: lost }), 'Glob');
    await assert.rejects(glob.run({ pattern: '**/*.txt', path: '/srv/app' }, { ...ctx(), cwd: '/srv/app' }), /connection to the server dropped/);
});

// ───────── 2. 改完文件后的语法自检 ─────────

let hostSeq = 0;
/** 假主机：解释器探测一律成功，检查命令交给 onCheck */
function checkHost(onCheck) {
    return {
        id: `fake-check-2102-${++hostSeq}`, kind: 'local', platform: 'win32', home: 'C:\\', path: path.win32,
        exec: async (cmd, args, o) => ((args.includes('--version') || args.includes('exit 0')) ? res({ code: 0 }) : onCheck(cmd, args, o)),
    };
}

test('Python check: an interpreter killed after the 8 s timeout (exit code 1, no output) is not a syntax error', async () => {
    const killed = checkHost(async () => res({ code: 1, timedOut: true }));
    assert.equal(await syntaxProblem(killed, 'C:\\p\\a.py', 'x = 1\n', null), undefined);
    const silent = checkHost(async () => res({ code: 1 }));
    assert.equal(await syntaxProblem(silent, 'C:\\p\\a.py', 'x = 1\n', null), undefined, '退出码 1 却没打印错误位置：不报');
    const real = checkHost(async (cmd, args, o) => res({ code: o.stdin === 'x = (\n' ? 1 : 0, stdout: Buffer.from(o.stdin === 'x = (\n' ? "'(' was never closed (line 1)\n" : '') }));
    assert.equal(await syntaxProblem(real, 'C:\\p\\a.py', 'x = (\n', 'x = 1\n'), "SyntaxError: '(' was never closed (line 1)");
});

test('PowerShell check: a timed-out parser run is not reported; a real parse error still is', async () => {
    const killed = checkHost(async () => res({ code: 1, timedOut: true, stdout: Buffer.from('partial') }));
    assert.equal(await syntaxProblem(killed, 'C:\\p\\a.ps1', 'Write-Host hi\n', null), undefined);
    const real = checkHost(async () => res({ code: 1, stdout: Buffer.from('Missing closing "}" in statement block (line 3)\n') }));
    assert.equal(await syntaxProblem(real, 'C:\\p\\b.ps1', 'if ($a) {\n', null), 'PowerShell: Missing closing "}" in statement block (line 3)');
});

// ───────── 3. 结束 JANUS 自己之前先问 ─────────

const self = { selfImage: 'C:/Apps/JANUS/JANUS.exe', selfPids: [4242] };

test('killing JANUS itself by name or pid is flagged before it runs', () => {
    for (const c of [
        'taskkill /F /IM JANUS.exe', 'taskkill /im janus.exe /t /f', 'cmd /c taskkill /F /IM "JANUS.exe"', 'taskkill /IM JAN* /F', 'taskkill /F /PID 4242',
        'Stop-Process -Name JANUS -Force', 'powershell -NoProfile -Command "Stop-Process -Name JANUS"', 'Stop-Process -Name node,JANUS', 'spps -n janus',
        'Stop-Process -Id 4242', 'Stop-Process 4242', 'kill -9 4242', 'kill 4242', 'Get-Process JANUS | Stop-Process -Force',
        'gps -Name JANUS -ErrorAction SilentlyContinue | kill', 'pkill -f JANUS', 'killall JANUS.exe', 'wmic process where name="JANUS.exe" delete',
        `wmic process where "name='JANUS.exe'" call terminate`, 'echo hi && taskkill /F /IM JANUS.exe',
    ])
        assert.equal(selfKillReason(c, self), SELF_KILL_REASON, c);
});

test('killing other processes, or only looking at JANUS, is not flagged', () => {
    for (const c of [
        'taskkill /F /IM node.exe', 'taskkill /F /IM python.exe /T', 'taskkill /F /PID 4243', 'tasklist /FI "IMAGENAME eq JANUS.exe"', 'Get-Process JANUS',
        'Stop-Process -Name JANUS-helper', 'kill -9 42420', 'kill %1', 'pkill -f node', 'taskkill /IM JANUS-helper.exe', 'ps aux | grep JANUS',
        'Get-Process | Sort-Object CPU', 'wmic process list brief', 'git log --grep kill',
    ])
        assert.equal(selfKillReason(c, self), undefined, c);
});

test('the self-kill check feeds the normal danger confirmation, and stays off without a known self', () => {
    assert.equal(dangerReason('taskkill /F /IM JANUS.exe', { ...self, cwd: 'C:/proj' }), SELF_KILL_REASON);
    assert.equal(dangerReason('taskkill /F /IM JANUS.exe', { cwd: 'C:/proj' }), undefined, '没给 selfImage（远程主机 / 非桌面端）不判');
    assert.equal(selfKillReason('kill -9 4242', {}), undefined);
    // 只有桌面端（Electron）才把自己的 exe 带进去；node --test 里 execPath 是 node.exe，不能把“结束 node”当成结束自己
    const agentSrc = fs.readFileSync(path.join(app, 'src', 'agent.js'), 'utf8');
    assert.match(agentSrc, /selfImage: process\.versions\.electron \? process\.execPath : undefined, selfPids: \[process\.pid\]/);
});

// ───────── 4. 测试不再往系统临时目录留垃圾 ─────────

const helper = path.join(app, 'test', 'helpers', 'tmpdir.mjs');

test('tmpDir() directories are removed when the test process exits', { skip: !fs.existsSync(helper) && '公开仓库没有 test/helpers' }, () => {
    const code = `import fs from 'node:fs';
const { tmpDir } = await import(${JSON.stringify(pathToFileURL(helper).href)});
const d = tmpDir('janus-2102-probe-');
fs.mkdirSync(d + '/sub'); fs.writeFileSync(d + '/sub/x.txt', 'x');
console.log(d);`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const dir = r.stdout.trim().split('\n').at(-1);
    assert.ok(dir.includes('janus-2102-probe-'), dir);
    assert.equal(fs.existsSync(dir), false, '进程退出时删掉了');
});

test('every test file that makes a temp dir also cleans it up', { skip: !fs.existsSync(helper) && '公开仓库没有 test/helpers' }, () => {
    const dir = path.join(app, 'test');
    const offenders = [];
    for (const f of fs.readdirSync(dir).filter(f => /\.(test|browser)\.mjs$/.test(f))) {
        const src = fs.readFileSync(path.join(dir, f), 'utf8');
        if (/\bmkdtemp(?:Sync)?\(/.test(src) && !/rmSync\(|\.rm\(|rimraf|rmdirSync|\btmpDir\(/.test(src))
            offenders.push(f);
    }
    assert.deepEqual(offenders, [], '建了临时目录却从不删：改用 helpers/tmpdir.mjs 的 tmpDir()，或在 after() 里 rmSync');
});

const gate = path.join(app, 'scripts', 'build-public-installer.ps1');

test('the build gate runs the suite with its own TEMP and removes it afterwards', { skip: !fs.existsSync(gate) && '公开仓库没有 scripts/' }, () => {
    const src = fs.readFileSync(gate, 'utf8');
    const at = src.indexOf("& node --test --test-reporter=spec");
    assert.ok(at > 0);
    const before = src.slice(0, at), rest = src.slice(at);
    assert.match(before, /\$env:TEMP = \$testTemp; \$env:TMP = \$testTemp/, '跑测试前把 TEMP / TMP 指到专用目录');
    assert.match(rest, /finally \{[\s\S]*?\$env:TEMP = \$oldTemp; \$env:TMP = \$oldTmp[\s\S]*?Remove-Item -LiteralPath \$testTemp -Recurse -Force/, '无论成败都恢复并删掉');
});

// ───────── 5. 知识库：放错位置的工具收回来并能查到 ─────────

const kb = path.join(app, '..', '..', 'portable-data', 'skills', 'ctf-kb');

test('KB ships win_pe_mem_oracle_gf2.py and SKILL.md points to it', { skip: !fs.existsSync(kb) && '没有便携知识库（公开仓库）' }, () => {
    const tool = fs.readFileSync(path.join(kb, 'tools', 'win_pe_mem_oracle_gf2.py'), 'utf8');
    assert.match(tool, /GF\(2\)/);
    assert.doesNotMatch(tool, /[A-Za-z]:\\Users\\|\/home\/|\/Users\//, '不带个人路径');
    const skill = fs.readFileSync(path.join(kb, 'SKILL.md'), 'utf8');
    assert.match(skill, /#### 97\. Windows PE 定长校验器[\s\S]*?`win_pe_mem_oracle_gf2\.py /);
});
