// 2.9.0：Basalt 本地模型引擎原生对接（自动发现、健康/加载进度检查、内置启停、KV 会话亲和、严格单模型禁用子 Agent）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
    PRESETS,
    fastModelSpec,
    needsSetup,
    resolveContextProfile,
    resolveProfile,
} from '../src/config.js';
import {
    LOCAL_SERVER_PORTS,
    inspectLocalProvider,
    isLocalRuntime,
    isManagedLocalIntegration,
    localIntegrationLabel,
} from '../src/local-provider.js';
import {
    BasaltLauncher,
    buildBasaltLaunchCommand,
    detectBasalt,
} from '../src/basalt-launcher.js';
import {
    OpenAIProvider,
    basaltEffort,
    localServerHint,
    requestExtras,
} from '../src/providers/openai.js';
import { ApiError } from '../src/providers/common.js';
import { Agent, keepsDataLocal } from '../src/agent.js';
import { contextLimitFrom } from '../src/context-limits.js';
import { assertImageCapability, isStrictImageProfile } from '../src/image-policy.js';
import { createRuntime } from '../src/runtime.js';
import { isLocalProfile } from '../desktop/renderer/src/workflow-mode.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2900-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test('2.9.0 Basalt config preset, runtime flags, image policy, and context-limit parsing', () => {
    const preset = PRESETS.find(p => p.name === 'basalt');
    assert.ok(preset, 'missing basalt preset');
    assert.equal(preset.group, '本地');
    assert.equal(preset.profile.integration, 'basalt');
    assert.equal(preset.profile.type, 'openai');
    assert.equal(preset.profile.apiMode, 'chat-completions');

    assert.equal(LOCAL_SERVER_PORTS.has('1235'), true);
    assert.equal(isManagedLocalIntegration('basalt'), true);
    assert.equal(isManagedLocalIntegration('strata'), true);
    assert.equal(isManagedLocalIntegration('other'), false);
    assert.equal(localIntegrationLabel('basalt'), 'Basalt');
    assert.equal(localIntegrationLabel('strata'), 'Strata');

    const r = resolveProfile({
        providers: {
            basalt: { type: 'openai', integration: 'basalt', baseURL: 'http://127.0.0.1:1235/v1', model: 'Qwen4-35B-A3B-NVFP4' },
        },
    }, 'basalt');
    assert.equal(r.integration, 'basalt');
    assert.equal(isLocalRuntime(r), true);
    assert.equal(needsSetup(r), false);
    assert.equal(keepsDataLocal(r), true);
    assert.equal(isStrictImageProfile(r), true);
    assert.equal(isLocalProfile(r), true);
    assert.equal(resolveContextProfile(undefined, r.model, r.family, r.integration).key, 'local');

    // 非 loopback 不视为 keepsDataLocal
    assert.equal(keepsDataLocal({ integration: 'basalt', baseURL: 'http://192.168.1.50:1235/v1' }), false);

    // 严格看图报错带 Basalt 文案而非 Strata
    assert.throws(
        () => assertImageCapability({ integration: 'basalt', vision: false }, [{ role: 'user', content: [{ type: 'image' }] }]),
        /此 Basalt 模型已设置为不能看图/,
    );

    // Basalt room_error 与 overflow_error 上下文上限提取
    assert.equal(contextLimitFrom('request exceeds the context window: prompt (90000 tokens) leaves no room to answer in the context (98304); requests are never truncated'), 98304);
    assert.equal(contextLimitFrom('prompt (200000 tokens) + max tokens (80000) exceeds the context (262144); requests are never truncated'), 262144);

    // 未配置 integration 的 1235 端口连接被拒提示提及 Basalt
    const hintErr = localServerHint({ baseURL: 'http://127.0.0.1:1235/v1', local: true }, new ApiError('ECONNREFUSED', 0, true));
    assert.match(hintErr.message, /Basalt/);
});

