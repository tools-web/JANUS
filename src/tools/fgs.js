import { fgsCoverageStats, fgsSnapshot, fgsView } from '../fgs.js';
import { createHash } from 'node:crypto';

const PLAN_ACTIONS = Object.freeze({
    'goal.add': { fields: ['text', 'parentId'], required: ['text', 'parentId'] },
    'goal.retire': { fields: ['goalId'], required: ['goalId'] },
    'step.add': { fields: ['text', 'goalId', 'factIds', 'priority', 'executor', 'requireReview'], required: ['text', 'goalId'] },
    'step.priority': { fields: ['stepId', 'priority'], required: ['stepId', 'priority'] },
    'step.discard': { fields: ['stepId', 'reason'], required: ['stepId'] },
    'run.propose': { fields: ['reason', 'proofFactIds', 'proofFindingIds'], required: ['reason'] },
});
const REVISION = { type: 'integer', minimum: 0, description: 'Exact current graph revision from FGSRead. A conflict changes nothing; read again before deciding a new update.' };
const IDS = { type: 'array', items: { type: 'string' }, maxItems: 256, uniqueItems: true };
const TEXT = { type: 'string', minLength: 1, maxLength: 8000 };
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const COLLECTIONS = ['goals', 'steps', 'facts', 'findings', 'hints', 'receipts', 'frontier'];
const FRONTIER_STATUSES = ['untested', 'in_progress', 'tested_clean', 'vulnerable', 'blocked_partial', 'out_of_scope'];
const SCENARIOS = ['default', 'external-pentest', 'internal-lateral', 'vuln-research', 'code-audit'];

function record(value, label, fields, required = []) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
        throw new Error(`${label} must be a plain object`);
    for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== 'string' || FORBIDDEN.has(key) || !fields.includes(key))
            throw new Error(`${label} contains an unsupported field: ${String(key)}`);
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !Object.hasOwn(descriptor, 'value'))
            throw new Error(`${label}.${key} must be a data value`);
    }
    for (const key of required)
        if (!Object.hasOwn(value, key) || value[key] === undefined || value[key] === null)
            throw new Error(`${label}.${key} is required`);
    return value;
}

function revision(value) {
    if (!Number.isSafeInteger(value) || value < 0)
        throw new Error('revision must be a non-negative safe integer');
    return value;
}

function string(value, field, max = 8000, allowEmpty = false) {
    if (typeof value !== 'string' || (!allowEmpty && !value.trim()) || value.length > max)
        throw new Error(`${field} must be a ${allowEmpty ? '' : 'non-empty '}string of at most ${max} characters`);
}

function references(value, field, required = false) {
    if (value === undefined && !required)
        return;
    if (!Array.isArray(value) || value.length > 256 || (required && !value.length) || new Set(value).size !== value.length)
        throw new Error(`${field} must be ${required ? 'a non-empty' : 'an'} array of unique IDs (at most 256)`);
    for (const id of value)
        string(id, field, 200);
}

function planPayload(action, value) {
    const shape = PLAN_ACTIONS[action];
    if (!Object.hasOwn(PLAN_ACTIONS, action))
        throw new Error('Unsupported FGSPlan action');
    record(value, 'payload', shape.fields, shape.required);
    for (const field of ['text', 'parentId', 'goalId', 'stepId', 'reason'])
        if (value[field] !== undefined)
            string(value[field], `payload.${field}`, field.endsWith('Id') ? 200 : 8000);
    if (value.executor !== undefined)
        string(value.executor, 'payload.executor', 120, true);
    if (value.requireReview !== undefined && typeof value.requireReview !== 'boolean')
        throw new Error('payload.requireReview must be a boolean');
    if (value.priority !== undefined && (!Number.isSafeInteger(value.priority) || value.priority < -1000 || value.priority > 1000))
        throw new Error('payload.priority must be an integer from -1000 to 1000');
    references(value.factIds, 'payload.factIds');
    references(value.proofFactIds, 'payload.proofFactIds');
    references(value.proofFindingIds, 'payload.proofFindingIds');
    return structuredClone(value);
}

