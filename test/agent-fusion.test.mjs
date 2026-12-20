import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_AGENTS } from '../src/agents.js';
import { delegationGuide } from '../src/runtime.js';

test('fusion and incident-response sub-agents are available with cross-domain guidance', () => {
    const byName = new Map(BUILTIN_AGENTS.map(agent => [agent.name, agent]));
    for (const name of ['fusion', 'ir']) {
        const agent = byName.get(name);
        assert.ok(agent, `${name} agent is missing`);
        assert.match(agent.prompt, /Windows/);
        assert.match(agent.prompt, /WSL/);
        assert.match(agent.prompt, /状态断言 \/ State/);
    }
    const guide = delegationGuide(['explore', 'fusion', 'ir']);
    assert.match(guide, /Task "fusion"/);
    assert.match(guide, /Task "ir"/);
});