test('2.9.0 Basalt strictly disables ALL sub-agents (no Task tool, no delegation, ignores localSubagents=configured)', async () => {
    const cfg = {
        provider: 'basalt',
        delegateMore: true,
        localSubagents: 'configured',
        subagentModel: 'openai:gpt-5',
        providers: {
            basalt: { type: 'openai', integration: 'basalt', baseURL: 'http://127.0.0.1:1235/v1', model: 'Qwen4-35B-A3B-NVFP4', contextWindow: 131072 },
            openai: { type: 'openai', baseURL: 'https://api.openai.com/v1', apiKey: 'sk-test-fake', model: 'gpt-5' },
        },
    };
    const main = resolveProfile(cfg, 'basalt');

    // fastModelSpec 对 Basalt 永远返回 undefined（绝不悄悄把子 Agent 切去云端）
    assert.equal(fastModelSpec(cfg, main), undefined);

    // 对比：普通非 Basalt 本地模型在 localSubagents=configured 时仍保留原行为
    const strataMain = resolveProfile({
        ...cfg,
        providers: {
            ...cfg.providers,
            strata: { type: 'openai', integration: 'strata', baseURL: 'http://127.0.0.1:8080/v1', model: 'local-qwen' },
        },
    }, 'strata');
    assert.equal(fastModelSpec(cfg, strataMain), 'openai:gpt-5');

    // createRuntime 创建的 Basalt 主 Agent：subagentsOff() === true，toolDefs() 中绝无 Task 工具
    const rt = await createRuntime({
        cfg,
        cwd: scratch,
        providerName: 'basalt',
        mode: 'ask',
        mcpClients: [],
        ui: new Proxy({}, { get: () => () => { } }),
    });
    assert.equal(rt.subagentsOff(), true);
    const toolNames = rt.agent.toolDefs().map(t => t.name);
    assert.equal(toolNames.includes('Task'), false, 'Basalt main agent must NOT expose Task sub-agent tool');
    assert.ok(toolNames.includes('Read'), 'Basalt main agent must still expose normal direct tools');

    // 动态系统提示词后缀必须声明不开子 Agent，不得包含 delegationGuide
    const suffix = rt.agent.o.systemSuffix(rt.agent.provider.r);
    assert.match(suffix, /本地模型下不开子 Agent/);
    assert.doesNotMatch(suffix, /Sub-agents — use them often/);
    assert.doesNotMatch(suffix, /探索类子 Agent（explore \/ recon \/ solver）跑在云端模型上/);
});