function nodePage(view, kind, node, offset, maxChars, forcePage, expectedNodeHash) {
    const note = 'A recorded source is not independent verification. Follow source IDs with FGSRead nodeId.';
    // Accounting events advance the graph revision between model requests. A
    // paginated node must not shift its text offsets when that happens.
    const body = JSON.stringify({ kind, node, note }, null, 2);
    const nodeHash = createHash('sha256').update(body, 'utf8').digest('hex');
    if (expectedNodeHash !== undefined && expectedNodeHash !== nodeHash)
        throw new Error('FGS node changed while paging; restart at offset 0 with its new nodeHash');
    if (offset > 0 && expectedNodeHash === undefined)
        throw new Error('Continuing a node page requires expectedNodeHash from the previous page');
    const whole = JSON.stringify({ revision: view.revision, kind, node, nodeHash, note }, null, 2);
    if (!forcePage && whole.length <= maxChars)
        return whole;
    if (offset > body.length)
        throw new Error(`offset exceeds node totalChars (${body.length})`);
    const encode = end => JSON.stringify({ revision: view.revision, kind, nodeId: node.id, nodeHash, offset, totalChars: body.length, nextOffset: end < body.length ? end : null, chunk: body.slice(offset, end), note: 'Continue with nextOffset and expectedNodeHash=nodeHash. Concatenate chunk strings, then parse the JSON. A source is not independent verification.' });
    // Bound the encoded response too: quotes/newlines in user text can expand
    // substantially on serialization, so slicing raw characters alone is wrong.
    let lo = offset;
    let hi = Math.min(body.length, offset + maxChars);
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (encode(mid).length <= maxChars)
            lo = mid;
        else
            hi = mid - 1;
    }
    if (lo === offset && offset < body.length)
        throw new Error('maxChars is too small for this node page');
    return encode(lo);
}

function collectionPage(view, collection, offset, limit, maxChars) {
    const source = view[collection];
    if (offset > source.length)
        throw new Error(`offset exceeds collection total (${source.length})`);
    const nodes = [];
    const encode = () => JSON.stringify({ revision: view.revision, collection, offset, total: source.length, nextOffset: offset + nodes.length < source.length ? offset + nodes.length : null, nodes, note: 'This is an ID index, not complete records. Read each ID with FGSRead nodeId.' });
    for (const node of source.slice(offset, offset + limit)) {
        const label = node.title ?? node.text ?? node.summary ?? node.key ?? node.endpoint ?? '';
        nodes.push({
            id: node.id, title: label.slice(0, 96), titleTruncated: label.length > 96,
            ...(node.status ? { status: node.status } : {}),
            ...(node.executor ? { executor: node.executor } : {}),
        });
        if (encode().length > maxChars) {
            nodes.pop();
            break;
        }
    }
    if (!nodes.length && offset < source.length)
        throw new Error('maxChars is too small for this collection page');
    return encode();
}

/**
 * ARTEX 支撑底座：意图全生命周期工具组（仅在启用编排增强或自定义编排器中挂载，默认关闭时零侵入）
 * 包含 list_intents / set_intent_status / add_review_intent / spawn_task
 */
