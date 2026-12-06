// 2026 长程会话持久化进度账本（参考 Anthropic "Effective Harnesses for Long-Running Agents" — claude-progress.txt）：
// 将正在进行的任务清单、已改动文件与验证状态、已确认事实与排除项、归档回查指针外置到 ~/.solo/memory/<project>/PROGRESS.md，
// 既不污染用户 Git 工作树，又能跨上下文压缩与跨新会话无损续接（写入前自动脱敏密钥）。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { renameSyncRetry } from './fsretry.js';
import { findFlags, flagStatuses, lastTodos, userWords } from './context.js';
import { auditNotesBlindspots, notesFromMessages, renderNotes } from './notes.js';
import { redactSecrets } from './redact.js';

export const PROGRESS_FILE = 'PROGRESS.md';

// Keep credential boundaries intact until masking has finished. An overlong field
// is omitted on its own: it must not erase the rest of the progress ledger.
function safeExcerpt(value, limit, flatten = false) {
    const text = String(value ?? '');
    if (text.length > 65_536) return '〔字段过长，已省略〕';
    const clean = redactSecrets(text).text;
    return (flatten ? clean.replace(/\s+/g, ' ') : clean).slice(0, limit);
}
/** 从会话状态提炼结构化、确定性的进度账本（零模型开销） */
export function buildProgressSnapshot({ cwd = '', messages = [], editedFiles = [], lastVerifyFailure = null, archiveFiles = [], extraFocus = '', now = new Date() } = {}) {
    const stamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const asks = userWords(messages);
    const latestAsk = safeExcerpt(asks.at(-1), 600);
    const todos = lastTodos(messages) || '';
    const notes = notesFromMessages(messages);
    const notesText = renderNotes(notes, 1800);
    const flags = flagStatuses(findFlags(messages), notes);
    const edited = [...new Set([...(editedFiles ?? [])].filter(Boolean))];
    const archives = [...new Set([...(archiveFiles ?? [])].filter(Boolean))];

    const sections = [
        `# Solo Progress Ledger`,
        `- Updated: ${stamp}`,
        ...(cwd ? [`- Project: \`${cwd}\``] : []),
        ...(extraFocus ? [`- Focus: ${safeExcerpt(extraFocus, 65536)}`] : []),
    ];

    if (latestAsk)
        sections.push('', '## Latest Request', latestAsk);

    if (todos)
        sections.push('', '## Task Checklist', todos);

    sections.push('', '## Verification & Modified Files');
    if (edited.length) {
        sections.push(`- Unverified modified code files (${edited.length}): ${edited.map(f => `\`${f}\``).join(', ')}`);
    }
    else {
        sections.push('- No unverified code edits pending.');
    }
    if (lastVerifyFailure?.command) {
        sections.push(`- Last verification FAILED: \`${safeExcerpt(lastVerifyFailure.command, 160)}\`${lastVerifyFailure.excerpt ? ` — ${safeExcerpt(lastVerifyFailure.excerpt, 220, true)}` : ''}`);
    }

    if (notesText)
        sections.push('', '## Investigation Notes (Confirmed / Ruled Out)', notesText);

    if (notes.items.length) {
        const audit = auditNotesBlindspots(notes);
        if (audit.topics.length) {
            const statusLabel = { solved: 'SOLVED', flag_open: 'FLAG_OPEN', active: 'ACTIVE', stalled: 'STALLED', noted: 'NOTED' };
            sections.push(
                '',
                '## Challenge Allocation (Sapper Handover)',
                '| Topic | Status | Facts / Open / Ruled Out / Flags |',
                '| --- | --- | --- |',
                ...audit.topics.slice(0, 12).map(t => `| ${safeExcerpt(t.topic, 48, true).replace(/\|/g, '/')} | ${statusLabel[t.status] || t.status} | ${t.factCount} / ${t.openCount} / ${t.ruledOutCount} / ${t.flagCount} |`),
            );
        }
        if (audit.findings.length) {
            sections.push(
                '',
                '## Blindspots & Intel Hints',
                ...audit.findings.slice(0, 6).map(f => `- [${f.severity.toUpperCase()}] ${safeExcerpt(f.title, 80, true)}: ${safeExcerpt(f.detail, 180, true)}`),
            );
        }
    }

    if (flags.length) {
        sections.push('', '## Flag Ledger', ...flags.slice(0, 16).map(f => `- [${f.status}] \`${f.value}\`${f.topic ? ` (${f.topic})` : ''}`));
    }

    if (archives.length) {
        sections.push('', '## Archived Full Tool Outputs (Recallable)', ...archives.slice(-12).map(a => `- \`${a}\``));
    }

    return sections.join('\n').trim() + '\n';
}