test('2.9.0 Basalt requestExtras & OpenAIProvider send max effort, budgets, no strata_checkpoint, and KV session affinity headers', async () => {
    assert.equal(basaltEffort('off'), 'none');
    assert.equal(basaltEffort('low'), 'low');
    assert.equal(basaltEffort('medium'), 'medium');
    assert.equal(basaltEffort('high'), 'high');
    assert.equal(basaltEffort('xhigh'), 'max');
    assert.equal(basaltEffort('max'), 'max');

    const r = { integration: 'basalt', model: 'Qwen4-35B-A3B-NVFP4', family: 'qwen', baseURL: 'http://127.0.0.1:1235/v1', headers: {}, extraBody: {} };
    const extMed = requestExtras(r, { effort: 'medium', oneShot: true });
    assert.equal(extMed.reasoning_effort, 'medium');
    assert.equal(extMed.reasoning_budget_tokens, 4096);
    assert.equal('strata_checkpoint' in extMed, false, 'Basalt must NOT receive strata_checkpoint');

    const extMax = requestExtras(r, { effort: 'max' });
    assert.equal(extMax.reasoning_effort, 'max');
    assert.equal(extMax.reasoning_budget_tokens, undefined);

    const extOff = requestExtras(r, { effort: 'off' });
    assert.equal(extOff.reasoning_effort, 'none');
    assert.equal(extOff.reasoning_budget_tokens, undefined);

    // 真实回环 HTTP 验证 x-session-id / x-session-conversations: 1、serverSampling 与 timings 解析
    let capturedHeaders = null;
    let capturedBody = null;
    const srv = http.createServer((req, res) => {
        if (req.url === '/v1/chat/completions') {
            capturedHeaders = req.headers;
            let raw = '';
            req.on('data', c => { raw += c; });
            req.on('end', () => {
                capturedBody = JSON.parse(raw);
                res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
                res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'pong' }, finish_reason: null }] })}\n\n`);
                res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 96 } }, timings: { cache_n: 96, prompt_n: 24, prompt_ms: 80, prompt_per_second: 300, predicted_n: 10, predicted_ms: 100, predicted_per_second: 100.5 } })}\n\n`);
                res.end('data: [DONE]\n\n');
            });
            return;
        }
        res.writeHead(404); res.end();
    });
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    try {
        const resolved = resolveProfile({
            providers: {
                basalt: { type: 'openai', integration: 'basalt', baseURL: `http://127.0.0.1:${port}/v1`, model: 'Qwen4-35B-A3B-NVFP4' },
            },
        }, 'basalt');
        const prov = new OpenAIProvider(resolved);
        const out = await prov.call({
            system: 'SYS',
            messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
            tools: [],
            effort: 'xhigh',
            cacheKey: 'sess_basalt_001',
        }, { onText() { }, onThinking() { } });

        assert.equal(capturedHeaders['x-session-id'], 'sess_basalt_001');
        assert.equal(capturedHeaders['x-session-conversations'], '1');
        assert.equal(capturedBody.reasoning_effort, 'max');
        assert.equal(capturedBody.temperature, undefined, 'Basalt should defer to server sampling unless explicitly set');
        assert.equal(capturedBody.cache_prompt, true);
        assert.equal(out.usage.cacheRead, 96);
        assert.equal(out.usage.input, 24);
        assert.equal(out.timings?.decodeTps, 101);
    }
    finally {
        await new Promise(resolve => srv.close(resolve));
    }
});

test('2.9.0 inspectLocalProvider verifies service=basalt, reports loading percent, and extracts capabilities', async () => {
    let mode = 'loading';
    const srv = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (req.url === '/health') {
            if (mode === 'loading') {
                res.end(JSON.stringify({ status: 'ok', service: 'basalt', loaded: false, loading: true, percent: 64.2, model: 'Qwen4-35B-A3B-NVFP4', max_context: 262144, images: true, api_key: false }));
            }
            else if (mode === 'strata') {
                res.end(JSON.stringify({ status: 'ok', service: 'strata', loaded: true, model: 'Qwen4-35B-A3B-NVFP4', max_context: 262144, images: true }));
            }
            else {
                res.end(JSON.stringify({ status: 'ok', service: 'basalt', loaded: true, loading: false, percent: null, model: 'Qwen4-35B-A3B-NVFP4', max_context: 262144, images: true, api_key: false }));
            }
            return;
        }
        if (req.url === '/v1/models') {
            res.end(JSON.stringify({
                object: 'list',
                data: [{
                    id: 'Qwen4-35B-A3B-NVFP4',
                    object: 'model',
                    owned_by: 'basalt',
                    status: { value: mode === 'loading' ? 'loading' : 'loaded' },
                    meta: { n_ctx: 262144 },
                    architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
                }],
            }));
            return;
        }
        res.end('{}');
    });
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    const profile = { type: 'openai', integration: 'basalt', baseURL: `http://127.0.0.1:${port}/v1`, model: 'Qwen4-35B-A3B-NVFP4' };
    try {
        const repLoad = await inspectLocalProvider(profile);
        assert.equal(repLoad.status, 'loading');
        assert.equal(repLoad.serviceConfirmed, true);
        assert.equal(repLoad.service, 'basalt');
        assert.match(repLoad.message, /Basalt 正在加载模型权重（64%）/);

        mode = 'ready';
        const repReady = await inspectLocalProvider(profile);
        assert.equal(repReady.status, 'ready');
        assert.equal(repReady.ok, true);
        assert.equal(repReady.capabilities.contextWindow.value, 262144);
        assert.equal(repReady.capabilities.vision.value, true);

        // 若端口跑的是 Strata 而配置选的是 Basalt，serviceConfirmed 必须为 false
        mode = 'strata';
        const repMismatch = await inspectLocalProvider(profile);
        assert.equal(repMismatch.serviceConfirmed, false);
        assert.equal(repMismatch.status, 'partial');
    }
    finally {
        await new Promise(resolve => srv.close(resolve));
    }
});

