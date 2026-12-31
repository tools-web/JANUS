import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { defaultFastModelFor, fastModelSpec } = await import('../src/config.js');
const { classifyErrorRecoveryActions } = await import('../desktop/renderer/src/error-recovery.js');
const { classifyAttachmentTriage } = await import('../desktop/renderer/src/attachment-triage.js');

test('v2.45.0 defaultFastModelFor & fastModelSpec auto-pair cloud Pro -> Flash while strictly isolating local runtimes', () => {
    assert.equal(defaultFastModelFor({ family: 'deepseek', model: 'deepseek-v4-pro' }), 'deepseek-v4.1-flash');
    assert.equal(defaultFastModelFor({ family: 'deepseek', model: 'deepseek-v4' }), 'deepseek-v4.1-flash');
    assert.equal(defaultFastModelFor({ family: 'deepseek', model: 'deepseek-reasoner' }), 'deepseek-chat');
    assert.equal(defaultFastModelFor({ family: 'deepseek', model: 'deepseek-v4.1-flash' }), undefined);
    assert.equal(defaultFastModelFor({ family: 'glm', model: 'glm-5.4' }), 'glm-5.3-flash');
    assert.equal(defaultFastModelFor({ family: 'glm', model: 'glm-5.3' }), 'glm-5.3-flash');
    assert.equal(defaultFastModelFor({ family: 'glm', model: 'glm-5.3-flash' }), undefined);

    // Cloud auto-pairing when subagentModel is unset
    assert.equal(fastModelSpec({}, { family: 'deepseek', model: 'deepseek-v4-pro' }), 'deepseek-v4.1-flash');
    assert.equal(fastModelSpec({}, { family: 'glm', model: 'glm-5.4' }), 'glm-5.3-flash');

    // Explicit opt-out or override
    assert.equal(fastModelSpec({ autoFastTier: false }, { family: 'deepseek', model: 'deepseek-v4-pro' }), undefined);
    assert.equal(fastModelSpec({ subagentModel: 'inherit' }, { family: 'deepseek', model: 'deepseek-v4-pro' }), undefined);
    assert.equal(fastModelSpec({ subagentModel: 'same' }, { family: 'deepseek', model: 'deepseek-v4-pro' }), undefined);
    assert.equal(fastModelSpec({ subagentModel: 'deepseek-chat' }, { family: 'deepseek', model: 'deepseek-v4-pro' }), 'deepseek-chat');

    // Local Basalt / Strata strictly isolated
    assert.equal(fastModelSpec({}, { integration: 'basalt', family: 'deepseek', model: 'deepseek-v4-pro' }), undefined);
    assert.equal(fastModelSpec({}, { integration: 'strata', family: 'deepseek', model: 'deepseek-v4-pro' }), undefined);
    assert.equal(fastModelSpec({ localSubagents: 'configured' }, { integration: 'strata', family: 'deepseek', model: 'deepseek-v4-pro' }), undefined);
    assert.equal(fastModelSpec({ localSubagents: 'configured', subagentModel: 'deepseek:deepseek-v4.1-flash' }, { integration: 'strata', model: 'local-qwen' }), 'deepseek:deepseek-v4.1-flash');
});

test('v2.45.0 classifyErrorRecoveryActions maps 5 error classes to contextual 1-click actions', () => {
    assert.deepEqual(classifyErrorRecoveryActions(''), []);

    const balance = classifyErrorRecoveryActions('DeepSeek 返回 HTTP 402 Insufficient Balance 余额不足');
    assert.deepEqual(balance.map(a => a.id), ['switch-model', 'open-providers']);

    const auth = classifyErrorRecoveryActions('HTTP 401 Unauthorized: Invalid API Key 身份验证失败');
    assert.deepEqual(auth.map(a => a.id), ['open-providers', 'retry']);

    const overflow = classifyErrorRecoveryActions('HTTP 413: maximum context length exceeded 上下文超限');
    assert.deepEqual(overflow.map(a => a.id), ['prune', 'compact', 'retry']);

    const reasoning = classifyErrorRecoveryActions('HTTP 422 missing reasoning_content field in assistant message');
    assert.deepEqual(reasoning.map(a => a.id), ['compact', 'open-providers']);

    const transient = classifyErrorRecoveryActions('HTTP 503 服务繁忙 overloaded，请稍后重试');
    assert.deepEqual(transient.map(a => a.id), ['retry', 'switch-model']);
});

