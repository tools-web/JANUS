// CrsLedger 工具：对齐 DARPA AIxCC 自主网络推理系统（CRS）的候选漏洞分诊、PoV 实证、热修补丁与 OASIS SARIF 2.1.0 导出工具。
import {
    CRS_SEVERITIES,
    addCrsCandidate,
    exportCrsSarifFile,
    recordCrsPatch,
    recordCrsPov,
    summarizeCrsLedger,
    triageCrsCandidate,
} from '../crs-ledger.js';

const READ_ACTIONS = new Set(['list', 'status']);
const ACTIONS = ['status', 'list', 'add_candidate', 'triage', 'record_pov', 'record_patch', 'export_sarif'];

export function makeCrsLedgerTool(host) {
    return {
        name: 'CrsLedger',
        description: `Manage the DARPA AIxCC-style Cyber Reasoning System (CRS) vulnerability lifecycle ledger (.solo/crs-candidates.json) and export OASIS SARIF 2.1.0 reports.
- Pipeline: candidate (deduplicated by file+sink+CWE) → triaged / false_positive → pov_verified (requires runnable command + observed crash/output proof) → patched → regression_passed → export_sarif.
- Actions:
  - status / list: view summary counts and ranked vulnerability candidates
  - add_candidate: register or deduplicate a bug candidate (title, cwe, severity, file, line, sink, hypothesis, source_tool)
  - triage: mark candidate as triaged or false_positive (false_positive requires note)
  - record_pov: attach a verified Proof-of-Vulnerability (command + observed_output + optional harness_path/sanitizer)
  - record_patch: record remediation patch files, summary, test_command, pov_blocked, regression_passed
  - export_sarif: write an OASIS SARIF 2.1.0 report (.sarif) for GitHub Code Scanning / Semgrep / VS Code`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ACTIONS, description: 'CRS ledger operation' },
                id: { type: 'string', description: 'Candidate ID (e.g. CRS-001-a1b2) for triage / record_pov / record_patch' },
                title: { type: 'string', description: 'Short vulnerability candidate title' },
                cwe: { type: 'string', description: 'CWE identifier (e.g. CWE-89, CWE-78, CWE-787)' },
                severity: { type: 'string', enum: [...CRS_SEVERITIES], description: 'Severity level' },
                file: { type: 'string', description: 'Source file path' },
                line: { type: 'integer', description: '1-based source line number' },
                sink: { type: 'string', description: 'Vulnerable sink function / endpoint / symbol' },
                hypothesis: { type: 'string', description: 'Taint flow or root-cause hypothesis' },
                source_tool: { type: 'string', description: 'Discovery source (e.g. semgrep, code-audit, fuzzing, fastscan)' },
                status: { type: 'string', enum: ['candidate', 'triaged', 'false_positive'], description: 'Target triage status' },
                note: { type: 'string', description: 'Triage rationale or false-positive proof' },
                harness_path: { type: 'string', description: 'Path to PoV exploit/reproducer script' },
                command: { type: 'string', description: 'Exact command that reproduces the PoV' },
                observed_output: { type: 'string', description: 'Observed crash trace, sanitizer report, or exploit proof output' },
                sanitizer: { type: 'string', description: 'Sanitizer or detector name (e.g. ASan, UBSan, SQLi-error, HTTP-500)' },
                files: { type: 'array', items: { type: 'string' }, description: 'Patched file paths' },
                summary: { type: 'string', description: 'Minimal patch explanation' },
                test_command: { type: 'string', description: 'Verification / regression test command run' },
                pov_blocked: { type: 'boolean', description: 'True if re-running the PoV confirms the exploit is now blocked' },
                regression_passed: { type: 'boolean', description: 'True if functional/unit test suite passed with zero regressions' },
                output_path: { type: 'string', description: 'Optional output path for export_sarif (defaults to .solo/crs-report.sarif)' },
            },
            required: ['action'],
        },
        readOnly: i => READ_ACTIONS.has(i?.action),
        bookkeeping: i => ['add_candidate', 'triage', 'record_pov', 'record_patch'].includes(i?.action) || (i?.action === 'export_sarif' && !i?.output_path),
        label: i => `${i?.action || 'status'}${i?.id ? ` ${i.id}` : i?.title ? ` "${String(i.title).slice(0, 28)}"` : ''}`,
        paths: (i, cwd) => (i?.action === 'export_sarif' && i?.output_path ? [host.resolve(cwd, String(i.output_path))] : []),
        async run(input, ctx) {
            const action = String(input?.action || 'status');
            const ws = ctx.cwd;

            if (action === 'status' || action === 'list') {
                const s = summarizeCrsLedger(ws);
                if (!s.candidates.length) {
                    return {
                        content: '当前工作区暂无 CRS 候选漏洞记录（.solo/crs-candidates.json）。可使用 CrsLedger(action="add_candidate", ...) 登记候选发现。',
                        display: '0 个候选',
                    };
                }
                const header = `CRS 漏洞实证与修复总览：共 ${s.counts.total} 项（待分诊 ${s.counts.candidate} · 已分诊 ${s.counts.triaged} · PoV 已实证 ${s.counts.pov_verified} · 已打补丁 ${s.counts.patched} · 回归全绿 ${s.counts.regression_passed} · 误报排除 ${s.counts.false_positive}）`;
                const rows = s.candidates.map(c => `- [${c.id}] (${c.severity.toUpperCase()}${c.cwe ? ` · ${c.cwe}` : ''} · ${c.status}) ${c.title}${c.file ? ` @ ${c.file}:${c.line}` : ''}${c.pov ? ' [PoV✓]' : ''}${c.patch ? ` [Patch:${c.status === 'regression_passed' ? 'Regression✓' : 'Applied'}]` : ''}`);
                return {
                    content: `${header}\n${rows.join('\n')}`,
                    display: `${s.counts.pov_verified + s.counts.patched + s.counts.regression_passed}/${s.counts.total} 已实证`,
                };
            }

            if (action === 'add_candidate') {
                const r = addCrsCandidate(ws, input);
                const c = r.candidate;
                return {
                    content: r.deduplicated
                        ? `命中同一（文件 + Sink + CWE）聚类，已合并至既有候选 [${c.id}] ${c.title}（来源：${c.sources.join(', ')}）。`
                        : `已登记 CRS 候选漏洞 [${c.id}] (${c.severity.toUpperCase()}${c.cwe ? ` · ${c.cwe}` : ''})：${c.title}${c.file ? ` @ ${c.file}:${c.line}` : ''}`,
                    display: `${c.id}${r.deduplicated ? ' (聚类合并)' : ''}`,
                };
            }

            if (action === 'triage') {
                const c = triageCrsCandidate(ws, {
                    id: input.id,
                    status: input.status,
                    severity: input.severity,
                    note: input.note,
                });
                return {
                    content: `已更新 [${c.id}] 分诊状态为 ${c.status}（严重度：${c.severity}）${c.triageNote ? `：${c.triageNote}` : ''}`,
                    display: `${c.id} → ${c.status}`,
                };
            }

            if (action === 'record_pov') {
                const c = recordCrsPov(ws, {
                    id: input.id,
                    harnessPath: input.harness_path,
                    command: input.command,
                    observedOutput: input.observed_output,
                    sanitizer: input.sanitizer,
                });
                return {
                    content: `已绑定可复现 PoV 实证 [${c.id}] → pov_verified\n- 命令：${c.pov.command}\n- 证据摘要：${c.pov.observedOutput.slice(0, 240)}`,
                    display: `${c.id} PoV✓`,
                };
            }

            if (action === 'record_patch') {
                const c = recordCrsPatch(ws, {
                    id: input.id,
                    files: input.files,
                    summary: input.summary,
                    testCommand: input.test_command,
                    povBlocked: input.pov_blocked,
                    regressionPassed: input.regression_passed,
                });
                return {
                    content: `已登记补丁记录 [${c.id}] → ${c.status}\n- 修复文件：${c.patch.files.join(', ') || '(未指定)'}\n- 说明：${c.patch.summary}`,
                    display: `${c.id} → ${c.status}`,
                };
            }

            if (action === 'export_sarif') {
                const exp = exportCrsSarifFile(ws, input.output_path || '');
                return {
                    content: `已导出 OASIS SARIF 2.1.0 标准漏洞报告：${exp.path}（含 ${exp.resultCount} 条有效安全结果，可直接导入 GitHub Code Scanning 或 VS Code SARIF Viewer）。`,
                    display: `SARIF (${exp.resultCount} 条)`,
                };
            }

            throw new Error(`未知 CrsLedger 操作：${action}`);
        },
    };
}
