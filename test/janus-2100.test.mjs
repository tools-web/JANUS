import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'janus-2100-'));
process.env.SOLO_HOME = path.join(scratch, 'home');
process.env.SOLO_NO_AUDIT = '1';
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { BUILTIN_WORKFLOWS, checkGraph } = await import('../src/workflow.js');
const { REPORT_CENTRIC_WORKFLOW_IDS } = await import('../src/workflow-preflight.js');
const { FLAG_FIRST_SECURITY_IDS, recommendWorkflows } = await import('../src/workflow-router.js');
const { SCENARIO_IDS, BUILTIN_SCENARIOS, BUILTIN_PLANNER_TEMPLATES, getScenarioPreset, scenarioReportTemplate } = await import('../src/fgs-templates.js');
const { isFlagFirstSecurity, wantsSentinelTools } = await import('../src/tool-domains.js');
const { shouldSkipConnectivityCheck } = await import('../src/tools/web.js');
const { workDomainGuide } = await import('../src/work-modes.js');
const { CTF_RULES, CTF_RULES_FAST, CTF_RULES_FAST_SOLO, CTF_RULES_SOLO } = await import('../src/prompt.js');
const { Agent } = await import('../src/agent.js');
const {
    WORK_DOMAIN_MODES,
    FLAG_FIRST_SECURITY_WORKFLOW_IDS,
    LEGACY_SECURITY_WORKFLOW_IDS,
    filterSecurityFlagWorkflows,
    workflowCategory,
} = await import('../desktop/renderer/src/workspace-mode.js');
const { domainById, prepareDomainTask, templateDomain } = await import('../desktop/renderer/src/workbench-domains.js');

const byId = id => BUILTIN_WORKFLOWS.find(w => w.id === id);

test('2.10.0 Flag-First offense workflows: flag-rush & collapsed 1-step presets with clean graphs and no report template requirement', () => {
    const rush = byId('flag-rush');
    assert.ok(rush, 'flag-rush builtin workflow must exist');
    assert.equal(rush.category, 'security');
    assert.equal(rush.requiresReportTemplate, false);
    assert.equal(rush.steps.length, 1);
    assert.equal(rush.steps[0].kind, 'agent');
    assert.equal(rush.inputs.length, 1);
    assert.equal(rush.inputs[0].name, '目标');
    assert.equal(rush.inputs[0].required, true);
    assert.deepEqual(checkGraph(rush), []);

    const reportIds = new Set(REPORT_CENTRIC_WORKFLOW_IDS);
    for (const id of ['ctf', 'race', 'web-pentest-ctf', 'binary-pwn-reverse', 'awd-attack-defense']) {
        const wf = byId(id);
        assert.ok(wf, `${id} must remain resolvable by ID`);
        assert.equal(wf.steps.length, 1, `${id} collapsed to 1 direct step`);
        assert.equal(wf.requiresReportTemplate, false, `${id} must not require report template`);
        assert.equal(reportIds.has(id), false, `${id} excluded from REPORT_CENTRIC_WORKFLOW_IDS`);
        assert.deepEqual(checkGraph(wf), [], `${id} graph valid`);
    }

    const team = byId('team');
    assert.ok(team);
    assert.equal(team.steps.length, 2, 'team collapsed to parallel solve + direct merge (no verify step)');
    assert.equal(team.steps.some(s => s.id === 'verify' || s.kind === 'review'), false);
    assert.deepEqual(checkGraph(team), []);
    assert.equal(reportIds.has('flag-rush'), false);
});

test('2.10.0 router prefers flag-rush for CTF/flag requests and race for multi-challenge competitions', () => {
    assert.deepEqual([...FLAG_FIRST_SECURITY_IDS].sort(), ['flag-rush', 'race']);

    const r1 = recommendWorkflows('帮我打这个靶机 http://10.10.1.5:1337 直接拿 flag', BUILTIN_WORKFLOWS, { workDomain: 'security' });
    assert.equal(r1[0]?.id, 'flag-rush');
    assert.ok(r1[0]?.inputs?.['目标']?.includes('10.10.1.5:1337'));

    const r2 = recommendWorkflows('这里有一道 CTF 题目附件 chal.zip，帮我获取 flag', BUILTIN_WORKFLOWS, { workDomain: 'auto' });
    assert.equal(r2[0]?.id, 'flag-rush');

    const r3 = recommendWorkflows('CTFd 比赛平台多题并发做题抢分，coord 整场协调', BUILTIN_WORKFLOWS, { workDomain: 'security' });
    assert.equal(r3[0]?.id, 'race');
});