export function createIntentLifecycleTools({ phase, current, update, onSpawnTask }) {
    const listIntents = {
        name: 'list_intents',
        description: 'List intents (steps) in the exploration graph, optionally filtered by status (proposed/pending/running/succeeded/failed/rejected/discarded) or assigned executor. Shows review verdicts, rejection reasons, and executor assignments.',
        schema: {
            type: 'object',
            properties: {
                status: { type: 'string', enum: ['all', 'proposed', 'pending', 'running', 'succeeded', 'failed', 'rejected', 'discarded'] },
                executor: { type: 'string', maxLength: 120 },
                limit: { type: 'integer', minimum: 1, maximum: 100 },
            },
            additionalProperties: false,
        },
        readOnly: true,
        label: () => '查看意图列表',
        run(input = {}, ctx) {
            record(input, 'input', ['status', 'executor', 'limit']);
            const state = current(ctx, false);
            const view = fgsView(state);
            const statusFilter = input.status ?? 'all';
            const execFilter = typeof input.executor === 'string' && input.executor.trim() ? input.executor.trim() : null;
            const limit = input.limit ?? 50;
            if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be an integer from 1 to 100');
            const filtered = view.steps.filter(s =>
                (statusFilter === 'all' || s.status === statusFilter)
                && (!execFilter || s.executor === execFilter || s.executedBy === execFilter)
            ).slice(0, limit).map(s => ({
                id: s.id,
                goalId: s.goalId,
                status: s.status,
                priority: s.priority,
                text: s.text.length > 400 ? `${s.text.slice(0, 400)}…` : s.text,
                ...(s.executor ? { executor: s.executor } : {}),
                ...(s.executedBy ? { executedBy: s.executedBy } : {}),
                ...(s.fallbackFrom ? { fallbackFrom: s.fallbackFrom } : {}),
                ...(s.preReview ? { preReview: s.preReview } : {}),
                ...(s.reviewReason ? { reviewReason: s.reviewReason } : {}),
            }));
            return {
                content: JSON.stringify({
                    revision: view.revision,
                    total: view.steps.length,
                    returned: filtered.length,
                    orchestration: view.orchestration ? {
                        scenario: view.orchestration.scenario,
                        workerConcurrency: view.orchestration.workerConcurrency,
                        intentReview: view.orchestration.intentReview,
                    } : null,
                    intents: filtered,
                }, null, 2),
                display: `意图列表 · ${filtered.length} 条`,
            };
        },
    };

    const addReviewIntent = {
        name: 'add_review_intent',
        description: 'Submit a candidate intent into the review pool (`proposed` status). Workers cannot claim `proposed` intents until reviewed and approved by AI pre-review / human gate. Optionally specify a custom `executor` agent and `rationale`.',
        schema: {
            type: 'object',
            properties: {
                text: TEXT,
                goalId: { type: 'string', maxLength: 200, description: 'Target active goal ID (defaults to goal-root).' },
                factIds: IDS,
                priority: { type: 'integer', minimum: -1000, maximum: 1000 },
                executor: { type: 'string', maxLength: 120, description: 'Optional custom/specialist subagent name to execute this intent once approved.' },
                rationale: { type: 'string', maxLength: 2000, description: 'Why this intent is needed and what safety boundaries it observes.' },
                revision: REVISION,
            },
            required: ['text', 'revision'],
            additionalProperties: false,
        },
        readOnly: true,
        label: () => '提交待审意图',
        run(input, ctx) {
            record(input, 'input', ['text', 'goalId', 'factIds', 'priority', 'executor', 'rationale', 'revision'], ['text', 'revision']);
            string(input.text, 'text', 8000);
            const goalId = input.goalId ?? 'goal-root';
            string(goalId, 'goalId', 200);
            references(input.factIds, 'factIds');
            if (input.priority !== undefined && (!Number.isSafeInteger(input.priority) || input.priority < -1000 || input.priority > 1000))
                throw new Error('priority must be an integer from -1000 to 1000');
            if (input.executor !== undefined) string(input.executor, 'executor', 120, true);
            if (input.rationale !== undefined) string(input.rationale, 'rationale', 2000, true);
            return update('step.propose', {
                text: input.text,
                goalId,
                ...(input.factIds ? { factIds: [...input.factIds] } : {}),
                ...(input.priority !== undefined ? { priority: input.priority } : {}),
                ...(input.executor !== undefined ? { executor: input.executor } : {}),
                ...(input.rationale !== undefined ? { rationale: input.rationale } : {}),
            }, input.revision, ctx);
        },
    };

    const setIntentStatus = {
        name: 'set_intent_status',
        description: 'Update an existing pending/proposed intent: change priority, reassign its custom `executor` agent, or discard an obsolete intent. Cannot bypass human approval gate when manual review is active.',
        schema: {
            type: 'object',
            properties: {
                intentId: { type: 'string', maxLength: 200 },
                status: { type: 'string', enum: ['pending', 'proposed', 'discarded'] },
                priority: { type: 'integer', minimum: -1000, maximum: 1000 },
                executor: { type: 'string', maxLength: 120, description: 'Assign or clear ("") custom agent executor.' },
                reason: { type: 'string', maxLength: 8000 },
                revision: REVISION,
            },
            required: ['intentId', 'revision'],
            additionalProperties: false,
        },
        readOnly: true,
        label: () => '更新意图状态',
        run(input, ctx) {
            record(input, 'input', ['intentId', 'status', 'priority', 'executor', 'reason', 'revision'], ['intentId', 'revision']);
            string(input.intentId, 'intentId', 200);
            if (input.status !== undefined && !['pending', 'proposed', 'discarded'].includes(input.status))
                throw new Error('status must be pending, proposed, or discarded');
            if (input.priority !== undefined && (!Number.isSafeInteger(input.priority) || input.priority < -1000 || input.priority > 1000))
                throw new Error('priority must be an integer from -1000 to 1000');
            if (input.executor !== undefined) string(input.executor, 'executor', 120, true);
            if (input.reason !== undefined) string(input.reason, 'reason', 8000, true);
            return update('step.update', {
                stepId: input.intentId,
                ...(input.status !== undefined ? { status: input.status } : {}),
                ...(input.priority !== undefined ? { priority: input.priority } : {}),
                ...(input.executor !== undefined ? { executor: input.executor } : {}),
                ...(input.reason !== undefined ? { reason: input.reason } : {}),
            }, input.revision, ctx);
        },
    };

    const tools = [listIntents, addReviewIntent];
    if (phase === 'decide') tools.push(setIntentStatus);
    if (typeof onSpawnTask === 'function') {
        tools.push({
            name: 'spawn_task',
            description: 'Spawn a scenario-switched child exploration task (e.g. External RCE finding -> Internal Lateral Movement sub-task) carrying its own scenario, planner prompt snapshot, initial seed_intent, kickoff_agent, worker_concurrency, and review gate.',
            schema: {
                type: 'object',
                properties: {
                    title: { type: 'string', minLength: 1, maxLength: 300 },
                    goal: { type: 'string', minLength: 1, maxLength: 8000 },
                    scenario: { type: 'string', enum: SCENARIOS },
                    finding_id: { type: 'string', maxLength: 200 },
                    planner_prompt: { type: 'string', maxLength: 16000 },
                    seed_intent: { type: 'string', maxLength: 8000 },
                    kickoff_agent: { type: 'string', maxLength: 120 },
                    worker_concurrency: { type: 'integer', minimum: 0, maximum: 16 },
                    review_enabled: { type: 'boolean' },
                },
                required: ['title', 'goal', 'scenario'],
                additionalProperties: false,
            },
            readOnly: true,
            label: input => `派生子任务 · ${String(input?.scenario ?? '')}`,
            async run(input, ctx) {
                record(input, 'input', ['title', 'goal', 'scenario', 'finding_id', 'planner_prompt', 'seed_intent', 'kickoff_agent', 'worker_concurrency', 'review_enabled'], ['title', 'goal', 'scenario']);
                string(input.title, 'title', 300);
                string(input.goal, 'goal', 8000);
                if (!SCENARIOS.includes(input.scenario)) throw new Error('Unsupported scenario');
                const spawned = await onSpawnTask(input, ctx);
                return {
                    content: `Spawned child exploration task: sessionId=${spawned.childSessionId}; scenario=${spawned.scenario}; title=${spawned.title}.`,
                    display: `已派生子任务 · ${spawned.childSessionId}`,
                };
            },
        });
    }
    return tools;
}