test('v2.45.0 attachment triage v2 covers source code, crash logs, data tables & infra configs without breaking forensics rules', () => {
    const srcHit = classifyAttachmentTriage([{ name: 'server.ts' }]);
    assert.ok(srcHit);
    assert.equal(srcHit.primaryId, 'source-code');
    assert.ok(srcHit.chips.length >= 2);

    const logHit = classifyAttachmentTriage([{ name: 'panic.log' }]);
    assert.ok(logHit);
    assert.equal(logHit.primaryId, 'log-crash');
    assert.ok(logHit.chips.some(c => c.prompt.startsWith('/ralph ')));

    const dataHit = classifyAttachmentTriage([{ name: 'metrics.sqlite3' }]);
    assert.ok(dataHit);
    assert.equal(dataHit.primaryId, 'data-table');

    const cfgHit = classifyAttachmentTriage([{ name: 'Dockerfile' }]);
    assert.ok(cfgHit);
    assert.equal(cfgHit.primaryId, 'config-infra');

    const pcapHit = classifyAttachmentTriage([{ name: 'capture.pcapng' }]);
    assert.ok(pcapHit);
    assert.equal(pcapHit.primaryId, 'pcap-traffic');
});

test('v2.45.0 Studio UI visual system, appearance gallery, rail quick-switcher, error recovery & version wiring', () => {
    const html = fs.readFileSync(path.join(ROOT, 'desktop/renderer/index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'desktop/renderer/janus-studio-ui.css'), 'utf8');
    const appearance = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/appearance.js'), 'utf8');
    const settings = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/settings.js'), 'utf8');
    const rail = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/rail.js'), 'utf8');
    const transcript = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/transcript.js'), 'utf8');
    const mainRenderer = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/main.js'), 'utf8');
    const wsMode = fs.readFileSync(path.join(ROOT, 'desktop/renderer/src/workspace-mode.js'), 'utf8');
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

    assert.match(pkg.version, /^2\.(?:4[5-9]|[5-9]\d)\./);
    assert.ok(html.includes('href="janus-studio-ui.css"'));
    for (const token of [
        '[data-surface-style="studio"]',
        '[data-surface-style="obsidian"]',
        '[data-surface-style="paper"]',
        '[data-accent="deepseek"]',
        '[data-accent="indigo"]',
        '[data-accent="amber"]',
        '[data-accent="rose"]',
        '[data-density="compact"]',
        '.studio-surface-grid',
        '.studio-accent-row',
        '.err-recovery-bar',
        'prefers-reduced-motion: reduce',
    ]) {
        assert.ok(css.includes(token), `janus-studio-ui.css missing ${token}`);
    }

    assert.ok(appearance.includes("p.accent || 'deepseek'"));
    assert.ok(appearance.includes("p.surfaceStyle || 'studio'"));
    assert.ok(appearance.includes("p.density || 'comfortable'"));

    assert.ok(settings.includes('studio-surface-grid'));
    assert.ok(settings.includes('studio-accent-row'));
    assert.ok(settings.includes("surfaceStyle: s.id"));
    assert.ok(settings.includes("density: v"));
    assert.ok(fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8').includes('## 2.45.0 · 2026-12-30'));

    assert.ok(rail.includes('appearanceMenu('));
    assert.ok(rail.includes("addEventListener('contextmenu'"));

    assert.ok(transcript.includes('classifyErrorRecoveryActions'));
    assert.ok(transcript.includes("AgentTeam: '协作团队'"));
    assert.ok(transcript.includes("RalphCheck: 'Ralph 验收'"));
    assert.ok(transcript.includes('this.a.recoverError'));

    assert.ok(mainRenderer.includes('recoverError: (actionId) =>'));
    assert.ok(mainRenderer.includes('setAppearance: patch =>'));
    assert.ok(wsMode.includes('多智能体协作团队'));
});
