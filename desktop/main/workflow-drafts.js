// A draft is an unfinished template. It has no file ownership, run state, or
// input values. Only opening a draft for editing returns executable fields.
import { randomUUID } from 'node:crypto';
import { createEncryptedRecords } from './encrypted-records.js';

const maxEntries = 40;
const maxBytes = 4 * 1024 * 1024;
const maxDraft = 256 * 1024;
const invalid = () => new Error('工作流草稿格式异常，已有草稿未改动。');
const stale = () => new Error('草稿列表已变化，请刷新后重试。');
const full = () => new Error('本机最多保留 40 份工作流草稿，共 4 MiB。请先删除不需要的草稿。');
const unavailable = () => new Error('本机加密服务不可用，未改动工作流草稿。');
const decryptError = () => new Error('无法解密工作流草稿，原文件已保留。');
const kinds = {
    agent: ['prompt', 'agent'], approval: ['message'], command: ['command', 'onFail', 'maxFix', 'timeout'],
    parallel: ['branches', 'race', 'prompt'], review: ['prompt', 'agent', 'maxRounds', 'onFail'],
    route: ['prompt', 'routes'],
};
const fieldLabels = {
    kind: '类型', title: '标题', next: '后续步骤', prompt: '提示词', agent: '执行者', command: '命令',
    onFail: '失败处理', maxFix: '修复次数', timeout: '超时', message: '确认文字', maxRounds: '轮次',
    branches: '并行任务', race: '结束条件', routes: '分支设置',
};
const validKey = key => typeof key === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(key);
const validRevision = revision => typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision);
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const numeric = new Set(['maxRounds', 'timeout', 'maxFix']);
const flags = new Set(['required', 'multiline', 'requiresReportTemplate']);

function fields(src, keys) {
    if (!isObject(src)) throw invalid();
    const obj = {};
    for (const key of keys) {
        if (!Object.hasOwn(src, key) || src[key] == null) continue;
        let value = src[key];
        if (numeric.has(key)) {
            // Imported JSON can carry numeric form fields as strings.
            if (typeof value === 'string' && value.trim()) value = Number(value);
            if (!Number.isFinite(value)) throw invalid();
        } else if (flags.has(key)) {
            if (typeof value !== 'boolean') throw invalid();
        } else if (typeof value !== 'string' || value.length > maxDraft) throw invalid();
        obj[key] = value;
    }
    return obj;
}
function rows(values, max, parse) {
    if (!Array.isArray(values) || values.length > max) throw invalid();
    return Array.from(values, parse);
}
function step(raw) {
    if (!isObject(raw) || typeof raw.kind !== 'string' || !Object.hasOwn(kinds, raw.kind)) throw invalid();
    const keys = kinds[raw.kind].filter(key => key !== 'routes' && key !== 'branches');
    const value = fields(raw, ['id', 'title', 'kind', 'next', ...keys]);
    if (!value.id || value.id === 'next' || value.id === 'end') throw invalid();
    if (raw.kind === 'route') value.routes = rows(raw.routes, 128, row => fields(row, ['label', 'when', 'to']));
    if (raw.kind === 'parallel') value.branches = rows(raw.branches, 128, row => fields(row, ['title', 'prompt', 'agent']));
    return value;
}

