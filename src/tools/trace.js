// 2.6.16 Trace 工具：授权 AWD / 渗透作业的痕迹台账（见 src/trace.js）。只登记 / 改状态，从不自动改动远程靶机。
import { TRACE_KINDS, applyTraceOps, renderTrace } from '../trace.js';
export const TraceTool = {
    name: 'Trace',
    description: `Keep a deployment/trace ledger during AUTHORIZED red-team / AWD / pentest work: register every artifact you leave on a target the moment you leave it, so cleanup later has an input. Use only on targets you are authorized to touch.
- drop a record as soon as you put something on a target: an uploaded file/script/tool (kind "file"), test data written into the target's store — SQLi rows, stored-XSS payloads, test accounts/orders (kind "data"), a new account/config change/cron/started service (kind "account"/"config"/"service"). Give host, loc (exact path, or db.table+locator, or config/account name), purpose, and used=false until the artifact has served its purpose. Register as you go — do NOT batch at the end; cleanup depends entirely on these records.
- At cleanup time this ledger is the checklist, grouped by host. Mark each item: clean (you removed it — say how), keep (intentionally retained, e.g. a webshell/foothold or evidence — don't clean it), or fail (couldn't remove / needs manual handling). solo never mutates a remote target by itself; the actual removal you do with Shell/other tools, Trace only records the outcome.
- The ledger survives context compaction verbatim and is shared with your sub-agents. Several ops can go in one call. Items are never deleted; correct a record with update.`,
    schema: {
        type: 'object',
        properties: {
            ops: {
                type: 'array',
                description: 'Operations to apply, in order',
                items: {
                    type: 'object',
                    properties: {
                        action: { type: 'string', enum: ['drop', 'clean', 'keep', 'fail', 'update'], description: 'drop = register a new artifact; clean/keep/fail = record cleanup outcome by id; update = correct a record' },
                        host: { type: 'string', description: 'drop: the target host/IP/instance the artifact is on' },
                        loc: { type: 'string', description: 'drop: exact location — file path, or db.table + locator, or account/config/cron name' },
                        kind: { type: 'string', enum: TRACE_KINDS, description: 'drop: file | data | account | config | service | other' },
                        purpose: { type: 'string', description: 'drop: what it is for (e.g. webshell, SQLi probe row, test account)' },
                        used: { type: 'boolean', description: 'drop/update: has the artifact already served its purpose (safe to clean)' },
                        id: { type: 'string', description: 'clean/keep/fail/update: the trace id shown in the ledger, e.g. "a7f2.1"' },
                        how: { type: 'string', description: 'clean: how you removed it' },
                        reason: { type: 'string', description: 'keep/fail: why it is kept, or why cleanup failed' },
                        note: { type: 'string', description: 'update: free note' },
                        status: { type: 'string', description: 'update: live | cleaned | kept | failed' },
                    },
                    required: ['action'],
                },
            },
        },
        required: ['ops'],
    },
    readOnly: true,
    label: i => {
        const ops = Array.isArray(i.ops) ? i.ops : [];
        const drop = ops.filter(o => (o?.action ?? 'drop') === 'drop').length;
        const other = ops.length - drop;
        return [drop ? `登记 ${drop} 处` : '', other ? `处置 ${other} 项` : ''].filter(Boolean).join('，') || `${ops.length} 项`;
    },
    async run(input, ctx) {
        if (!ctx.trace)
            throw new Error('Trace ledger is not available here');
        if (!Array.isArray(input.ops) || !input.ops.length)
            throw new Error('ops must be a non-empty array of {action: "drop" | "clean" | "keep" | "fail" | "update", ...}');
        const r = applyTraceOps(ctx.trace(), input.ops, ctx.callId);
        if (r.errors.length && !r.added.length && r.errors.length === input.ops.length)
            throw new Error(`Nothing changed: ${r.errors.join('; ')}`);
        ctx.ui.trace?.(r.state);
        const msg = [`Trace ledger updated${r.added.length ? ` (new ids: ${r.added.join(', ')})` : ''}.`];
        if (r.errors.length)
            msg.push(`Skipped: ${r.errors.join('; ')}`);
        msg.push(`Current ledger:\n${renderTrace(r.state)}`);
        return { content: msg.join('\n'), display: `${r.state.items.length} 处痕迹` };
    },
};
