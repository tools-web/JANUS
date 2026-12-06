import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveSoloHome } from './solo-home.js';

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
const STATUSES = ['pending', 'confirmed', 'false_positive', 'fixed', 'dubious', 'accepted', 'rejected'];
const MIN_SCORE_FOR_SEVERITY = { critical: 70, high: 55, medium: 40, low: 25, info: 10 };
const DEFAULT_CHANNELS = Object.freeze({
    dingtalk: { enabled: false, webhook: '', secret: '', keyword: '' },
    feishu: { enabled: false, webhook: '', secret: '', keyword: '' },
    wecom: { enabled: false, webhook: '' }, webhook: { enabled: false, url: '' },
});
const DEFAULT_NOTIFY = Object.freeze({ enabled: false, notifyAfterReview: true, requirePoc: true, minSeverity: 'high', minScore: 55, cooldownSeconds: 300, statuses: ['confirmed', 'accepted'], channels: DEFAULT_CHANNELS, events: [] });
const baseScore = { critical: 55, high: 43, medium: 30, low: 16, info: 5 };

function directory() { return path.join(resolveSoloHome(), 'sentinel'); }
function file(name) { return path.join(directory(), name); }
function readJson(name, fallback) {
    try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error(`${name} 无法读取：${error.message}`); }
}
function writeJson(name, value) {
    fs.mkdirSync(directory(), { recursive: true });
    const target = file(name), temp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, target);
}
const LOCK_WAIT = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
    try { Atomics.wait(LOCK_WAIT, 0, 0, ms); }
    catch {
        const end = Date.now() + ms;
        while (Date.now() < end) { }
    }
}
function readStore() {
    const value = readJson('vulns.json', []);
    if (Array.isArray(value))
        return { rows: value, wrap: list => list };
    if (value && typeof value === 'object') {
        for (const key of ['vulns', 'items']) {
            if (Array.isArray(value[key]))
                return { rows: value[key], wrap: list => ({ ...value, [key]: list }) };
        }
    }
    throw new Error('vulns.json 格式错误');
}
function rows() {
    return readStore().rows;
}
function writeStore(store, list) {
    writeJson('vulns.json', store.wrap(list));
}
function changeStore(fn, { timeoutMs = 1500, staleMs = 10_000 } = {}) {
    fs.mkdirSync(directory(), { recursive: true });
    const lock = file('vulns.json.lock');
    const deadline = Date.now() + timeoutMs;
    let handle;
    for (;;) {
        try {
            handle = fs.openSync(lock, 'wx', 0o600);
            break;
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
            try {
                const st = fs.statSync(lock);
                if (Date.now() - st.mtimeMs > staleMs) {
                    fs.unlinkSync(lock);
                    continue;
                }
            }
            catch { }
            if (Date.now() >= deadline)
                throw new Error('漏洞台账正被写入，请稍后重试');
            sleepSync(20);
        }
    }
    try { return fn(); }
    finally {
        try { fs.closeSync(handle); } catch { }
        try { fs.unlinkSync(lock); } catch { }
    }
}

function normalizeEvidence(value) {
    if (value == null) return [];
    if (typeof value === 'string') return value.trim() ? [value.slice(0, 8000)] : [];
    if (!Array.isArray(value)) throw new Error('evidence 必须为文字或数组');
    return value.slice(0, 100).map(item => typeof item === 'string' ? item.slice(0, 8000) : item && typeof item === 'object' ? JSON.parse(JSON.stringify(item)) : String(item));
}
function countEvidenceSections(evidenceVal) {
    if (typeof evidenceVal === 'string') {
        const trimmed = evidenceVal.trim();
        if (!trimmed)
            return 0;
        const sections = new Set([...trimmed.matchAll(/【([^】\r\n]{1,30})】/g)].map(m => m[1]));
        return sections.size > 0 ? sections.size : 1;
    }
    return normalizeEvidence(evidenceVal).filter(x => typeof x === 'string' ? x.trim() : x?.text).length;
}
function scoreVulnerability(item) {
    const cvss = Number.isFinite(Number(item.cvss)) ? Math.max(0, Math.min(10, Number(item.cvss))) : 0;
    const evidence = countEvidenceSections(item.evidence);
    const evidenceScore = Math.min(20, evidence * 5);
    const verified = item.pocScript?.trim() ? 5 + (item.verifyCmd?.trim() ? 5 : 0) + (item.pocLang && item.pocLang !== 'text' ? 5 : 0) : 0;
    const review = ['accepted', 'confirmed'].includes(item.status) ? 10 : item.status === 'fixed' ? 6 : ['rejected', 'false_positive'].includes(item.status) ? -30 : item.status === 'dubious' ? -10 : 0;
    return Math.max(0, Math.min(100, Math.round((baseScore[item.severity] ?? 0) + cvss * 2 + evidenceScore + verified + review)));
}
function notifyConfig() {
    const saved = readJson('notify.json', {});
    const minSeverity = SEVERITIES.includes(saved.minSeverity) ? saved.minSeverity : DEFAULT_NOTIFY.minSeverity;
    const channels = Object.fromEntries(Object.entries(DEFAULT_CHANNELS).map(([name, fallback]) => [name, {
        ...fallback, ...(saved.channels?.[name] && typeof saved.channels[name] === 'object' ? saved.channels[name] : {}),
    }]));
    return {
        enabled: saved.enabled === true,
        notifyAfterReview: saved.notifyAfterReview !== false,
        requirePoc: saved.requirePoc !== false,
        minSeverity,
        minScore: Number.isFinite(Number(saved.minScore)) ? Math.max(0, Math.min(100, Number(saved.minScore))) : MIN_SCORE_FOR_SEVERITY[minSeverity],
        cooldownSeconds: Math.max(0, Math.min(86400, Number(saved.cooldownSeconds ?? DEFAULT_NOTIFY.cooldownSeconds) || 0)),
        statuses: Array.isArray(saved.statuses) ? saved.statuses.filter(x => STATUSES.includes(x)) : [...DEFAULT_NOTIFY.statuses],
        channels,
        events: Array.isArray(saved.events) ? saved.events.slice(-500) : [],
    };
}
function dedupeKey(item) { return `${item.projectId.trim().toLowerCase()}|${item.target.trim().toLowerCase()}|${item.title.trim().toLowerCase()}`; }

