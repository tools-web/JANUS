// Case 工具：长任务（服务器/数据库/Web 取证、多题 CTF）的案件层，见 src/case.js。
// 命令在会话所在的机器上执行（本机，或 SSH 会话里的远程检材机）；案件文件始终存在本机，
// 每条命令自动标注执行位置（local / remote:主机），避免把分析机的信息当成检材信息。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PATHS } from '../config.js';
import { CaseStore, caseDirName, nowIso, sha256File } from '../case.js';
import { cleanOutput, createStreamDecoder, decodeOutput } from '../shell.js';

export const casesRoot = () => path.join(PATHS.home, 'cases');
const looksLikePath = s => /^(?:[A-Za-z]:[\\/]|[\\/]|~(?:$|[\\/])|\.{1,2}[\\/])/.test(s);
/** case 参数：路径就用路径；否则当作案件名，放在 ~/.solo/cases/<名字> */
export function resolveCaseDir(value) {
    const s = String(value ?? '').trim();
    if (!s)
        return undefined;
    return looksLikePath(s) ? path.resolve(s.replace(/^~(?=$|[\\/])/, os.homedir())) : path.join(casesRoot(), caseDirName(s));
}
const sq = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
const clip = (s, n) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n)}…` : t;
};
const ACTIONS = ['list', 'init', 'open', 'status', 'run', 'evidence_add', 'evidence_list', 'question_add', 'question_list', 'answer_set', 'find_add', 'error_add', 'env_set', 'next_set', 'next_show', 'handoff', 'check', 'report'];
/** 只读取案件：可以和别的只读调用并行 */
const READS = new Set(['list', 'open', 'status', 'evidence_list', 'question_list', 'next_show', 'check']);
/** 记账：只写案件目录里的状态文件。不算只读，好让同一批里的几次登记按模型给的顺序逐个执行（不抢写同一个 JSON，答案不会先于证据） */
const BOOKKEEPING = new Set(['init', 'evidence_add', 'question_add', 'answer_set', 'find_add', 'error_add', 'env_set', 'next_set', 'handoff', 'report']);
const insideCasesRoot = dir => {
    const rel = path.relative(casesRoot(), dir);
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
};

export function makeCaseTool(host, shellName = 'Bash') {
    const remote = host.kind !== 'local';
    const hostLabel = remote ? `remote:${host.label}` : 'local';
    async function fileInfo(p, ctx) {
        if (!remote) {
            const abs = path.resolve(ctx.cwd, p);
            const st = fs.statSync(abs);
            if (!st.isFile())
                throw new Error(`不是文件：${abs}`);
            return { path: abs, size: st.size, sha256: await sha256File(abs) };
        }
        const abs = host.path.resolve(ctx.cwd, p);
        const r = await host.run(`sha256sum -- ${sq(abs)} && stat -c %s -- ${sq(abs)}`, { cwd: ctx.cwd, signal: ctx.signal, timeout: 600_000 });
        const out = cleanOutput(decodeOutput(r.all)).trim().split(/\r?\n/);
        const sha = out[0]?.match(/^([0-9a-f]{64})\b/i)?.[1];
        if (r.code || !sha)
            throw new Error(`无法在 ${host.label} 上计算 ${abs} 的 SHA-256：${out.join(' ').slice(0, 200)}`);
        return { path: `${hostLabel}:${abs}`, size: Number(out[1]) || 0, sha256: sha.toLowerCase() };
    }
    return {
        name: 'Case',
        description: `A durable case workspace for long, multi-question investigations (server / database / web forensics, multi-step CTF) that may span several sessions. It does the bookkeeping so you only decide the next step. Files live on this computer (${casesRoot()} by default) in the same format as the fcase CLI.