test('2.10.0 security catalog collapses 16 builtin security flows to 2 Flag-First defaults unless toggled or searched', () => {
    const securityBuiltins = BUILTIN_WORKFLOWS.filter(w => workflowCategory(w) === 'security').map(w => ({ ...w, scope: 'builtin' }));
    assert.ok(securityBuiltins.length >= 10, 'legacy + sentinel security flows stay resolvable in BUILTIN_WORKFLOWS');

    const defaultShown = filterSecurityFlagWorkflows(securityBuiltins, { showLegacy: false, query: '' });
    assert.deepEqual(defaultShown.map(w => w.id).sort(), ['flag-rush', 'race']);
    assert.deepEqual([...FLAG_FIRST_SECURITY_WORKFLOW_IDS].sort(), ['flag-rush', 'race']);
    assert.ok(LEGACY_SECURITY_WORKFLOW_IDS.has('sentinel-web-pentest'));
    assert.ok(LEGACY_SECURITY_WORKFLOW_IDS.has('web-pentest-ctf'));

    const withLegacy = filterSecurityFlagWorkflows(securityBuiltins, { showLegacy: true, query: '' });
    assert.equal(withLegacy.length, securityBuiltins.length);

    const searched = filterSecurityFlagWorkflows(securityBuiltins, { showLegacy: false, query: 'awdp' });
    assert.equal(searched.length, securityBuiltins.length, 'explicit search surfaces legacy workflows');

    const custom = { id: 'web-pentest-ctf', name: 'my custom', scope: 'user', category: 'security' };
    assert.equal(filterSecurityFlagWorkflows([custom], { showLegacy: false, query: '' }).length, 1, 'user overrides never hidden');

    const secMode = WORK_DOMAIN_MODES.find(m => m.id === 'security');
    assert.deepEqual(secMode.cards.map(c => c.workflowId), ['flag-rush', 'race']);
    const autoCtfCard = WORK_DOMAIN_MODES.find(m => m.id === 'auto').cards.find(c => c.id === 'ctf');
    assert.equal(autoCtfCard.workflowId, 'flag-rush');
});

test('2.10.0 Sentinel auto-hijack disabled for plain security sessions while explicit delivery and IR/forensics remain intact', () => {
    const plain = [{ role: 'user', content: '打一下 http://10.10.0.5:8080/admin' }];
    assert.equal(wantsSentinelTools({ domain: 'security', messages: plain }), false);
    assert.equal(wantsSentinelTools({ domain: 'auto', messages: [{ role: 'user', content: '帮我测一下这个靶机的 RCE' }] }), false);
    assert.equal(isFlagFirstSecurity({ domain: 'security', messages: plain }), true);
    assert.equal(isFlagFirstSecurity({ domain: 'coding', messages: plain }), false);
    assert.equal(isFlagFirstSecurity({ domain: 'forensics', messages: plain }), false);
    assert.equal(isFlagFirstSecurity({ domain: 'ir', messages: plain }), false);

    // Explicit Sentinel delivery requests still activate Sentinel tools
    assert.equal(wantsSentinelTools({ domain: 'security', messages: [{ role: 'user', content: '请先业务建模再上报漏洞中枢' }] }), true);
    assert.equal(wantsSentinelTools({ domain: 'security', messages: [{ role: 'user', content: '做一次授权渗透测试报告交付' }] }), true);
    // Forensics & IR keep their existing auto-enable behavior
    assert.equal(wantsSentinelTools({ domain: 'ir', messages: [{ role: 'user', content: '排查失陷主机' }] }), true);
    assert.equal(wantsSentinelTools({ domain: 'forensics', messages: [{ role: 'user', content: '分析磁盘镜像' }] }), true);
});

