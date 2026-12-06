// 原生电子取证检材检索库与跨案实体碰撞引擎（基于 Node 24 / Electron 44 内置 node:sqlite，零原生编译依赖）。
// 默认生成 `.solo-index/case-index.db`：
//   - FTS5 trigram 全文检索 + 短词（<3 字中文）自动 LIKE 回退；
//   - 自动实体抽取（手机号/邮箱/URL/IP/虚拟钱包/身份证/wxid/WhatsApp JID）；
//   - 时间线分桶（hour/day/month）、证据溯源引用（Goldeneyes:// 句柄或文件:行号）；
//   - 跨案中央碰撞库（crosscase.db）：发现跨案重合实体与同哈希检材；
//   - 端到端链路体检（chainCheck）：检索内核 → 检材检索库 → 外部工具链 → 缺失工具官方下载指引 → 生态与镜像挂载。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { detectForensicsEcosystem, discoverDefaultCaseDirs, forensicsCrossDbFile, loadForensicsConfig, resolveForensicsTools } from './forensics-env.js';

export const INDEX_DIR_NAME = '.solo-index';
const INDEX_DIR_CANDIDATES = [INDEX_DIR_NAME];
const INDEX_DB_NAME = 'case-index.db';
const TEXT_EXTS = new Set(['.csv', '.tsv', '.txt', '.log', '.json', '.jsonl', '.md', '.xml']);
const MAX_INDEX_FILES = 600;
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_ROWS_PER_FILE = 20_000;