- Start: "init" (name; optional case = a directory), or "open" an existing case directory, or "list" existing cases. Then "question_add" each question verbatim with its answer format.
- Run every investigation command with "run" (not ${shellName}): the full output is saved to raw/ with its SHA-256, and you get only the first 8 + last 20 lines${remote ? `. Commands run on ${host.label}, the session's remote host` : ''}. A non-zero exit code is reported, not treated as a failure (grep/docker often exit non-zero legitimately). For more of a big output, run a narrower command (grep -n / head / awk) instead of dumping the log.
- "evidence_add" the key output (content) or a file (file → SHA-256) the moment you confirm it; it returns an EV-xxxx id. Mark verification "multi_source_verified" when two independent sources agree.
- "answer_set" needs evidence ids and should use validate (md5 | sha1 | sha256 | int | float | regex:<pattern>); hashes are upper-cased. "find_add" records a confirmed conclusion with evidence.
- "error_add" a failed approach (tried / why / next): never retry what errors already lists.
- "env_set" each confirmed environment fact (key/value: container id, db login, web root, mount point…). Re-check dynamic values (container ids, IPs, ports, mounts) after a restart.
- Keep exactly one next step: "next_set" with goal, command and done (how you know it is done). Not a long plan.
- "status" is the compact working set (pending questions, environment, forbidden approaches, next step): read it when resuming instead of re-reading files. "handoff" writes a resume summary; "check" validates answers/evidence; "report" builds report.md from the case state.
- Secrets found as evidence (passwords, keys, IPs) are recorded verbatim; do not mask them.`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ACTIONS },
                case: { type: 'string', description: 'Case directory or case name. Omit to use the case already active in this session.' },
                name: { type: 'string', description: 'init: case name, e.g. 2026-长安杯-服务器取证' },
                command: { type: 'string', description: 'run: the command; next_set: the exact next command' },
                timeout: { type: 'integer', description: 'run: timeout in ms (default 120000, max 600000)' },
                note: { type: 'string', description: 'run: why this command' },
                source: { type: 'string', description: 'evidence_add: where it came from (command, file, query)' },
                type: { type: 'string', description: 'evidence_add: command | file | db | log | web | other' },
                content: { type: 'string', description: 'evidence_add: the key output lines (not a whole log)' },
                file: { type: 'string', description: 'evidence_add: path of a file to hash as evidence' },
                verification: { type: 'string', enum: ['unverified', 'single_source', 'multi_source_verified'] },
                qid: { type: 'string', description: 'question_add / answer_set: question id such as Q1' },
                text: { type: 'string', description: 'question_add: the question verbatim' },
                format: { type: 'string', description: 'question_add: required answer format' },
                value: { type: 'string', description: 'answer_set: the answer; env_set: the value' },
                validate: { type: 'string', description: 'answer_set: md5 | sha1 | sha256 | int | float | regex:<pattern>' },
                evidence: { type: 'string', description: 'answer_set / find_add: evidence ids, comma separated (EV-0001,EV-0002)' },
                force: { type: 'boolean', description: 'answer_set / find_add without evidence, or init over an existing case. Avoid.' },
                title: { type: 'string', description: 'find_add: short title' },
                conclusion: { type: 'string', description: 'find_add: the confirmed conclusion' },
                tried: { type: 'string', description: 'error_add: what was tried' },
                why: { type: 'string', description: 'error_add: why it failed' },
                next: { type: 'string', description: 'error_add: what to do instead' },
                key: { type: 'string', description: 'env_set: fact name' },
                goal: { type: 'string', description: 'next_set: one-sentence goal of the single next step' },
                done: { type: 'string', description: 'next_set: how you know that step is done' },
            },
            required: ['action'],
        },
        // 查看类只读；记账类不算只读（按顺序执行）但不用你确认：只写案件目录、不碰项目、不执行命令。
        // 只有 run 会执行命令，照常走权限确认、危险命令检查和自动模式审核。
        readOnly: i => READS.has(i?.action),
        // 在 ~/.solo/cases 之外新建案件（自己指定的目录）不算记账，照常确认
        bookkeeping: i => BOOKKEEPING.has(i?.action) && !(i.action === 'init' && i.case && !insideCasesRoot(resolveCaseDir(i.case))),
        shell: true,
        ruleArg: i => (i?.action === 'run' ? String(i.command ?? '') : ''),
        // 用户写给 Bash / PowerShell 的允许、禁止规则对 Case run 同样生效
        ruleAlias: i => (i?.action === 'run' ? shellName : undefined),
        paths: (i, cwd) => {
            if (i?.action === 'evidence_add' && i.file)
                return [remote ? host.path.resolve(cwd, i.file) : path.resolve(cwd, i.file)];
            const dir = (i?.action === 'init' || i?.action === 'open') ? resolveCaseDir(i.case) : undefined;
            return dir && !remote ? [dir] : [];
        },
        label: i => (i?.action === 'run' ? clip(i.command, 120) : [i?.action, i?.qid, i?.title, i?.key, i?.goal, i?.name].filter(Boolean).map(x => clip(x, 60)).join(' · ')),
        async run(input, ctx) {
            const action = String(input.action ?? '');
            if (!ACTIONS.includes(action))
                throw new Error(`Unknown action "${action}". Use one of: ${ACTIONS.join(', ')}`);
            const ok = (content, display) => ({ content, display });
            if (action === 'list') {
                let rows = [];
                try {
                    rows = fs.readdirSync(casesRoot(), { withFileTypes: true }).filter(d => d.isDirectory() && CaseStore.isCase(path.join(casesRoot(), d.name)));
                }
                catch { }
                const list = rows.map(d => {
                    const c = CaseStore.open(path.join(casesRoot(), d.name));
                    const n = c.counts();
                    return { at: c.meta.updated_at ?? '', line: `${c.root}  ${c.name}  已答 ${n.answered.length}/${n.qs.length}  更新 ${c.meta.updated_at ?? '?'}` };
                }).sort((a, b) => b.at.localeCompare(a.at));
                return ok(list.length ? list.map(x => x.line).join('\n') : `(${casesRoot()} 下还没有案件；用 init 新建，或用 open 打开别处的案件目录)`, `${list.length} 个案件`);
            }
            if (action === 'init') {
                const dir = resolveCaseDir(input.case) ?? path.join(casesRoot(), caseDirName(input.name));
                const c = CaseStore.create(dir, String(input.name || '').trim() || path.basename(dir), { force: Boolean(input.force) });
                ctx.setActiveCase?.(c.root);
                return ok(`✓ 案件已建立：${c.root}\n状态文件：questions.md state.md commands.md findings.md errors.md answers.md next.md，证据库 evidence.json\n下一步：用 question_add 逐题记下原题和答案格式，再 next_set 写第一个单步（通常是恢复环境拓扑）。`, `新建 ${c.name}`);
            }
            const dir = resolveCaseDir(input.case) ?? ctx.activeCase?.();
            if (!dir)
                throw new Error('No active case in this session. Use action "init" (new case), "open" (existing case directory) or "list".');
            const c = CaseStore.open(dir);
            if (input.case || ctx.activeCase?.() !== c.root)
                ctx.setActiveCase?.(c.root);
            switch (action) {
                case 'open':
                case 'status':
                    return ok(c.status(), action === 'open' ? `打开 ${c.name}` : '案件状态');
                case 'run': {
                    const cmd = String(input.command ?? '').trim();
                    if (!cmd)
                        throw new Error('run needs a command');
                    const timeout = Math.min(Math.max(Number(input.timeout) || 120_000, 1000), 600_000);
                    const when = new Date();
                    const startedAt = nowIso(when);
                    const live = { stdout: createStreamDecoder(), stderr: createStreamDecoder() }; // 2.6.34：同 Bash，分流且认 GBK
                    const r = await host.run(cmd, { cwd: ctx.cwd, signal: ctx.signal, timeout, onData: (d, s) => { const str = (live[s] ?? live.stdout).push(d); if (str) ctx.ui?.toolProgress?.(str); } });
                    if (r.aborted)
                        return { content: 'Interrupted by the user.', isError: true, display: '已中断' };
                    const output = cleanOutput(decodeOutput(r.all));
                    const exitCode = r.timedOut ? 124 : (r.code ?? -1);
                    const rec = c.recordRun({ command: cmd, output, exitCode, timedOut: Boolean(r.timedOut), host: hostLabel, note: String(input.note ?? ''), startedAt, when });
                    const logAbs = path.join(c.root, rec.log);
                    const more = rec.lines > rec.excerpt.length ? `\n(${rec.lines} lines in total; full log: ${logAbs}. For more, run a narrower command such as grep -n / head / awk rather than reading the whole log.)` : '';
                    return ok(`${exitCode === 0 ? '✓' : '✗'} exit=${exitCode}${r.timedOut ? ` (timed out after ${timeout / 1000}s)` : ''} lines=${rec.lines} host=${hostLabel} log=${rec.log}\n${rec.excerpt.length ? `--- excerpt ---\n${rec.excerpt.join('\n')}` : '(no output)'}${more}`, `${r.timedOut ? '超时' : `退出码 ${exitCode}`} · ${rec.lines} 行`);
                }
                case 'evidence_add': {
                    const file = input.file ? await fileInfo(String(input.file), ctx) : undefined;
                    const e = c.addEvidence({ source: input.source, type: input.type || (file ? 'file' : 'command'), content: input.content, file, verification: input.verification || 'unverified', notes: input.note });
                    return ok(`✓ ${e.id} type=${e.type} sha256=${String(e.file_sha256 || e.content_sha256).slice(0, 16)}… source=${clip(e.source, 80)}`, e.id);
                }
                case 'evidence_list': {
                    const items = c.evidenceData().evidence;
                    return ok(items.length ? items.slice(-60).map(e => `[${e.id}] ${String(e.type ?? '').padEnd(8)} ${String(e.verification ?? '').padEnd(22)} ${clip(e.source, 70)} | ${clip(e.content, 80)}`).join('\n') : '(无证据)', `${items.length} 条证据`);
                }
                case 'question_add': {
                    const q = c.addQuestion(input.qid, input.text ?? '', input.format ?? '', input.note ?? '');
                    return ok(`✓ 题目 ${q.id} 已记录${q.format ? `（答案格式：${q.format}）` : ''}`, q.id);
                }
                case 'question_list':
                    return ok(c.meta.questions.map(q => `${q.status === 'answered' ? '✓' : '·'} ${q.id}  ${clip(q.format, 30)}  ${clip(q.text, 80)}${q.status === 'answered' ? `  => ${clip(q.answer, 60)} [${(q.evidence ?? []).join(',')}]` : ''}`).join('\n') || '(还没有题目)', `${c.meta.questions.length} 题`);
                case 'answer_set': {
                    const q = c.setAnswer(input.qid, input.value, { validate: input.validate || '', evidence: input.evidence, force: Boolean(input.force) });
                    return ok(`✓ ${q.id} = ${q.answer}${q.evidence.length ? `  [${q.evidence.join(', ')}]` : '  (forced, no evidence)'}`, `${q.id} 已答`);
                }
                case 'find_add': {
                    const f = c.addFinding(input.title, input.conclusion, { evidence: input.evidence, force: Boolean(input.force) });
                    return ok(`✓ 结论已记录：${f.title}${f.evidence.length ? `  [${f.evidence.join(', ')}]` : ''}`, '结论');
                }
                case 'error_add':
                    c.addError(input.tried, input.why, input.next ?? '');
                    return ok('✓ 失败路径已记录，之后禁止重复这个方案', '失败路径');
                case 'env_set':
                    c.setEnv(input.key, input.value);
                    return ok(`✓ 环境 ${input.key} = ${clip(input.value, 120)}`, '环境');
                case 'next_set': {
                    const s = c.setNext({ goal: input.goal, command: input.command, done: input.done });
                    return ok(`✓ 下一步：${s.goal ?? ''}`, '下一步');
                }
                case 'next_show':
                    return ok(c.nextText(), '下一步');
                case 'handoff':
                    return ok(c.handoff(), '续接摘要');
                case 'check': {
                    const problems = c.check();
                    const n = c.counts();
                    return ok(problems.length ? `✗ 检查发现问题：\n${problems.map(p => `  - ${p}`).join('\n')}` : `✓ 案件检查通过：${n.qs.length} 题 / ${n.ev.length} 证据`, problems.length ? `${problems.length} 个问题` : '检查通过');
                }
                case 'report': {
                    const file = c.report();
                    const n = c.counts();
                    return ok(`✓ 报告已生成：${file}\n已答 ${n.answered.length}/${n.qs.length}\n${n.answered.map(q => `${q.id}: ${q.answer} [${(q.evidence ?? []).join(',')}]`).join('\n')}`, '报告');
                }
            }
            throw new Error(`Unhandled action ${action}`);
        },
    };
}