/** 写入脱敏后的 PROGRESS.md 到项目记忆目录（不污染项目 Git 工作树） */
export function writeProgressFile(dir, markdown) {
    if (!dir)
        return null;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, PROGRESS_FILE);
    const clean = redactSecrets(String(markdown ?? '')).text;
    // Stage and sync only the redacted bytes. Never truncate the last good snapshot.
    const temp = path.join(dir, '.solo-progress-' + randomUUID() + '.tmp');
    const fd = fs.openSync(temp, 'wx', 0o600);
    let closing = false;
    try {
        fs.writeFileSync(fd, clean, 'utf8');
        fs.fsyncSync(fd);
        closing = true;
        fs.closeSync(fd);
        renameSyncRetry(temp, file);
    } catch (error) {
        if (!closing) { try { fs.closeSync(fd); } catch { /* keep original error */ } }
        try { fs.unlinkSync(temp); } catch { /* cleanup is best effort */ }
        throw error;
    }
    return { file, bytes: Buffer.byteLength(clean, 'utf8'), content: clean };
}

/** Read only a complete regular snapshot. Redaction is view-only for legacy ledgers. */
const MAX_PROGRESS_BYTES = 1024 * 1024;
export function readProgressFile(dir) {
    if (!dir) return '';
    const file = path.join(dir, PROGRESS_FILE);
    const tooLarge = '〔进度文件超过 1 MiB，未读取内容〕';
    const notRegular = '〔进度文件不是普通文件，未读取内容〕';
    const changed = '〔读取时进度文件已变化，请刷新〕';
    let fd;
    try {
        const before = fs.lstatSync(file, { bigint:true });
        if (!before.isFile()) return notRegular;
        if (before.size > MAX_PROGRESS_BYTES) return tooLarge;
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
        const stat = fs.fstatSync(fd, { bigint:true });
        if (!stat.isFile()) return notRegular;
        if (before.dev !== stat.dev || before.ino !== stat.ino) return changed;
        if (stat.size > MAX_PROGRESS_BYTES) return tooLarge;
        const size = Number(stat.size), buf = Buffer.allocUnsafe(size + 1);
        let used = 0;
        while (used < buf.length) {
            const n = fs.readSync(fd, buf, used, buf.length-used, null);
            if (!n) break;
            used += n;
        }
        const after = fs.fstatSync(fd, { bigint:true });
        if (used !== size || stat.size !== after.size || stat.mtimeNs !== after.mtimeNs) return changed;
        const text = new TextDecoder('utf-8', { fatal:true }).decode(buf.subarray(0, used));
        return redactSecrets(text).text.trim();
    } catch (error) {
        return error?.code === 'ENOENT' ? '' : '〔无法完整读取进度文件〕';
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}
/** `/progress` 斜杠命令提示词：先落盘确定性账本，再让模型核对缺口并决定下一步 */
export function progressPrompt(filePath, snapshot, extraFocus = '') {
    return `【/progress · 持久化进度账本已刷新（参考 Anthropic Long-Running Agent Harness）】
已将当前会话的结构化状态（目标、任务清单、未验证代码改动、失败检查记录、侦查笔记与归档索引）脱敏写入 \`${filePath}\`。

\`\`\`markdown
${snapshot.trim()}
\`\`\`

请基于上述进度账本做一次简短复核${extraFocus ? `（重点关注：${safeExcerpt(extraFocus, 65536)}）` : ''}：
1. 如有遗漏的关键架构决策、已踩坑点或剩余验证命令，可直接补充写入 \`${filePath}\`。
2. 明确列出当前唯一最高优先级的下一步动作（以及完成该步所需的验证命令），然后停下等待指示或立即执行。`;
}
