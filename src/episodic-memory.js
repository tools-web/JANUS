// 2.55.0：跨会话项目级三层情景与程序化记忆引擎（Episodic & Procedural Memory Store）
// 纯零依赖、零额外 LLM 开销、零前缀缓存击穿：
// 1. 按项目工作区哈希隔离持久化（${SOLO_HOME || ~/.solo}/memory/projects/<hash>.json），跨会话保留已验证的排障配方、构建/测试命令与架构避坑经验；
// 2. 写入前强制执行密钥/Token/私有路径脱敏（scrubEpisodeText），绝不落盘明文凭证或本机私密用户名路径；
// 3. 检索采用中英文词项重合 + 文件名加权 + 置信度与时间衰减排序，仅以紧凑 <episodic-memory> 块动态追加到本轮上下文（不改静态系统前缀）。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAX_PROJECT_EPISODES = 64;
const DEFAULT_HALF_LIFE_DAYS = 21;

const SECRET_SCRUB_PATTERNS = [
    [/(?:sk-|ghp_|gho_|github_pat_|xox[baprs]-|AKIA)[A-Za-z0-9_\-]{12,}/g, '[REDACTED_TOKEN]'],
    [/Bearer\s+[A-Za-z0-9._\-]{16,}/gi, 'Bearer [REDACTED]'],
    [/eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{6,}/g, '[REDACTED_JWT]'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_KEY]'],
    [/[A-Za-z]:\\Users\\[^\\\s"'`]+/gi, '<HOME>'],
    [/\/(?:Users|home)\/[^/\s"'`]+/g, '<HOME>'],
];

/** 脱敏清理文本，防止任何凭据或本机用户名路径进入持久记忆 */
export function scrubEpisodeText(raw, maxLen = 280) {
    let text = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!text)
        return '';
    for (const [re, rep] of SECRET_SCRUB_PATTERNS)
        text = text.replace(re, rep);
    return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

/** 轻量中英文+代码标识符分词（零外部依赖） */
export function tokenizeForMemory(text) {
    const clean = String(text || '').toLowerCase();
    const tokens = new Set();
    for (const m of clean.matchAll(/[a-z0-9_.\-/]{3,}/g)) {
        const w = m[0];
        tokens.add(w);
        if (w.includes('/') || w.includes('.')) {
            const base = w.split('/').pop();
            if (base && base.length >= 3)
                tokens.add(base);
        }
    }
    const cjk = clean.replace(/[^\u4e00-\u9fff]+/g, ' ').trim().split(/\s+/).filter(Boolean);
    for (const seg of cjk) {
        if (seg.length <= 2) {
            if (seg.length === 2)
                tokens.add(seg);
            continue;
        }
        for (let i = 0; i < seg.length - 1 && tokens.size < 96; i++)
            tokens.add(seg.slice(i, i + 2));
    }
    return tokens;
}

function projectKeyOf(cwd) {
    const norm = String(cwd || 'global').trim().replace(/[\\/]+$/, '').toLowerCase();
    return createHash('sha256').update(norm || 'global').digest('hex').slice(0, 16);
}

function memoryFileFor(cwd, baseDir) {
    const home = baseDir || process.env.SOLO_HOME || path.join(os.homedir(), '.solo');
    return path.join(home, 'memory', 'projects', `${projectKeyOf(cwd)}.json`);
}

export class EpisodicMemoryStore {
    cwd;
    projectKey;
    filePath;
    persist;
    episodes = [];
    recallHits = 0;
    storedThisSession = 0;
    lastRecalled = [];
    _loaded = false;

    constructor({ cwd = '', baseDir = '', persist = true } = {}) {
        this.cwd = String(cwd || '');
        this.projectKey = projectKeyOf(this.cwd);
        this.persist = Boolean(persist && this.cwd);
        this.filePath = memoryFileFor(this.cwd, baseDir);
    }

    load() {
        if (this._loaded)
            return this.episodes;
        this._loaded = true;
        if (!this.persist)
            return this.episodes;
        try {
            if (!fs.existsSync(this.filePath))
                return this.episodes;
            const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
            if (Array.isArray(parsed?.episodes)) {
                this.episodes = parsed.episodes
                    .filter(e => e && typeof e === 'object' && typeof e.summary === 'string')
                    .slice(0, MAX_PROJECT_EPISODES);
            }
        }
        catch {
            this.episodes = [];
        }
        return this.episodes;
    }

    _save() {
        if (!this.persist)
            return false;
        try {
            const dir = path.dirname(this.filePath);
            fs.mkdirSync(dir, { recursive: true });
            const payload = JSON.stringify({
                version: 1,
                projectKey: this.projectKey,
                updatedAt: Date.now(),
                episodes: this.episodes.slice(0, MAX_PROJECT_EPISODES),
            }, null, 2);
            const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
            fs.writeFileSync(tmp, payload, 'utf8');
            fs.renameSync(tmp, this.filePath);
            return true;
        }
        catch {
            return false;
        }
    }

    /** 记录或强化一条项目级情景/程序化经验 */
    recordEpisode({
        kind = 'procedural_fix', // 'procedural_fix' | 'verify_recipe' | 'pitfall'
        category = 'general',
        summary = '',
        fix = '',
        verifyCmd = '',
        files = [],
        confidence = 0.72,
        now = Date.now(),
    } = {}) {
        this.load();
        const cleanSummary = scrubEpisodeText(summary, 220);
        const cleanFix = scrubEpisodeText(fix, 220);
        const cleanCmd = scrubEpisodeText(verifyCmd, 160);
        if (!cleanSummary && !cleanFix && !cleanCmd)
            return null;

        const cleanFiles = [...new Set((Array.isArray(files) ? files : [])
            .map(f => path.basename(String(f || '').trim()))
            .filter(f => f && f.length <= 80))].slice(0, 6);

        const fp = createHash('sha1')
            .update(`${kind}|${category}|${cleanSummary.toLowerCase().slice(0, 120)}|${cleanCmd.toLowerCase().slice(0, 80)}`)
            .digest('hex')
            .slice(0, 12);

        const existing = this.episodes.find(e => e.id === fp);
        if (existing) {
            existing.hits = (existing.hits || 1) + 1;
            existing.confidence = Number(Math.min(0.99, (existing.confidence || 0.7) + 0.08).toFixed(2));
            existing.updatedAt = now;
            if (cleanFix)
                existing.fix = cleanFix;
            if (cleanCmd)
                existing.verifyCmd = cleanCmd;
            if (cleanFiles.length)
                existing.files = [...new Set([...(existing.files || []), ...cleanFiles])].slice(0, 6);
            this._save();
            return existing;
        }

        const entry = {
            id: fp,
            kind,
            category: String(category || 'general').slice(0, 40),
            summary: cleanSummary,
            fix: cleanFix,
            verifyCmd: cleanCmd,
            files: cleanFiles,
            confidence: Number(Math.max(0.2, Math.min(0.99, Number(confidence) || 0.72)).toFixed(2)),
            hits: 1,
            createdAt: now,
            updatedAt: now,
        };
        this.episodes.push(entry);
        this.storedThisSession++;
        this._evictIfNeeded(now);
        this._save();
        return entry;
    }

    _evictIfNeeded(now) {
        if (this.episodes.length <= MAX_PROJECT_EPISODES)
            return;
        const score = (e) => {
            const ageDays = Math.max(0, (now - (e.updatedAt || e.createdAt || now)) / 86_400_000);
            const recency = Math.pow(0.5, ageDays / DEFAULT_HALF_LIFE_DAYS);
            const kindBonus = e.kind === 'verify_recipe' ? 0.35 : e.kind === 'procedural_fix' ? 0.2 : 0;
            return (e.confidence || 0.6) * 0.55 + Math.min(1, (e.hits || 1) / 5) * 0.25 + recency * 0.2 + kindBonus;
        };
        this.episodes.sort((a, b) => score(b) - score(a));
        this.episodes.length = MAX_PROJECT_EPISODES;
    }

    /** 按任务语义与相关文件名检索最匹配的历史经验（最多 limit 条） */
    retrieve({ query = '', files = [], limit = 4, now = Date.now() } = {}) {
        this.load();
        if (!this.episodes.length)
            return [];
        const qTokens = tokenizeForMemory(query);
        const qFiles = new Set((Array.isArray(files) ? files : []).map(f => path.basename(String(f || '')).toLowerCase()).filter(Boolean));

        const scored = [];
        for (const ep of this.episodes) {
            const epText = `${ep.category} ${ep.summary} ${ep.fix} ${ep.verifyCmd} ${(ep.files || []).join(' ')}`;
            const epTokens = tokenizeForMemory(epText);
            let overlap = 0;
            for (const tok of qTokens) {
                if (epTokens.has(tok))
                    overlap++;
            }
            let fileHit = 0;
            for (const f of ep.files || []) {
                if (qFiles.has(f.toLowerCase()))
                    fileHit++;
            }
            const ageDays = Math.max(0, (now - (ep.updatedAt || ep.createdAt || now)) / 86_400_000);
            const recency = Math.pow(0.5, ageDays / DEFAULT_HALF_LIFE_DAYS);
            const lexical = qTokens.size > 0 ? overlap / Math.min(8, qTokens.size) : 0;
            const total = lexical * 0.52 + Math.min(1, fileHit * 0.5) * 0.26 + (ep.confidence || 0.6) * 0.14 + recency * 0.08 + (ep.kind === 'verify_recipe' && !qTokens.size ? 0.15 : 0);
            if (overlap > 0 || fileHit > 0 || (ep.kind === 'verify_recipe' && (ep.hits || 1) >= 2 && total >= 0.22)) {
                scored.push({ ep, score: Number(total.toFixed(3)) });
            }
        }
        scored.sort((a, b) => b.score - a.score);
        const picked = scored.slice(0, Math.max(1, limit)).map(x => ({ ...x.ep, relevance: x.score }));
        if (picked.length) {
            this.recallHits += picked.length;
            this.lastRecalled = picked.map(p => ({ id: p.id, kind: p.kind, category: p.category, summary: p.summary, verifyCmd: p.verifyCmd, relevance: p.relevance }));
        }
        return picked;
    }

    /** 格式化为紧凑、零缓存击穿的动态记忆提示块 */
    formatRetrievalBlock(items) {
        const list = Array.isArray(items) ? items : [];
        if (!list.length)
            return '';
        const lines = ['<episodic-memory scope="project" note="Verified lessons recalled from prior sessions in this workspace">'];
        for (const it of list) {
            const parts = [`- [${it.kind}/${it.category}] ${it.summary}`];
            if (it.fix)
                parts.push(`Fix: ${it.fix}`);
            if (it.verifyCmd)
                parts.push(`Verify: \`${it.verifyCmd}\``);
            if (it.files?.length)
                parts.push(`Files: ${it.files.slice(0, 3).join(', ')}`);
            lines.push(parts.join(' | '));
        }
        lines.push('</episodic-memory>');
        return lines.join('\n');
    }

    summary() {
        this.load();
        const verifiedRecipes = this.episodes.filter(e => e.kind === 'verify_recipe' || (e.confidence || 0) >= 0.8).length;
        return {
            projectKey: this.projectKey,
            totalEpisodes: this.episodes.length,
            verifiedRecipes,
            recallHits: this.recallHits,
            storedThisSession: this.storedThisSession,
            lastRecalled: this.lastRecalled.slice(0, 4),
            recent: this.episodes.slice(-3).map(e => ({
                id: e.id,
                kind: e.kind,
                category: e.category,
                summary: e.summary,
                verifyCmd: e.verifyCmd,
                hits: e.hits || 1,
            })),
        };
    }
}
