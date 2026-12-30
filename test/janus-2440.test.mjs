import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AgentTeam } from '../src/agent-team.js';
import { inferTeamPresetForDomain, parseSlashRalphCommand, parseSlashTeamCommand } from '../src/deepseek-harness.js';
import { OpenAIProvider, requestExtras } from '../src/providers/openai.js';
import { detectInputArtifact } from '../desktop/renderer/src/input-triage.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('2.44.0 AgentTeam.buildPlanPrompt generates roster-aware DAG planning & Wave 1 launch instruction', () => {
    const team = new AgentTeam('plan-2440', { persist: false });
    team.createTeam({ preset: 'fullstack-dev', goal: '实现 OAuth2 刷新中间件' });

    const cloudPrompt = team.buildPlanPrompt({ isLocal: false, autoAdvance: true });
    assert.match(cloudPrompt, /实现 OAuth2 刷新中间件/);
    assert.match(cloudPrompt, /builder-a/);
    assert.match(cloudPrompt, /target_files/);
    assert.match(cloudPrompt, /team_task_id/);
    assert.match(cloudPrompt, /全自动多波次推进/);

    const localPrompt = team.buildPlanPrompt({ isLocal: true, autoAdvance: false });
    assert.match(localPrompt, /本机单槽引擎/);
    assert.match(localPrompt, /严禁并行调用多个 Task/);
});

test('2.44.0 parseSlashTeamCommand & parseSlashRalphCommand handle direct execution, domain inference & flags', () => {
    assert.equal(inferTeamPresetForDomain('security'), 'security-raid');
    assert.equal(inferTeamPresetForDomain('forensics'), 'dfir-squad');
    assert.equal(inferTeamPresetForDomain('research'), 'deep-research');
    assert.equal(inferTeamPresetForDomain('coding'), 'fullstack-dev');

    assert.deepEqual(parseSlashTeamCommand(''), { action: 'open', tab: 'board' });
    assert.deepEqual(parseSlashTeamCommand('roster'), { action: 'open', tab: 'roster' });
    assert.deepEqual(parseSlashTeamCommand('dispatch --auto'), { action: 'dispatch', autoAdvance: true });
    assert.deepEqual(parseSlashTeamCommand('auto off'), { action: 'auto', enabled: false });
    assert.deepEqual(parseSlashTeamCommand('auto on'), { action: 'auto', enabled: true });
    assert.deepEqual(parseSlashTeamCommand('report'), { action: 'report' });
    assert.deepEqual(parseSlashTeamCommand('dissolve'), { action: 'dissolve' });
    assert.deepEqual(parseSlashTeamCommand('审计登录越权漏洞', 'security'), {
        action: 'plan', preset: 'security-raid', goal: '审计登录越权漏洞',
    });
    assert.deepEqual(parseSlashTeamCommand('deep-research 对比主流框架', 'coding'), {
        action: 'plan', preset: 'deep-research', goal: '对比主流框架',
    });

    assert.deepEqual(parseSlashRalphCommand(''), { action: 'open' });
    assert.deepEqual(parseSlashRalphCommand('stop'), { action: 'stop' });
    assert.deepEqual(parseSlashRalphCommand('修复鉴权失败 --check "npm test" --rounds 7'), {
        action: 'start', goal: '修复鉴权失败', checkCommand: 'npm test', maxRounds: 7,
    });
});

test('2.44.0 input-triage v3 detects stack traces (-> /ralph), Git diffs (-> review/test) & JSON snippets at 0ms', () => {
    const pyTrace = [
        'Traceback (most recent call last):',
        '  File "app.py", line 42, in handle',
        '    return parse(payload)',
        'TypeError: expected bytes-like object, not str',
    ].join('\n');
    const hitErr = detectInputArtifact(pyTrace);
    assert.equal(hitErr?.kind, 'stack-trace');
    assert.ok(hitErr.actions.some(a => a.id === 'to-ralph' && a.value.startsWith('/ralph ')));

    const diffText = [
        'diff --git a/src/auth.js b/src/auth.js',
        '--- a/src/auth.js',
        '+++ b/src/auth.js',
        '@@ -10,3 +10,4 @@',
        '+if (!token) return null;',
    ].join('\n');
    const hitDiff = detectInputArtifact(diffText);
    assert.equal(hitDiff?.kind, 'git-diff');
    assert.ok(hitDiff.actions.some(a => a.id === 'diff-review'));
    assert.ok(hitDiff.actions.some(a => a.id === 'diff-test'));

    const jsonText = '{"model":"deepseek-v4-pro","maxTokens":32000,"thinking":true}';
    const hitJson = detectInputArtifact(jsonText);
    assert.equal(hitJson?.kind, 'json-snippet');
    assert.ok(hitJson.actions.some(a => a.id === 'json-copy' && a.mode === 'copy'));
});

test('2.44.0 DeepSeek OpenAI provider emits thinking+reasoning_effort and omits temperature/top_p when thinking is active', async () => {
    const extras = requestExtras(
        { family: 'deepseek', model: 'deepseek-v4-pro', thinking: true },
        { effort: 'high' },
    );
    assert.deepEqual(extras.thinking, { type: 'enabled' });
    assert.equal(extras.reasoning_effort, 'high');

    // Verify OpenAIProvider omits temperature & top_p for DeepSeek thinking requests
    let sentBody = null;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
        sentBody = JSON.parse(init.body);
        return new Response(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 60 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    try {
        const prov = new OpenAIProvider({
            name: 'deepseek-openai',
            family: 'deepseek',
            model: 'deepseek-v4-pro',
            baseURL: 'https://api.deepseek.com/v1',
            apiKey: 'sk-dummy',
            thinking: true,
            sampling: { temperature: 0.5, topP: 0.95 },
        });
        await prov.call(
            { system: 'SYS', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: [], effort: 'high', signal: new AbortController().signal },
            { onText() {}, onThinking() {} },
        );
        assert.ok(sentBody, 'captured OpenAI request body');
        assert.equal(sentBody.temperature, undefined, 'temperature omitted while DeepSeek thinking is active');
        assert.equal(sentBody.top_p, undefined, 'top_p omitted while DeepSeek thinking is active');
        assert.deepEqual(sentBody.thinking, { type: 'enabled' });
    }
    finally {
        globalThis.fetch = origFetch;
    }
});

test('2.44.0 Desktop IPC, Workbench planAndRun/Ralph escalation, smart slash UX & version 2.44.0 parity', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.match(pkg.version, /^2\.(?:44|4[5-9]|[5-9]\d)\.\d+$/);

    const mainIpc = fs.readFileSync(path.join(ROOT, 'desktop', 'main', 'main.js'), 'utf8');
    assert.ok(mainIpc.includes("'team.planAndRun'"), 'IPC team.planAndRun registered');

    const twJs = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'team-workbench-modal.js'), 'utf8');
    assert.match(twJs, /team\.planAndRun/);
    assert.match(twJs, /组建并自动拆解启动/);
    assert.match(twJs, /转入 Ralph 纠错/);

    const rendMain = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'src', 'main.js'), 'utf8');
    assert.match(rendMain, /parseSlashTeamCommand/);
    assert.match(rendMain, /parseSlashRalphCommand/);
    assert.match(rendMain, /team\.planAndRun/);
});