/** A fresh factory belongs to one phase/run/claim. Its mutators deliberately do
 * not await: each invokes the manager's synchronous persist-before-emit CAS once.
 * readOnly means internal bookkeeping here, not concurrent overwrite permission. */
export function createFGSTools({ phase, getState, commit, runId, stepId, claimToken, isCurrent, resolveRevision, enableIntentTools, onSpawnTask }) {
    if (!['decide', 'execute'].includes(phase))
        throw new Error('FGS phase must be decide or execute');
    for (const [name, value] of Object.entries({ getState, commit, isCurrent }))
        if (typeof value !== 'function')
            throw new Error(`FGS ${name} must be a function`);
    if (resolveRevision !== undefined && typeof resolveRevision !== 'function')
        throw new Error('FGS resolveRevision must be a function');
    string(runId, 'runId', 200);
    if (phase === 'execute') {
        string(stepId, 'stepId', 200);
        string(claimToken, 'claimToken', 200);
    }

    function current(ctx, writing = false) {
        if (ctx?.signal?.aborted)
            throw new DOMException('Exploration was cancelled', 'AbortError');
        if (!isCurrent())
            throw new Error('Exploration run is no longer current');
        const state = getState();
        const view = fgsView(state);
        if (view.runId !== runId || (view.status !== 'running' && (writing || view.status !== 'awaiting_confirmation')))
            throw new Error('Exploration run has stopped or changed');
        if (view.status === 'running' && view.phase !== phase)
            throw new Error('Exploration phase has changed');
        return state;
    }

    function update(type, payload, requestedRevision, ctx) {
        const before = current(ctx, true);
        const requested = revision(requestedRevision);
        if (requested > before.revision)
            throw new Error(`FGS revision conflict: expected ${requested}, current ${before.revision}. Read the graph again; nothing was changed.`);
        // Only the trusted runner may reconcile its own usage-accounting events.
        // Model input cannot select a resolver or bypass any content revision.
        const expectedRevision = revision(resolveRevision ? resolveRevision(requested, before) : requested);
        if (expectedRevision < requested || before.revision !== expectedRevision)
            throw new Error(`FGS revision conflict: expected ${requested}, current ${before.revision}. Read the graph again; nothing was changed.`);
        const event = { type, payload, expectedRevision, actor: phase, runId };
        if (phase === 'execute')
            Object.assign(event, { stepId, claimToken });
        const state = commit(event);
        if (!state || typeof state.then === 'function')
            throw new Error('FGS commit must synchronously return the persisted graph');
        const view = fgsView(state);
        const saved = state.events?.at(-1);
        if (view.revision !== before.revision + 1 || saved?.type !== type || saved?.actor !== phase || saved?.runId !== runId)
            throw new Error('FGS commit did not return the expected appended event');
        const eventId = saved.id;
        return {
            content: `Graph update persisted. basedOnRevision=${requested}; appliedRevision=${expectedRevision}; revision=${view.revision}${eventId ? `; event/node ID=${eventId}` : ''}.\n${fgsSnapshot(state)}`,
            display: `探索记录已保存 · revision ${view.revision}`,
        };
    }

    const read = {
        name: 'FGSRead',
        description: 'Read the bounded, append-only exploration graph and its current revision. If the overview is truncated, use collection + offset/limit to enumerate every ID, then nodeId to read a record. Large node responses return serialized-JSON chunks: continue at nextOffset with expectedNodeHash=nodeHash until null, concatenate chunk strings and parse. If the node changed, restart at offset 0. Collection offset counts records; node offset counts serialized-JSON characters. Recorded facts are model interpretations with sources, not independent verification. Read before each revision-checked update.',
        schema: { type: 'object', properties: {
            nodeId: { type: 'string', maxLength: 200, description: 'Existing record ID; mutually exclusive with collection.' },
            collection: { type: 'string', enum: COLLECTIONS, description: 'Enumerate IDs and short titles, including records omitted by the overview.' },
            offset: { type: 'integer', minimum: 0, description: 'With collection: zero-based record index. With nodeId: serialized-JSON character offset. Continue using nextOffset.' },
            expectedNodeHash: { type: 'string', pattern: '^[a-fA-F0-9]{64}$', description: 'With nodeId: required when offset > 0. Copy nodeHash from the previous page; changed node content rejects continuation.' },
            limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Collection records per page (default 20); not allowed with nodeId.' },
            maxChars: { type: 'integer', minimum: 1000, maximum: 24000 },
        }, additionalProperties: false },
        readOnly: true,
        label: () => '查看探索状态',
        run(input = {}, ctx) {
            record(input, 'input', ['nodeId', 'collection', 'offset', 'expectedNodeHash', 'limit', 'maxChars']);
            const maxChars = input.maxChars ?? 24000;
            if (!Number.isInteger(maxChars) || maxChars < 1000 || maxChars > 24000)
                throw new Error('maxChars must be an integer from 1000 to 24000');
            if (input.nodeId !== undefined && input.collection !== undefined)
                throw new Error('nodeId and collection are mutually exclusive');
            const offset = input.offset ?? 0;
            if (!Number.isSafeInteger(offset) || offset < 0)
                throw new Error('offset must be a non-negative safe integer');
            if (input.collection === undefined && input.limit !== undefined)
                throw new Error('limit requires collection');
            if (input.nodeId === undefined && input.collection === undefined && input.offset !== undefined)
                throw new Error('offset requires nodeId or collection');
            if (input.expectedNodeHash !== undefined && (input.nodeId === undefined || typeof input.expectedNodeHash !== 'string' || !/^[a-fA-F0-9]{64}$/.test(input.expectedNodeHash)))
                throw new Error('expectedNodeHash requires nodeId and a 64-character SHA256 hex digest');
            const state = current(ctx);
            if (input.nodeId === undefined && input.collection === undefined)
                return { content: fgsSnapshot(state, { maxChars }), display: `探索状态 · revision ${state.revision}` };
            const view = fgsView(state);
            if (input.collection !== undefined) {
                if (!COLLECTIONS.includes(input.collection))
                    throw new Error('Unknown FGS collection');
                const limit = input.limit ?? 20;
                if (!Number.isInteger(limit) || limit < 1 || limit > 50)
                    throw new Error('limit must be an integer from 1 to 50');
                return { content: collectionPage(view, input.collection, offset, limit, maxChars), display: `探索索引 · revision ${state.revision}` };
            }
            string(input.nodeId, 'nodeId', 200);
            for (const kind of COLLECTIONS) {
                const node = view[kind].find(node => node.id === input.nodeId);
                if (!node)
                    continue;
                const content = nodePage(view, kind, node, offset, maxChars, input.offset !== undefined, input.expectedNodeHash?.toLowerCase());
                return { content, display: `探索记录 · revision ${state.revision}` };
            }
            throw new Error(`Unknown FGS nodeId: ${input.nodeId}`);
        },
    };

    let useIntentTools = Boolean(enableIntentTools);
    if (enableIntentTools === undefined) {
        try { useIntentTools = Boolean(getState()?.orchestration?.enabled); }
        catch { useIntentTools = false; }
    }
    const lifecycle = useIntentTools ? createIntentLifecycleTools({ phase, current, update, onSpawnTask }) : [];
    const frontierTools = useIntentTools ? [
        {
            name: 'frontier_register',
            description: 'Register or update an attack-surface coverage unit in the Active SLAM frontier map (endpoint + method + identity role + test dimension). Use in coverage mode (∀) to track explicit untested blind spots.',
            schema: {
                type: 'object',
                properties: {
                    endpoint: { type: 'string', minLength: 1, maxLength: 300, description: 'Route, asset, or module surface (e.g. /api/orders/{id}).' },
                    method: { type: 'string', maxLength: 16, description: 'HTTP method or protocol verb (default ANY).' },
                    module: { type: 'string', maxLength: 120, description: 'Business module grouping (e.g. auth, billing, export).' },
                    identity: { type: 'string', maxLength: 120, description: 'Identity/role perspective (e.g. anonymous, user_a, admin).' },
                    dimension: { type: 'string', maxLength: 120, description: 'Test dimension (e.g. authz, idor, sqli, ssrf, upload).' },
                    priority: { type: 'integer', minimum: -1000, maximum: 1000 },
                    note: { type: 'string', maxLength: 1000 },
                    revision: REVISION,
                },
                required: ['endpoint', 'revision'],
                additionalProperties: false,
            },
            readOnly: true,
            label: () => '登记暴露面前沿',
            run(input, ctx) {
                record(input, 'input', ['endpoint', 'method', 'module', 'identity', 'dimension', 'priority', 'note', 'revision'], ['endpoint', 'revision']);
                string(input.endpoint, 'endpoint', 300);
                const payload = { endpoint: input.endpoint };
                for (const [k, max] of [['method', 16], ['module', 120], ['identity', 120], ['dimension', 120], ['note', 1000]]) {
                    if (input[k] !== undefined) { string(input[k], k, max, true); payload[k] = input[k]; }
                }
                if (input.priority !== undefined) {
                    if (!Number.isSafeInteger(input.priority) || input.priority < -1000 || input.priority > 1000) throw new Error('priority must be an integer from -1000 to 1000');
                    payload.priority = input.priority;
                }
                return update('frontier.register', payload, input.revision, ctx);
            },
        },
        {
            name: 'frontier_update',
            description: 'Update coverage status of a registered frontier unit. Note: 401/403 for a single identity MUST use blocked_partial (not closed) until alternate roles/methods are verified.',
            schema: {
                type: 'object',
                properties: {
                    frontierId: { type: 'string', maxLength: 200 },
                    key: { type: 'string', maxLength: 300 },
                    status: { type: 'string', enum: FRONTIER_STATUSES },
                    condition: { type: 'string', maxLength: 400 },
                    note: { type: 'string', maxLength: 1000 },
                    evidenceFactIds: IDS,
                    evidenceFindingIds: IDS,
                    revision: REVISION,
                },
                required: ['status', 'revision'],
                additionalProperties: false,
            },
            readOnly: true,
            label: () => '更新覆盖前沿状态',
            run(input, ctx) {
                record(input, 'input', ['frontierId', 'key', 'status', 'condition', 'note', 'evidenceFactIds', 'evidenceFindingIds', 'revision'], ['status', 'revision']);
                if (input.frontierId === undefined && input.key === undefined) throw new Error('frontierId or key is required');
                if (!FRONTIER_STATUSES.includes(input.status)) throw new Error('invalid frontier status');
                const payload = { status: input.status };
                if (input.frontierId !== undefined) { string(input.frontierId, 'frontierId', 200); payload.frontierId = input.frontierId; }
                if (input.key !== undefined) { string(input.key, 'key', 300); payload.key = input.key; }
                if (input.condition !== undefined) { string(input.condition, 'condition', 400, true); payload.condition = input.condition; }
                if (input.note !== undefined) { string(input.note, 'note', 1000, true); payload.note = input.note; }
                references(input.evidenceFactIds, 'evidenceFactIds');
                references(input.evidenceFindingIds, 'evidenceFindingIds');
                if (input.evidenceFactIds) payload.evidenceFactIds = [...input.evidenceFactIds];
                if (input.evidenceFindingIds) payload.evidenceFindingIds = [...input.evidenceFindingIds];
                return update('frontier.update', payload, input.revision, ctx);
            },
        },
        {
            name: 'frontier_status',
            description: 'Inspect deterministic Active SLAM coverage ratio, untested blind spots, blocked_partial items (e.g. single-role 403), and unqualified fact scope warnings.',
            schema: { type: 'object', properties: {}, additionalProperties: false },
            readOnly: true,
            label: () => '查看覆盖率与盲区',
            run(input = {}, ctx) {
                record(input, 'input', []);
                const state = current(ctx, false);
                const stats = fgsCoverageStats(fgsView(state));
                return {
                    content: JSON.stringify({ revision: state.revision, ...stats }, null, 2),
                    display: `覆盖率 ${stats.ratioPct}% (${stats.closed}/${stats.total}) · 盲区 ${stats.blindSpots.length}`,
                };
            },
        },
    ] : [];

    if (phase === 'decide') {
        return [read, {
            name: 'FGSPlan',
            description: 'Append one planning event to the exploration graph. Add/retire a subgoal, add/prioritize/discard a pending step (optionally specifying `executor` custom agent or `requireReview: true`), or propose completion for HUMAN confirmation (optionally citing `proofFactIds`/`proofFindingIds`). In coverage mode (∀), run.propose enforces the minCoverageRatio frontier gate. Use existing node IDs; never invent sources. Each update requires the exact revision. Proposal is not verified success. This tool cannot execute world actions or grant permissions.',
            schema: {
                type: 'object',
                properties: {
                    action: { type: 'string', enum: Object.keys(PLAN_ACTIONS) },
                    payload: {
                        type: 'object',
                        description: 'goal.add: {text,parentId}; goal.retire: {goalId}; step.add: {text,goalId,factIds?,priority?,executor?,requireReview?}; step.priority: {stepId,priority}; step.discard: {stepId,reason?}; run.propose: {reason,proofFactIds?,proofFindingIds?}.',
                        properties: {
                            text: TEXT,
                            parentId: { type: 'string' },
                            goalId: { type: 'string' },
                            stepId: { type: 'string' },
                            factIds: IDS,
                            proofFactIds: IDS,
                            proofFindingIds: IDS,
                            priority: { type: 'integer', minimum: -1000, maximum: 1000 },
                            executor: { type: 'string', maxLength: 120 },
                            requireReview: { type: 'boolean' },
                            reason: TEXT,
                        },
                        additionalProperties: false,
                    },
                    revision: REVISION,
                },
                required: ['action', 'payload', 'revision'],
                additionalProperties: false,
            },
            readOnly: true,
            label: () => '更新探索计划',
            run(input, ctx) {
                record(input, 'input', ['action', 'payload', 'revision'], ['action', 'payload', 'revision']);
                string(input.action, 'action', 40);
                return update(input.action, planPayload(input.action, input.payload), input.revision, ctx);
            },
        }, ...lifecycle, ...frontierTools];
    }

    return [read, {
        name: 'submit_fact',
        description: 'Record a factual interpretation of ACTUAL world-tool receipts from this Execute step. For 401/403/405/negative results, ALWAYS attach `scope` ({target, identity, condition, rawStatus, untestedHints}) to avoid distorting conditional outcomes into blanket claims. receiptIds must exist in this current run/claim. Never fabricate receipt IDs.',
        schema: {
            type: 'object',
            properties: {
                text: TEXT,
                receiptIds: { ...IDS, minItems: 1 },
                scope: {
                    type: 'object',
                    description: 'Optional CyberRadix conditional scope preventing summary distortion (e.g. single-role 403 must record identity & untestedHints).',
                    properties: {
                        target: { type: 'string', maxLength: 400 },
                        identity: { type: 'string', maxLength: 160 },
                        condition: { type: 'string', maxLength: 400 },
                        rawStatus: { type: 'string', maxLength: 80 },
                        untestedHints: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 12 },
                    },
                    additionalProperties: false,
                },
                revision: REVISION,
            },
            required: ['text', 'receiptIds', 'revision'],
            additionalProperties: false,
        },
        readOnly: true,
        label: () => '提交带来源的事实记录',
        run(input, ctx) {
            record(input, 'input', ['text', 'receiptIds', 'scope', 'revision'], ['text', 'receiptIds', 'revision']);
            string(input.text, 'text');
            references(input.receiptIds, 'receiptIds', true);
            const payload = { text: input.text, receiptIds: [...input.receiptIds] };
            if (input.scope !== undefined) {
                record(input.scope, 'scope', ['target', 'identity', 'condition', 'rawStatus', 'untestedHints']);
                payload.scope = structuredClone(input.scope);
            }
            const res = update('fact.add', payload, input.revision, ctx);
            const savedFact = fgsView(getState()).facts.at(-1);
            if (savedFact?.scopeWarning) {
                res.content = `SCOPE_WARNING: ${savedFact.scopeWarning}\n${res.content}`;
            }
            return res;
        },
    }, {
        name: 'submit_finding',
        description: 'Record a useful process finding separately from the final goal. Cite actual receiptIds from this Execute step and/or existing non-stale factIds. At least one source is required. A finding is not automatic goal completion or independent verification.',
        schema: { type: 'object', properties: { title: { ...TEXT, maxLength: 500 }, text: TEXT, receiptIds: IDS, factIds: IDS, revision: REVISION }, required: ['title', 'text', 'revision'], additionalProperties: false },
        readOnly: true,
        label: () => '提交探索发现',
        run(input, ctx) {
            record(input, 'input', ['title', 'text', 'receiptIds', 'factIds', 'revision'], ['title', 'text', 'revision']);
            string(input.title, 'title', 500);
            string(input.text, 'text');
            references(input.receiptIds, 'receiptIds');
            references(input.factIds, 'factIds');
            if (!(input.receiptIds?.length || input.factIds?.length))
                throw new Error('A finding requires at least one receiptId or factId');
            return update('finding.add', { title: input.title, text: input.text, receiptIds: [...(input.receiptIds ?? [])], factIds: [...(input.factIds ?? [])] }, input.revision, ctx);
        },
    }, ...lifecycle, ...frontierTools];
}
