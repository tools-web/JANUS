import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    effectiveHomeOptions,
    mergeHomeOptions,
    pendingSessionOptions,
} from '../desktop/renderer/src/home-options.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');

const sampleConfig = {
    provider: 'deepseek',
    effort: 'low',
    permissionMode: 'yolo',
    serviceTier: 'default',
    showThinking: false,
    profiles: [
        { name: 'deepseek', model: 'deepseek-v4.1-flash', models: ['deepseek-v4.1-flash', 'deepseek-v4.1-reasoner'], hasKey: true, serviceTierInfo: { fastSupported: false } },
        { name: 'openai', model: 'gpt-5.4', models: ['gpt-5.4', 'gpt-5.4-mini'], hasKey: true, serviceTierInfo: { fastSupported: true } },
    ],
};
const samplePrefs = { defaultMode: 'ask', web: true };

test('mergeHomeOptions stages model/provider/effort/mode/web without mutating input', () => {
    const initial = {};
    const step1 = mergeHomeOptions(initial, { provider: 'openai', model: 'gpt-5.4' }, sampleConfig);
    assert.deepEqual(initial, {});
    assert.equal(step1.provider, 'openai');
    assert.equal(step1.model, 'gpt-5.4');

    const step2 = mergeHomeOptions(step1, { effort: 'high', mode: 'plan', web: false, serviceTier: 'priority', showThinking: true }, sampleConfig);
    const eff = effectiveHomeOptions(step2, sampleConfig, samplePrefs);
    assert.equal(eff.provider, 'openai');
    assert.equal(eff.model, 'gpt-5.4');
    assert.equal(eff.effort, 'high');
    assert.equal(eff.mode, 'plan');
    assert.equal(eff.web, false);
    assert.equal(eff.serviceTier, 'priority');
    assert.equal(eff.showThinking, true);

    // 切换回不支持 Fast 的服务商时，自动清除旧 model 覆写并回退 serviceTier 为 default
    const step3 = mergeHomeOptions(step2, { provider: 'deepseek' }, sampleConfig);
    assert.equal(step3.provider, 'deepseek');
    assert.equal(step3.model, undefined);
    assert.equal(step3.serviceTier, 'default');
    const eff3 = effectiveHomeOptions(step3, sampleConfig, samplePrefs);
    assert.equal(eff3.model, 'deepseek-v4.1-flash');
    assert.equal(eff3.serviceTier, 'default');
});

test('pendingSessionOptions returns null when empty and clean payload when staged', () => {
    assert.equal(pendingSessionOptions({}), null);
    assert.equal(pendingSessionOptions(null), null);
    const staged = mergeHomeOptions({}, { provider: 'deepseek', model: 'deepseek-v4.1-reasoner', effort: 'xhigh', web: false }, sampleConfig);
    assert.deepEqual(pendingSessionOptions(staged), {
        provider: 'deepseek',
        model: 'deepseek-v4.1-reasoner',
        effort: 'xhigh',
        web: false,
    });
});

test('renderer main.js stages homeOptions on home screen instead of calling ensureSession and carries draft on session creation', () => {
    const mainSrc = fs.readFileSync(path.join(appRoot, 'desktop/renderer/src/main.js'), 'utf8');
    const setOptionsBlock = mainSrc.slice(mainSrc.indexOf('setOptions: async (o) =>'), mainSrc.indexOf('openSettings: page =>'));
    assert.match(setOptionsBlock, /if \(!v\)/);
    assert.match(setOptionsBlock, /mergeHomeOptions\(S\.homeOptions,\s*o,\s*S\.config\)/);
    assert.doesNotMatch(setOptionsBlock, /ensureSession\(\)/);

    const ensureIdx = mainSrc.indexOf('async function ensureSession(');
    const ensureBlock = mainSrc.slice(ensureIdx, ensureIdx + 950);
    assert.match(ensureBlock, /pendingSessionOptions\(S\.homeOptions\)/);
    assert.match(ensureBlock, /createSessionAt\(S\.homeCwd,\s*pending \|\| undefined\)/);
    assert.match(ensureBlock, /draftKey === 'home' && !opts\.dropHomeDraft \? composer\.takeDraft\(\) : null/);
});

test('manager.create forwards effort, web, showThinking and uses selected provider for Fast tier check', () => {
    const mgrSrc = fs.readFileSync(path.join(appRoot, 'desktop/main/manager.js'), 'utf8');
    const createIdx = mgrSrc.indexOf('async create(loc, o = {})');
    const createBlock = mgrSrc.slice(createIdx, createIdx + 3000);
    assert.match(createBlock, /const name = o\.provider \|\| activeProviderName\(this\.cfg\)/);
    assert.match(createBlock, /if \(o\.effort !== undefined\)/);
    assert.match(createBlock, /if \(o\.showThinking !== undefined\)/);
    assert.match(createBlock, /if \(o\.web !== undefined\)/);
});