export function listVulnerabilities({ projectId, status, severity, limit = 500 } = {}) {
    const cap = Math.max(1, Math.min(5000, Number(limit) || 500));
    return rows()
        .filter(row => (!projectId || row.projectId === projectId) && (!status || row.status === status) && (!severity || row.severity === severity))
        .map(row => ({ ...row, score: row.score == null ? scoreVulnerability(row) : row.score }))
        .sort((a, b) => (a.rank || Number.MAX_SAFE_INTEGER) - (b.rank || Number.MAX_SAFE_INTEGER) || b.score - a.score)
        .slice(0, cap);
}

function submitVulnerabilityLocked(input = {}) {
    const projectId = String(input.projectId ?? '').trim();
    const title = String(input.title ?? '').trim();
    const target = String(input.target ?? '').trim();
    const severity = String(input.severity ?? '').toLowerCase();
    const pocScript = typeof input.pocScript === 'string' ? input.pocScript : '';
    if (!projectId || !title || !target) throw new Error('projectId、title 和 target 均为必填项');
    if (!SEVERITIES.includes(severity)) throw new Error('severity 应为 critical/high/medium/low/info');
    if (!pocScript.trim()) throw new Error('上报漏洞必须携带非空的一键复现脚本 pocScript');
    if (Buffer.byteLength(pocScript) > 64 * 1024) throw new Error('pocScript 不能超过 64 KiB');
    const now = new Date().toISOString();
    const evidence = normalizeEvidence(input.evidence);
    const addEvidence = (kind, value) => { const text = String(value ?? '').trim(); if (text) evidence.push({ kind, text: text.slice(0, 8000) }); };
    addEvidence('description', input.description ?? input.summary);
    addEvidence('packet', input.packet);
    addEvidence('poc-output', input.pocOutput ?? input.output);
    addEvidence('remediation', input.remediation);
    for (const ref of Array.isArray(input.references) ? input.references.slice(0, 20) : []) addEvidence('reference', ref);
    const filename = String(input.pocFilename ?? '').trim().toLowerCase();
    const extension = filename.includes('.') ? filename.split('.').pop() : '';
    const lang = String(input.pocLang ?? ({ py: 'python', sh: 'bash', ps1: 'powershell', bat: 'cmd', js: 'node', pl: 'perl' }[extension] ?? extension ?? 'text'));
    const item = {
        id: /^[a-zA-Z0-9_-]{1,100}$/.test(String(input.id ?? '')) ? String(input.id) : crypto.randomUUID(),
        projectId, engineeringRunId: String(input.engineeringRunId ?? ''), title: title.slice(0, 500), severity,
        cvss: input.cvss == null || input.cvss === '' ? null : Number.isFinite(Number(input.cvss)) ? Math.max(0, Math.min(10, Number(input.cvss))) : null,
        status: 'pending', score: 0, rank: null, target: target.slice(0, 2000), asset: String(input.asset ?? '').slice(0, 2000),
        pocScript, pocLang: (lang || 'text').slice(0, 40), verifyCmd: String(input.verifyCmd ?? input.pocCommand ?? '').slice(0, 2000),
        evidence, reviewNote: '', reviewedAt: null, notifiedAt: null, createdAt: now, updatedAt: now,
    };
    item.score = scoreVulnerability(item);
    const store = readStore();
    const all = store.rows;
    const key = dedupeKey(item);
    const duplicate = all.find(x => dedupeKey(x) === key);
    if (duplicate) {
        duplicate.evidence = [...normalizeEvidence(duplicate.evidence), ...evidence].slice(0, 100);
        duplicate.updatedAt = now;
        duplicate.score = scoreVulnerability(duplicate);
        writeStore(store, all);
        return { item: duplicate, duplicate: true };
    }
    if (all.some(row => row.id === item.id)) throw new Error('漏洞 ID 已存在');
    all.push(item);
    writeStore(store, all);
    return { item, duplicate: false };
}