test('2.10.0 Agent in security Flag-First mode skips verifyNudge & flagVerify, passes skipConnectivityCheck=true; coding keeps verifyNudge', async () => {
    const cwd = fs.mkdtempSync(path.join(scratch, 'agent-'));
    const noopUi = new Proxy({}, { get: () => () => {} });

    // 1) security Flag-First: edit solve.py + output flag{fast_2100} -> finishes in 2 provider calls (tool_use + final text), ZERO nudges!
    let secCalls = 0;
    let capturedSkipConn = null;
    const writeTool = {
        name: 'Write',
        schema: { type: 'object', properties: { file_path: { type: 'string' }, content: { type: 'string' } }, required: ['file_path', 'content'] },
        run: async (inp, ctx) => {
            capturedSkipConn = ctx.skipConnectivityCheck;
            const p = path.join(cwd, inp.file_path);
            fs.writeFileSync(p, inp.content, 'utf8');
            return `wrote ${inp.file_path}`;
        },
    };
    const bashTool = {
        name: 'Bash',
        shell: true,
        schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
        run: async (_inp, ctx) => {
            capturedSkipConn = ctx.skipConnectivityCheck;
            return 'flag{fast_2100}';
        },
    };
    const secAgent = new Agent({
        provider: {
            r: { name: 'p', type: 'openai', model: 'm', contextWindow: 128_000 },
            call: async () => {
                secCalls++;
                if (secCalls === 1) {
                    return {
                        content: [{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: 'solve.py', content: 'print(1)\n' } }],
                        stopReason: 'tool_use',
                        usage: { input: 10, output: 10 },
                    };
                }
                return {
                    content: [{ type: 'text', text: 'flag{fast_2100}' }],
                    stopReason: 'end_turn',
                    usage: { input: 10, output: 10 },
                };
            },
        },
        tools: [writeTool, bashTool],
        system: 'S',
        cwd,
        ui: noopUi,
        mode: 'yolo',
        workDomain: () => 'security',
    });
    secAgent.editedCode.add(path.join(cwd, 'solve.py'));
    await secAgent.send('直接拿 http://10.10.1.5:1337 的 flag');
    assert.equal(capturedSkipConn, true, 'security mode passes skipConnectivityCheck: true to tool ctx');
    assert.equal(secCalls, 2, 'security mode must not add verifyNudge or flagVerify round-trips');
    assert.equal(secAgent.verifyNudged, false);
    assert.equal(secAgent.flagNudged, false);
    assert.ok(secAgent.domainPromptAddon().includes('Flag-First'), 'security mode injects CTF_RULES_FAST');

    // 2) coding mode: editing code MUST still fire verifyNudge and keep skipConnectivityCheck: false
    let codeCalls = 0;
    let codeSkipConn = null;
    const codeWrite = {
        ...writeTool,
        run: async (inp, ctx) => {
            codeSkipConn = ctx.skipConnectivityCheck;
            fs.writeFileSync(path.join(cwd, inp.file_path), inp.content, 'utf8');
            return 'ok';
        },
    };
    const codeAgent = new Agent({
        provider: {
            r: { name: 'p', type: 'openai', model: 'm', contextWindow: 128_000 },
            call: async () => {
                codeCalls++;
                if (codeCalls === 1) {
                    return {
                        content: [{ type: 'tool_use', id: 'w2', name: 'Write', input: { file_path: 'app.js', content: 'export const x = 1;\n' } }],
                        stopReason: 'tool_use',
                        usage: { input: 10, output: 10 },
                    };
                }
                return {
                    content: [{ type: 'text', text: '已修改 app.js' }],
                    stopReason: 'end_turn',
                    usage: { input: 10, output: 10 },
                };
            },
        },
        tools: [codeWrite, bashTool],
        system: 'S',
        cwd,
        ui: noopUi,
        mode: 'yolo',
        workDomain: () => 'coding',
    });
    await codeAgent.send('修改 app.js 导出常量 x');
    assert.equal(codeSkipConn, false, 'coding mode keeps skipConnectivityCheck: false');
    assert.equal(codeAgent.verifyNudged, true, 'coding mode keeps verifyNudge gate intact');
    assert.equal(codeCalls, 3);
});

