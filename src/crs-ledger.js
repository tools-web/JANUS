/**
 * 2026 DARPA AIxCC 自主网络推理系统（CRS）漏洞生命周期账本与 OASIS SARIF 2.1.0 导出引擎
 *
 * 参考架构：DARPA AI Cyber Challenge (AIxCC) 决赛开源 CRS（Trail of Bits Buttercup / Shellphish ARTIPHISHELL / FuzzingBrain）
 * 核心闭环：Bug Candidate（候选发现与去重聚类）→ Triage（分诊定级）→ PoV Verified（可运行触发脚本 + 崩溃/回执实证）
 *           → Patched（最小修复补丁）→ Regression Passed（PoV 已阻断且回归测试全绿）→ SARIF 2.1.0 标准化交付。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const CRS_STATUSES = Object.freeze([
    'candidate',
    'triaged',
    'pov_verified',
    'false_positive',
    'patched',
    'regression_passed',
]);

export const CRS_SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low', 'note']);

const SARIF_LEVEL = {
    critical: 'error',
    high: 'error',
    medium: 'warning',
    low: 'note',
    note: 'note',
};

const SEVERITY_SCORE = {
    critical: 9.5,
    high: 8.0,
    medium: 5.5,
    low: 3.0,
    note: 1.0,
};

export function crsLedgerPath(workspaceDir) {
    return path.join(path.resolve(workspaceDir), '.solo', 'crs-candidates.json');
}

function normalizeCwe(raw) {
    const s = String(raw ?? '').trim().toUpperCase();
    if (!s) return '';
    const m = s.match(/(\d{1,5})/);
    return m ? `CWE-${m[1]}` : s.slice(0, 32);
}

function normalizeSeverity(raw) {
    const s = String(raw ?? 'medium').trim().toLowerCase();
    return CRS_SEVERITIES.includes(s) ? s : 'medium';
}

function normalizeRelFile(workspaceDir, file) {
    const raw = String(file ?? '').trim();
    if (!raw) return '';
    const absRoot = path.resolve(workspaceDir);
    const resolved = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(absRoot, raw);
    const rel = path.relative(absRoot, resolved);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
        return rel.replace(/\\/g, '/');
    }
    return raw.replace(/\\/g, '/');
}

function dedupClusterKey({ file, sink, cwe }) {
    return [
        String(file ?? '').toLowerCase().trim(),
        String(sink ?? '').toLowerCase().trim(),
        normalizeCwe(cwe).toLowerCase(),
    ].join('|');
}

export function loadCrsLedger(workspaceDir) {
    const file = crsLedgerPath(workspaceDir);
    try {
        if (!fs.existsSync(file)) {
            return { version: 1, updatedAt: null, candidates: [] };
        }
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.candidates)) {
            return { version: 1, updatedAt: null, candidates: [] };
        }
        return {
            version: 1,
            updatedAt: parsed.updatedAt ?? null,
            candidates: parsed.candidates,
        };
    } catch {
        return { version: 1, updatedAt: null, candidates: [] };
    }
}

export function saveCrsLedger(workspaceDir, ledger) {
    const file = crsLedgerPath(workspaceDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const next = {
        version: 1,
        updatedAt: new Date().toISOString(),
        candidates: Array.isArray(ledger?.candidates) ? ledger.candidates : [],
    };
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return { file, ledger: next };
}

export function addCrsCandidate(workspaceDir, input = {}) {
    const title = String(input.title ?? '').trim();
    if (!title) throw new Error('add_candidate 需要提供 title（候选漏洞标题）');
    const file = normalizeRelFile(workspaceDir, input.file);
    const line = Number.isInteger(Number(input.line)) && Number(input.line) > 0 ? Number(input.line) : 1;
    const cwe = normalizeCwe(input.cwe);
    const severity = normalizeSeverity(input.severity);
    const sink = String(input.sink ?? '').trim().slice(0, 240);
    const hypothesis = String(input.hypothesis ?? input.description ?? '').trim().slice(0, 4000);
    const sourceTool = String(input.source_tool ?? input.sourceTool ?? 'manual').trim().slice(0, 120);

    const ledger = loadCrsLedger(workspaceDir);
    const cluster = dedupClusterKey({ file, sink: sink || title, cwe });
    // 去重聚类：同一 (file, sink, cwe) 命中时合并来源证据，不重复堆积噪声候选
    const existing = file ? ledger.candidates.find(c => c.clusterKey === cluster && c.status !== 'false_positive') : null;
    const now = new Date().toISOString();
    if (existing) {
        if (sourceTool && !existing.sources.includes(sourceTool)) {
            existing.sources.push(sourceTool);
        }
        if (hypothesis && !existing.hypothesis.includes(hypothesis)) {
            existing.hypothesis = `${existing.hypothesis}\n[补充线索] ${hypothesis}`.trim().slice(0, 4000);
        }
        existing.updatedAt = now;
        saveCrsLedger(workspaceDir, ledger);
        return { deduplicated: true, candidate: existing };
    }

    const seq = ledger.candidates.length + 1;
    const id = `CRS-${String(seq).padStart(3, '0')}-${crypto.randomBytes(2).toString('hex')}`;
    const candidate = {
        id,
        clusterKey: cluster,
        title: title.slice(0, 240),
        cwe,
        severity,
        status: 'candidate',
        file,
        line,
        sink,
        hypothesis,
        sources: [sourceTool].filter(Boolean),
        triageNote: '',
        pov: null,
        patch: null,
        createdAt: now,
        updatedAt: now,
    };
    ledger.candidates.push(candidate);
    saveCrsLedger(workspaceDir, ledger);
    return { deduplicated: false, candidate };
}

export function triageCrsCandidate(workspaceDir, { id, status, severity, note = '' } = {}) {
    const ledger = loadCrsLedger(workspaceDir);
    const item = ledger.candidates.find(c => c.id === id);
    if (!item) throw new Error(`未找到 CRS 候选漏洞：${id}`);
    const allowed = new Set(['triaged', 'false_positive', 'candidate']);
    if (status && !allowed.has(status)) {
        throw new Error(`triage 仅支持将状态设为 triaged / false_positive / candidate（PoV 验证请用 record_pov，补丁请用 record_patch）`);
    }
    if (status === 'false_positive' && !String(note).trim()) {
        throw new Error('标记为 false_positive（误报排除）时必须填写 note 说明排除证据');
    }
    if (status) item.status = status;
    if (severity) item.severity = normalizeSeverity(severity);
    if (note) item.triageNote = String(note).trim().slice(0, 2000);
    item.updatedAt = new Date().toISOString();
    saveCrsLedger(workspaceDir, ledger);
    return item;
}

/**
 * 登记可复现的 Proof-of-Vulnerability（PoV）：
 * 强制要求非空的复现命令/脚本与真实观测证据（sanitizer 栈、响应片段或断言输出），拒绝空口宣称漏洞成立。
 */
