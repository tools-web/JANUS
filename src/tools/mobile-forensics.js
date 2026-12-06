// MobileForensics 工具：原生只读 iOS / Android / SQLite 取证速查引擎。
// 使用 Node 内置 node:sqlite，零外部依赖、严格只读（遇 WAL 文件自动拷贝到临时目录只读打开，绝不修改原始检材字节）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const APPLE_EPOCH_OFFSET = 978307200; // 2001-01-01T00:00:00Z
const ACTIONS = [
    'device', 'accounts', 'photos', 'order', 'safari',
    'wa_sessions', 'wa_members', 'wa_calls', 'wa_locations',
    'wifi', 'wechat', 'sqlite_tables', 'sqlite_query',
];

/** 根据 14 位 MEID/IMEI 前缀按 Luhn 算法计算 15 位完整 IMEI */
export function luhnCheckDigit(digits14) {
    const clean = String(digits14 || '').replace(/\D/g, '');
    if (clean.length !== 14)
        return '';
    let sum = 0;
    for (let i = 0; i < 14; i++) {
        let d = Number(clean[i]);
        if (i % 2 === 1) {
            d *= 2;
            if (d > 9)
                d -= 9;
        }
        sum += d;
    }
    return String((10 - (sum % 10)) % 10);
}

/** Apple CoreData / Cocoa 时间戳（秒或微秒/纳秒）→ UTC 与 UTC+8 ISO 文本 */
export function fmtAppleTime(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n === 0)
        return '';
    let sec = n;
    if (Math.abs(sec) > 1e15) sec /= 1e9;
    else if (Math.abs(sec) > 1e12) sec /= 1e6;
    const unixMs = (sec + APPLE_EPOCH_OFFSET) * 1000;
    if (unixMs < 946684800000 || unixMs > 4102444800000)
        return String(raw);
    const utc = new Date(unixMs).toISOString().replace('T', ' ').slice(0, 19) + 'Z';
    const sh = new Date(unixMs + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19) + '+08';
    return `${sh} (UTC: ${utc})`;
}

/**
 * 安全只读打开 SQLite（若同目录存在 -wal/-shm，则复制到临时目录只读打开，绝不写原始检材目录）。
 */
function withReadOnlySqlite(filePath, fn) {
    const abs = path.resolve(filePath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile())
        throw new Error(`SQLite 文件不存在：${abs}`);
    const hasWal = fs.existsSync(`${abs}-wal`) || fs.existsSync(`${abs}-shm`);
    let openPath = abs;
    let tmpDir = null;
    try {
        if (hasWal) {
            tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-ro-sql-'));
            const base = path.basename(abs);
            openPath = path.join(tmpDir, base);
            fs.copyFileSync(abs, openPath);
            for (const ext of ['-wal', '-shm'])
                if (fs.existsSync(`${abs}${ext}`))
                    fs.copyFileSync(`${abs}${ext}`, `${openPath}${ext}`);
        }
        const db = new DatabaseSync(openPath, { readOnly: true });
        try {
            return fn(db);
        }
        finally {
            db.close();
        }
    }
    finally {
        if (tmpDir)
            try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { }
    }
}

export function parseIDeviceInfo(text) {
    const out = {};
    for (const line of String(text || '').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Za-z0-9_ .-]{2,48})\s*[:=]\s*(.+?)\s*$/);
        if (m)
            out[m[1].trim()] = m[2].trim();
    }
    const meid = out.MobileEquipmentIdentifier || out.MEID || out.IMEI || '';
    const digits = meid.replace(/\D/g, '');
    if (digits.length === 14 && !out.IMEI15) {
        const cd = luhnCheckDigit(digits);
        out.IMEI15 = `${digits}${cd}`;
        out.IMEI_Luhn_CheckDigit = cd;
    }
    return out;
}

