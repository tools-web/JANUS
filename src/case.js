// 案件层：长任务（服务器/数据库/Web 取证、多题 CTF）的确定性记账。
// 参考用户 WSL 里 Hermes 的 fcase（/root/hermes-work/tools/forensics_case.py），磁盘格式与它一致：
//   case.json / evidence.json / commands.jsonl / 7 个 Markdown 状态文件 / raw/ exports/ artifacts/
// 同一个案件目录 Solo 和 fcase 都能读写、互相续接。
// 原则：模型只负责判断下一步；记录、哈希、截断、格式校验交给这里。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renameSyncRetry } from './fsretry.js';

export const STATE_FILES = ['questions.md', 'state.md', 'commands.md', 'findings.md', 'errors.md', 'answers.md', 'next.md'];
export const EXCERPT_HEAD = 8;
export const EXCERPT_TAIL = 20;

const pad = n => String(Math.abs(Math.trunc(n))).padStart(2, '0');
/** 与 Python datetime.now().astimezone().isoformat(timespec="seconds") 相同的格式，如 2026-11-16T21:30:05+08:00 */
export function nowIso(d = new Date()) {
    const off = -d.getTimezoneOffset();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${off >= 0 ? '+' : '-'}${pad(off / 60)}:${pad(off % 60)}`;
}
const stamp = (d = new Date()) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
export const sha256Text = text => crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
export function sha256File(file) {
    return new Promise((resolve, reject) => {
        const h = crypto.createHash('sha256');
        fs.createReadStream(file).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
    });
}
/** 命令输出只取首 8 行 + 末 20 行（与 fcase 相同） */
export function excerpt(lines, head = EXCERPT_HEAD, tail = EXCERPT_TAIL) {
    return lines.length <= head + tail ? lines : [...lines.slice(0, head), '...', ...lines.slice(-tail)];
}
/** 日志文件名里的命令缩写（与 fcase 的 slugify 相同） */
export function slugify(text, limit = 48) {
    const t = String(text ?? '').trim().replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '');
    return (t || 'cmd').slice(0, limit);
}
/** 案件目录名：保留中文，去掉路径里不能用的字符 */
export function caseDirName(name) {
    const t = String(name ?? '').trim().replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-').replace(/\s+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
    return (t || `case-${stamp()}`).slice(0, 80);
}
/** 答案格式校验（与 fcase 的 --validate 相同）：返回 [ok, 规范化后的值] */
export function validateAnswer(value, kind) {
    const v = String(value ?? '').trim();
    if (!kind)
        return [true, String(value ?? '')];
    if (kind === 'md5')
        return [/^[0-9A-F]{32}$/.test(v.toUpperCase()), v.toUpperCase()];
    if (kind === 'sha1')
        return [/^[0-9A-F]{40}$/.test(v.toUpperCase()), v.toUpperCase()];
    if (kind === 'sha256')
        return [/^[0-9A-F]{64}$/.test(v.toUpperCase()), v.toUpperCase()];
    if (kind === 'int')
        return [/^-?\d+$/.test(v), v];
    if (kind === 'float')
        return [v !== '' && Number.isFinite(Number(v)), v];
    if (kind.startsWith('regex:')) {
        try {
            return [new RegExp(`^(?:${kind.slice(6)})$`).test(v), v];
        }
        catch {
            return [false, v];
        }
    }
    return [false, String(value ?? '')];
}
function readJson(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
    catch {
        return fallback;
    }
}
function writeJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    // 案件目录可能同时被 WSL 里的 Hermes fcase / 索引 / 杀软打开读：Windows 的 rename 覆盖会瞬时报 EPERM，重试
    renameSyncRetry(tmp, file);
}
const clip = (s, n) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n)}…` : t;
};
const splitIds = v => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(x => String(x).trim()).filter(Boolean);

export class CaseError extends Error {
}

