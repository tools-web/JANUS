import fs from 'node:fs';
import path from 'node:path';

/** Uses the ordinary Agent.permit path. Checker execution is never read-only. */
export function makeAwdpTool(transactions) {
    const validateAction = input => {
        const allowed = ['action', 'source_dir', 'transaction_id', 'scope', 'expires_at', 'checks'];
        if (Object.keys(input).some(key => !allowed.includes(key))) throw new Error('Unexpected AWDP parameter');
        if (!['prepare', 'status', 'verify', 'package', 'rollback'].includes(input.action)) throw new Error('Unknown AWDP action');
        if (input.action !== 'prepare' && ['scope', 'expires_at', 'checks'].some(key => key in input))
            throw new Error('checks, scope and expires_at are accepted only for prepare; later actions use the saved parameters');
    };
    const source = input => {
        if (typeof input.source_dir !== 'string' || !path.isAbsolute(input.source_dir))
            throw new Error('source_dir must be an explicit absolute local directory');
        return fs.realpathSync(input.source_dir);
    };
    return {
        name: 'AwdpPatch',
        description: `Prepare and verify a LOCAL defensive patch using independent baseline and candidate copies.
prepare requires the authorized local source directory, task scope, expiration time (at most seven days), and 1–8 explicit checker argv arrays with absolute executables. Checks run with shell:false and hidden windows; they execute code and are NOT a process or network sandbox. Use only checks authorized for this task.
Checker executable bytes and file arguments are bound at prepare. Local checker scripts must use relative paths. Include checker dependencies and configuration in protectedFiles; dynamic dependencies cannot be inferred and must be declared. Protected checker files cannot be changed in the candidate.
Edit only the returned candidateDir. verify runs the same checks there and binds results to the candidate hash. package reopens a deterministic Solo patch archive and reconstructs it on a separate copy. rollback rehearses pristine restoration and runs the same checks on another copy; it does not undo the candidate or modify the original.
Every call must repeat source_dir matching the saved transaction. A ready result requires verified checks, an unchanged candidate and a successful rollback rehearsal. The archive is a Solo reconstruction bundle, NOT an organizer-specific upload format. No remote deployment or competition submission is performed.`,
        schema: { type: 'object', additionalProperties: false, properties: {
            action: { type: 'string', enum: ['prepare', 'status', 'verify', 'package', 'rollback'] },
            source_dir: { type: 'string' }, transaction_id: { type: 'string' }, scope: { type: 'string' },
            expires_at: { type: 'string', description: 'ISO timestamp within seven days for prepare.' },
            checks: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', additionalProperties: false, properties: {
                name: { type: 'string' }, argv: { type: 'array', minItems: 1, items: { type: 'string' } },
                protectedFiles: { type: 'array', maxItems: 64, items: { type: 'string' }, description: 'Source-relative checker dependencies/configuration that must retain their original bytes.' },
                timeoutMs: { type: 'integer', minimum: 20, maximum: 120000 },
                maxOutputBytes: { type: 'integer', minimum: 256, maximum: 1048576 },
            }, required: ['argv'] } },
        }, required: ['action', 'source_dir'] },
        readOnly: input => input.action === 'status',
        ruleArg: input => `${input.action} ${input.source_dir}`,
        paths: input => {
            validateAction(input);
            const original = source(input);
            const state = input.action === 'prepare' ? null : transactions.status(input.transaction_id);
            if (state && state.sourceDir !== original) throw new Error('source_dir does not match the saved transaction');
            return [original, ...(state ? state.checks : input.checks ?? []).flatMap(check => check.argv ?? []).filter(value => path.isAbsolute(value)),
                ...(state?.checkBindings ?? []).flatMap(binding => binding.externalFiles.map(file => file.path))];
        },
        label: input => {
            validateAction(input);
            const checks = input.action === 'prepare' ? input.checks : transactions.status(input.transaction_id).checks;
            const commands = ['prepare', 'verify', 'rollback'].includes(input.action) ? ` · ${JSON.stringify(checks)}` : '';
            return `本地防守补丁 · ${input.action} · ${input.source_dir}${commands}`;
        },
        async run(input, ctx = {}) {
            validateAction(input);
            const sourceDir = source(input);
            let state;
            if (input.action === 'prepare') {
                state = await transactions.prepare({ sourceDir, checks: input.checks, scope: input.scope,
                    expiresAt: input.expires_at, signal: ctx.signal });
            } else {
                state = transactions.status(input.transaction_id);
                if (state.sourceDir !== sourceDir) throw new Error('source_dir does not match the saved transaction');
                if (['verify', 'package', 'rollback'].includes(input.action))
                    state = await transactions[input.action](input.transaction_id, { signal: ctx.signal });
                else if (input.action !== 'status') throw new Error('Unknown AWDP action');
            }
            return { content: JSON.stringify(state, null, 2), display: `本地防守补丁 · ${state.status}`,
                isError: /_failed$/.test(state.status) };
        },
    };
}