function reviewVulnerabilityLocked(id, { decision = '', note = '', projectId } = {}) {
    const store = readStore();
    const all = store.rows;
    const item = all.find(x => x.id === String(id));
    if (!item || (projectId && item.projectId !== projectId)) throw new Error('漏洞记录不存在');
    const status = STATUSES.includes(String(decision)) ? String(decision) : ({ approved: 'confirmed', accept: 'confirmed', reject: 'false_positive', 'needs-work': 'pending' })[String(decision)];
    if (typeof status !== 'string') throw new Error('复核结果应为 approved、rejected 或 needs-work');
    const now = new Date().toISOString();
    item.status = status;
    item.reviewNote = String(note).slice(0, 8000);
    item.reviewedAt = now;
    item.updatedAt = now;
    item.score = scoreVulnerability(item);
    const notify = notifyConfig();
    const lastEvent = notify.events.at(-1);
    const inCooldown = notify.cooldownSeconds > 0 && lastEvent && Date.now() - new Date(lastEvent.at).getTime() < notify.cooldownSeconds * 1000;
    const previouslyQueued = notify.events.some(e => e.vulnerabilityId === item.id);
    const shouldNotify = !previouslyQueued && SEVERITIES.indexOf(item.severity) <= SEVERITIES.indexOf(notify.minSeverity) && notify.enabled && notify.notifyAfterReview && notify.statuses.includes(status) && item.score >= notify.minScore && !item.notifiedAt && !inCooldown;
    if (shouldNotify) {
        // Only a local queue entry is written here. Delivering externally needs an explicit destination and authorization.
        item.notifiedAt = now;
        notify.events.push({ id: crypto.randomUUID(), vulnerabilityId: item.id, event: status, score: item.score, title: item.title, at: now });
        notify.events = notify.events.slice(-500);
    }
    if (shouldNotify) writeJson('notify.json', notify);
    if (previouslyQueued && !item.notifiedAt) item.notifiedAt = notify.events.find(e => e.vulnerabilityId === item.id).at;
    writeStore(store, all);
    return { item, notificationQueued: shouldNotify };
}

function rankVulnerabilitiesLocked({ projectId } = {}) {
    const store = readStore();
    const all = store.rows;
    for (const row of all) row.score = scoreVulnerability(row);
    const selected = all.filter(x => !projectId || x.projectId === projectId).sort((a, b) => b.score - a.score || (b.cvss ?? -1) - (a.cvss ?? -1) || String(a.createdAt).localeCompare(String(b.createdAt)));
    selected.forEach((item, index) => { item.rank = index + 1; });
    writeStore(store, all);
    return selected;
}

export function getNotifyConfig() { return notifyConfig(); }

function saveNotifyConfigLocked(input = {}) {
    const current = notifyConfig();
    const minSeverity = input.minSeverity === undefined ? current.minSeverity : String(input.minSeverity).toLowerCase();
    if (!SEVERITIES.includes(minSeverity)) throw new Error('minSeverity 无效');
    const minScore = input.minScore === undefined ? (input.minSeverity === undefined ? current.minScore : MIN_SCORE_FOR_SEVERITY[minSeverity]) : Number(input.minScore);
    if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100) throw new Error('minScore 应为 0–100');
    const statuses = input.statuses === undefined ? current.statuses : input.statuses;
    if (!Array.isArray(statuses) || statuses.some(x => !STATUSES.includes(x))) throw new Error('statuses 包含无效复核状态');
    const channels = Object.fromEntries(Object.entries(DEFAULT_CHANNELS).map(([name, fallback]) => {
        const fromInput = input.channels?.[name];
        const fromCurrent = current.channels?.[name];
        const merged = { ...fallback, ...(fromInput && typeof fromInput === 'object' ? fromInput : fromCurrent ?? {}) };
        for (const key of ['webhook', 'url', 'secret', 'keyword']) if (merged[key] != null) merged[key] = String(merged[key]).slice(0, 4096);
        return [name, merged];
    }));
    const next = {
        enabled: input.enabled === undefined ? current.enabled : input.enabled === true,
        notifyAfterReview: input.notifyAfterReview === undefined ? current.notifyAfterReview : input.notifyAfterReview === true,
        requirePoc: input.requirePoc === undefined ? current.requirePoc : input.requirePoc === true,
        minSeverity, minScore, statuses: [...new Set(statuses)],
        cooldownSeconds: input.cooldownSeconds === undefined ? current.cooldownSeconds : Math.max(0, Math.min(86400, Number(input.cooldownSeconds) || 0)),
        channels, events: current.events,
    };
    writeJson('notify.json', next);
    return next;
}

export function submitVulnerability(...args) { return changeStore(() => submitVulnerabilityLocked(...args)); }

export function reviewVulnerability(...args) { return changeStore(() => reviewVulnerabilityLocked(...args)); }

export function rankVulnerabilities(...args) { return changeStore(() => rankVulnerabilitiesLocked(...args)); }

export function saveNotifyConfig(...args) { return changeStore(() => saveNotifyConfigLocked(...args)); }