export function recordCrsPov(workspaceDir, { id, harnessPath = '', command = '', observedOutput = '', sanitizer = '' } = {}) {
    const ledger = loadCrsLedger(workspaceDir);
    const item = ledger.candidates.find(c => c.id === id);
    if (!item) throw new Error(`未找到 CRS 候选漏洞：${id}`);
    const cmd = String(command ?? '').trim();
    const out = String(observedOutput ?? '').trim();
    if (!cmd || !out) {
        throw new Error('record_pov 必须同时提供非空的复现命令（command）与真实触发输出证据（observedOutput）');
    }
    item.pov = {
        harnessPath: harnessPath ? normalizeRelFile(workspaceDir, harnessPath) : '',
        command: cmd.slice(0, 1000),
        observedOutput: out.slice(0, 4000),
        sanitizer: String(sanitizer ?? '').trim().slice(0, 200),
        verifiedAt: new Date().toISOString(),
    };
    item.status = 'pov_verified';
    item.updatedAt = item.pov.verifiedAt;
    saveCrsLedger(workspaceDir, ledger);
    return item;
}

/**
 * 登记修复补丁与回归门禁结果（Patched / Regression Passed）
 */
export function recordCrsPatch(workspaceDir, { id, files = [], summary = '', testCommand = '', povBlocked = false, regressionPassed = false } = {}) {
    const ledger = loadCrsLedger(workspaceDir);
    const item = ledger.candidates.find(c => c.id === id);
    if (!item) throw new Error(`未找到 CRS 候选漏洞：${id}`);
    const sum = String(summary ?? '').trim();
    if (!sum) throw new Error('record_patch 需要提供 summary（修复方案摘要）');
    const relFiles = (Array.isArray(files) ? files : [files]).filter(Boolean).map(f => normalizeRelFile(workspaceDir, f));
    const fullyVerified = Boolean(povBlocked && regressionPassed && String(testCommand ?? '').trim());
    item.patch = {
        files: relFiles,
        summary: sum.slice(0, 3000),
        testCommand: String(testCommand ?? '').trim().slice(0, 1000),
        povBlocked: Boolean(povBlocked),
        regressionPassed: Boolean(regressionPassed),
        recordedAt: new Date().toISOString(),
    };
    item.status = fullyVerified ? 'regression_passed' : 'patched';
    item.updatedAt = item.patch.recordedAt;
    saveCrsLedger(workspaceDir, ledger);
    return item;
}