export function extractWifiSsids(buf) {
    const text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '');
    const found = new Set();
    // XML plist: <key>SSID_STR</key><string>...</string> or <key>SSID</key>
    const xmlRe = /<key>\s*(?:SSID_STR|SSID|NetworkName)\s*<\/key>\s*<string>([^<]{1,80})<\/string>/gi;
    let m;
    while ((m = xmlRe.exec(text)) !== null)
        found.add(m[1].trim());
    // Binary plist ASCII fallback: look around known SSID markers
    if (!found.size && Buffer.isBuffer(buf)) {
        const latin = buf.toString('latin1');
        const bRe = /(?:wifi\.network\.ssid\.|SSID_STR[^\x20-\x7e]{1,8})([\x20-\x7e]{2,48})/g;
        while ((m = bRe.exec(latin)) !== null) {
            const s = m[1].trim();
            if (s && !/^(?:plist|bplist|NSKeyed|com\.apple)/i.test(s))
                found.add(s);
        }
    }
    return [...found];
}

function assertSafeSelect(sql) {
    const clean = String(sql || '').trim().replace(/;+\s*$/, '');
    if (!clean)
        throw new Error('SQL 不能为空');
    if (clean.includes(';'))
        throw new Error('只允许单条只读 SQL 语句（禁止分号多语句）');
    if (!/^(?:SELECT|PRAGMA|EXPLAIN\s+QUERY\s+PLAN|WITH)\b/i.test(clean))
        throw new Error('仅允许只读查询（SELECT / PRAGMA / WITH）');
    if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|DETACH|VACUUM|REINDEX|REPLACE)\b/i.test(clean))
        throw new Error('检测到写操作关键字，已拒绝（原件只读保护）');
    return clean;
}

function tableColumns(db, table) {
    try {
        return new Set(db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all().map(r => String(r.name)));
    }
    catch {
        return new Set();
    }
}

