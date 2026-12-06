// ForensicsIndex 工具：让 Agent 直接检索/建库/溯源 `.solo-index/case-index.db` 与跨案碰撞库（零外置依赖，内置 node:sqlite）。
import path from 'node:path';
import {
    buildCaseIndex,
    citeRecord,
    crossFindEntity,
    crossTopShared,
    findCaseIndexes,
    listIndexTables,
    queryEntities,
    queryEvidences,
    queryTimeline,
    resolveIndexDb,
    runChainCheck,
    searchCaseIndex,
    syncToCrossCase,
} from '../forensics-index.js';
import { formatCocMarkdown, registerCocExhibit, verifyCocLedger } from '../forensics-coc.js';
import { correlateForensicTimeline, formatCorrelatedTimelineReport } from '../dfir-correlator.js';

const READ_ACTIONS = new Set(['list', 'evidences', 'search', 'entities', 'timeline', 'correlate_timeline', 'tables', 'cite', 'cross_top', 'cross_find', 'chain_check', 'coc_verify', 'coc_report']);
const ACTIONS = [...READ_ACTIONS, 'build', 'cross_sync', 'coc_add'];

export function makeForensicsIndexTool(host) {
    const abs = (p, cwd) => (p ? host.resolve(cwd, String(p)) : '');
    return {
        name: 'ForensicsIndex',
        description: `Query or build local DFIR evidence SQLite search indexes (.solo-index/case-index.db, compatible with GoldenEyes exports) and run cross-case entity collisions or pipeline chain checks.
- Always check existing evidence indexes FIRST before doing recursive filesystem searches on evidence directories.
- Actions:
  - list: discover .solo-index/case-index.db under path / configured indexDirs / auto-discovered GoldenEyes dirs / cwd
  - evidences: list evidences (eid, name, platform, record_count) in an index
  - search: FTS5 trigram search (auto LIKE fallback for 1-2 char CJK) with optional eid / app / from / to filters
  - entities: aggregate phones, emails, URLs, IPs, crypto wallets, wxid, WhatsApp JIDs (supports min_evidences for cross-evidence hits)
  - timeline: bucket records by hour / day / month
  - correlate_timeline: OpenRelik-style cross-artifact UTC super-timeline correlator across Hayabusa, Chainsaw, Zircolite, EZTools (MFTECmd/PECmd/EvtxECmd/LECmd/Amcache/Shimcache) CSV/JSONL/JSON & case-index.db; detects $SI<$FN timestomping / log clearing (1102/104) and clusters MITRE ATT&CK pivot chains
  - tables: list tables and row counts in the index DB
  - cite: fetch full record text, fields_json and canonical citation handle (Goldeneyes://<case>/<node>#<line> or path:line)
  - build: index a local evidence/export directory read-only into <dir>/.solo-index/case-index.db (writes only .solo-index/)
  - cross_sync / cross_top / cross_find: sync an index DB into the central cross-case collision DB and find shared entities across cases
  - chain_check: verify SQLite engine, evidence indexes, external forensics tools (with missing-tool official download links), GoldenEyes/Dokan/WSL/MYOS/WorkBuddy ecosystem & image mounts
  - coc_add / coc_verify / coc_report: ISO/IEC 27037 Chain-of-Custody ledger — register exhibit SHA-256 + UTC metadata, re-verify pre/post-analysis integrity (VERIFIED/TAMPERED/MISSING), or export custody Markdown table`,
        schema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ACTIONS, description: 'Operation to perform' },
                target: { type: 'string', description: 'Evidence/case directory, .solo-index/case-index.db path, exhibit file path (for coc_add), or caseNumber' },
                query: { type: 'string', description: 'Search keyword, entity substring, or optional caseDir/note for coc_add/coc_verify' },
                eid: { type: 'integer', description: 'Filter by evidence ID' },
                app: { type: 'string', description: 'Filter by app/category name substring' },
                kind: { type: 'string', description: 'Entity kind filter (phone, phone_hk, email, ip, url, wallet_eth, wallet_trx, wallet_btc, wxid, wa_jid)' },
                from: { type: 'string', description: 'Start timestamp filter (YYYY-MM-DD or YYYY-MM-DD HH:MM:SS)' },
                to: { type: 'string', description: 'End timestamp filter' },
                bucket: { type: 'string', enum: ['hour', 'day', 'month'], description: 'Timeline granularity (default day)' },
                record_id: { type: 'integer', description: 'Record ID for cite' },
                min_evidences: { type: 'integer', description: 'Minimum distinct evidences/cases for entities or cross_top' },
                window_seconds: { type: 'integer', description: 'Sliding correlation window in seconds for correlate_timeline pivot clustering (default 300)' },
                limit: { type: 'integer', description: 'Max rows to return (default 30)' },
            },
            required: ['action'],
        },
        readOnly: (i) => READ_ACTIONS.has(i?.action),
        label: (i) => {
            const a = String(i?.action || '');
            const q = i?.query ? ` "${String(i.query).slice(0, 28)}"` : i?.target ? ` ${path.basename(String(i.target))}` : '';
            return `${a}${q}`;
        },
        paths: (i, cwd) => (i?.target && /[\\/]/.test(String(i.target)) ? [abs(i.target, cwd)] : []),
        async run(input, ctx) {
            const action = String(input.action || '');
            const searchDirs = [ctx.cwd, ...(input.target ? [abs(input.target, ctx.cwd)] : [])].filter(Boolean);
            const resolveTarget = () => resolveIndexDb(input.target ? (/[\\/]/.test(String(input.target)) ? abs(input.target, ctx.cwd) : String(input.target)) : '', searchDirs);

            if (action === 'list') {
                const list = findCaseIndexes(searchDirs);
                if (!list.length)
                    return { content: '未在当前目录或已配置扫描目录发现检材检索库（.solo-index/case-index.db）。可使用 ForensicsIndex(action="build", target="<目录>") 建库。', display: '0 个检索库' };
                const lines = list.map(x => `- [${x.caseNumber || 'no-id'}] ${x.caseName} | 记录 ${x.records} · 实体 ${x.entities} · 检材 ${x.evidences} | ${x.dbPath}`);
                return { content: `发现 ${list.length} 个检材检索库：\n${lines.join('\n')}`, display: `${list.length} 个检索库` };
            }

            if (action === 'chain_check') {
                const r = runChainCheck({ searchDirs, probe: input.query || '' });
                const lines = r.checks.map(c => `${c.ok ? '[OK]' : '[WARN]'} ${c.label}: ${c.detail}`);
                if (r.missingTools?.length) {
                    lines.push('', `缺失的外部工具（${r.missingTools.length} 项，按需通过官网安装后 JANUS 可自动识别）：`);
                    for (const mt of r.missingTools)
                        lines.push(`- ${mt.label}（${mt.tier === 'core' ? '推荐' : '可选'}）：${mt.installHint} | 官网：${mt.downloadUrl}`);
                }
                return { content: `取证链路体检：\n${lines.join('\n')}`, display: `${r.readyTools}/${r.totalTools} 工具就绪` };
            }

            if (action === 'build') {
                const dir = abs(input.target || ctx.cwd, ctx.cwd);
                const m = buildCaseIndex(dir);
                const sync = syncToCrossCase(m.dbPath);
                return {
                    content: `检材检索库构建完成（已同步跨案库）：\n- 编号：${m.caseNumber}\n- 名称：${m.caseName}\n- 检索库：${m.dbPath}\n- 规模：${m.counts.artifacts} 份文件 / ${m.counts.records} 条记录 / ${m.counts.entities} 个实体（跨案同步 ${sync.entities} 实体）`,
                    display: `${m.counts.records} 条记录`,
                };
            }

            if (action === 'evidences') {
                const db = resolveTarget();
                const rows = queryEvidences(db);
                const lines = rows.map(r => `- eid=${r.eid} | ${r.name} | 平台=${r.platform || '-'} | 记录=${r.record_count}${r.sha256 ? ` | sha256=${r.sha256.slice(0, 16)}…` : ''}`);
                return { content: `索引库 ${db} 共 ${rows.length} 个检材：\n${lines.join('\n') || '(空)'}`, display: `${rows.length} 个检材` };
            }

            if (action === 'search') {
                const db = resolveTarget();
                const r = searchCaseIndex(db, {
                    query: input.query, eid: input.eid, app: input.app,
                    from: input.from, to: input.to, limit: input.limit ?? 30,
                });
                const lines = r.rows.map(x => `#${x.id} [eid=${x.eid} · ${x.app}/${x.category}${x.ts ? ` · ${x.ts}` : ''}] ${x.actor ? `${x.actor}: ` : ''}${String(x.snippet || '').replace(/\s+/g, ' ')} (${x.base_handle && x.citable ? `${x.base_handle}#${x.line_no}` : `${x.virtual_path || 'record'}:${x.line_no}`})`);
                return {
                    content: `检索引擎：${r.engine} | 命中 ${r.count} 条（db=${db}）：\n${lines.join('\n') || '(无匹配)'}`,
                    display: `${r.count} 条命中`,
                };
            }

            if (action === 'entities') {
                const db = resolveTarget();
                const rows = queryEntities(db, { kind: input.kind, minEvidences: input.min_evidences ?? 1, query: input.query, limit: input.limit ?? 50 });
                const lines = rows.map(x => `- [${x.kind}] ${x.sample} | 跨 ${x.evidence_count} 检材 · 命中 ${x.total_hits} 次${x.first_ts ? ` (${x.first_ts} ~ ${x.last_ts})` : ''}`);
                return { content: `实体聚合（${rows.length} 项）：\n${lines.join('\n') || '(无结果)'}`, display: `${rows.length} 个实体` };
            }

            if (action === 'timeline') {
                const db = resolveTarget();
                const rows = queryTimeline(db, { bucket: input.bucket || 'day', eid: input.eid, limit: input.limit ?? 60 });
                const lines = rows.map(x => `${x.bucket}  |  ${x.hits}`);
                return { content: `时间线分桶（${input.bucket || 'day'}，${rows.length} 桶）：\n${lines.join('\n') || '(无时间戳记录)'}`, display: `${rows.length} 个时段` };
            }

            if (action === 'tables') {
                const db = resolveTarget();
                const rows = listIndexTables(db);
                return { content: `索引库表清单（${rows.length} 张表）：\n${rows.map(r => `- ${r.name}: ${r.count} 行`).join('\n')}`, display: `${rows.length} 张表` };
            }

            if (action === 'cite') {
                const db = resolveTarget();
                if (input.record_id == null)
                    throw new Error('cite 操作需要传入 record_id');
                const r = citeRecord(db, input.record_id);
                return {
                    content: [
                        `记录 #${r.id}（检材 eid=${r.eid} ${r.evidence_name || ''} · ${r.app}/${r.category}）`,
                        `溯源引用：${r.citation}（citable=${r.citable}）`,
                        r.ts ? `时间：${r.ts}` : null,
                        r.actor ? `主体：${r.actor}` : null,
                        `原文：\n${r.text}`,
                        r.fields_json && r.fields_json !== '{}' ? `原始字段：${r.fields_json}` : null,
                    ].filter(Boolean).join('\n'),
                    display: `引用 #${r.id}`,
                };
            }

            if (action === 'cross_sync') {
                const db = resolveTarget();
                const s = syncToCrossCase(db);
                return { content: `已同步案件 [${s.caseNumber}] ${s.caseName} 到跨案碰撞库（${s.entities} 个实体，${s.records} 条记录）。`, display: `同步 ${s.entities} 实体` };
            }

            if (action === 'cross_top') {
                const rows = crossTopShared({ minCases: input.min_evidences ?? 2, kind: input.kind || '', limit: input.limit ?? 30 });
                const lines = rows.map(x => `- [${x.kind}] ${x.sample} | 跨 ${x.case_count} 案（${x.cases}）· 总命中 ${x.total_hits}`);
                return { content: `跨案重合实体 Top（${rows.length} 项）：\n${lines.join('\n') || '(暂无跨案重合，先对各案执行 cross_sync)'}`, display: `${rows.length} 项重合` };
            }

            if (action === 'cross_find') {
                if (!input.query)
                    throw new Error('cross_find 需要传入 query（实体值）');
                const rows = crossFindEntity(input.query);
                const lines = rows.map(x => `- [${x.case_number} ${x.case_name || ''}] [${x.kind}] ${x.value_raw} (命中 ${x.hits}) | ${x.db_path}`);
                return { content: `跨案实体检索「${input.query}」（${rows.length} 条）：\n${lines.join('\n') || '(无跨案命中)'}`, display: `${rows.length} 条命中` };
            }

            if (action === 'coc_add') {
                if (!input.target)
                    throw new Error('coc_add 需要传入 target（待登记的原始检材文件路径）');
                const fp = abs(input.target, ctx.cwd);
                const res = registerCocExhibit({ caseDir: ctx.cwd, filePath: fp, note: input.query || '' });
                const ex = res.exhibit;
                return {
                    content: `ISO/IEC 27037 检材保管链已${res.created ? '登记' : '追加流转核验'}：\n- 编号：${ex.exhibitId}\n- 文件：${ex.filePath}\n- 大小：${ex.sizeBytes} B\n- 初始 SHA-256：${ex.acquisitionSha256}\n- 完整性：${res.intact ? '完整未篡改 (INTACT)' : '⚠️ 哈希不匹配 (TAMPERED)'}\n- 账本：${res.ledgerFile}`,
                    display: `${ex.exhibitId} ${res.intact ? '✓' : '⚠️'}`,
                };
            }

            if (action === 'coc_verify') {
                const dir = input.target ? abs(input.target, ctx.cwd) : ctx.cwd;
                const v = verifyCocLedger(dir);
                if (v.ledgerState !== 'ready') {
                    const unavailable = v.ledgerState === 'invalid' || v.ledgerState === 'unreadable';
                    return { content: v.reason, display: '未执行证物核验', isError: unavailable };
                }
                const lines = v.results.map(r => `- [${r.status}] ${r.exhibitId} ${r.name} | 期望=${r.expectedSha256.slice(0, 16)}…${r.actualSha256 ? ` 实测=${r.actualSha256.slice(0, 16)}…` : ''}`);
                return {
                    content: `ISO/IEC 27037 证据保管链复验（${v.ok ? '全部完整 ✓' : '发现异常 ⚠️'}）：共 ${v.total} 项（完整 ${v.verifiedCount} / 篡改 ${v.tamperedCount} / 缺失 ${v.missingCount}）\n${lines.join('\n') || '（当前目录尚未登记保管链检材）'}`,
                    display: `${v.verifiedCount}/${v.total} 完整`,
                };
            }

            if (action === 'coc_report') {
                const dir = input.target ? abs(input.target, ctx.cwd) : ctx.cwd;
                return { content: formatCocMarkdown(dir), display: 'ISO 27037 保管链表' };
            }

            if (action === 'correlate_timeline') {
                const targetPath = input.target ? abs(input.target, ctx.cwd) : ctx.cwd;
                const corr = correlateForensicTimeline(targetPath, {
                    windowSeconds: input.window_seconds ?? 300,
                    maxEvents: input.limit ?? 120,
                    from: input.from || '',
                    to: input.to || '',
                });
                return {
                    content: formatCorrelatedTimelineReport(corr),
                    display: `${corr.totalEvents} 条事件 · ${corr.pivotClusters.length} 攻击簇${corr.anomalies.length ? ` · ⚠️${corr.anomalies.length} 异常` : ''}`,
                };
            }

            throw new Error(`不支持的操作：${action}`);
        },
    };
}
