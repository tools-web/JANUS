import test from 'node:test';
import assert from 'node:assert/strict';
import { bindUtilities, configureUtilities, installedUtility, manuallyPrepare, prepareCommand, utilityHeads, utilityStatus } from '../src/utility-runtime.js';
import { utilityCatalog } from '../src/utility-cache.js';

const ids = (cmd, shell = 'bash') => utilityHeads(cmd, shell).map(t => t.id);
const lookup = async () => null;

test('direct calls and pipelines select only executable words', () => {
    assert.deepEqual(ids("cd 'notes & docs' && jq '.items | .[]' file.json | yq -P"), ['jq','yq']);
    assert.deepEqual(ids("echo ok; rg 'total$' . || RG.exe 'docs'"), ['rg','rg']);
    assert.deepEqual(ids("Get-Content x | JQ.exe '.value'; & shfmt x.sh", 'powershell'), ['jq','shfmt']);
    assert.deepEqual(ids('dasel -i json name # | shfmt'), ['dasel']);
    assert.deepEqual(ids("rg 'x' 2>&1 | jq ."), ['rg','jq']);
    assert.deepEqual(ids("echo 'a'';yq' | jq .", 'powershell'), ['jq']);
    assert.deepEqual(ids("echo test \\| jq ."), []);
});

test('the command parser and settings page follow the pinned catalog, including ZIP downloads', async () => {
    const report = await utilityStatus({ PATH: '' }, { lookup, ensure: async () => 'cached.exe' });
    assert.deepEqual(report.tools.map(t => t.id), ['rg', ...utilityCatalog.map(t => t.id)]);
    assert.equal(report.tools[0].downloadSize, 0);
    for (const entry of utilityCatalog) {
        const status = report.tools.find(t => t.id === entry.id);
        assert.ok(status.summary);
        assert.equal(status.size, entry.size);
        assert.equal(status.downloadSize, entry.zip?.size ?? entry.size);
        const { id } = entry;
        assert.deepEqual(ids(id + ' --version'), [id]);
        assert.deepEqual(ids('& ' + id.toUpperCase() + '.EXE --version', 'powershell'), [id]);
        assert.deepEqual(ids('echo "missing ' + id + '; ' + id + ' --help"'), []);
    }
    assert.deepEqual(ids('fd -e js | bat -p; mlr --csv cat input.csv | sd first last'), ['fd', 'bat', 'mlr', 'sd']);
    assert.deepEqual(ids('scc .; dust -d 1; typos note.txt; duf --json', 'powershell'), ['scc', 'dust', 'typos', 'duf']);
    for (const cmd of ['backup.bat', 'fd.ps1', 'echo sd', 'echo "duf not found" # ; bat', 'echo .mlr ; ./scc'])
        assert.deepEqual(ids(cmd), []);
});

test('no installation from quoted data, diagnostics, comments, paths, nested commands or opaque scripts', () => {
    for (const cmd of [
        'echo jq', 'command -v jq', 'echo "shfmt | jq"', 'printf "%s" "error; yq missing"',
        "echo 'a | jq' # shfmt", 'jqx --version', './jq .', 'C:/bin/yq.exe -P', 'shfmt.cmd test',
        'rg --version\njq', 'echo ok;# foo ; yq', 'bash -c "jq x"', "cat <<'EOF'\njq\nEOF",
        'jq . "$(yq x)"', 'foo=$(jq .)', 'foo | jq "unterminated', 'eval jq', 'echo `date` | jq',
        "echo $'text; jq .'", 'echo "(jq)"',
    ]) assert.deepEqual(ids(cmd), [], cmd);
    for (const cmd of ["Write-Output 'a | jq'","Get-Content a # | jq", 'write-host --% a | jq', 'echo “;jq ”',
        '& "C:/Program Files/jq.exe"', 'Get-ChildItem | ForEach-Object { jq . }'])
        assert.deepEqual(ids(cmd, 'powershell'), [], cmd);
});

test('resolve an entire chain before starting it, deduplicate and never edit arguments', async () => {
    const downloads = [], progress = [];
    const bound = await bindUtilities('echo once && jq .x data.json | yq -P | jq .', 'bash', {}, {
        download: true, lookup, progress: s => progress.push(s),
        ensure: async (id, { allowDownload }) => {
            if (!allowDownload) return null;
            downloads.push(id); return 'C:\\工具\\' + id + '.exe';
        },
    });
    assert.equal(bound.command, "echo once && 'C:/工具/jq.exe' .x data.json | 'C:/工具/yq.exe' -P | 'C:/工具/jq.exe' .");
    assert.deepEqual(downloads, ['jq','yq']);
    assert.equal(progress.length, 2);
    assert.equal(bound.note, 'jq 已安装、yq 已安装');
});

test('prefer existing tools, quoting a path safely in both shells, with a single PowerShell call operator', async () => {
    const options = { lookup: async () => "C:\\It's me\\jq.exe", ensure: () => assert.fail('unexpected download') };
    const ps = await bindUtilities("jq .; & jq '.a'", 'powershell', {}, options);
    assert.equal(ps.command, "& 'C:\\It''s me\\jq.exe' .; & 'C:\\It''s me\\jq.exe' '.a'");
    assert.equal(ps.note, '');
    const bash = await bindUtilities("jq '.name'", 'bash', {}, options);
    assert.equal(bash.command, "'C:/It'\\''s me/jq.exe' '.name'");
    assert.equal(await installedUtility('jq', {PATH: '',SOLO_TOOL_JQ: 'relative.exe'}), null);
});

test('offline cache use, interrupted downloads and corrupt responses never fall through to execution', async () => {
    const controller = new AbortController();
    let calls = 0;
    const ensure = async (id, {allowDownload}) => {
        calls++;
        assert.equal(allowDownload, false);
        return id === 'jq' ? 'C:\\local\\jq.exe' : null;
    };
    assert.match((await bindUtilities('jq .', 'bash', {}, {ensure,lookup})).note, /缓存/);
    await assert.rejects(bindUtilities('echo do-once && yq .', 'bash', {}, {ensure,lookup}), /尚未执行/);
    assert.equal(calls, 2);
    await assert.rejects(bindUtilities('shfmt a', 'bash', {}, {lookup,ensure:async()=>{throw Error('do not copy me');}}),
        err => /校验失败/.test(err.message) && !err.message.includes('do not copy me'));
    await assert.rejects(bindUtilities('shfmt a', 'bash', {}, {signal: controller.signal,lookup,
        ensure:async()=>{controller.abort();return 'unused';}}), {name:'AbortError'});
    await assert.rejects(manuallyPrepare('../custom.exe', {}));
});

test('no desktop policy, SSH, WSL and non-Windows hosts cannot opt in', async t => {
    const local = {kind:'local',platform:'win32',shell:{kind:'bash'}};
    assert.equal((await prepareCommand('jq .', local, {}, {})).command, 'jq .');
    configureUtilities(()=>assert.fail('unexpected desktop lookup'));
    t.after(()=>configureUtilities(undefined));
    for (const [cmd,host] of [['jq .',{...local,kind:'ssh'}],['jq .',{...local,platform:'linux'}],
        ['wsl.exe jq . | yq',local],['cd . && wsl jq .',local]])
        assert.deepEqual(await prepareCommand(cmd,host,{},{}),{command:cmd,note:''});
});
