import { buildMutekiHandoff, inspectMuteki, validateMutekiHandoff } from '../muteki-bridge.js';

export function makeMutekiBridgeTool() {
    return {
        name: 'MutekiBridge',
        description: 'Optional read-only bridge to an external Muteki control plane. Use status to check /api/health, handoff to produce a stable parallel-worker/shared-evidence manifest, or validate to verify a janus.muteki.handoff/v1 manifest for schema invariants and secret-leak safety. No credentials are read or returned, and no remote run is created by this tool.',
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['status', 'handoff', 'validate'], description: 'status checks /api/health, handoff builds a local JSON manifest, validate audits an existing manifest for schema and secret-leak safety' },
                goal: { type: 'string' },
                domain: { type: 'string', enum: ['attack-defense', 'forensics', 'programming', 'incident-response', 'fusion'] },
                workspace: { type: 'string' },
                evidenceDir: { type: 'string' },
                runId: { type: 'string' },
                parallelism: { type: 'integer', minimum: 1, maximum: 8 },
                workers: { type: 'array', items: { type: 'string' }, maxItems: 8 },
                manifest: { type: 'object', description: 'Optional janus.muteki.handoff/v1 object to audit when action is validate' },
            },
            additionalProperties: false,
        },
        readOnly: true,
        label: input => input?.action === 'status'
            ? '探测 Muteki 控制面'
            : input?.action === 'validate'
                ? '校验 Muteki handoff 清单'
                : '生成 Muteki handoff',
        async run(input = {}) {
            if (input.action === 'status') {
                const result = await inspectMuteki();
                return { content: JSON.stringify(result, null, 2), display: result.available ? 'Muteki · 可用' : 'Muteki · 未连接' };
            }
            if (input.action === 'validate') {
                const target = input.manifest ?? buildMutekiHandoff(input);
                const report = validateMutekiHandoff(target);
                return {
                    content: JSON.stringify(report, null, 2),
                    display: report.valid ? 'Muteki handoff · 校验通过' : `Muteki handoff · ${report.errors.length} 项错误`,
                };
            }
            const manifest = buildMutekiHandoff(input);
            return { content: JSON.stringify(manifest, null, 2), display: `Muteki handoff · ${manifest.domain}` };
        },
    };
}