export class CaseStore {
    root;
    meta;
    constructor(root, meta) {
        this.root = root;
        this.meta = meta;
        for (const [k, d] of [['questions', []], ['findings', []], ['errors', []], ['env', {}], ['next', {}]])
            this.meta[k] ??= d;
    }
    static isCase(root) {
        return fs.existsSync(path.join(root, 'case.json'));
    }
    /** 打开已有案件（也可以是 fcase 建的） */
    static open(root) {
        const dir = path.resolve(root);
        if (!CaseStore.isCase(dir))
            throw new CaseError(`不是案件目录（缺少 case.json）：${dir}`);
        return new CaseStore(dir, readJson(path.join(dir, 'case.json'), {}));
    }
    /** 新建案件：目录、7 个状态文件、证据库（模板文字与 fcase 一致） */
    static create(root, name, { force = false } = {}) {
        const dir = path.resolve(root);
        if (CaseStore.isCase(dir) && !force)
            throw new CaseError(`案件已存在：${dir}（要接着做请用 open）`);
        const title = String(name || path.basename(dir));
        const c = new CaseStore(dir, { name: title, questions: [], findings: [], errors: [], env: {}, next: {} });
        fs.mkdirSync(dir, { recursive: true });
        for (const sub of ['raw', 'exports', 'artifacts'])
            fs.mkdirSync(path.join(dir, sub), { recursive: true });
        c.meta.created_at ??= nowIso();
        const templates = {
            'questions.md': `# 题目 — ${title}\n\n## 环境\n- 服务器IP/端口/账号密码:\n- 数据盘/第二块硬盘:\n- 其他:\n`,
            'state.md': `# 状态 — ${title}\n\n## 进度\n| 题 | 状态 | 备注 |\n|----|------|------|\n\n## 环境（确认后填写）\n\n## 关键发现（跨题复用）\n`,
            'commands.md': `# 命令记录 — ${title}\n\n> 由 \`fcase run\` 自动追加；完整输出在 raw/ 下。\n`,
            'findings.md': `# 已确认结论 — ${title}\n\n> 每条结论必须有证据编号（EV-xxxx）或命令日志。\n`,
            'errors.md': `# 失败路径 — ${title}\n\n> 已记录的方案禁止重复尝试。\n`,
            'answers.md': `# 答案 — ${title}\n\n`,
            'next.md': `# 下一步 — ${title}\n\n## 目标\n\n## 命令\n\n## 完成标准\n`,
        };
        for (const [f, text] of Object.entries(templates)) {
            const p = path.join(dir, f);
            if (!fs.existsSync(p))
                fs.writeFileSync(p, text, 'utf8');
        }
        const ev = path.join(dir, 'evidence.json');
        if (!fs.existsSync(ev))
            writeJson(ev, { metadata: { version: '2.0', created_at: nowIso(), last_updated: nowIso(), investigation: title }, evidence: [], chain_of_custody: [] });
        c.save();
        return c;
    }
    get name() {
        return this.meta.name || path.basename(this.root);
    }
    file(f) {
        return path.join(this.root, f);
    }
    save() {
        this.meta.updated_at = nowIso();
        writeJson(this.file('case.json'), this.meta);
    }
    append(f, text) {
        fs.appendFileSync(this.file(f), text, 'utf8');
    }
    // ───────── 证据 ─────────
    evidenceData() {
        const d = readJson(this.file('evidence.json'), {});
        d.metadata ??= { version: '2.0', created_at: nowIso() };
        d.evidence ??= [];
        d.chain_of_custody ??= [];
        return d;
    }
    saveEvidence(d) {
        d.metadata.last_updated = nowIso();
        writeJson(this.file('evidence.json'), d);
    }
    /** file: { path, size, sha256 }（由调用方在对应主机上算好） */
    addEvidence({ source, type, content, file, url, notes, verification = 'unverified', actor = 'solo' }) {
        if (!String(source ?? '').trim())
            throw new CaseError('证据需要 source（来源：命令、文件或查询）');
        if (!content && !file)
            throw new CaseError('证据需要 content（关键输出）或 file（文件路径）');
        const d = this.evidenceData();
        const id = `EV-${String(d.evidence.length + 1).padStart(4, '0')}`;
        const entry = { id, type: type || 'command', source, content: content || '', content_sha256: sha256Text(content || ''), actor, url: url ?? null, collected_at: nowIso(), verification, notes: notes ?? null };
        if (file) {
            entry.file_path = file.path;
            entry.file_size = file.size;
            entry.file_sha256 = file.sha256;
            entry.content = content || `file:${file.path} size=${file.size}`;
            entry.content_sha256 = sha256Text(entry.content);
        }
        d.evidence.push(entry);
        d.chain_of_custody.push({ action: 'add', evidence_id: id, timestamp: nowIso(), source });
        this.saveEvidence(d);
        return entry;
    }
    knownEvidence(ids) {
        const known = new Set(this.evidenceData().evidence.map(e => e.id));
        const missing = ids.filter(id => !known.has(id));
        if (missing.length)
            throw new CaseError(`证据编号不存在：${missing.join(', ')}`);
    }
    // ───────── 题目 / 答案 ─────────
    findQuestion(id) {
        return this.meta.questions.find(q => String(q.id ?? '').toLowerCase() === String(id).toLowerCase());
    }
    addQuestion(id, text = '', format = '', note = '') {
        const qid = String(id ?? '').trim();
        if (!qid)
            throw new CaseError('题目需要编号（如 Q1）');
        let q = this.findQuestion(qid);
        if (!q) {
            q = { id: qid, status: 'pending', answer: '', evidence: [] };
            this.meta.questions.push(q);
        }
        if (text)
            q.text = text;
        if (format)
            q.format = format;
        if (note)
            q.note = note;
        this.save();
        this.renderQuestions();
        return q;
    }
    setAnswer(id, value, { validate = '', evidence = [], force = false } = {}) {
        const q = this.findQuestion(id);
        if (!q)
            throw new CaseError(`题目不存在：${id}（先 question_add 记下原题和答案格式）`);
        const [ok, v] = validateAnswer(value, validate);
        if (!ok)
            throw new CaseError(`答案格式校验失败（${validate}）：${JSON.stringify(String(value))}`);
        const ids = splitIds(evidence);
        if (!ids.length && !force)
            throw new CaseError('答案必须挂证据：用 evidence 关联 EV-xxxx（先 evidence_add），确实没有证据才用 force');
        this.knownEvidence(ids);
        Object.assign(q, { answer: v, status: 'answered', validate: validate || '', evidence: ids, answered_at: nowIso() });
        this.save();
        this.renderAnswers();
        return q;
    }
    renderQuestions() {
        const lines = [`# 题目 — ${this.name}`, '', '## 环境'];
        const env = Object.entries(this.meta.env ?? {});
        lines.push(...(env.length ? env.map(([k, v]) => `- ${k}: ${v}`) : ['- 服务器IP/端口/账号密码:', '- 数据盘/第二块硬盘:', '- 其他:']));
        for (const q of this.meta.questions)
            lines.push('', `## ${q.id} — ${q.note || '题目'}`, `原题: ${q.text ?? ''}`, `答案格式: ${q.format ?? ''}`);
        fs.writeFileSync(this.file('questions.md'), `${lines.join('\n')}\n`, 'utf8');
    }
    renderAnswers() {
        const lines = [`# 答案 — ${this.name}`, ''];
        for (const q of this.meta.questions)
            if (q.status === 'answered')
                lines.push(`## ${q.id}`, `答案: ${q.answer ?? ''}`, `格式: ${q.format ?? ''}`, `证据: ${(q.evidence ?? []).join(', ') || '(none)'}`, '');
        fs.writeFileSync(this.file('answers.md'), lines.join('\n'), 'utf8');
    }
    // ───────── 结论 / 失败 / 环境 / 下一步 ─────────
    addFinding(title, conclusion, { evidence = [], force = false } = {}) {
        if (!String(title ?? '').trim() || !String(conclusion ?? '').trim())
            throw new CaseError('结论需要 title 和 conclusion');
        const ids = splitIds(evidence);
        if (!ids.length && !force)
            throw new CaseError('结论必须挂证据：用 evidence 关联 EV-xxxx，确实要先记猜测才用 force');
        this.knownEvidence(ids);
        const item = { title, conclusion, evidence: ids, at: nowIso() };
        this.meta.findings.push(item);
        this.save();
        this.append('findings.md', `\n## ${title}\n- 结论: ${conclusion}\n- 证据: ${ids.join(', ') || '(forced)'}\n- 时间: ${item.at}\n`);
        return item;
    }
    addError(tried, why, next = '') {
        if (!String(tried ?? '').trim() || !String(why ?? '').trim())
            throw new CaseError('失败路径需要 tried（试了什么）和 why（为什么不行）');
        const item = { tried, why, next: next || '', at: nowIso() };
        this.meta.errors.push(item);
        this.save();
        this.append('errors.md', `\n## ${tried}\n- 失败原因: ${why}\n- 禁止重试: 是\n- 替代路径: ${next || '(待定)'}\n- 时间: ${item.at}\n`);
        return item;
    }
    setEnv(key, value) {
        const k = String(key ?? '').trim();
        if (!k)
            throw new CaseError('环境信息需要 key');
        this.meta.env[k] = String(value ?? '');
        this.save();
        const p = this.file('state.md');
        let text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '# 状态\n';
        const line = `- ${k}: ${this.meta.env[k]}`;
        if (!text.includes(line)) {
            text = text.includes('## 环境（确认后填写）') ? text.replace('## 环境（确认后填写）', `## 环境（确认后填写）\n${line}`) : `${text}\n## 环境\n${line}\n`;
            fs.writeFileSync(p, text, 'utf8');
        }
        this.renderQuestions();
    }
    setNext({ goal, command, done }) {
        const step = this.meta.next;
        if (goal)
            step.goal = goal;
        if (command)
            step.command = command;
        if (done)
            step.done = done;
        step.updated_at = nowIso();
        this.save();
        fs.writeFileSync(this.file('next.md'), [`# 下一步 — ${this.name}`, '', '## 目标', step.goal ?? '', '', '## 命令', '```bash', step.command ?? '', '```', '', '## 完成标准', step.done ?? '', '', '## 完成后', '运行 `fcase status`，把结论写入 findings.md，然后设置新的 next。', ''].join('\n'), 'utf8');
        return step;
    }
    nextText() {
        const p = this.file('next.md');
        return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '(next.md 不存在)';
    }
    // ───────── 命令记录 ─────────
    /** 记录一次命令执行：完整输出进 raw/，commands.jsonl / commands.md 追加；返回给模型看的摘要 */
    recordRun({ command, output = '', exitCode = 0, timedOut = false, host = 'local', note = '', startedAt = nowIso(), when = new Date() }) {
        const log = `raw/${stamp(when)}-${slugify(command)}.log`;
        let file = this.file(log);
        for (let n = 2; fs.existsSync(file); n++)
            file = this.file(log.replace(/\.log$/, `-${n}.log`));
        const rel = path.relative(this.root, file).split(path.sep).join('/');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, output, 'utf8');
        const lines = output.split(/\r?\n/);
        if (lines.length && lines.at(-1) === '')
            lines.pop();
        const outputSha256 = sha256Text(output);
        const record = { timestamp: startedAt, command, exit_code: exitCode, timed_out: timedOut, lines: lines.length, log: rel, output_sha256: outputSha256, note, host };
        this.append('commands.jsonl', `${JSON.stringify(record)}\n`);
        const shown = excerpt(lines);
        this.append('commands.md', `\n## ${startedAt} — \`${command}\`\n- host: ${host}\n- exit: ${exitCode}${timedOut ? ' (timeout)' : ''}\n- log: \`${rel}\`\n- lines: ${lines.length}\n- output_sha256: \`${outputSha256}\`\n${note ? `- note: ${note}\n` : ''}${shown.length ? `\n\`\`\`text\n${shown.join('\n')}\n\`\`\`\n` : ''}`);
        return { ...record, excerpt: shown };
    }
    // ───────── 汇总 ─────────
    counts() {
        const qs = this.meta.questions;
        const ev = this.evidenceData().evidence;
        return { qs, answered: qs.filter(q => q.status === 'answered'), pending: qs.filter(q => q.status !== 'answered'), ev, unverified: ev.filter(e => (e.verification ?? 'unverified') === 'unverified') };
    }
    /**
     * 紧凑状态：续接和压缩后只带这一小段回上下文（当前题、环境、禁止方案、唯一的下一步），
     * 细节按需再查，不重新通读全部状态文件。
     */
    status({ maxChars = 1800 } = {}) {
        const { qs, answered, pending, ev, unverified } = this.counts();
        const out = [`CASE: ${this.name}  (${this.root})`, `题目: ${qs.length} 题 | 已答 ${answered.length} | 待答 ${pending.length}${pending.length ? ` -> ${pending.map(q => q.id).join(', ')}` : ''}`, `证据: ${ev.length} 条 | 未验证 ${unverified.length}${unverified.length ? ` -> ${unverified.slice(0, 8).map(e => e.id).join(', ')}` : ''}`];
        const env = Object.entries(this.meta.env ?? {});
        if (env.length)
            out.push(`环境: ${env.slice(0, 10).map(([k, v]) => `${k}=${clip(v, 80)}`).join('; ')}`);
        const errs = this.meta.errors ?? [];
        out.push(`失败记录: ${errs.length} 条${errs.length ? '（禁止重试）' : ''}`);
        for (const e of errs.slice(-3))
            out.push(`  - ${clip(e.tried, 90)} → ${clip(e.why, 90)}`);
        const n = this.meta.next ?? {};
        if (n.goal || n.command) {
            out.push(`下一步: ${clip(n.goal, 160)}`);
            if (n.command)
                out.push(`  命令: ${clip(String(n.command).split('\n')[0], 200)}`);
            if (n.done)
                out.push(`  完成标准: ${clip(n.done, 160)}`);
        }
        else
            out.push('下一步: 未设置（用 next_set 只写一个可执行的单步）');
        const missing = STATE_FILES.filter(f => !fs.existsSync(this.file(f)));
        if (missing.length)
            out.push(`⚠ 缺少状态文件: ${missing.join(', ')}`);
        const text = out.join('\n');
        return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
    }
    /** 收尾/续接摘要：写 handoff.md（fcase 也能照着续接） */
    handoff() {
        const { qs, pending, ev } = this.counts();
        const lines = [`# Handoff — ${this.name}`, `- 时间: ${nowIso()}`, `- 案件目录: ${this.root}`, `- 题目: ${qs.length} 总 / ${qs.length - pending.length} 已答 / ${pending.length} 待答`, `- 待答: ${pending.map(q => q.id).join(', ') || '(none)'}`, `- 证据: ${ev.length} 条（\`fcase evidence verify\` 校验）`, `- 下一步: ${this.meta.next?.goal || '(未设置)'}`, '',
            '## 续接', '在 JANUS 里：Case(action "open", case 上面的目录) → Case(action "status") → 只执行 next 的单步命令。', '用 fcase：', '```bash', `fcase --case ${this.root} status`, `fcase --case ${this.root} next show`, '```', '不要重新通读全部状态文件；errors.md 里的方案禁止重试；容器 ID、IP、端口、挂载点先重新确认。'];
        const text = `${lines.join('\n')}\n`;
        fs.writeFileSync(this.file('handoff.md'), text, 'utf8');
        return text;
    }
    /** 一致性检查：状态文件、证据哈希、答案格式与证据 */
    check() {
        const problems = [];
        for (const f of STATE_FILES)
            if (!fs.existsSync(this.file(f)))
                problems.push(`缺少 ${f}`);
        const bad = this.evidenceData().evidence.filter(e => sha256Text(e.content ?? '') !== e.content_sha256).map(e => e.id);
        if (bad.length)
            problems.push(`证据哈希异常: ${bad.join(', ')}`);
        for (const q of this.meta.questions) {
            if (q.status !== 'answered')
                continue;
            if (q.validate && !validateAnswer(q.answer ?? '', q.validate)[0])
                problems.push(`${q.id} 答案格式不匹配 ${q.validate}`);
            if (!q.evidence?.length)
                problems.push(`${q.id} 没有关联证据`);
        }
        return problems;
    }
    /** 报告只从案件状态生成，不靠模型回忆 */
    report() {
        const { qs, ev } = this.counts();
        const lines = [`# ${this.name} — 取证报告`, '', `- 生成时间: ${nowIso()}`, `- 案件目录: ${this.root}`, `- 题目数: ${qs.length} / 证据数: ${ev.length}`, '', '## 答案汇总', '', '| 题号 | 答案 | 证据 |', '|------|------|------|'];
        for (const q of qs)
            if (q.status === 'answered')
                lines.push(`| ${q.id} | ${q.answer ?? ''} | ${(q.evidence ?? []).join(', ')} |`);
        lines.push('', '## 已确认结论', '');
        for (const f of this.meta.findings)
            lines.push(`- **${f.title}**: ${f.conclusion}  \n  证据: ${(f.evidence ?? []).join(', ')}`);
        lines.push('', '## 失败路径（禁止重试）', '');
        for (const e of this.meta.errors)
            lines.push(`- 尝试: ${e.tried}  \n  原因: ${e.why}  \n  替代: ${e.next ?? ''}`);
        lines.push('', '## 证据清单', '', '| ID | 类型 | 来源 | SHA-256 |', '|----|------|------|---------|');
        for (const e of ev)
            lines.push(`| ${e.id} | ${e.type ?? ''} | ${e.source ?? ''} | \`${String(e.file_sha256 || e.content_sha256 || '').slice(0, 16)}...\` |`);
        const file = this.file('report.md');
        fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
        return file;
    }
}
