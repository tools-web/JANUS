// AdGraph 工具：免 Neo4j 只读解析 BloodHound / SharpHound JSON 导出，自动发现域内最短提权路径、ADCS ESC1/ESC4/ESC8 风险与防御咽喉点。
import path from 'node:path';
import { analyzeAdAttackPaths, formatAdAttackReport } from '../ad-graph.js';

export function makeAdGraphTool(host) {
    const abs = (p, cwd) => (p ? host.resolve(cwd, String(p)) : cwd);
    return {
        name: 'AdGraph',
        description: `Analyze offline Active Directory BloodHound / SharpHound (v4-v6) JSON exports in read-only mode without Neo4j.
- Discovers shortest privilege-escalation paths (MemberOf, AdminTo, HasSession, GenericAll, WriteDacl, ForceChangePassword, Enroll…) to Tier-0 / Domain Admins.
- Audits ADCS Certificate Templates & Enterprise CAs for ESC1, ESC4, and ESC8, plus Kerberoasting, AS-REP Roasting, and Unconstrained Delegation.
- Computes SpecterOps APM defensive choke points (single ACLs/templates severing the most Tier-0 attack paths).`,
        schema: {
            type: 'object',
            properties: {
                target: { type: 'string', description: 'Directory containing SharpHound/BloodHound *.json files or a single JSON file (defaults to cwd)' },
                start_node: { type: 'string', description: 'Optional starting user/group/computer name or SID (defaults to low-privileged & owned principals)' },
                target_node: { type: 'string', description: 'Optional target principal name or SID (defaults to Domain Admins / Enterprise Admins / Tier-0)' },
                max_depth: { type: 'integer', description: 'Max BFS hop depth (default 8, max 16)' },
                max_paths: { type: 'integer', description: 'Max attack paths to return (default 15, max 40)' },
            },
        },
        readOnly: true,
        label: i => (i?.target ? path.basename(String(i.target)) : 'BloodHound AD/ADCS'),
        paths: (i, cwd) => [abs(i?.target, cwd)],
        async run(input, ctx) {
            const targetPath = abs(input?.target, ctx.cwd);
            const maxDepth = Math.min(16, Math.max(1, Number(input?.max_depth) || 8));
            const maxPaths = Math.min(40, Math.max(1, Number(input?.max_paths) || 15));
            const res = analyzeAdAttackPaths(targetPath, {
                startNode: input?.start_node || '',
                targetNode: input?.target_node || '',
                maxDepth,
                maxPaths,
            });
            return {
                content: formatAdAttackReport(res),
                display: `${res.attackPaths.length} 条提权链 · ${res.findings.adcsVulnerabilities.length} 项 ADCS`,
            };
        },
    };
}
