import { buildMutekiHandoff, inspectMuteki } from '../muteki-bridge.js';

export function makeMutekiBridgeTool() {
    return {
        name: 'MutekiBridge',
        description: 'Optional read-only bridge to an external Muteki control plane. Use status to check /api/health or handoff to produce a stable parallel-worker, shared-evidence and verification manifest. No credentials are read or returned, and no remote run is created by this tool.',
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['status', 'handoff'], description: 'status checks the configured Muteki service, handoff creates a local JSON manifest' },
                goal: { type: 'string' },
                domain: { type: 'string', enum: ['attack-defense', 'forensics', 'programming', 'incident-response', 'fusion'] },
                workspace: { type: 'string' },
                evidenceDir: { type: 'string' },
                runId: { type: 'string' },
                parallelism: { type: 'integer', minimum: 1, maximum: 8 },
                workers: { type: 'array', items: { type: 'string' }, maxItems: 8 },
            },
            additionalProperties: false,
        },
        readOnly: true,
        label: input => input?.action === 'status' ? '探测 Muteki 控制面' : '生成 Muteki handoff',
        async run(input = {}) {
            if (input.action === 'status') {
                const result = await inspectMuteki();
                return { content: JSON.stringify(result, null, 2), display: result.available ? 'Muteki · 可用' : 'Muteki · 未连接' };
            }
            const manifest = buildMutekiHandoff(input);
            return { content: JSON.stringify(manifest, null, 2), display: `Muteki handoff · ${manifest.domain}` };
        },
    };
}

\n