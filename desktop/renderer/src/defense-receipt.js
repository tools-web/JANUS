// Interpret recorded AWDP metadata only. Do not echo user-controlled text or follow paths.
export const MAX_RECEIPT_BYTES = 16 * 1024 * 1024;
const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v);
const gate = (v, ok) => v == null ? 'missing' : ok ? 'ok' : 'failed';
export function summarizeDefenseReceipt(s, now = Date.now()) {
    if (s?.schema !== 'solo-awdp-transaction/v1' || !uuid(s.id) || !hash(s.originalSha256))
        throw new Error('不是有效的 JANUS AWDP 事务记录：需要事务目录里的 state.json。');
    const checks = s.checks, n = Array.isArray(checks) ? checks.length : 0;
    const report = (r, phase, sha) => Boolean(hash(sha) && r?.phase === phase && r.passed === true &&
        r.treeSha256 === sha && r.treeUnchanged === true && n >= 1 && n <= 8 &&
        Array.isArray(r.commands) && r.commands.length === n &&
        r.commands.every((c,i) => c?.passed === true && c.code === 0 && c.signal == null && !c.error && !c.reason &&
            typeof c.name === 'string' && c.name === checks[i]?.name));
    const b = s.originalSha256, c = s.verification?.treeSha256, a = s.archive, r = s.rollback;
    const gates = [
        {label:'修复前基线检查', state:gate(s.baseline, report(s.baseline, 'baseline', b))},
        {label:'修复后候选检查', state:gate(s.verification, report(s.verification, 'modified', c))},
        {label:'补丁包重新打开与重建', state:gate(a, hash(c) && hash(a?.sha256) && a.reopened === true &&
            a.manifest?.schema === 'solo-awdp-patch/v1' && a.manifest.baselineSha256 === b &&
            a.manifest.candidateSha256 === c && a.reconstructedSha256 === c && Number.isSafeInteger(a.size) && a.size > 0)},
        {label:'回滚演练', state:gate(r, report(r, 'rollback', b) && hash(c) && r.candidateSha256 === c && r.restoredSha256 === b)}
    ];
    const expires = typeof s.expiresAt === 'string' ? Date.parse(s.expiresAt) : NaN;
    const expired = Number.isFinite(expires) && expires <= now;
    const complete = gates.every(x => x.state === 'ok');
    const currentMismatch = s.current && (s.current.originalUnchanged === false ||
        (s.verification && 'candidateSha256' in Object(s.current) && s.current.candidateSha256 !== c) ||
        (a && 'archiveSha256' in Object(s.current) && s.current.archiveSha256 !== a.sha256));
    const contradiction = s.status === 'stale' || Boolean(s.current?.error) || currentMismatch ||
        (s.status === 'ready' && !complete) || (complete && s.status !== 'ready');
    const status = expired ? 'expired' : !Number.isFinite(expires) || contradiction || gates.some(x => x.state === 'failed')
        ? 'review' : complete ? 'recorded' : 'incomplete';
    return {status, gates, expiresAt:Number.isFinite(expires) ? new Date(expires).toISOString() : null};
}
export async function readDefenseReceipt(file) {
    if (!file || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > MAX_RECEIPT_BYTES)
        throw new Error('请选择非空且不超过 16 MiB 的 JSON 记录。');
    let parsed;
    try { parsed = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
    catch { throw new Error('无法读取 JSON 记录，请检查文件格式。'); }
    return summarizeDefenseReceipt(parsed);
}
