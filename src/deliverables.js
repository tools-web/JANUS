/**
 * 2.6.79：确定性回合交付物清单（Turn & Session Deliverables Tracker）
 *
 * 设计参考：
 * - deepseek-ai/deepseek-harness (MIT, dsh-v0.2.3-alpha.4) packages/deliverables (deliverable-file-references / workspace-changes)
 * - bytedance/deer-flow (MIT) 终态产物交付与可核验路径规范
 *
 * 零模型推理开销：直接从 messages 的已成功 tool_use/tool_result 确定性提取真实创建、修改、Shell 写入的文件
 * 与通过的验证命令，并支持按需核对磁盘存在性与字节大小，避免摘要或 WP 报告引用不存在的幻觉路径。
 */
import fs from 'node:fs';
import path from 'node:path';
import { shellWriteTargets } from './permissions.js';

const WRITE_TOOLS = new Set(['Write', 'LocalWrite']);
const EDIT_TOOLS = new Set(['Edit', 'LocalEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'LocalBash', 'LocalPowerShell']);
const VERIFY_CMD_RE = /\b(?:pytest|vitest|jest|mocha|cargo\s+(?:test|check|build)|go\s+(?:test|vet|build)|npm\s+(?:test|run\s+(?:test|build|check|lint))|pnpm\s+(?:test|build|check)|node\s+(?:--test|--check)|tsc\b|biome\b|oxlint\b|ruff\b|semgrep\b|eslint\b|flake8\b|mypy\b|verify-release\.mjs|py_compile)\b/i;

function normRel(rawPath, cwd) {
    const p = String(rawPath ?? '').trim().replace(/^['"]|['"]$/g, '');
    if (!p)
        return '';
    if (cwd && path.isAbsolute(p)) {
        const rel = path.relative(cwd, p);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel))
            return rel.replace(/\\/g, '/');
    }
    return p.replace(/\\/g, '/');
}

function resolveForStat(rawPath, cwd) {
    const p = String(rawPath ?? '').trim().replace(/^['"]|['"]$/g, '');
    if (!p)
        return '';
    if (path.isAbsolute(p))
        return p;
    return cwd ? path.resolve(cwd, p) : '';
}

function isFailedResult(res) {
    if (!res)
        return false;
    if (res.is_error)
        return true;
    const raw = typeof res.content === 'string'
        ? res.content
        : Array.isArray(res.content)
            ? res.content.map(b => (typeof b?.text === 'string' ? b.text : '')).join('\n')
            : '';
    return /^(?:Error:|Command failed|Interrupted by user\.|\[error\])/i.test(raw.trim());
}

/**
 * 从会话消息列表中提取真实交付物清单与验证状态。
 */
export function collectTurnDeliverables(messages = [], { cwd = '', checkDisk = false, maxFiles = 100 } = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const resultsById = new Map();
    for (const m of list) {
        if (!Array.isArray(m?.content))
            continue;
        for (const b of m.content) {
            if (b?.type === 'tool_result' && b.tool_use_id)
                resultsById.set(b.tool_use_id, b);
        }
    }

    /** @type {Map<string, { path: string, raw: string, kind: 'written'|'edited'|'shell_written', touches: number, tools: Set<string> }>} */
    const files = new Map();
    const verifications = [];
    let lastEditSeq = -1;
    let lastPassedVerifySeq = -1;
    let seq = 0;

    const recordFile = (rawPath, kind, toolName) => {
        const display = normRel(rawPath, cwd);
        if (!display)
            return;
        const key = /^[a-zA-Z]:/.test(display) ? display.toLowerCase() : display;
        const cur = files.get(key);
        if (!cur) {
            files.set(key, { path: display, raw: String(rawPath).trim(), kind, touches: 1, tools: new Set([toolName]) });
        }
        else {
            cur.touches++;
            cur.tools.add(toolName);
            // 首次为 Write 则保留 written，否则优先反映显式 Edit
            if (cur.kind === 'shell_written' && kind !== 'shell_written')
                cur.kind = kind;
        }
        lastEditSeq = seq;
    };

    for (const m of list) {
        if (m?.role !== 'assistant' || !Array.isArray(m.content))
            continue;
        for (const b of m.content) {
            if (b?.type !== 'tool_use')
                continue;
            seq++;
            const name = String(b.name || '');
            const input = b.input && typeof b.input === 'object' ? b.input : {};
            const res = b.id ? resultsById.get(b.id) : undefined;
            const failed = isFailedResult(res);
            if (failed) {
                if (SHELL_TOOLS.has(name) && typeof input.command === 'string' && VERIFY_CMD_RE.test(input.command)) {
                    verifications.push({ tool: name, command: input.command.trim().slice(0, 160), ok: false });
                }
                continue;
            }
            if (WRITE_TOOLS.has(name)) {
                const fp = input.file_path ?? input.path;
                if (typeof fp === 'string')
                    recordFile(fp, 'written', name);
            }
            else if (EDIT_TOOLS.has(name)) {
                const fp = input.file_path ?? input.path ?? input.notebook_path;
                if (typeof fp === 'string')
                    recordFile(fp, 'edited', name);
            }
            else if (SHELL_TOOLS.has(name) && typeof input.command === 'string') {
                const cmd = input.command.trim();
                for (const target of shellWriteTargets(cmd))
                    recordFile(target, 'shell_written', name);
                if (VERIFY_CMD_RE.test(cmd) && !input.run_in_background) {
                    verifications.push({ tool: name, command: cmd.slice(0, 160), ok: true });
                    lastPassedVerifySeq = seq;
                }
            }
        }
    }

    const entries = [...files.values()].slice(0, Math.max(1, maxFiles)).map(it => {
        const rec = {
            path: it.path,
            kind: it.kind,
            touches: it.touches,
            tools: [...it.tools],
        };
        if (checkDisk) {
            const abs = resolveForStat(it.raw, cwd);
            if (abs) {
                try {
                    const st = fs.statSync(abs);
                    rec.exists = st.isFile() || st.isDirectory();
                    rec.size = st.isFile() ? st.size : 0;
                }
                catch {
                    rec.exists = false;
                    rec.size = 0;
                }
            }
        }
        return rec;
    });

    const written = entries.filter(e => e.kind === 'written').map(e => e.path);
    const edited = entries.filter(e => e.kind === 'edited').map(e => e.path);
    const shellWritten = entries.filter(e => e.kind === 'shell_written').map(e => e.path);
    const missingOnDisk = checkDisk ? entries.filter(e => e.exists === false).map(e => e.path) : [];
    const totalBytes = checkDisk ? entries.reduce((sum, e) => sum + (e.size || 0), 0) : 0;
    const passedChecks = verifications.filter(v => v.ok).length;
    const failedChecks = verifications.length - passedChecks;
    const verifiedAfterLastEdit = lastEditSeq < 0 ? passedChecks > 0 : lastPassedVerifySeq > lastEditSeq;

    return {
        files: entries,
        totalFiles: files.size,
        written,
        edited,
        shellWritten,
        missingOnDisk,
        totalBytes,
        verifications: verifications.slice(-20),
        passedChecks,
        failedChecks,
        verifiedAfterLastEdit,
    };
}

/** 将交付物清单格式化为紧凑可读的 Markdown 摘要（用于交接 / 诊断 / WP 导出） */
export function formatDeliverablesSummary(report) {
    if (!report || !report.files?.length)
        return report?.verifications?.length
            ? `未记录文件改动；运行验证命令 ${report.verifications.length} 次（通过 ${report.passedChecks} / 失败 ${report.failedChecks}）。`
            : '暂无记录的文件交付物。';
    const tag = { written: '写入', edited: '修改', shell_written: '命令输出' };
    const lines = [`共涉及 ${report.totalFiles} 个文件（写入 ${report.written.length} / 修改 ${report.edited.length} / 命令输出 ${report.shellWritten.length}）：`];
    for (const f of report.files.slice(0, 20)) {
        const disk = f.exists === false ? ' [已不存在]' : typeof f.size === 'number' && f.size > 0 ? ` (${f.size} B)` : '';
        lines.push(`- [${tag[f.kind] || f.kind}] \`${f.path}\` ×${f.touches}${disk}`);
    }
    if (report.totalFiles > 20)
        lines.push(`- … 其余 ${report.totalFiles - 20} 个文件已省略`);
    if (report.verifications.length) {
        const state = report.verifiedAfterLastEdit ? '末次改动后已验证通过' : '末次改动后尚未再次通过验证';
        lines.push(`验证记录：通过 ${report.passedChecks} / 失败 ${report.failedChecks}（${state}）`);
    }
    else {
        lines.push('验证记录：暂无（建议运行相关测试或检查命令）');
    }
    return lines.join('\n');
}
