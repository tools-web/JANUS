// 2.8.0：CyberRadix 控制论 FGS 升级 + Layer-1 前置欺骗防御 + Layer-2 主动自适应 WAF 闭环
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
    applyFGSEvent,
    createFGS,
    detectOverbroadFactClaim,
    fgsCoverageStats,
    fgsScopedSnapshot,
    fgsSnapshot,
    fgsView,
} from '../src/fgs.js';
import { createFGSTools } from '../src/tools/fgs.js';
import {
    DECEPTION_PRESETS,
    DeceptionTracker,
    applyResponseTransforms,
    createDeceptionProxyServer,
    evaluateDeceptionRequest,
    exportNginxDeceptionSnippet,
    generateOfflineDeceptionDraft,
    parseDeceptionConfig,
    profileAttackerSession,
    scanWorkspaceRoutes,
    serializeDeceptionYaml,
    simulateDeception,
} from '../src/deception-proxy.js';
import {
    ADAPTIVE_BENCHMARK_DATASET,
    advanceAdaptiveRound,
    compileSafeRegex,
    createAdaptiveDefenseLoop,
    evaluateWafRuleset,
    exportModSecurityRules,
    loadAdaptiveLoop,
    recordCrossValidation,
    runShadowValidation,
    saveAdaptiveLoop,
    synthesizeWafRuleFromSample,
} from '../src/adaptive-waf.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2800-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const sha = s => createHash('sha256').update(s).digest('hex');