// Keep incomplete fields and literal whitespace. The normal workflow validator
// still runs if the user later chooses to publish this copy to the personal library.
function definition(raw) {
    const doc = fields(raw, ['name', 'description', 'mode', 'category', 'icon', 'requiresReportTemplate', 'fcsScenario']);
    if (raw.reportTemplate != null) doc.reportTemplate = fields(raw.reportTemplate, ['required', 'recommended', 'scope']);
    doc.inputs = rows(raw.inputs, 128, row => fields(row, ['name', 'label', 'placeholder', 'required', 'multiline']));
    doc.steps = rows(raw.steps, 256, step);
    if (!doc.steps.length || new Set(doc.steps.map(s => s.id)).size !== doc.steps.length) throw invalid();
    if (bytes(doc) > maxDraft) throw new Error('单份工作流草稿不能超过 256 KiB。请缩短较长的内容后再试。');
    return doc;
}
function decodeEntry(entry) {
    if (!validKey(entry?.key) || !Number.isSafeInteger(entry.saved) || entry.saved < 0 ||
        typeof entry.label !== 'string' || entry.label.length > 80) throw invalid();
    return { key: entry.key, saved: entry.saved, label: entry.label.trim(), doc: definition(entry.doc) };
}
const short = s => String(s ?? '').trim().slice(0, 160);
const metadata = ({ key, saved, label, doc }) => ({
    key, saved, label, name: short(doc.name), steps: doc.steps.length, inputs: doc.inputs.length,
    commands: doc.steps.filter(s => s.kind === 'command').length,
    approvals: doc.steps.filter(s => s.kind === 'approval').length,
});
const different = (x, y) => JSON.stringify(x) !== JSON.stringify(y);

function inspect(target, base) {
    const prior = new Map(base?.steps.map((s, i) => [s.id, { step: s, index: i }]));
    const changes = [];
    if (base) {
        if (target.name !== base.name || target.description !== base.description) changes.push('名称或说明');
        if (different(target.inputs, base.inputs)) changes.push('启动输入');
        if (['mode', 'category', 'icon', 'requiresReportTemplate', 'reportTemplate', 'fcsScenario']
            .some(k => different(target[k], base[k]))) changes.push('模板设置');
    }
    const steps = target.steps.map((s, i) => {
        const old = prior.get(s.id);
        prior.delete(s.id);
        const notes = [];
        if (base && !old) notes.push('新增');
        if (old) {
            if (old.index !== i) notes.push('原第 ' + (old.index + 1) + ' 步');
            for (const [key, label] of Object.entries(fieldLabels)) {
                if (different(s[key], old.step[key])) notes.push(label);
            }
        }
        return { index: i + 1, title: short(s.title), kind: s.kind, notes };
    });
    for (const { step: s, index } of prior.values())
        steps.push({ index: index + 1, title: short(s.title), kind: s.kind, notes: ['已删除'], removed: true });
    return { changes, steps };
}

export function createWorkflowDrafts(options) {
    const records = createEncryptedRecords(options, {
        folder: 'workflow-drafts', name: 'drafts.bin', format: 'janus-workflow-drafts-v1',
        maxBytes, maxEntries, invalid, stale, full, unavailable, decryptError, decodeEntry,
    });
    async function resolve(key, revision) {
        if (!validKey(key) || !validRevision(revision)) throw invalid();
        const { entries } = await records.read(revision);
        const found = entries.find(v => v.key === key);
        if (!found) throw stale();
        return { entries, found };
    }
    return {
        async list() {
            const { revision, entries } = await records.read();
            return { revision, items: entries.map(metadata), limit: maxEntries };
        },
        async save(doc, label, revision) {
            if (revision !== '' && !validRevision(revision)) throw invalid();
            const entry = decodeEntry({ key: randomUUID(), saved: Date.now(), label, doc });
            const { entries } = await records.read(revision);
            const state = await records.commit(revision, [entry, ...entries]);
            return { ...state, item: metadata(entry) };
        },
        async inspect(key, baseKey, revision) {
            const { found, entries } = await resolve(key, revision);
            if (baseKey == null) return inspect(found.doc);
            if (!validKey(baseKey) || key === baseKey) throw invalid();
            const base = entries.find(v => v.key === baseKey);
            if (!base) throw stale();
            return inspect(found.doc, base.doc);
        },
        async open(key, revision) {
            const { found } = await resolve(key, revision);
            // Do not retain the source template ID, origin, revision or path.
            return { ...found.doc, id: 'draft-' + randomUUID().slice(0, 12) };
        },
        async remove(key, revision) {
            const { entries } = await resolve(key, revision);
            return records.commit(revision, entries.filter(e => e.key !== key));
        },
    };
}
