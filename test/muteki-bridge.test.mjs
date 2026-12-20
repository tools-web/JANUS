import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMutekiHandoff, inspectMuteki, readMutekiConfig } from '../src/muteki-bridge.js';

test('Muteki handoff keeps evidence and verification requirements explicit', () => {
    const handoff = buildMutekiHandoff({ goal: 'triage a supplied disk image', domain: 'dfir', runId: 'case-01' }, { MUTEKI_ENABLE: '1', MUTEKI_WORKSPACE: '/workspace/case' });
    assert.equal(handoff.schema, 'janus.muteki.handoff/v1');
    assert.equal(handoff.domain, 'forensics');
    assert.equal(handoff.run.id, 'case-01');
    assert.equal(handoff.evidence.sha256, true);
    assert.equal(handoff.policy.requireVerificationBeforeReport, true);
    assert.ok(handoff.workers.some(worker => worker.role === 'timeline'));
});

test('Muteki config rejects non HTTP URLs and does not expose credentials', () => {
    const config = readMutekiConfig({ MUTEKI_BASE_URL: 'file:///tmp/muteki', MUTEKI_TOKEN: 'fixture-only' });
    assert.equal(config.baseUrl, null);
    assert.equal(Object.hasOwn(config, 'apiKey'), false);
});

test('Muteki health probe is local and returns an explicit unconfigured result', async () => {
    const result = await inspectMuteki({ env: {} });
    assert.equal(result.configured, false);
    assert.equal(result.available, false);
});

\n