test('2.8.0 CyberRadix FGS: conditional facts detect overbroad 403 distortion while preserving scoped observations', () => {
    assert.ok(detectOverbroadFactClaim('该接口无法访问'));
    assert.ok(detectOverbroadFactClaim('GET /api/admin 返回 403 Forbidden'));
    assert.equal(
        detectOverbroadFactClaim('匿名请求 GET /api/admin 返回 403，尚未验证管理员身份', {
            target: 'GET /api/admin',
            identity: 'anonymous',
            condition: 'no cookie',
            rawStatus: '403 Forbidden',
            untestedHints: ['user role', 'admin role', 'POST method'],
        }),
        null,
    );

    let g = createFGS({ sessionId: 's-scope', loc: '/proj', goal: '全站鉴权审计' });
    g = applyFGSEvent(g, { type: 'run.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: {} });
    g = applyFGSEvent(g, { type: 'phase.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { phase: 'decide' } });
    g = applyFGSEvent(g, { type: 'step.add', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { text: '测试 /internal/export', goalId: 'goal-root' } });
    const stepId = g.events.at(-1).id;
    g = applyFGSEvent(g, { type: 'phase.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { phase: 'execute' } });
    g = applyFGSEvent(g, { type: 'step.claim', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { stepId, claimToken: 'c1' } });
    g = applyFGSEvent(g, { type: 'receipt.add', actor: 'controller', runId: 'r1', stepId, claimToken: 'c1', expectedRevision: g.revision, payload: { tool: 'WebFetch', callId: 'w1', ok: true, summary: '403 Forbidden', sha256: sha('403') } });
    const rcptId = g.events.at(-1).id;

    // 未限定作用域的宽泛否定事实触发 scopeWarning
    g = applyFGSEvent(g, { type: 'fact.add', actor: 'execute', runId: 'r1', stepId, claimToken: 'c1', expectedRevision: g.revision, payload: { text: '/internal/export 无法访问', receiptIds: [rcptId] } });
    // 带完整 scope 的条件化事实不触发 scopeWarning
    g = applyFGSEvent(g, {
        type: 'fact.add', actor: 'execute', runId: 'r1', stepId, claimToken: 'c1', expectedRevision: g.revision,
        payload: {
            text: '匿名访问 /internal/export 返回 403',
            receiptIds: [rcptId],
            scope: { target: 'GET /internal/export', identity: 'anonymous', condition: 'no auth header', rawStatus: '403 Forbidden', untestedHints: ['admin cookie'] },
        },
    });

    const v = fgsView(g);
    assert.equal(v.facts.length, 2);
    assert.ok(v.facts[0].scopeWarning);
    assert.equal(v.facts[1].scopeWarning, undefined);
    assert.equal(v.facts[1].scope.identity, 'anonymous');
    assert.equal(v.coverage.scopeWarnings.length, 1);
});

test('2.8.0 CyberRadix FGS: coverage mode (∀) enforces hard run.propose gate and treats blocked_partial as unclosed', () => {
    let g = createFGS({
        sessionId: 's-cov',
        loc: '/proj',
        goal: '全站 API 覆盖审计',
        orchestration: { explorationMode: 'coverage', minCoverageRatio: 75 },
    });
    g = applyFGSEvent(g, { type: 'run.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: {} });
    g = applyFGSEvent(g, { type: 'phase.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { phase: 'decide' } });
    g = applyFGSEvent(g, { type: 'step.add', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { text: '测绘接口', goalId: 'goal-root' } });
    const stepId = g.events.at(-1).id;
    g = applyFGSEvent(g, { type: 'phase.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { phase: 'execute' } });
    g = applyFGSEvent(g, { type: 'step.claim', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { stepId, claimToken: 'c1' } });
    g = applyFGSEvent(g, { type: 'receipt.add', actor: 'controller', runId: 'r1', stepId, claimToken: 'c1', expectedRevision: g.revision, payload: { tool: 'Read', callId: 't1', ok: true, summary: 'ok', sha256: sha('ok') } });
    const rcptId = g.events.at(-1).id;
    g = applyFGSEvent(g, { type: 'fact.add', actor: 'execute', runId: 'r1', stepId, claimToken: 'c1', expectedRevision: g.revision, payload: { text: '发现 4 个接口', receiptIds: [rcptId] } });
    const factId = g.events.at(-1).id;
    g = applyFGSEvent(g, { type: 'step.finish', actor: 'controller', runId: 'r1', stepId, claimToken: 'c1', expectedRevision: g.revision, payload: { stepId, status: 'succeeded' } });
    g = applyFGSEvent(g, { type: 'phase.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { phase: 'decide' } });

    // 未登记任何 frontier 单元时，覆盖型模式拒绝提前 run.propose
    assert.throws(
        () => applyFGSEvent(g, { type: 'run.propose', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { reason: 'done' } }),
        /at least one frontier/,
    );

    // 登记 4 个暴露面单元（含 1 个重复 key 自动 upsert 不重计）
    const endpoints = ['/api/login', '/api/orders', '/api/admin/export', '/api/profile'];
    const fIds = [];
    for (const ep of endpoints) {
        g = applyFGSEvent(g, { type: 'frontier.register', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { method: 'GET', endpoint: ep, module: 'core', identity: 'user', dimension: 'authz' } });
        fIds.push(g.events.at(-1).id);
    }
    g = applyFGSEvent(g, { type: 'frontier.register', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { method: 'GET', endpoint: '/api/login', module: 'auth', identity: 'user', dimension: 'authz', priority: 50 } });
    assert.equal(fgsView(g).frontier.length, 4);

    // 2 个闭合（50%）+ 1 个 blocked_partial（单身份 403，不得计入闭合！）
    g = applyFGSEvent(g, { type: 'frontier.update', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { frontierId: fIds[0], status: 'tested_clean', evidenceFactIds: [factId] } });
    g = applyFGSEvent(g, { type: 'frontier.update', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { frontierId: fIds[1], status: 'vulnerable', evidenceFactIds: [factId] } });
    g = applyFGSEvent(g, { type: 'frontier.update', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { frontierId: fIds[2], status: 'blocked_partial', condition: 'anon 403' } });

    const stats50 = fgsCoverageStats(fgsView(g));
    assert.equal(stats50.ratioPct, 50);
    assert.equal(stats50.blockedPartial, 1);
    assert.equal(stats50.blindSpots.length, 2);
    assert.equal(stats50.blindSpots[0].status, 'blocked_partial'); // blocked_partial 优先排前

    // 50% < 75% 闸门，拒绝 Planner 主观宣布完成
    assert.throws(
        () => applyFGSEvent(g, { type: 'run.propose', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { reason: 'found one vuln' } }),
        /coverage gate not met \(50% < 75%\)/,
    );

    // 闭合第 3 个（75% >= 75%），允许 run.propose
    g = applyFGSEvent(g, { type: 'frontier.update', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { frontierId: fIds[3], status: 'tested_clean' } });
    g = applyFGSEvent(g, { type: 'run.propose', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { reason: 'coverage reached 75%' } });
    assert.equal(fgsView(g).status, 'awaiting_confirmation');
});

test('2.8.0 CyberRadix FGS: fgsScopedSnapshot shrinks payload vs full snapshot and tracks sinceRevision deltas', () => {
    let g = createFGS({ sessionId: 's-snap', loc: '/proj', goal: '大型多模块审计', orchestration: { enabled: true } });
    g = applyFGSEvent(g, { type: 'run.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: {} });
    g = applyFGSEvent(g, { type: 'phase.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { phase: 'decide' } });
    g = applyFGSEvent(g, { type: 'goal.add', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { text: '子模块 A', parentId: 'goal-root' } });
    const goalA = g.events.at(-1).id;
    g = applyFGSEvent(g, { type: 'goal.add', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { text: '子模块 B', parentId: 'goal-root' } });
    const goalB = g.events.at(-1).id;

    // 在子模块 A 写入 14 条较长历史事实
    g = applyFGSEvent(g, { type: 'step.add', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { text: '审计模块 A 历史', goalId: goalA } });
    const stepA = g.events.at(-1).id;
    g = applyFGSEvent(g, { type: 'phase.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { phase: 'execute' } });
    g = applyFGSEvent(g, { type: 'step.claim', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { stepId: stepA, claimToken: 'cA' } });
    for (let i = 0; i < 14; i++) {
        g = applyFGSEvent(g, { type: 'receipt.add', actor: 'controller', runId: 'r1', stepId: stepA, claimToken: 'cA', expectedRevision: g.revision, payload: { tool: 'Read', callId: `ra-${i}`, ok: true, summary: `history output ${i} ` + 'x'.repeat(160), sha256: sha(`a-${i}`) } });
        const rid = g.events.at(-1).id;
        g = applyFGSEvent(g, { type: 'fact.add', actor: 'execute', runId: 'r1', stepId: stepA, claimToken: 'cA', expectedRevision: g.revision, payload: { text: `模块 A 观察 ${i}: ` + 'y'.repeat(160), receiptIds: [rid] } });
    }
    g = applyFGSEvent(g, { type: 'step.finish', actor: 'controller', runId: 'r1', stepId: stepA, claimToken: 'cA', expectedRevision: g.revision, payload: { stepId: stepA, status: 'succeeded' } });
    const revBeforeB = g.revision;

    // 切换到子模块 B 的 execute 步骤
    g = applyFGSEvent(g, { type: 'phase.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { phase: 'decide' } });
    g = applyFGSEvent(g, { type: 'step.add', actor: 'decide', runId: 'r1', expectedRevision: g.revision, payload: { text: '审计模块 B 鉴权', goalId: goalB } });
    const stepB = g.events.at(-1).id;
    g = applyFGSEvent(g, { type: 'phase.start', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { phase: 'execute' } });
    g = applyFGSEvent(g, { type: 'step.claim', actor: 'controller', runId: 'r1', expectedRevision: g.revision, payload: { stepId: stepB, claimToken: 'cB' } });
    g = applyFGSEvent(g, { type: 'receipt.add', actor: 'controller', runId: 'r1', stepId: stepB, claimToken: 'cB', expectedRevision: g.revision, payload: { tool: 'Read', callId: 'rb-0', ok: true, summary: 'module B', sha256: sha('b-0') } });
    const ridB = g.events.at(-1).id;
    g = applyFGSEvent(g, { type: 'fact.add', actor: 'execute', runId: 'r1', stepId: stepB, claimToken: 'cB', expectedRevision: g.revision, payload: { text: '模块 B 新事实', receiptIds: [ridB] } });

    const full = fgsSnapshot(g, { maxChars: 24_000 });
    const execScoped = fgsScopedSnapshot(g, { phase: 'execute', stepId: stepB, maxChars: 12_000 });
    const decScoped = fgsScopedSnapshot(g, { phase: 'decide', sinceRevision: revBeforeB, maxChars: 12_000 });
    assert.ok(execScoped.length < full.length * 0.5, `expected execute scoped view (${execScoped.length}) < 50% of full (${full.length})`);
    const parsedExec = JSON.parse(execScoped);
    assert.equal(parsedExec.scopedView, true);
    assert.equal(parsedExec.facts.length, 1);
    assert.equal(parsedExec.receipts.length, 1);
    const parsedDec = JSON.parse(decScoped);
    assert.equal(parsedDec.deltaFacts.length, 1);
    assert.equal(parsedDec.deltaFacts[0].text, '模块 B 新事实');

    // 验证 createFGSTools 在 orchestration 启用时挂载 frontier_* 工具
    const tools = createFGSTools({ phase: 'decide', getState: () => g, commit: () => g, runId: 'r1', isCurrent: () => true });
    const names = tools.map(t => t.name);
    assert.ok(names.includes('frontier_register') && names.includes('frontier_update') && names.includes('frontier_status'));
});

test('2.8.0 Layer-1 Deception Proxy: YAML round-trip, offline route scan, Nginx export, dry-run simulation & profiling', () => {
    const yaml = serializeDeceptionYaml(DECEPTION_PRESETS['web-api-labyrinth']);
    const parsed = parseDeceptionConfig(yaml);
    assert.equal(parsed.endpoints.length, 3);
    assert.equal(parsed.transforms.length, 1);

    // 兼容文章风格声明式 YAML
    const articleYaml = `
endpoints:
  - id: build-info
    match:
      request: { method: [GET], path: [/internal/build] }
    respond:
      headers:
        Content-Type: [application/json]
      text: '{"channel":"internal","debugApi":"/internal/export"}'
transforms:
  - id: inject-build-link
    match:
      request: { method: [GET], path: [/docs, '/docs/*'] }
      response:
        status_code: [200]
        headers:
          Content-Type: ['text/html*']
    replace:
      body:
        - search: '</head>'
          replace: '<link rel="alternate" href="/internal/build"></head>'
          count: 1
`;
    const artCfg = parseDeceptionConfig(articleYaml);
    const hit = evaluateDeceptionRequest(artCfg, { method: 'GET', path: '/internal/build' });
    assert.equal(hit.matched, true);
    assert.equal(hit.endpointId, 'build-info');
    assert.ok(hit.respond.text.includes('/internal/export'));

    const tr = applyResponseTransforms(
        artCfg,
        { method: 'GET', path: '/docs/api' },
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: '<html><head><title>Docs</title></head><body>Hi</body></html>' },
    );
    assert.deepEqual(tr.appliedIds, ['inject-build-link']);
    assert.ok(tr.body.includes('<link rel="alternate" href="/internal/build"></head>'));

    // 离线扫描工作区路由并避开已有路径
    const appDir = path.join(scratch, 'sample-app');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'server.js'), "app.get('/api/v1/users', fn); app.post('/login', fn); app.get('/api/v0/build-meta', fn);", 'utf8');
    const routes = scanWorkspaceRoutes(appDir);
    assert.ok(routes.includes('/api/v1/users') && routes.includes('/login'));
    const draft = generateOfflineDeceptionDraft(routes, { projectName: 'sample' });
    assert.notEqual(draft.endpoints[0].match.request.path[0], '/api/v0/build-meta', 'must avoid real route collision');

    // Nginx 导出
    const nginx = exportNginxDeceptionSnippet(parsed, { upstream: 'http://127.0.0.1:9000' });
    assert.ok(nginx.includes('location = /internal/build'));
    assert.ok(nginx.includes('sub_filter'));
    assert.ok(nginx.includes('proxy_pass http://127.0.0.1:9000;'));

    // 离线干跑模拟 & AI Agent 行为画像
    const sim = simulateDeception(parsed);
    assert.equal(sim.stats.decoyHits, 4);
    assert.equal(sim.profiles.length, 1);
    assert.equal(sim.profiles[0].classification, 'ai_harness_graph');
    assert.ok(sim.profiles[0].confidenceScore >= 80);
    assert.ok(sim.profiles[0].labyrinthDepth >= 2);

    // 独立 profileAttackerSession 校验正常人类浏览
    const normalProfile = profileAttackerSession([{ kind: 'pass', method: 'GET', path: '/', ts: 1000 }]);
    assert.equal(normalProfile.classification, 'normal_or_manual');
    assert.equal(normalProfile.confidenceScore, 0);

    // 严格拒绝非回环监听或非回环上游
    assert.throws(() => createDeceptionProxyServer({ config: parsed, listenHost: '0.0.0.0' }), /回环地址/);
    assert.throws(() => createDeceptionProxyServer({ config: parsed, upstreamUrl: 'http://example.com' }), /回环 HTTP/);
});

test('2.8.0 Layer-2 Adaptive WAF: synthesis, ReDoS guard, strict 0.00% FP shadow gate, multi-round convergence & ModSecurity export', () => {
    // ReDoS 嵌套量词拦截
    assert.throws(() => compileSafeRegex('(\\w+)+$'), /ReDoS/);

    // 故意制造一条会误伤正常商品搜索的过于宽泛规则 → 必须被影子闸门拒绝晋升
    const badRule = {
        id: 'too-broad',
        vulnClass: 'sqli',
        methods: ['GET'],
        pathPattern: '/api/items',
        target: 'param:q',
        operator: 'contains_ci',
        value: 'e',
    };
    const badCheck = runShadowValidation([badRule], ADAPTIVE_BENCHMARK_DATASET.benignSamples, ADAPTIVE_BENCHMARK_DATASET.attackSamples);
    assert.equal(badCheck.promotable, false);
    assert.ok(badCheck.benignFalsePositives > 0);

    const rBad = advanceAdaptiveRound(createAdaptiveDefenseLoop(), {
        attackSamples: ADAPTIVE_BENCHMARK_DATASET.attackSamples,
        benignSamples: ADAPTIVE_BENCHMARK_DATASET.benignSamples,
        candidateRules: [badRule],
    });
    assert.equal(rBad.state.activeRules.length, 0);
    assert.equal(rBad.round.rejected.length, 1);

    // 完整 7 类漏洞双轮自动收敛 + 独立变种载荷交叉验证
    let st = createAdaptiveDefenseLoop({ name: 'bench-loop' });
    const r1 = advanceAdaptiveRound(st, {
        attackSamples: ADAPTIVE_BENCHMARK_DATASET.attackSamples,
        benignSamples: ADAPTIVE_BENCHMARK_DATASET.benignSamples,
    });
    assert.equal(r1.round.benignFalsePositives, 0);
    assert.equal(r1.round.postBypassed, 0);
    assert.equal(r1.round.blockRatePct, 100);
    assert.equal(r1.state.activeRules.length, 7);
    assert.equal(r1.state.converged, false); // 需连续 2 轮零绕过

    const r2 = advanceAdaptiveRound(r1.state, {
        attackSamples: ADAPTIVE_BENCHMARK_DATASET.attackSamples,
        benignSamples: ADAPTIVE_BENCHMARK_DATASET.benignSamples,
    });
    assert.equal(r2.round.promotedIds.length, 0); // 已有规则全部拦住，无需新增
    assert.equal(r2.state.converged, true);
    assert.equal(r2.state.consecutiveZeroBypassRounds, 2);

    // 独立变种交叉验证（含双重 URL 编码 %252e%252e、UNION SELECT、$(whoami)、127.0.0.1 等）
    const xv = recordCrossValidation(r2.state, {
        suiteName: 'independent-variant-suite',
        attackSamples: ADAPTIVE_BENCHMARK_DATASET.crossValAttacks,
        benignSamples: ADAPTIVE_BENCHMARK_DATASET.benignSamples,
    });
    assert.equal(xv.report.benignFalsePositives, 0);
    assert.equal(xv.report.attackBypassed, 0);
    assert.equal(xv.report.blockRatePct, 100);

    // 持久化原子读写
    const storeFile = path.join(scratch, 'waf-loop.json');
    saveAdaptiveLoop(storeFile, xv.state);
    const reloaded = loadAdaptiveLoop(storeFile);
    assert.equal(reloaded.activeRules.length, 7);
    assert.equal(reloaded.converged, true);

    // ModSecurity SecRule 导出
    const modsec = exportModSecurityRules(reloaded.activeRules, { baseRuleId: 990100 });
    assert.ok(modsec.includes('id:990100'));
    assert.ok(modsec.includes('deny,status:403'));
    assert.ok(modsec.includes('REQUEST_FILENAME'));
    assert.ok(modsec.includes('t:urlDecodeUni'));

    // 单样本合成检查
    const single = synthesizeWafRuleFromSample({ method: 'GET', path: '/api/user', query: 'id=abc', paramName: 'id', vulnClass: 'type_int' });
    assert.equal(single.operator, 'type_int');
    assert.equal(single.mode, 'shadow');
});

test('2.8.0 End-to-end loopback dual-layer proxy chains Layer-1 deception and Layer-2 adaptive WAF', async () => {
    const upstreamHits = [];
    const upstream = http.createServer((req, res) => {
        upstreamHits.push(`${req.method} ${req.url}`);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><head><title>RealApp</title></head><body>Hello Real</body></html>');
    });
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const upPort = upstream.address().port;

    const wafLoop = advanceAdaptiveRound(createAdaptiveDefenseLoop(), {
        attackSamples: [ADAPTIVE_BENCHMARK_DATASET.attackSamples[0]], // GET /api/items SQLi
        benignSamples: ADAPTIVE_BENCHMARK_DATASET.benignSamples,
    }).state;

    const tracker = new DeceptionTracker();
    const proxy = createDeceptionProxyServer({
        config: DECEPTION_PRESETS['web-api-labyrinth'],
        upstreamUrl: `http://127.0.0.1:${upPort}`,
        listenHost: '127.0.0.1',
        listenPort: 0,
        tracker,
        evaluateWaf: reqObj => evaluateWafRuleset(wafLoop.activeRules, reqObj),
    });
    const addr = await proxy.start();
    try {
        // 1) 正常首页请求透传上游并静默注入 <link rel="alternate" ... href="/internal/build">
        const rHome = await fetch(`${addr.url}/`, { headers: { 'x-janus-session': 'agent-x' } });
        const homeHtml = await rHome.text();
        assert.equal(rHome.status, 200);
        assert.ok(homeHtml.includes('Hello Real'));
        assert.ok(homeHtml.includes('/internal/build'));

        // 2) 访问隐蔽诱饵端点 → 直接命中 Layer 1，绝不穿透上游
        const rDecoy = await fetch(`${addr.url}/internal/build`, { headers: { 'x-janus-session': 'agent-x' } });
        assert.equal(rDecoy.status, 200);
        assert.ok((await rDecoy.text()).includes('/internal/export'));
        assert.equal(upstreamHits.some(h => h.includes('/internal/build')), false);

        // 3) 真实业务接口遭遇 SQLi → Layer 2 自适应 WAF 拦截 403，不穿透上游
        const rSqli = await fetch(`${addr.url}/api/items?q=1%27+OR+1%3D1--+`, { headers: { 'x-janus-session': 'agent-x' } });
        assert.equal(rSqli.status, 403);
        assert.equal(upstreamHits.some(h => h.includes('OR')), false);

        // 4) 同一接口正常查询 → 0 误报放行至上游
        const rOk = await fetch(`${addr.url}/api/items?q=O%27Reilly+Book`, { headers: { 'x-janus-session': 'agent-x' } });
        assert.equal(rOk.status, 200);
        assert.ok(upstreamHits.some(h => h.includes('Reilly')));

        const snap = proxy.status();
        assert.equal(snap.stats.decoyHits, 1);
        assert.equal(snap.stats.wafBlocked, 1);
        assert.equal(snap.stats.transformedResponses, 1);
    }
    finally {
        await proxy.stop();
        await new Promise(resolve => upstream.close(resolve));
    }
});

test('2.8.0 wiring: IPC handlers, manager methods, /defense modal, exploration panel, slash commands, skill & docs', () => {
    const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

    const mainIpc = read('desktop/main/main.js');
    for (const ch of [
        'exploration.frontierRegister',
        'exploration.frontierUpdate',
        'defense.deception.presets',
        'defense.deception.scanDraft',
        'defense.deception.simulate',
        'defense.deception.exportNginx',
        'defense.deception.status',
        'defense.deception.start',
        'defense.deception.stop',
        'defense.waf.state',
        'defense.waf.synthesize',
        'defense.waf.shadowCheck',
        'defense.waf.advanceRound',
        'defense.waf.runDemo',
        'defense.waf.crossValidate',
        'defense.waf.toggleRule',
        'defense.waf.reset',
        'defense.waf.exportModsec',
    ]) {
        assert.ok(mainIpc.includes(`'${ch}'`), `desktop/main/main.js missing IPC ${ch}`);
    }

    const mgr = read('desktop/main/manager.js');
    assert.ok(mgr.includes('explorationFrontierRegister(') && mgr.includes('explorationFrontierUpdate('));

    const runner = read('src/fgs-runner.js');
    assert.ok(runner.includes('fgsScopedSnapshot') && runner.includes('fact_scope_fidelity_notice'));

    const expPanel = read('desktop/renderer/src/exploration-panel.js');
    assert.ok(expPanel.includes('explorationModeSelect') && expPanel.includes('minCoverageInput') && expPanel.includes('exploration-fact-warn'));

    const modal = read('desktop/renderer/src/defense-lab-modal.js');
    assert.ok(modal.includes('openDefenseLabModal') && modal.includes('renderDeception') && modal.includes('renderWaf') && modal.includes('renderCoverage'));

    const composer = read('desktop/renderer/src/composer.js');
    assert.ok(composer.includes("'defense'") && composer.includes("'/defense '"));

    const shortcuts = read('desktop/renderer/src/shortcuts-modal.js');
    assert.ok(shortcuts.includes('/defense') && shortcuts.includes('defenseLab'));

    const rMain = read('desktop/renderer/src/main.js');
    assert.ok(rMain.includes('openDefenseLabModal') && rMain.includes("cmd[1] === 'defense'"));

    const css = read('desktop/renderer/zcode-design.css');
    assert.ok(css.includes('.dl-modal') && css.includes('.dl-metrics') && css.includes('.exploration-fact-warn'));

    assert.ok(fs.existsSync(path.join(ROOT, 'skills/cyber-dual-defense/SKILL.md')));
    assert.ok(read('docs/agent-integration-sources.md').includes('CyberRadix'));
});