export function summarizeCrsLedger(workspaceDir) {
    const ledger = loadCrsLedger(workspaceDir);
    const counts = { total: ledger.candidates.length };
    for (const s of CRS_STATUSES) counts[s] = 0;
    for (const c of ledger.candidates) {
        counts[c.status] = (counts[c.status] ?? 0) + 1;
    }
    const order = { critical: 0, high: 1, medium: 2, low: 3, note: 4 };
    const sorted = [...ledger.candidates].sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));
    return { counts, candidates: sorted, updatedAt: ledger.updatedAt };
}

/**
 * 生成标准 OASIS SARIF v2.1.0 报告（兼容 GitHub Code Scanning / Semgrep / VS Code SARIF Viewer）
 */
export function buildSarifReport(workspaceDir, { includeFalsePositives = false, toolVersion = '0.99.40' } = {}) {
    const ledger = loadCrsLedger(workspaceDir);
    const active = ledger.candidates.filter(c => includeFalsePositives || c.status !== 'false_positive');

    const rulesMap = new Map();
    for (const c of active) {
        const ruleId = c.cwe || `SOLO-CRS-${c.severity.toUpperCase()}`;
        if (!rulesMap.has(ruleId)) {
            rulesMap.set(ruleId, {
                id: ruleId,
                name: c.cwe ? `Vulnerability_${c.cwe.replace(/[^A-Za-z0-9_]/g, '_')}` : 'SoloCrsSecurityFinding',
                shortDescription: { text: c.cwe ? `${c.cwe} Security Vulnerability` : c.title },
                properties: {
                    tags: ['security', 'crs', ...(c.cwe ? [c.cwe] : [])],
                    'security-severity': String(SEVERITY_SCORE[c.severity] ?? 5.5),
                },
            });
        }
    }

    const results = active.map(c => {
        const ruleId = c.cwe || `SOLO-CRS-${c.severity.toUpperCase()}`;
        const msgParts = [
            `[${c.id} · ${c.status}] ${c.title}`,
            c.hypothesis ? `Hypothesis/Root Cause: ${c.hypothesis}` : '',
            c.pov ? `PoV Command: ${c.pov.command}\nObserved Proof: ${c.pov.observedOutput.slice(0, 600)}` : '',
            c.patch ? `Remediation (${c.status}): ${c.patch.summary}` : '',
        ].filter(Boolean);

        return {
            ruleId,
            level: SARIF_LEVEL[c.severity] ?? 'warning',
            message: { text: msgParts.join('\n\n') },
            locations: c.file ? [{
                physicalLocation: {
                    artifactLocation: { uri: c.file, uriBaseId: '%SRCROOT%' },
                    region: { startLine: Math.max(1, Number(c.line) || 1) },
                },
            }] : [],
            partialFingerprints: {
                primaryLocationLineHash: crypto.createHash('sha256').update(`${c.clusterKey}|${c.line}`).digest('hex').slice(0, 32),
            },
            properties: {
                crsId: c.id,
                crsStatus: c.status,
                severity: c.severity,
                povVerified: Boolean(c.pov),
                patchStatus: c.patch ? (c.patch.regressionPassed && c.patch.povBlocked ? 'regression_passed' : 'patched') : 'unpatched',
                sources: c.sources,
            },
        };
    });

    return {
        $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
        version: '2.1.0',
        runs: [{
            tool: {
                driver: {
                    name: 'Solo CRS Engine (AIxCC)',
                    version: toolVersion,
                    informationUri: 'https://sarifweb.azurewebsites.net/',
                    rules: [...rulesMap.values()],
                },
            },
            results,
        }],
    };
}

export function exportCrsSarifFile(workspaceDir, outPath = '', opts = {}) {
    const sarif = buildSarifReport(workspaceDir, opts);
    const target = outPath
        ? (path.isAbsolute(outPath) ? outPath : path.resolve(workspaceDir, outPath))
        : path.join(path.resolve(workspaceDir), '.solo', 'crs-report.sarif');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(sarif, null, 2), 'utf8');
    return { path: target, resultCount: sarif.runs[0].results.length, sarif };
}
