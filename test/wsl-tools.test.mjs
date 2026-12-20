import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWslEnvironmentTool, makeWslPathTool } from '../src/tools/wsl.js';

test('WslPath converts Windows paths without starting WSL', async () => {
    const tool = makeWslPathTool({ platform: 'win32' });
    const result = await tool.run({ path: 'C:\\case\\evidence\\sample.bin' });
    const payload = JSON.parse(result.content);
    assert.equal(payload.wslPath, '/mnt/c/case/evidence/sample.bin');
    await assert.rejects(() => tool.run({ path: 'C:\\x', extra: true }), /Unexpected WSL path parameter/);
});

test('WslEnvironment reports live status and cached fields without exposing commands', async () => {
    const tool = makeWslEnvironmentTool({
        status: async () => ({ available: true, distro: 'Ubuntu-24.04' }),
    }, { platform: 'win32' });
    const result = await tool.run({});
    const payload = JSON.parse(result.content);
    assert.equal(payload.available, true);
    assert.equal(payload.distro, 'Ubuntu-24.04');
    assert.ok(Object.hasOwn(payload, 'pathExamples'));
    await assert.rejects(() => tool.run({ command: 'id' }), /WSL environment accepts no parameters/);
});