const ENTITY_PATTERNS = [
    { kind: 'phone', re: /(?<!\d)(?:\+?86[- ]?)?(1[3-9]\d{9})(?!\d)/g, norm: m => m[1] },
    { kind: 'phone_hk', re: /(?<!\d)(852[4-9]\d{7})(?!\d)/g, norm: m => m[1] },
    { kind: 'email', re: /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, norm: m => m[1].toLowerCase() },
    { kind: 'ip', re: /\b((?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d))\b/g, norm: m => m[1] },
    { kind: 'url', re: /\b(https?:\/\/[^\s"'<>()]{4,200})/gi, norm: m => m[1].replace(/[.,;:!?)]+$/, '') },
    { kind: 'wallet_eth', re: /\b(0x[a-fA-F0-9]{40})\b/g, norm: m => m[1].toLowerCase() },
    { kind: 'wallet_trx', re: /\b(T[1-9A-HJ-NP-Za-km-z]{33})\b/g, norm: m => m[1] },
    { kind: 'wallet_btc', re: /\b((?:bc1|[13])[a-zA-HJ-NP-Z0-9]{25,42})\b/g, norm: m => m[1] },
    { kind: 'wxid', re: /\b(wxid_[a-zA-Z0-9_-]{6,32})\b/g, norm: m => m[1].toLowerCase() },
    { kind: 'wa_jid', re: /\b(\d{7,18}(?:-\d+)?@(?:s\.whatsapp\.net|g\.us))\b/g, norm: m => m[1].toLowerCase() },
];

const TS_RE = /\b(20\d{2}[-/]\d{2}[-/]\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\b/;
const BASE_HANDLE_RE = /Goldeneyes:\/\/[^\s〕\]]+/i;
const CHAT_LINE_RE = /^(\d{4}[-/]\d{2}[-/]\d{2}\s+\d{2}:\d{2}:\d{2})\s+[`「]?([^`」\[]+?)[`」]?(\[本机\])?\s*说[:：]\s*(.*)$/;

export function extractEntities(text) {
    const s = String(text ?? '');
    if (!s || s.length < 5)
        return [];
    const seen = new Set();
    const out = [];
    for (const p of ENTITY_PATTERNS) {
        p.re.lastIndex = 0;
        let m;
        while ((m = p.re.exec(s)) !== null) {
            const raw = m[1] ?? m[0];
            const norm = p.norm(m);
            const key = `${p.kind}:${norm}`;
            if (seen.has(key))
                continue;
            seen.add(key);
            out.push({ kind: p.kind, value_raw: raw, value_norm: norm });
            if (out.length >= 40)
                return out;
        }
    }
    return out;
}

function parseCsvLine(line, sep = ',') {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"') {
                if (line[i + 1] === '"') {
                    cur += '"';
                    i++;
                }
                else
                    inQuotes = false;
            }
            else
                cur += ch;
        }
        else if (ch === '"')
            inQuotes = true;
        else if (ch === sep) {
            out.push(cur.trim());
            cur = '';
        }
        else
            cur += ch;
    }
    out.push(cur.trim());
    return out;
}

function normalizeTs(raw) {
    const m = TS_RE.exec(String(raw ?? ''));
    return m ? m[1].replace(/\//g, '-').replace('T', ' ') : '';
}

function sha256Text(text) {
    return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function ensureCaseSchema(db) {
    db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS case_info (
            case_number TEXT PRIMARY KEY,
            name TEXT,
            timezone TEXT,
            case_dir TEXT,
            schema_version INTEGER,
            built_at TEXT,
            tool_version TEXT,
            counts_json TEXT
        );
        CREATE TABLE IF NOT EXISTS evidence (
            eid INTEGER PRIMARY KEY,
            name TEXT,
            holder TEXT,
            platform TEXT,
            ev_type TEXT,
            size_bytes INTEGER,
            sha256 TEXT,
            raw_json TEXT
        );
        CREATE TABLE IF NOT EXISTS artifact (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            eid INTEGER,
            app TEXT,
            category TEXT,
            virtual_path TEXT UNIQUE,
            kind TEXT,
            base_handle TEXT,
            line_count INTEGER,
            citable INTEGER DEFAULT 1,
            content_sha256 TEXT,
            ingested_at TEXT
        );
        CREATE TABLE IF NOT EXISTS record (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            artifact_id INTEGER,
            eid INTEGER,
            app TEXT,
            category TEXT,
            row_no INTEGER,
            line_no INTEGER,
            ts TEXT,
            actor TEXT,
            target TEXT,
            text TEXT,
            fields_json TEXT,
            citable INTEGER DEFAULT 1,
            base_handle TEXT
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS record_fts USING fts5(
            text, fields_text, content='', tokenize='trigram'
        );
        CREATE TABLE IF NOT EXISTS entity (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT,
            value_raw TEXT,
            value_norm TEXT,
            eid INTEGER,
            hits INTEGER DEFAULT 0,
            first_ts TEXT,
            last_ts TEXT,
            UNIQUE(kind, value_norm, eid)
        );
        CREATE TABLE IF NOT EXISTS entity_mention (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_id INTEGER,
            record_id INTEGER,
            artifact_id INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_record_ts ON record(ts);
        CREATE INDEX IF NOT EXISTS idx_record_eid_app ON record(eid, app);
        CREATE INDEX IF NOT EXISTS idx_entity_kv ON entity(kind, value_norm);
    `);
}

function walkIndexable(dir, maxFiles = MAX_INDEX_FILES) {
    const out = [];
    const stack = [dir];
    while (stack.length && out.length < maxFiles) {
        const cur = stack.pop();
        let entries = [];
        try {
            entries = fs.readdirSync(cur, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const e of entries) {
            if (INDEX_DIR_CANDIDATES.includes(e.name) || e.name === '.git' || e.name === 'node_modules')
                continue;
            const full = path.join(cur, e.name);
            if (e.isDirectory())
                stack.push(full);
            else if (e.isFile() && TEXT_EXTS.has(path.extname(e.name).toLowerCase())) {
                try {
                    const st = fs.statSync(full);
                    if (st.size > 0 && st.size <= MAX_FILE_BYTES)
                        out.push({ full, rel: path.relative(dir, full).replace(/\\/g, '/'), size: st.size });
                }
                catch { }
            }
            if (out.length >= maxFiles)
                break;
        }
    }
    return out;
}

/**
 * 为本地检材 / 案件导出目录建立 / 重建 `.solo-index/case-index.db`（原件只读，临时库原子替换）。
 */
export function buildCaseIndex(caseDir, { caseName, caseNumber } = {}) {
    const absDir = path.resolve(caseDir);
    if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory())
        throw new Error(`检材目录不存在：${absDir}`);
    const idxDir = path.join(absDir, INDEX_DIR_NAME);
    fs.mkdirSync(idxDir, { recursive: true });
    const dbPath = path.join(idxDir, INDEX_DB_NAME);
    const tmpPath = `${dbPath}.building`;
    for (const f of [tmpPath, `${tmpPath}-wal`, `${tmpPath}-shm`])
        try { fs.rmSync(f, { force: true }); } catch { }

    const files = walkIndexable(absDir);
    const cNum = String(caseNumber || crypto.createHash('sha1').update(absDir.toLowerCase()).digest('hex').slice(0, 8));
    const cName = String(caseName || path.basename(absDir));
    const now = new Date().toISOString();

    const db = new DatabaseSync(tmpPath);
    let recordCount = 0;
    let entityCount = 0;
    try {
        ensureCaseSchema(db);
        const insEv = db.prepare('INSERT OR IGNORE INTO evidence(eid, name, holder, platform, ev_type, size_bytes, sha256, raw_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        const insArt = db.prepare('INSERT INTO artifact(eid, app, category, virtual_path, kind, base_handle, line_count, citable, content_sha256, ingested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const insRec = db.prepare('INSERT INTO record(artifact_id, eid, app, category, row_no, line_no, ts, actor, target, text, fields_json, citable, base_handle) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const insFts = db.prepare('INSERT INTO record_fts(rowid, text, fields_text) VALUES (?, ?, ?)');
        const upsertEnt = db.prepare(`
            INSERT INTO entity(kind, value_raw, value_norm, eid, hits, first_ts, last_ts)
            VALUES (?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT(kind, value_norm, eid) DO UPDATE SET
                hits = hits + 1,
                first_ts = CASE WHEN excluded.first_ts != '' AND (first_ts = '' OR excluded.first_ts < first_ts) THEN excluded.first_ts ELSE first_ts END,
                last_ts = CASE WHEN excluded.last_ts != '' AND (last_ts = '' OR excluded.last_ts > last_ts) THEN excluded.last_ts ELSE last_ts END
        `);
        const getEntId = db.prepare('SELECT id FROM entity WHERE kind = ? AND value_norm = ? AND eid = ?');
        const insMention = db.prepare('INSERT INTO entity_mention(entity_id, record_id, artifact_id) VALUES (?, ?, ?)');

        // 按顶层目录映射检材 eid
        const evMap = new Map();
        const getEid = (rel) => {
            const top = rel.includes('/') ? rel.split('/')[0] : cName;
            if (!evMap.has(top)) {
                const eid = evMap.size + 1;
                evMap.set(top, eid);
                insEv.run(eid, top, '', 'local', 'directory', 0, '', '{}');
            }
            return evMap.get(top);
        };

        db.exec('BEGIN');
        try {
            for (const f of files) {
                let raw;
                try {
                    raw = fs.readFileSync(f.full, 'utf8');
                }
                catch {
                    continue;
                }
                const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
                const eid = getEid(f.rel);
                const segs = f.rel.split('/');
                const app = segs.length >= 3 ? segs[1] : segs.length === 2 ? segs[0] : path.extname(f.rel).slice(1) || 'file';
                const category = path.basename(f.rel, path.extname(f.rel));
                const ext = path.extname(f.rel).toLowerCase();
                const kind = ext === '.csv' || ext === '.tsv' ? 'csv' : f.rel.toLowerCase().endsWith('chat.txt') ? 'chat' : 'text';
                const handleMatch = lines[0] ? BASE_HANDLE_RE.exec(lines[0]) : null;
                const baseHandle = handleMatch ? handleMatch[0] : '';
                const citable = /禁止根据本页行号生成角标/.test(lines.slice(0, 3).join('\n')) ? 0 : 1;

                const artRes = insArt.run(eid, app, category, f.rel, kind, baseHandle, lines.length, citable, sha256Text(raw), now);
                const artId = Number(artRes.lastInsertRowid);

                let startIdx = handleMatch ? 1 : 0;
                let headers = null;
                const sep = ext === '.tsv' ? '\t' : ',';
                if (kind === 'csv') {
                    while (startIdx < lines.length && !lines[startIdx].trim())
                        startIdx++;
                    if (startIdx < lines.length) {
                        headers = parseCsvLine(lines[startIdx], sep);
                        startIdx++;
                    }
                }

                let rows = 0;
                for (let i = startIdx; i < lines.length && rows < MAX_ROWS_PER_FILE; i++) {
                    const line = lines[i];
                    if (!line.trim())
                        continue;
                    if (kind === 'chat' && line.startsWith('[摘要]'))
                        continue;
                    rows++;
                    let ts = '';
                    let actor = '';
                    let body = line;
                    let fieldsJson = '{}';
                    let fieldsText = '';

                    if (kind === 'csv' && headers?.length) {
                        const vals = parseCsvLine(line, sep);
                        const obj = {};
                        for (let c = 0; c < headers.length; c++) {
                            const k = headers[c] || `col_${c + 1}`;
                            if (vals[c] !== undefined && vals[c] !== '')
                                obj[k] = vals[c];
                        }
                        fieldsJson = JSON.stringify(obj);
                        fieldsText = Object.entries(obj).map(([k, v]) => `${k}: ${v}`).join(' | ');
                        body = fieldsText || line;
                        ts = normalizeTs(fieldsText);
                        actor = obj['发送人'] || obj['名称'] || obj['账户名'] || obj['用户ID'] || obj['actor'] || '';
                    }
                    else if (kind === 'chat') {
                        const cm = CHAT_LINE_RE.exec(line);
                        if (cm) {
                            ts = cm[1].replace(/\//g, '-');
                            actor = cm[2].trim();
                            body = cm[4];
                        }
                        else
                            ts = normalizeTs(line);
                    }
                    else {
                        ts = normalizeTs(line);
                    }

                    const recRes = insRec.run(artId, eid, app, category, rows, i + 1, ts, actor, '', body.slice(0, 4000), fieldsJson, citable, baseHandle);
                    const recId = Number(recRes.lastInsertRowid);
                    insFts.run(recId, body.slice(0, 4000), fieldsText.slice(0, 4000));
                    recordCount++;

                    const ents = extractEntities(`${body} ${fieldsText}`);
                    for (const ent of ents) {
                        upsertEnt.run(ent.kind, ent.value_raw, ent.value_norm, eid, ts, ts);
                        const erow = getEntId.get(ent.kind, ent.value_norm, eid);
                        if (erow)
                            insMention.run(erow.id, recId, artId);
                    }
                }
            }
            entityCount = Number(db.prepare('SELECT COUNT(*) AS n FROM entity').get()?.n ?? 0);
            const counts = { artifacts: files.length, records: recordCount, entities: entityCount, evidences: evMap.size };
            db.prepare('INSERT OR REPLACE INTO case_info(case_number, name, timezone, case_dir, schema_version, built_at, tool_version, counts_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
                .run(cNum, cName, Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai', absDir, 1, now, 'solo-forensics-1.0', JSON.stringify(counts));
            db.exec('COMMIT');
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
    }
    finally {
        db.close();
    }

    // 原子替换旧库
    if (fs.existsSync(dbPath)) {
        try { fs.copyFileSync(dbPath, `${dbPath}.bak`); } catch { }
        fs.rmSync(dbPath, { force: true });
    }
    for (const suffix of ['-wal', '-shm'])
        try { fs.rmSync(dbPath + suffix, { force: true }); } catch { }
    fs.renameSync(tmpPath, dbPath);
    for (const suffix of ['-wal', '-shm'])
        try { fs.rmSync(tmpPath + suffix, { force: true }); } catch { }

    const manifest = { caseNumber: cNum, caseName: cName, caseDir: absDir, dbPath, builtAt: now, tool: 'solo-forensics-index', counts: { artifacts: files.length, records: recordCount, entities: entityCount } };
    fs.writeFileSync(path.join(idxDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    return manifest;
}

/** 扫描指定目录（及其一级子目录）下所有 `.solo-index/case-index.db` */
export function findCaseIndexes(searchDirs = []) {
    const cfg = loadForensicsConfig();
    const defaultDirs = discoverDefaultCaseDirs(cfg).map(x => x.path);
    const roots = [...new Set([...searchDirs, ...cfg.indexDirs, ...defaultDirs].map(d => String(d || '').trim()).filter(Boolean))];
    const seenDb = new Set();
    const seenCaseDir = new Set();
    const out = [];
    const inspectCandidate = (caseDir) => {
        const absCase = path.resolve(caseDir);
        const caseKey = process.platform === 'win32' ? absCase.toLowerCase() : absCase;
        if (seenCaseDir.has(caseKey))
            return;
        let dbPath = '';
        let indexDirName = INDEX_DIR_NAME;
        for (const sub of INDEX_DIR_CANDIDATES) {
            const cand = path.join(absCase, sub, INDEX_DB_NAME);
            if (fs.existsSync(cand)) {
                dbPath = cand;
                indexDirName = sub;
                break;
            }
        }
        if (!dbPath)
            return;
        const key = path.resolve(dbPath).toLowerCase();
        if (seenDb.has(key))
            return;
        seenDb.add(key);
        seenCaseDir.add(caseKey);
        const meta = {
            caseDir: absCase,
            dbPath: path.resolve(dbPath),
            indexDirName,
            caseNumber: '',
            caseName: path.basename(absCase),
            builtAt: '',
            records: 0,
            entities: 0,
            evidences: 0,
            sizeBytes: 0,
        };
        try {
            meta.sizeBytes = fs.statSync(dbPath).size;
            const db = new DatabaseSync(dbPath, { readOnly: true });
            try {
                const ci = db.prepare('SELECT * FROM case_info LIMIT 1').get();
                if (ci) {
                    meta.caseNumber = String(ci.case_number ?? '');
                    meta.caseName = String(ci.name ?? meta.caseName);
                    meta.builtAt = String(ci.built_at ?? '');
                }
                meta.records = Number(db.prepare('SELECT COUNT(*) AS n FROM record').get()?.n ?? 0);
                meta.entities = Number(db.prepare('SELECT COUNT(*) AS n FROM entity').get()?.n ?? 0);
                meta.evidences = Number(db.prepare('SELECT COUNT(*) AS n FROM evidence').get()?.n ?? 0);
            }
            finally {
                db.close();
            }
        }
        catch (e) {
            meta.error = String(e?.message ?? e);
        }
        out.push(meta);
    };
    for (const r of roots) {
        const abs = path.resolve(r);
        if (!fs.existsSync(abs))
            continue;
        if (fs.statSync(abs).isFile() && abs.endsWith('.db')) {
            inspectCandidate(path.dirname(path.dirname(abs)));
            continue;
        }
        inspectCandidate(abs);
        try {
            for (const entry of fs.readdirSync(abs, { withFileTypes: true }))
                if (entry.isDirectory())
                    inspectCandidate(path.join(abs, entry.name));
        }
        catch { }
    }
    return out;
}

export function resolveIndexDb(target, searchDirs = []) {
    const raw = String(target || '').trim();
    if (!raw) {
        const all = findCaseIndexes(searchDirs);
        if (all.length === 1)
            return all[0].dbPath;
        throw new Error(all.length ? `存在 ${all.length} 个检材检索库，请指定 db 路径或 caseNumber（先调 list 查看）` : '未找到任何检材检索库，请先指定检材目录运行 build 或传入 .solo-index/case-index.db 路径');
    }
    if (fs.existsSync(raw)) {
        const st = fs.statSync(raw);
        if (st.isFile() && raw.endsWith('.db'))
            return path.resolve(raw);
        if (st.isDirectory()) {
            for (const sub of INDEX_DIR_CANDIDATES) {
                const cand = path.join(raw, sub, INDEX_DB_NAME);
                if (fs.existsSync(cand))
                    return path.resolve(cand);
            }
        }
    }
    const all = findCaseIndexes(searchDirs);
    const hit = all.find(x => x.caseNumber === raw || x.caseNumber.startsWith(raw) || x.caseName === raw);
    if (hit)
        return hit.dbPath;
    throw new Error(`找不到检材检索库「${raw}」`);
}

function openRo(dbPath) {
    return new DatabaseSync(dbPath, { readOnly: true });
}

export function queryEvidences(dbPath) {
    const db = openRo(dbPath);
    try {
        const rows = db.prepare(`
            SELECT e.*, (SELECT COUNT(*) FROM record r WHERE r.eid = e.eid) AS record_count
            FROM evidence e ORDER BY e.eid
        `).all();
        return rows;
    }
    finally {
        db.close();
    }
}

export function searchCaseIndex(dbPath, { query = '', eid, app, from, to, limit = 30, offset = 0 } = {}) {
    const q = String(query || '').trim();
    const lim = Math.min(200, Math.max(1, Number(limit) || 30));
    const off = Math.max(0, Number(offset) || 0);
    const db = openRo(dbPath);
    try {
        const where = [];
        const params = [];
        if (eid != null && eid !== '') { where.push('r.eid = ?'); params.push(Number(eid)); }
        if (app) { where.push('r.app LIKE ?'); params.push(`%${app}%`); }
        if (from) { where.push('r.ts >= ?'); params.push(String(from)); }
        if (to) { where.push('r.ts <= ?'); params.push(String(to)); }

        // FTS5 trigram 对 <3 字符查询无效，自动回退 LIKE；FTS 异常时也安全回退 LIKE
        let engine = 'like';
        let rows = [];
        if (q.length >= 3) {
            try {
                const ftsQ = `"${q.replace(/"/g, '""')}"`;
                const cond = ['record_fts MATCH ?', ...where].join(' AND ');
                rows = db.prepare(`
                    SELECT r.id, r.eid, r.app, r.category, r.line_no, r.ts, r.actor, substr(r.text, 1, 320) AS snippet, r.base_handle, r.citable, a.virtual_path
                    FROM record_fts JOIN record r ON r.id = record_fts.rowid LEFT JOIN artifact a ON a.id = r.artifact_id
                    WHERE ${cond}
                    ORDER BY r.ts DESC, r.id ASC LIMIT ? OFFSET ?
                `).all(ftsQ, ...params, lim, off);
                engine = 'fts5-trigram';
            }
            catch {
                engine = 'like-fallback';
            }
        }
        if (engine !== 'fts5-trigram') {
            const conds = [...where];
            const p2 = [...params];
            if (q) {
                conds.unshift('(r.text LIKE ? OR r.fields_json LIKE ?)');
                p2.unshift(`%${q}%`, `%${q}%`);
            }
            const sqlWhere = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
            rows = db.prepare(`
                SELECT r.id, r.eid, r.app, r.category, r.line_no, r.ts, r.actor, substr(r.text, 1, 320) AS snippet, r.base_handle, r.citable, a.virtual_path
                FROM record r LEFT JOIN artifact a ON a.id = r.artifact_id
                ${sqlWhere}
                ORDER BY r.ts DESC, r.id ASC LIMIT ? OFFSET ?
            `).all(...p2, lim, off);
        }
        return { engine, count: rows.length, rows };
    }
    finally {
        db.close();
    }
}

export function queryEntities(dbPath, { kind, minEvidences = 1, query = '', limit = 50 } = {}) {
    const db = openRo(dbPath);
    try {
        const where = [];
        const params = [];
        if (kind) { where.push('kind = ?'); params.push(String(kind)); }
        if (query) { where.push('value_norm LIKE ?'); params.push(`%${String(query).toLowerCase()}%`); }
        const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
        return db.prepare(`
            SELECT kind, value_norm, MIN(value_raw) AS sample, COUNT(DISTINCT eid) AS evidence_count, SUM(hits) AS total_hits,
                   MIN(NULLIF(first_ts, '')) AS first_ts, MAX(NULLIF(last_ts, '')) AS last_ts
            FROM entity ${w}
            GROUP BY kind, value_norm
            HAVING COUNT(DISTINCT eid) >= ?
            ORDER BY evidence_count DESC, total_hits DESC
            LIMIT ?
        `).all(...params, Math.max(1, Number(minEvidences) || 1), Math.min(200, Math.max(1, Number(limit) || 50)));
    }
    finally {
        db.close();
    }
}

export function queryTimeline(dbPath, { bucket = 'day', eid, limit = 60 } = {}) {
    const cut = bucket === 'hour' ? 13 : bucket === 'month' ? 7 : 10;
    const db = openRo(dbPath);
    try {
        const cond = eid != null && eid !== '' ? "WHERE ts != '' AND eid = ?" : "WHERE ts != ''";
        const args = eid != null && eid !== '' ? [Number(eid), Math.min(200, Number(limit) || 60)] : [Math.min(200, Number(limit) || 60)];
        return db.prepare(`
            SELECT substr(ts, 1, ${cut}) AS bucket, COUNT(*) AS hits
            FROM record ${cond}
            GROUP BY bucket ORDER BY bucket ASC LIMIT ?
        `).all(...args);
    }
    finally {
        db.close();
    }
}

export function citeRecord(dbPath, recordId) {
    const db = openRo(dbPath);
    try {
        const row = db.prepare(`
            SELECT r.*, a.virtual_path, a.base_handle AS art_handle, e.name AS evidence_name
            FROM record r LEFT JOIN artifact a ON a.id = r.artifact_id LEFT JOIN evidence e ON e.eid = r.eid
            WHERE r.id = ?
        `).get(Number(recordId));
        if (!row)
            throw new Error(`记录 #${recordId} 不存在`);
        const base = row.base_handle || row.art_handle || '';
        const citation = base && row.citable ? `${base}#${row.line_no}` : `${row.virtual_path || 'record'}:${row.line_no}`;
        return { ...row, citation };
    }
    finally {
        db.close();
    }
}

export function listIndexTables(dbPath) {
    const db = openRo(dbPath);
    try {
        const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%' ORDER BY name").all().map(r => r.name);
        return names.map(name => {
            let count = 0;
            try { count = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`).get()?.n ?? 0); } catch { }
            return { name, count };
        });
    }
    finally {
        db.close();
    }
}

/** 跨案碰撞库同步与查询 */
function openCrossDb(crossPath = forensicsCrossDbFile()) {
    fs.mkdirSync(path.dirname(crossPath), { recursive: true });
    const db = new DatabaseSync(crossPath);
    db.exec(`
        CREATE TABLE IF NOT EXISTS cross_case (
            case_number TEXT PRIMARY KEY,
            case_name TEXT,
            db_path TEXT,
            synced_at TEXT,
            records INTEGER,
            entities INTEGER
        );
        CREATE TABLE IF NOT EXISTS cross_entity (
            case_number TEXT,
            kind TEXT,
            value_norm TEXT,
            value_raw TEXT,
            hits INTEGER,
            PRIMARY KEY (case_number, kind, value_norm)
        );
        CREATE INDEX IF NOT EXISTS idx_cross_entity_kv ON cross_entity(kind, value_norm);
    `);
    return db;
}

export function syncToCrossCase(dbPath, crossPath = forensicsCrossDbFile()) {
    const src = openRo(dbPath);
    const xdb = openCrossDb(crossPath);
    try {
        const ci = src.prepare('SELECT * FROM case_info LIMIT 1').get();
        const caseNumber = String(ci?.case_number || crypto.createHash('sha1').update(path.resolve(dbPath).toLowerCase()).digest('hex').slice(0, 8));
        const caseName = String(ci?.name || path.basename(path.dirname(path.dirname(dbPath))));
        const recCount = Number(src.prepare('SELECT COUNT(*) AS n FROM record').get()?.n ?? 0);
        const ents = src.prepare('SELECT kind, value_norm, MIN(value_raw) AS value_raw, SUM(hits) AS hits FROM entity GROUP BY kind, value_norm').all();
        xdb.exec('BEGIN');
        try {
            xdb.prepare('DELETE FROM cross_entity WHERE case_number = ?').run(caseNumber);
            const ins = xdb.prepare('INSERT INTO cross_entity(case_number, kind, value_norm, value_raw, hits) VALUES (?, ?, ?, ?, ?)');
            for (const e of ents)
                ins.run(caseNumber, e.kind, e.value_norm, e.value_raw, e.hits);
            xdb.prepare('INSERT OR REPLACE INTO cross_case(case_number, case_name, db_path, synced_at, records, entities) VALUES (?, ?, ?, ?, ?, ?)')
                .run(caseNumber, caseName, path.resolve(dbPath), new Date().toISOString(), recCount, ents.length);
            xdb.exec('COMMIT');
        }
        catch (err) {
            xdb.exec('ROLLBACK');
            throw err;
        }
        return { caseNumber, caseName, records: recCount, entities: ents.length, crossPath };
    }
    finally {
        src.close();
        xdb.close();
    }
}

export function crossTopShared({ minCases = 2, kind = '', limit = 30, crossPath = forensicsCrossDbFile() } = {}) {
    if (!fs.existsSync(crossPath))
        return [];
    const xdb = openCrossDb(crossPath);
    try {
        const where = kind ? 'WHERE kind = ?' : '';
        const args = kind ? [kind, Math.max(1, Number(minCases) || 2), Math.min(100, Number(limit) || 30)] : [Math.max(1, Number(minCases) || 2), Math.min(100, Number(limit) || 30)];
        return xdb.prepare(`
            SELECT kind, value_norm, MIN(value_raw) AS sample, COUNT(DISTINCT case_number) AS case_count,
                   GROUP_CONCAT(DISTINCT case_number) AS cases, SUM(hits) AS total_hits
            FROM cross_entity ${where}
            GROUP BY kind, value_norm
            HAVING COUNT(DISTINCT case_number) >= ?
            ORDER BY case_count DESC, total_hits DESC
            LIMIT ?
        `).all(...args);
    }
    finally {
        xdb.close();
    }
}

export function crossFindEntity(value, { crossPath = forensicsCrossDbFile() } = {}) {
    if (!fs.existsSync(crossPath))
        return [];
    const q = String(value || '').trim().toLowerCase();
    if (!q)
        return [];
    const xdb = openCrossDb(crossPath);
    try {
        return xdb.prepare(`
            SELECT e.case_number, c.case_name, c.db_path, e.kind, e.value_raw, e.hits
            FROM cross_entity e LEFT JOIN cross_case c ON c.case_number = e.case_number
            WHERE e.value_norm LIKE ?
            ORDER BY e.hits DESC LIMIT 100
        `).all(`%${q}%`);
    }
    finally {
        xdb.close();
    }
}

/** 一键取证链路体检（检索内核 → 检材检索库 → 外部工具链 → 缺失工具官网指引 → 生态与镜像挂载） */
export function runChainCheck({ searchDirs = [], probe = '' } = {}) {
    const indexes = findCaseIndexes(searchDirs);
    const scanDirs = discoverDefaultCaseDirs();
    const tools = resolveForensicsTools().filter(t => t.domain === 'forensics');
    const readyTools = tools.filter(t => t.found);
    const missingTools = tools
        .filter(t => !t.found)
        .sort((a, b) => (a.tier === 'core' ? 0 : 1) - (b.tier === 'core' ? 0 : 1))
        .map(t => ({
            id: t.id,
            label: t.label,
            category: t.category,
            tier: t.tier,
            hint: t.hint,
            installHint: t.installHint,
            downloadUrl: t.downloadUrl,
            downloadLabel: t.downloadLabel,
        }));
    const eco = detectForensicsEcosystem();
    const checks = [];

    checks.push({
        id: 'sqlite',
        label: 'SQLite 检索内核',
        ok: true,
        detail: 'node:sqlite 就绪（支持 FTS5 全文检索、短词 LIKE 回退及只读取证库直查）',
    });
    checks.push({
        id: 'indexes',
        label: '检材检索库',
        ok: indexes.length > 0 || scanDirs.length > 0,
        detail: indexes.length
            ? `发现 ${indexes.length} 个检材检索库（共 ${indexes.reduce((a, b) => a + b.records, 0)} 条记录、${indexes.reduce((a, b) => a + b.entities, 0)} 个实体；已监听 ${scanDirs.length} 个扫描目录）`
            : scanDirs.length
                ? `已自动关联 ${scanDirs.length} 个检材扫描目录（暂未建库，可点「新建 / 更新检材库」或对目录运行 build）`
                : '暂未扫描到检材检索库（可点击下方「添加扫描目录」或「新建 / 更新检材库」）',
    });
    if (indexes.length && probe) {
        try {
            const sr = searchCaseIndex(indexes[0].dbPath, { query: probe, limit: 5 });
            checks.push({ id: 'search', label: `检索探测（${probe}）`, ok: true, detail: `引擎 ${sr.engine} · 命中 ${sr.count} 条` });
        }
        catch (e) {
            checks.push({ id: 'search', label: `检索探测（${probe}）`, ok: false, detail: String(e?.message ?? e) });
        }
    }
    checks.push({
        id: 'tools',
        label: '外部取证工具链',
        ok: readyTools.length > 0,
        detail: `${readyTools.length}/${tools.length} 就绪${readyTools.length ? `：${readyTools.map(t => t.id).join(', ')}` : '（可点「一键自动探测」或参考下方官网链接安装）'}${missingTools.length ? ` · 缺 ${missingTools.length} 项` : ''}`,
    });
    checks.push({
        id: 'goldeneyes',
        label: '弘连火眼生态',
        ok: Boolean(eco.goldenEyes.gesPath || eco.goldenEyes.mountCount || eco.goldenEyes.forensicDesktopPath),
        detail: [
            eco.goldenEyes.mountCount ? `只读挂载 ${eco.goldenEyes.mountCount} 个（${eco.goldenEyes.hlnetDir}）` : null,
            eco.goldenEyes.gesPath ? 'ges CLI 就绪' : null,
            eco.goldenEyes.forensicDesktopPath ? '取证大师已安装' : null,
        ].filter(Boolean).join(' · ') || '未检测到火眼 / 弘连软件（如不使用火眼可忽略）',
    });
    const ecoReadyCount = [
        eco.dokan.ready,
        eco.wsl.available,
        eco.lovelyCarve.ready,
        eco.myos.available,
        eco.xingrui.connectors.length > 0,
    ].filter(Boolean).length;
    checks.push({
        id: 'ecosystem',
        label: '生态与镜像挂载',
        ok: ecoReadyCount > 0 || eco.imageMounts.length > 0,
        detail: [
            eco.dokan.ready ? 'Dokan 驱动就绪' : '缺 Dokan 驱动',
            eco.wsl.available ? 'WSL 就绪' : '缺 WSL',
            eco.lovelyCarve.ready ? `镜像挂载就绪（活跃 ${eco.imageMounts.length} 个）` : `LovelyCarve 未配置（活跃 ${eco.imageMounts.length} 个）`,
            eco.myos.available ? 'MYOS MCP 就绪' : 'MYOS 未配置（可选）',
            eco.xingrui.connectors.length ? `星睿 ${eco.xingrui.connectors.length} 个` : '星睿未启用（可选）',
        ].join(' · '),
    });

    return {
        ok: checks[0].ok && readyTools.length > 0,
        checks,
        indexes,
        scanDirs,
        readyTools: readyTools.length,
        totalTools: tools.length,
        missingTools,
        ecosystem: eco,
    };
}