test('2.9.0 detectBasalt, buildBasaltLaunchCommand, and BasaltLauncher reuse running external service safely', async () => {
    const fakeAppData = path.join(scratch, 'appdata');
    const launcherDir = path.join(fakeAppData, 'Basalt Launcher');
    const engineDir = path.join(scratch, 'basalt-v0.7.1-windows-x64');
    const modelDir = path.join(scratch, 'models');
    fs.mkdirSync(launcherDir, { recursive: true });
    fs.mkdirSync(path.join(engineDir, 'serve'), { recursive: true });
    fs.mkdirSync(path.join(engineDir, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(engineDir, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin'), { recursive: true });
    fs.mkdirSync(modelDir, { recursive: true });

    const pyExe = path.join(engineDir, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
    const binExe = path.join(engineDir, 'bin', process.platform === 'win32' ? 'basalt.exe' : 'basalt');
    const m1 = path.join(modelDir, '15877d6927c258688b6f5406-Qwen4-35B-A3B-NVFP4.basalt');
    const m2 = path.join(modelDir, '227c595632807c65c3bcaefd-Qwen3.8-27B-QUASAR-NVFP4.basalt');
    fs.writeFileSync(path.join(engineDir, 'serve', 'server.py'), '# stub');
    fs.writeFileSync(pyExe, 'stub');
    fs.writeFileSync(binExe, 'stub');
    fs.writeFileSync(m1, 'weights-1');
    fs.writeFileSync(m2, 'weights-2');
    // 放一个模拟私钥文件确保 detectBasalt 不会读取或透出
    fs.writeFileSync(path.join(launcherDir, 'service-key.bin'), 'SECRET_KEY_DO_NOT_READ');

    const cfgPath = path.join(launcherDir, 'basalt-config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
        version: 2,
        models: [{ model: m1, 'max-context': 262144, 'max-running': 1 }],
        engine: { 'max-context': 262144, vision: 'dynamic', 'max-running': 1 },
        server: { host: '127.0.0.1', port: 1235 },
    }), 'utf8');
    fs.writeFileSync(path.join(launcherDir, 'launcher.json'), JSON.stringify({
        activeTag: 'v0.7.1',
        engineRoots: { 'v0.7.1': engineDir },
        modelDir,
        selectedModel: '15877d6927c258688b6f5406',
        models: [
            { id: '15877d6927c258688b6f5406', name: 'Qwen4-35B-A3B-NVFP4.basalt', path: m1, size: 1024, missing: false },
            { id: '227c595632807c65c3bcaefd', name: 'Qwen3.8-27B-QUASAR-NVFP4.basalt', path: m2, size: 512, missing: false },
        ],
        profile: {
            server: { host: '127.0.0.1', port: 1235 },
            engine: { 'max-context': 262144, vision: 'dynamic', 'max-running': 1 },
            models: { '227c595632807c65c3bcaefd': { 'max-context': 98304 } },
        },
    }), 'utf8');

    const detected = detectBasalt({
        home: scratch,
        env: { APPDATA: fakeAppData, XDG_CONFIG_HOME: fakeAppData },
        platform: process.platform,
    });
    assert.equal(detected.found, true);
    assert.equal(detected.version, 'v0.7.1');
    assert.equal(detected.defaults.port, 1235);
    assert.equal(detected.defaults.baseURL, 'http://127.0.0.1:1235/v1');
    assert.equal(detected.defaults.modelName, 'Qwen4-35B-A3B-NVFP4');
    assert.equal(detected.defaults.context, 262144);
    assert.equal(detected.defaults.vision, true);
    assert.equal(detected.defaults.maxRunning, 1);
    assert.equal(detected.models.length, 2);
    assert.equal(JSON.stringify(detected).includes('SECRET_KEY_DO_NOT_READ'), false);

    // 默认模型优先使用 --config + --host/--port（不修改原文件）
    const cmdDefault = buildBasaltLaunchCommand(detected, { port: 1235 });
    assert.equal(cmdDefault.exe, pyExe);
    assert.deepEqual(cmdDefault.args.slice(0, 5), ['-u', '-m', 'serve.server', '--config', cfgPath]);

    // 切换为第二个模型时使用 --model + --engine-bin，不改写 basalt-config.json
    const cmdAlt = buildBasaltLaunchCommand(detected, { port: 1236, modelPath: m2 });
    assert.ok(cmdAlt.args.includes('--model') && cmdAlt.args.includes(m2));
    assert.ok(cmdAlt.args.includes('--engine-bin') && cmdAlt.args.includes(binExe));

    // status() 在默认 8080 不可达时自动回退探测配置端口 1235，且 start() 直接复用已运行的外部 Basalt
    let spawned = false;
    const launcher = new BasaltLauncher({
        detect: () => detected,
        stateFile: path.join(scratch, 'basalt-launch.json'),
        spawnImpl: () => { spawned = true; throw new Error('should not spawn'); },
        health: async ({ port }) => (port === 1235
            ? { status: 'ready', serviceConfirmed: true, loaded: true, loading: false, percent: null, model: 'Qwen4-35B-A3B-NVFP4', reachable: true }
            : { status: 'unreachable', serviceConfirmed: false, loaded: null, loading: null, percent: null, model: null, reachable: false }),
    });
    const st = await launcher.status({ port: 8080 });
    assert.equal(st.state, 'running');
    assert.equal(st.port, 1235);
    assert.equal(st.running[0].managed, false);

    const startRes = await launcher.start({ port: 1235 });
    assert.equal(startRes.ok, true);
    assert.equal(startRes.reused, true);
    assert.equal(spawned, false);

    // 外部启动的 Basalt 不被 stop() 误杀
    const stopRes = await launcher.stop();
    assert.equal(stopRes.ok, true);
    assert.equal(stopRes.stopped, false);
    assert.equal(stopRes.external, true);
});

test('2.9.0 wiring: no basalt sub-agent added, IPC & renderer launcher controls wired', () => {
    const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

    // 确认未新增任何 basalt 子 Agent 定义
    assert.equal(/\bbasalt\b/i.test(read('src/agents.js')), false, 'Basalt must NOT be registered as a sub-agent');

    const dm = read('desktop/main/main.js');
    for (const ch of ['basalt.detect', 'basalt.status', 'basalt.start', 'basalt.stop']) {
        assert.ok(dm.includes(`'${ch}'`), `desktop/main/main.js missing ${ch}`);
    }
    assert.ok(dm.includes("profile?.integration === 'basalt'"));

    const svc = read('desktop/main/services.js');
    for (const fn of ['export function basaltDetect', 'export function basaltStatus', 'export function startBasalt', 'export function stopBasalt']) {
        assert.ok(svc.includes(fn), `desktop/main/services.js missing ${fn}`);
    }

    const lps = read('desktop/renderer/src/local-provider-settings.js');
    assert.ok(lps.includes('单模型直跑 · 不开子 Agent') && lps.includes('填入已检测配置') && lps.includes('basalt.status') && lps.includes('basalt.start'));

    const settings = read('desktop/renderer/src/settings.js');
    assert.ok(settings.includes('onApplyDetected') && settings.includes('单模型 · 无子 Agent') && settings.includes('syncEngine'));

    const probe = read('src/probe.js');
    assert.ok(probe.includes("r.integration === 'basalt'"));
});