export function makeMobileForensicsTool(host) {
    const abs = (p, cwd) => host.resolve(cwd, String(p || ''));
    return {
        name: 'MobileForensics',
        description: `Read-only iOS / Android / SQLite mobile forensics quick inspector (zero external dependencies, safe WAL copy, never modifies evidence).
- Actions:
  - device: parse iDevice_info.txt (iOS BuildVersion, ProductType, ICCID, Serial, auto-computes 15-digit IMEI via Luhn from 14-digit MEID)
  - accounts: read iOS Accounts3.sqlite (ZACCOUNT / iCloud / email accounts)
  - photos: query iOS Photos.sqlite (GPS lat/lon, ZORIGINALFILENAME, ZIMPORTEDBYBUNDLEIDENTIFIER / AirDrop / Safari / Infltr, timestamps); optional filter by name or bundle
  - order: check Z_PK continuity between two media filenames in Photos.sqlite (e.g. IMG_0014.MOV & IMG_0016.MOV)
  - safari: query Safari History.db (visits, titles, extracted search queries ?q=)
  - wa_sessions: list WhatsApp ChatStorage.sqlite sessions (supports archived_only=true)
  - wa_members: list WhatsApp group members & admins (ZISADMIN=1, ZISACTIVE=1) for a group JID or keyword
  - wa_calls: query iOS CallHistory.storedata (WhatsApp / cellular calls, duration, timestamp)
  - wa_locations: extract shared GPS locations (ZMESSAGETYPE=5 / ZWAMEDIAITEM) from WhatsApp ChatStorage.sqlite
  - wifi: extract known SSIDs from com.apple.wifi.known-networks.plist (XML or binary fallback)
  - wechat: inspect a WeChat Documents/<md5> directory (detect wxid, MM.sqlite/WCDB_Contact.sqlite tables, finder_main.db finderFollowingListTable count)
  - sqlite_tables: list all tables & row counts in ANY .sqlite / .db / .storedata / .mfs file
  - sqlite_query: execute a single read-only SELECT / PRAGMA query against ANY SQLite file`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ACTIONS, description: 'Forensics inspection action' },
                file_path: { type: 'string', description: 'Path to the evidence file (or WeChat Documents/<hash> directory for action="wechat")' },
                name: { type: 'string', description: 'Filename / JID / keyword filter (for photos, wa_members, safari)' },
                name_b: { type: 'string', description: 'Second filename for action="order" continuity check' },
                archived_only: { type: 'boolean', description: 'For wa_sessions: show only archived chats (ZARCHIVED=1)' },
                admins_only: { type: 'boolean', description: 'For wa_members: show only admins (ZISADMIN=1)' },
                sql: { type: 'string', description: 'Read-only SELECT / PRAGMA statement for sqlite_query' },
                limit: { type: 'integer', description: 'Max rows to return (default 50, max 200)' },
            },
            required: ['action', 'file_path'],
        },
        readOnly: true,
        label: (i, cwd) => `${i.action} ${host.display(cwd, abs(i.file_path, cwd))}`,
        paths: (i, cwd) => [abs(i.file_path, cwd)],
        async run(input, ctx) {
            const action = String(input.action || '');
            const target = abs(input.file_path, ctx.cwd);
            const limit = Math.min(200, Math.max(1, Number(input.limit) || 50));

            if (action === 'device') {
                const raw = fs.readFileSync(target, 'utf8');
                const parsed = parseIDeviceInfo(raw);
                const priority = ['ProductName', 'ProductType', 'ProductVersion', 'BuildVersion', 'DeviceName', 'SerialNumber', 'IMEI', 'MobileEquipmentIdentifier', 'IMEI15', 'IMEI_Luhn_CheckDigit', 'IntegratedCircuitCardIdentity', 'PhoneNumber', 'InternationalMobileSubscriberIdentity', 'WiFiAddress', 'BluetoothAddress', 'TimeZone'];
                const lines = [];
                for (const k of priority)
                    if (parsed[k])
                        lines.push(`${k}: ${parsed[k]}`);
                for (const [k, v] of Object.entries(parsed))
                    if (!priority.includes(k) && lines.length < 40)
                        lines.push(`${k}: ${v}`);
                return { content: `设备信息（${target}）：\n${lines.join('\n') || '(未解析出键值字段)'}`, display: `${lines.length} 项设备字段` };
            }

            if (action === 'wifi') {
                const buf = fs.readFileSync(target);
                const ssids = extractWifiSsids(buf);
                return { content: `已知 Wi-Fi SSID（${ssids.length} 个）：\n${ssids.map(s => `- ${s}`).join('\n') || '(未提取到 SSID；若为复杂二进制 plist 可用 plutil/plistlib 进一步解析)'}`, display: `${ssids.length} 个 SSID` };
            }

            if (action === 'wechat') {
                if (!fs.existsSync(target) || !fs.statSync(target).isDirectory())
                    throw new Error(`微信目录不存在：${target}`);
                const report = [`微信目录快速核验：${target}`];
                const findFile = (sub) => {
                    const p = path.join(target, sub);
                    return fs.existsSync(p) ? p : null;
                };
                const wxids = new Set();
                const scanForWxid = (s) => {
                    for (const m of String(s || '').matchAll(/\bwxid_[a-zA-Z0-9_-]{6,32}\b/g))
                        wxids.add(m[0]);
                };
                for (const rel of ['DB/MM.sqlite', 'MM.sqlite', 'DB/WCDB_Contact.sqlite', 'WCDB_Contact.sqlite']) {
                    const p = findFile(rel);
                    if (!p) continue;
                    try {
                        const info = withReadOnlySqlite(p, db => {
                            const tbls = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
                            const sample = [];
                            for (const t of ['Friend', 'WCDB_Contact', 'Chat_Name']) {
                                if (tbls.includes(t)) {
                                    const rows = db.prepare(`SELECT * FROM "${t}" LIMIT 20`).all();
                                    sample.push(`${t}=${rows.length}行`);
                                    scanForWxid(JSON.stringify(rows));
                                }
                            }
                            return { tables: tbls.length, sample };
                        });
                        report.push(`- ${rel}: ${info.tables} 张表${info.sample.length ? ` (${info.sample.join(', ')})` : ''}`);
                    }
                    catch (e) {
                        report.push(`- ${rel}: 无法按明文 SQLite 打开（可能为 SQLCipher 加密：${e.message}）`);
                    }
                }
                const finderDb = findFile('finder/db/finder_main.db');
                if (finderDb) {
                    try {
                        const fRes = withReadOnlySqlite(finderDb, db => {
                            const tbls = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
                            const followTbl = tbls.find(t => /following/i.test(t));
                            const count = followTbl ? Number(db.prepare(`SELECT COUNT(*) AS n FROM "${followTbl}"`).get()?.n ?? 0) : null;
                            return { tbls: tbls.length, followTbl, count };
                        });
                        report.push(`- finder/db/finder_main.db: ${fRes.tbls} 张表${fRes.followTbl ? `，${fRes.followTbl} = ${fRes.count} 行` : ''}`);
                    }
                    catch (e) {
                        report.push(`- finder/db/finder_main.db: 读取失败（${e.message}）`);
                    }
                }
                if (wxids.size)
                    report.push(`- 发现 wxid：${[...wxids].join(', ')}`);
                return { content: report.join('\n'), display: `${wxids.size} 个 wxid` };
            }

            if (action === 'sqlite_tables') {
                const rows = withReadOnlySqlite(target, db => {
                    const tbls = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
                    return tbls.map(name => {
                        let count = 0;
                        try { count = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`).get()?.n ?? 0); } catch { }
                        return { name, count };
                    });
                });
                return { content: `SQLite 表清单（${target}，共 ${rows.length} 张表）：\n${rows.map(r => `- ${r.name}: ${r.count} 行`).join('\n') || '(空库)'}`, display: `${rows.length} 张表` };
            }

            if (action === 'sqlite_query') {
                const sql = assertSafeSelect(input.sql);
                const rows = withReadOnlySqlite(target, db => db.prepare(sql).all().slice(0, limit));
                return { content: `查询结果（${rows.length} 行，只读）：\n${JSON.stringify(rows, null, 2)}`, display: `${rows.length} 行` };
            }

            if (action === 'accounts') {
                const rows = withReadOnlySqlite(target, db => {
                    const cols = tableColumns(db, 'ZACCOUNT');
                    const sel = ['Z_PK', 'ZUSERNAME', 'ZACCOUNTDESCRIPTION', 'ZIDENTIFIER', 'ZDATE'].filter(c => cols.has(c));
                    return db.prepare(`SELECT ${sel.join(', ')} FROM ZACCOUNT LIMIT ?`).all(limit);
                });
                const lines = rows.map(r => `- #${r.Z_PK} ${r.ZUSERNAME || '-'} | ${r.ZACCOUNTDESCRIPTION || '-'} | ${r.ZDATE ? fmtAppleTime(r.ZDATE) : ''}`);
                return { content: `iOS 账号记录（${rows.length} 条）：\n${lines.join('\n') || '(空)'}`, display: `${rows.length} 个账号` };
            }

            if (action === 'photos') {
                const rows = withReadOnlySqlite(target, db => {
                    const aCols = tableColumns(db, 'ZASSET');
                    const hasAttr = tableColumns(db, 'ZADDITIONALASSETATTRIBUTES').size > 0;
                    const where = [];
                    const params = [];
                    if (input.name) {
                        where.push(hasAttr ? '(a.ZFILENAME LIKE ? OR attr.ZORIGINALFILENAME LIKE ? OR attr.ZIMPORTEDBYBUNDLEIDENTIFIER LIKE ? OR attr.ZIMPORTEDBYDISPLAYNAME LIKE ?)' : 'a.ZFILENAME LIKE ?');
                        const like = `%${input.name}%`;
                        params.push(...(hasAttr ? [like, like, like, like] : [like]));
                    }
                    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
                    const sql = hasAttr
                        ? `SELECT a.Z_PK, a.ZFILENAME, attr.ZORIGINALFILENAME, a.ZDATECREATED, a.ZLATITUDE, a.ZLONGITUDE, attr.ZIMPORTEDBYBUNDLEIDENTIFIER, attr.ZIMPORTEDBYDISPLAYNAME
                           FROM ZASSET a LEFT JOIN ZADDITIONALASSETATTRIBUTES attr ON attr.ZASSET = a.Z_PK ${w} ORDER BY a.Z_PK ASC LIMIT ?`
                        : `SELECT a.Z_PK, a.ZFILENAME, ${aCols.has('ZDATECREATED') ? 'a.ZDATECREATED' : 'NULL AS ZDATECREATED'}, ${aCols.has('ZLATITUDE') ? 'a.ZLATITUDE' : 'NULL AS ZLATITUDE'}, ${aCols.has('ZLONGITUDE') ? 'a.ZLONGITUDE' : 'NULL AS ZLONGITUDE'}
                           FROM ZASSET a ${w} ORDER BY a.Z_PK ASC LIMIT ?`;
                    return db.prepare(sql).all(...params, limit);
                });
                const lines = rows.map(r => {
                    const gps = r.ZLATITUDE && r.ZLATITUDE !== -180 ? ` GPS=(${r.ZLATITUDE}, ${r.ZLONGITUDE})` : '';
                    const imp = r.ZIMPORTEDBYBUNDLEIDENTIFIER || r.ZIMPORTEDBYDISPLAYNAME ? ` import=${r.ZIMPORTEDBYDISPLAYNAME || ''}(${r.ZIMPORTEDBYBUNDLEIDENTIFIER || ''})` : '';
                    const orig = r.ZORIGINALFILENAME && r.ZORIGINALFILENAME !== r.ZFILENAME ? ` orig=${r.ZORIGINALFILENAME}` : '';
                    return `- Z_PK=${r.Z_PK} | ${r.ZFILENAME}${orig} | ${fmtAppleTime(r.ZDATECREATED)}${gps}${imp}`;
                });
                return { content: `Photos.sqlite 资产（${rows.length} 条）：\n${lines.join('\n') || '(无匹配)'}`, display: `${rows.length} 条资产` };
            }

            if (action === 'order') {
                if (!input.name || !input.name_b)
                    throw new Error('order 操作需要同时传入 name 和 name_b（如 IMG_0014.MOV 和 IMG_0016.MOV）');
                const res = withReadOnlySqlite(target, db => {
                    const a = db.prepare('SELECT Z_PK, ZFILENAME, ZDATECREATED FROM ZASSET WHERE ZFILENAME LIKE ? LIMIT 1').get(`%${input.name}%`);
                    const b = db.prepare('SELECT Z_PK, ZFILENAME, ZDATECREATED FROM ZASSET WHERE ZFILENAME LIKE ? LIMIT 1').get(`%${input.name_b}%`);
                    if (!a || !b)
                        return { a, b, between: [] };
                    const lo = Math.min(a.Z_PK, b.Z_PK);
                    const hi = Math.max(a.Z_PK, b.Z_PK);
                    const between = db.prepare('SELECT Z_PK, ZFILENAME, ZDATECREATED FROM ZASSET WHERE Z_PK > ? AND Z_PK < ? ORDER BY Z_PK ASC LIMIT 50').all(lo, hi);
                    return { a, b, between };
                });
                return {
                    content: [
                        `A: ${res.a ? `Z_PK=${res.a.Z_PK} ${res.a.ZFILENAME} (${fmtAppleTime(res.a.ZDATECREATED)})` : '未找到'}`,
                        `B: ${res.b ? `Z_PK=${res.b.Z_PK} ${res.b.ZFILENAME} (${fmtAppleTime(res.b.ZDATECREATED)})` : '未找到'}`,
                        `两者之间资产数：${res.between.length}${res.between.length ? '\n' + res.between.map(x => `  - Z_PK=${x.Z_PK} ${x.ZFILENAME}`).join('\n') : '（Z_PK 连续，中间无其他资产）'}`,
                    ].join('\n'),
                    display: `间隔 ${res.between.length} 项`,
                };
            }

            if (action === 'safari') {
                const rows = withReadOnlySqlite(target, db => {
                    const where = input.name ? 'WHERE i.url LIKE ? OR v.title LIKE ?' : '';
                    const params = input.name ? [`%${input.name}%`, `%${input.name}%`, limit] : [limit];
                    return db.prepare(`
                        SELECT v.visit_time, i.url, v.title
                        FROM history_visits v JOIN history_items i ON i.id = v.history_item
                        ${where} ORDER BY v.visit_time DESC LIMIT ?
                    `).all(...params);
                });
                const lines = rows.map(r => {
                    let q = '';
                    try {
                        const u = new URL(String(r.url || ''));
                        const kw = u.searchParams.get('q') || u.searchParams.get('wd') || u.searchParams.get('query');
                        if (kw) q = ` [搜索词: ${kw}]`;
                    }
                    catch { }
                    return `- ${fmtAppleTime(r.visit_time)} | ${r.title || '-'}${q} | ${r.url}`;
                });
                return { content: `Safari 浏览历史（${rows.length} 条）：\n${lines.join('\n') || '(空)'}`, display: `${rows.length} 条历史` };
            }

            if (action === 'wa_sessions') {
                const rows = withReadOnlySqlite(target, db => {
                    const cols = tableColumns(db, 'ZWACHATSESSION');
                    const where = [];
                    const params = [];
                    if (input.archived_only && cols.has('ZARCHIVED')) where.push('ZARCHIVED = 1');
                    if (input.name) { where.push('(ZPARTNERNAME LIKE ? OR ZCONTACTJID LIKE ?)'); params.push(`%${input.name}%`, `%${input.name}%`); }
                    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
                    const arch = cols.has('ZARCHIVED') ? 'ZARCHIVED' : '0 AS ZARCHIVED';
                    const cnt = cols.has('ZMESSAGECOUNTER') ? 'ZMESSAGECOUNTER' : '0 AS ZMESSAGECOUNTER';
                    return db.prepare(`SELECT Z_PK, ZCONTACTJID, ZPARTNERNAME, ${arch}, ${cnt}, ZLASTMESSAGEDATE FROM ZWACHATSESSION ${w} ORDER BY ZLASTMESSAGEDATE DESC LIMIT ?`).all(...params, limit);
                });
                const lines = rows.map(r => `- #${r.Z_PK} ${r.ZPARTNERNAME || '-'} (${r.ZCONTACTJID}) | 消息=${r.ZMESSAGECOUNTER}${r.ZARCHIVED ? ' [已封存 ARCHIVED]' : ''} | ${fmtAppleTime(r.ZLASTMESSAGEDATE)}`);
                return { content: `WhatsApp 会话（${rows.length} 个）：\n${lines.join('\n') || '(无匹配)'}`, display: `${rows.length} 个会话` };
            }

            if (action === 'wa_members') {
                const rows = withReadOnlySqlite(target, db => {
                    const where = [];
                    const params = [];
                    if (input.name) { where.push('(s.ZCONTACTJID LIKE ? OR s.ZPARTNERNAME LIKE ?)'); params.push(`%${input.name}%`, `%${input.name}%`); }
                    if (input.admins_only) where.push('m.ZISADMIN = 1');
                    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
                    return db.prepare(`
                        SELECT s.ZPARTNERNAME, s.ZCONTACTJID, m.ZMEMBERJID, m.ZCONTACTNAME, m.ZISADMIN, m.ZISACTIVE
                        FROM ZWAGROUPMEMBER m LEFT JOIN ZWACHATSESSION s ON s.Z_PK = m.ZCHATSESSION
                        ${w} ORDER BY m.ZISADMIN DESC, m.ZISACTIVE DESC LIMIT ?
                    `).all(...params, limit);
                });
                const lines = rows.map(r => `- 群「${r.ZPARTNERNAME || r.ZCONTACTJID}」| ${r.ZMEMBERJID} (${r.ZCONTACTNAME || '-'}) | admin=${r.ZISADMIN} active=${r.ZISACTIVE}`);
                return { content: `WhatsApp 群成员（${rows.length} 条）：\n${lines.join('\n') || '(无匹配)'}`, display: `${rows.length} 位成员` };
            }

            if (action === 'wa_calls') {
                const rows = withReadOnlySqlite(target, db => {
                    const cols = tableColumns(db, 'ZCALLRECORD');
                    const where = input.name && cols.has('ZSERVICE_PROVIDER') ? 'WHERE ZSERVICE_PROVIDER LIKE ? OR ZADDRESS LIKE ?' : '';
                    const params = where ? [`%${input.name}%`, `%${input.name}%`, limit] : [limit];
                    return db.prepare(`SELECT Z_PK, ZDATE, ZDURATION, ZADDRESS, ${cols.has('ZORIGINATED') ? 'ZORIGINATED' : 'NULL AS ZORIGINATED'}, ${cols.has('ZSERVICE_PROVIDER') ? 'ZSERVICE_PROVIDER' : 'NULL AS ZSERVICE_PROVIDER'} FROM ZCALLRECORD ${where} ORDER BY ZDATE DESC LIMIT ?`).all(...params);
                });
                const lines = rows.map(r => `- #${r.Z_PK} ${fmtAppleTime(r.ZDATE)} | ${r.ZSERVICE_PROVIDER || 'cellular'} | ${r.ZORIGINATED === 1 ? '呼出' : r.ZORIGINATED === 0 ? '呼入' : '-'} | ${r.ZADDRESS || '-'} | ${Math.round(Number(r.ZDURATION) || 0)}s`);
                return { content: `通话记录（${rows.length} 条）：\n${lines.join('\n') || '(空)'}`, display: `${rows.length} 条通话` };
            }

            if (action === 'wa_locations') {
                const rows = withReadOnlySqlite(target, db => {
                    const where = ['(m.ZMESSAGETYPE = 5 OR (mi.ZLATITUDE IS NOT NULL AND mi.ZLATITUDE != 0))'];
                    const params = [];
                    if (input.name) { where.push('(s.ZPARTNERNAME LIKE ? OR s.ZCONTACTJID LIKE ?)'); params.push(`%${input.name}%`, `%${input.name}%`); }
                    return db.prepare(`
                        SELECT m.Z_PK, m.ZMESSAGEDATE, s.ZPARTNERNAME, s.ZCONTACTJID, mi.ZLATITUDE, mi.ZLONGITUDE, mi.ZTITLE
                        FROM ZWAMESSAGE m
                        LEFT JOIN ZWAMEDIAITEM mi ON mi.Z_PK = m.ZMEDIAITEM
                        LEFT JOIN ZWACHATSESSION s ON s.Z_PK = m.ZCHATSESSION
                        WHERE ${where.join(' AND ')}
                        ORDER BY m.ZMESSAGEDATE DESC LIMIT ?
                    `).all(...params, limit);
                });
                const lines = rows.map(r => `- #${r.Z_PK} ${fmtAppleTime(r.ZMESSAGEDATE)} | ${r.ZPARTNERNAME || r.ZCONTACTJID} | (${r.ZLATITUDE}, ${r.ZLONGITUDE}) ${r.ZTITLE || ''}`);
                return { content: `WhatsApp 位置消息（${rows.length} 条）：\n${lines.join('\n') || '(无位置记录)'}`, display: `${rows.length} 条位置` };
            }

            throw new Error(`未知操作：${action}`);
        },
    };
}