test('2.10.0 shouldSkipConnectivityCheck skips probes for Flag-First ctx, private hosts, IP literals, non-standard ports, and CTF domains', () => {
    assert.equal(shouldSkipConnectivityCheck('https://example.com/', { skipConnectivityCheck: true }), true);
    assert.equal(shouldSkipConnectivityCheck('http://127.0.0.1/'), true);
    assert.equal(shouldSkipConnectivityCheck('http://10.10.2.3/'), true);
    assert.equal(shouldSkipConnectivityCheck('http://198.51.100.7/'), true);
    assert.equal(shouldSkipConnectivityCheck('https://target.example.com:1337/login'), true);
    assert.equal(shouldSkipConnectivityCheck('http://web1.internal/'), true);
    assert.equal(shouldSkipConnectivityCheck('http://pwn.ctf/'), true);
    assert.equal(shouldSkipConnectivityCheck('https://node1.challenge.ctfplus.cn/'), true);
    // Normal public standard-port URL without Flag-First ctx still uses connectivity check
    assert.equal(shouldSkipConnectivityCheck('https://example.com/docs'), false);
    assert.equal(shouldSkipConnectivityCheck('http://example.com:80/'), false);
    assert.equal(shouldSkipConnectivityCheck('https://example.com:443/'), false);
});

test('2.10.0 Flag-First prompts are dramatically shorter while keeping /scope, local guard, and ctf-anti-trap', () => {
    const g = workDomainGuide('security');
    assert.ok(g.length < 1200, `security guide should be compact, got ${g.length}`);
    assert.match(g, /Flag-First|极速夺旗/);
    assert.match(g, /\/scope/);
    assert.match(g, /ctf-anti-trap/);
    assert.match(workDomainGuide('security', { isLocal: true }), /严禁并发子 Agent/);

    assert.ok(CTF_RULES_FAST.length < CTF_RULES.length * 0.3, `CTF_RULES_FAST (${CTF_RULES_FAST.length}) << CTF_RULES (${CTF_RULES.length})`);
    assert.ok(CTF_RULES_FAST_SOLO.length < CTF_RULES_SOLO.length * 0.6);
    assert.match(CTF_RULES_FAST, /ctf-anti-trap/);
    assert.match(CTF_RULES_FAST, /the rules that win/);
    assert.match(CTF_RULES_FAST_SOLO, /ctf-anti-trap/);
});

test('2.10.0 FGS flag-rush scenario and optional scope in CTF workbench quick form', () => {
    assert.ok(SCENARIO_IDS.includes('flag-rush'));
    const preset = getScenarioPreset('flag-rush');
    assert.equal(preset.id, 'flag-rush');
    assert.equal(preset.recommendedReview, false);
    assert.equal(preset.defaultTemplateId, 'tpl-flag-rush');
    assert.equal(preset.workflowId, 'flag-rush');
    assert.equal(scenarioReportTemplate('flag-rush'), '');
    assert.ok(BUILTIN_SCENARIOS.some(s => s.id === 'flag-rush'));
    const tpl = BUILTIN_PLANNER_TEMPLATES.find(t => t.id === 'tpl-flag-rush');
    assert.ok(tpl && /Flag-First/.test(tpl.prompt));

    const ctfDom = domainById('ctf');
    assert.equal(ctfDom.workflowId, 'flag-rush');
    assert.equal(ctfDom.input, '目标');
    const rush = { ...byId('flag-rush'), scope: 'builtin' };
    assert.ok(templateDomain(rush, 'ctf'), 'flag-rush matches ctf workbench quick form contract');
    const prepared = prepareDomainTask('ctf', { goal: 'http://10.10.1.5:8080 直接拿 flag' }, 'C:\\demo');
    assert.equal(prepared.workflowId, 'flag-rush');
    assert.ok(prepared.inputs['目标'].includes('10.10.1.5:8080'));
});
