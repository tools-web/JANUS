import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2370-'));
process.env.SOLO_HOME = path.join(scratch, 'solo-home');
fs.mkdirSync(process.env.SOLO_HOME, { recursive: true });
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const {
    CTF_FLAG_REGEX_TEXT,
    CTF_OUTPUT_TEMPLATE,
    CTF_PERSONA_VERSION,
    buildCtfPersonaPrompt,
} = await import('../src/ctf-persona.js');
const {
    PRESETS,
    defaultContextWindow,
    defaultVision,
    resolveProfile,
} = await import('../src/config.js');
const {
    AnthropicProvider,
    anthropicProviderTimeouts,
    isGlmForcedThinking,
    mapGlmAnthropicEffort,
} = await import('../src/providers/anthropic.js');
const { requestExtras } = await import('../src/providers/openai.js');
const { errorFromProvider } = await import('../src/providers/common.js');
const { createRuntime, glm54Guide, isGlm54Plus } = await import('../src/runtime.js');
const { localHost } = await import('../src/host.js');

test('2.37.0 JANUS CTF persona covers v3.0 methodology, AWDP, ECHO, output template, and local compact mode without personal paths', () => {
    assert.equal(CTF_PERSONA_VERSION, '3.0-janus');
    const full = buildCtfPersonaPrompt({ isLocal: false, platform: 'win32' });
    const slim = buildCtfPersonaPrompt({ isLocal: true, platform: 'win32' });
    assert.ok(slim.length < full.length * 0.65, `local CTF persona should be compact (${slim.length} vs ${full.length})`);
    for (const text of [full, slim]) {
        assert.match(text, /原件只读/);
        assert.match(text, /三轮止损|3 次实质操作无新证据/);
        assert.match(text, /AWDP/);
        assert.match(text, /ECHO/);
        assert.match(text, /## 结论/);
        assert.match(text, /## 核心思路与证据链/);
        assert.match(text, /## 复现命令与脚本/);
        assert.match(text, /ctf-anti-trap/);
        assert.doesNotMatch(text, /C:\\Users\\|\/home\/|\.codex/i, 'portable JANUS persona must never hardcode personal paths or Codex paths');
    }
    assert.ok(CTF_OUTPUT_TEMPLATE.includes('work/<题目名>/solve/solve.py'));
    assert.match(CTF_FLAG_REGEX_TEXT, /dasctf/);
});

test('2.37.0 runtime injects JANUS CTF persona only in security domain (respecting ctfPersona toggle) and adds GLM-5.4 guide', async () => {
    const cfg = {
        provider: 'glm-anthropic',
        providers: {
            'glm-anthropic': {
                type: 'anthropic',
                baseURL: 'https://open.bigmodel.cn/api/anthropic',
                apiKey: 'fixture-only',
                model: 'glm-5.4',
            },
        },
    };
    const mkRuntime = async (workDomain, ctfPersona = true) => createRuntime({
        cwd: scratch,
        cfg: { ...cfg, ctfPersona },
        providerName: 'glm-anthropic',
        host: localHost(),
        mode: 'ask',
        interactive: false,
        workDomain: () => workDomain,
        workspaceMode: () => 'work',
    });

    const secRt = await mkRuntime('security', true);
    const secSuffix = secRt.agent.o.systemSuffix(secRt.agent.provider.r);
    assert.match(secSuffix, /JANUS 专属 CTF 攻防专家人格/);
    assert.match(secSuffix, /## 核心思路与证据链/);
    assert.match(secSuffix, /GLM-5\.4 执行优化守则/);

    const codingRt = await mkRuntime('coding', true);
    const codingSuffix = codingRt.agent.o.systemSuffix(codingRt.agent.provider.r);
    assert.doesNotMatch(codingSuffix, /JANUS 专属 CTF 攻防专家人格/);
    assert.match(codingSuffix, /GLM-5\.4 执行优化守则/);

    const offRt = await mkRuntime('security', false);
    const offSuffix = offRt.agent.o.systemSuffix(offRt.agent.provider.r);
    assert.doesNotMatch(offSuffix, /JANUS 专属 CTF 攻防专家人格/);

    assert.equal(isGlm54Plus('glm-5.4'), true);
    assert.equal(isGlm54Plus('glm-5-4'), true);
    assert.equal(isGlm54Plus('glm-5.3'), false);
    assert.match(glm54Guide('sub'), /GLM-5\.4/);
});

test('2.37.0 GLM-5.4 full adaptation: 1M ctx, 65K output, native vision, presets, Anthropic/OpenAI thinking+effort, marathon timeouts, and auth 1000 error', () => {
    // 1. Config rules & presets
    for (const modelId of ['glm-5.4', 'glm-5-4']) {
        assert.equal(defaultContextWindow('anthropic', modelId, 'glm'), 1_000_000);
        assert.equal(defaultVision('glm', modelId), true);
        const profAnt = resolveProfile({
            provider: 'g',
            providers: { g: { type: 'anthropic', baseURL: 'https://open.bigmodel.cn/api/anthropic', model: modelId } },
        }, 'g');
        assert.equal(profAnt.family, 'glm');
        assert.equal(profAnt.contextWindow, 1_000_000);
        assert.equal(profAnt.maxTokens, 65_536);
        assert.equal(profAnt.vision, true);
    }
    const glmPresets = PRESETS.filter(p => p.group === 'GLM');
    assert.ok(glmPresets.length >= 5);
    for (const p of glmPresets) {
        assert.equal(p.modelHint, 'glm-5.4', `${p.name} modelHint should default to glm-5.4`);
        assert.equal(p.models[0], 'glm-5.4', `${p.name} models should list glm-5.4 first`);
    }

    // 2. Anthropic provider thinking, effort, sampling protection, and 240s/300s marathon timeouts
    assert.equal(isGlmForcedThinking('glm-5.4'), true);
    assert.equal(isGlmForcedThinking('glm-5-4'), true);
    assert.equal(isGlmForcedThinking('glm-4.7'), false);
    assert.equal(mapGlmAnthropicEffort('max'), 'max');
    assert.equal(mapGlmAnthropicEffort('low'), 'low');
    assert.equal(mapGlmAnthropicEffort('medium'), 'high');

    const r54 = {
        name: 'glm-anthropic',
        type: 'anthropic',
        family: 'glm',
        model: 'glm-5.4',
        baseURL: 'https://open.bigmodel.cn/api/anthropic',
        maxTokens: 65_536,
        vision: true,
        sampling: { temperature: 0.7, topP: 0.9 },
    };
    const p54 = new AnthropicProvider(r54);
    const bodyMax = p54.body({
        system: 'sys',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [],
        effort: 'max',
    }, false);
    assert.deepEqual(bodyMax.thinking, { type: 'enabled' });
    assert.deepEqual(bodyMax.output_config, { effort: 'max' });
    assert.equal(bodyMax.temperature, undefined, 'custom temperature omitted during forced thinking');
    assert.equal(bodyMax.top_p, undefined);

    // Forced thinking on glm-5.4 ignores effort='off' and never sends thinking.type='disabled'
    const bodyOff = p54.body({
        system: 'sys',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [],
        effort: 'off',
    }, false);
    assert.deepEqual(bodyOff.thinking, { type: 'enabled' });
    assert.equal(bodyOff.output_config, undefined);

    // Gateway compatibility: learnFrom drops output_config cleanly on 400/422
    assert.equal(p54.learnFrom('Invalid parameter: output_config is not supported', bodyMax), true);
    const bodyRetry = p54.body({
        system: 'sys',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [],
        effort: 'max',
    }, false);
    assert.equal(bodyRetry.output_config, undefined);

    // Marathon timeouts for GLM-5.4 vs older GLM vs Claude
    assert.deepEqual(anthropicProviderTimeouts(r54), { headersTimeoutMs: 240_000, idleMs: 300_000 });
    assert.deepEqual(anthropicProviderTimeouts({ ...r54, model: 'glm-4.7' }), { headersTimeoutMs: 180_000, idleMs: 300_000 });
    assert.deepEqual(anthropicProviderTimeouts({ ...r54, family: 'claude', model: 'claude-sonnet-5-5' }), { headersTimeoutMs: 120_000, idleMs: 180_000 });

    // 3. OpenAI protocol extras for glm-5-4 & glm-5.4
    const oaiExtras = requestExtras({ family: 'glm', model: 'glm-5-4' }, { effort: 'max', tools: [{ name: 'Read' }] });
    assert.deepEqual(oaiExtras.thinking, { type: 'enabled', clear_thinking: false });
    assert.equal(oaiExtras.reasoning_effort, 'max');
    assert.equal(oaiExtras.tool_stream, true);

    // 4. Zhipu 401 code 1000 auth error surfaces clear actionable Chinese hint without retrying
    const authErr = errorFromProvider({ error: { type: '1000', message: '身份验证失败。' } }, 401);
    assert.equal(authErr.retryable, false);
    assert.equal(authErr.category, 'auth');
    assert.match(authErr.message, /open\.bigmodel\.cn\/usercenter\/apikeys/);
});

test('2.37.0 /persona command, ctfPersona setting toggle, and IPC preview are wired into desktop', () => {
    const mainMain = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'main', 'main.js'), 'utf8');
    const services = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'main', 'services.js'), 'utf8');
    const renMain = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'main.js'), 'utf8');
    const composer = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'composer.js'), 'utf8');
    const settings = fs.readFileSync(path.join(APP_ROOT, 'desktop', 'renderer', 'src', 'settings.js'), 'utf8');

    assert.match(mainMain, /'ctfPersona\.preview'/);
    assert.match(services, /ctfPersona: cfg\.ctfPersona !== false/);
    assert.match(services, /'ctfPersona'/);
    assert.match(renMain, /openCtfPersonaModal/);
    assert.match(renMain, /cmd\[1\] === 'persona'/);
    assert.match(composer, /name: 'persona'/);
    assert.match(composer, /'\/persona '/);
    assert.match(settings, /cfg\.ctfPersona !== false/);
});
