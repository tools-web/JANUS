/**
 * 2026 Agentic DFIR 多源证据超级时间线、Timestomping 反取证检测与 MITRE ATT&CK 攻击链关联引擎
 *
 * 参考架构：Google OpenRelik 模块化取证流水线 × Velociraptor VQL × SANS Cross-Artifact Super-Timeline 规范
 * 支持直接只读摄入并归一化异构取证工具产物（无需手工用 Excel 拼表）：
 *   - Yamato Hayabusa CSV / JSONL
 *   - WithSecure Chainsaw / wagga40 Zircolite JSON / JSONL
 *   - Eric Zimmerman EZTools CSV（MFTECmd / PECmd / EvtxECmd / LECmd / RECmd / AmcacheParser / AppCompatCacheParser）
 *   - Solo `.solo-index/case-index.db` 已索引案件记录
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MITRE_RULES = [
    { re: /\b(?:encodedcommand|-enc\b|powershell.*(?:-w\s+hidden|downloadstring|iex\b)|cmd\.exe\s+\/c)/i, id: 'T1059', tactic: 'Execution', label: 'Command/Scripting Execution' },
    { re: /\b(?:schtasks|scheduled\s*task|EventID[=:\s]*4698|at\.exe)\b/i, id: 'T1053.005', tactic: 'Persistence', label: 'Scheduled Task' },
    { re: /\b(?:currentversion\\run|services\\|EventID[=:\s]*(?:7045|4697)|sc\.exe\s+create)\b/i, id: 'T1543.003', tactic: 'Persistence', label: 'Service / Run Key Persistence' },
    { re: /\b(?:lsass|mimikatz|procdump|sekurlsa|comsvcs\.dll|ntds\.dit|sam\b.*hive)\b/i, id: 'T1003', tactic: 'Credential Access', label: 'OS Credential Dumping' },
    { re: /\b(?:psexec|wmic\s+\/node|winrm|mstsc|EventID[=:\s]*(?:4624.*LogonType[=:\s]*(?:3|10)|4648)|smbexec)\b/i, id: 'T1021', tactic: 'Lateral Movement', label: 'Remote Services Lateral Movement' },
    { re: /\b(?:wevtutil\s+cl|clear-eventlog|EventID[=:\s]*(?:1102|104))\b/i, id: 'T1070.001', tactic: 'Defense Evasion', label: 'Indicator Removal: Clear Windows Event Logs' },
    { re: /\b(?:timestomp|\$SI\s*<\s*\$FN|EventID[=:\s]*4616)\b/i, id: 'T1070.006', tactic: 'Defense Evasion', label: 'Indicator Removal: Timestomp / Clock Tamper' },
    { re: /\b(?:webshell|w3wp\.exe.*(?:cmd|powershell|whoami)|behinder|godzilla|antsword)\b/i, id: 'T1505.003', tactic: 'Persistence', label: 'Server Software Component: Web Shell' },
    { re: /\b(?:rclone|megasync|7z\.exe\s+a\s+.*-p|curl\s+.*(?:-F|--data-binary))\b/i, id: 'T1567', tactic: 'Exfiltration', label: 'Archive / Exfiltration Over Web' },
];

const TACTIC_STAGE_ORDER = {
    'Initial Access': 1,
    'Execution': 2,
    'Persistence': 3,
    'Privilege Escalation': 4,
    'Defense Evasion': 5,
    'Credential Access': 6,
    'Discovery': 7,
    'Lateral Movement': 8,
    'Collection': 9,
    'Exfiltration': 10,
    'Impact': 11,
};

/** 解析常见取证时间戳并统一为 UTC ISO-8601 */
export function parseForensicTimestamp(raw) {
    if (raw == null) return null;
    let s = String(raw).trim();
    if (!s || s === '-' || /^0001-01-01|^1601-01-01/i.test(s)) return null;
    // Unix 秒或毫秒数字
    if (/^\d{10,13}$/.test(s)) {
        const num = Number(s);
        const ms = s.length === 10 ? num * 1000 : num;
        const d = new Date(ms);
        return Number.isNaN(d.getTime()) ? null : { epochMs: d.getTime(), iso: d.toISOString() };
    }
    // 兼容 "2026-11-20 14:22:31.1234567 +08:00" 或无时区默认按 UTC 处理（EZTools / Hayabusa 标准）
    s = s.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/, '$1T$2');
    s = s.replace(/(\.\d{3})\d+/, '$1');
    s = s.replace(/\s+([+-]\d{2}:?\d{2}|Z)$/i, '$1');
    if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s)) {
        s += 'Z';
    }
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return null;
    return { epochMs: d.getTime(), iso: d.toISOString() };
}

/** 轻量级 RFC-4180 兼容单行 CSV 解析（支持引号转义） */
export function parseCsvRows(csvText, maxRows = 5000) {
    const text = String(csvText ?? '').replace(/^\uFEFF/, '');
    const lines = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '"') {
            if (inQuotes && text[i + 1] === '"') {
                cur += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
                cur += ch;
            }
        } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
            if (ch === '\r' && text[i + 1] === '\n') i++;
            if (cur.trim()) lines.push(cur);
            cur = '';
            if (lines.length > maxRows) break;
        } else {
            cur += ch;
        }
    }
    if (cur.trim() && lines.length <= maxRows) lines.push(cur);
    if (lines.length < 2) return [];

    const splitLine = (line) => {
        const cols = [];
        let buf = '';
        let q = false;
        for (let i = 0; i < line.length; i++) {
            const c = line[i];
            if (c === '"') {
                if (q && line[i + 1] === '"') {
                    buf += '"';
                    i++;
                } else {
                    q = !q;
                }
            } else if (c === ',' && !q) {
                cols.push(buf.trim());
                buf = '';
            } else {
                buf += c;
            }
        }
        cols.push(buf.trim());
        return cols;
    };

    const headers = splitLine(lines[0]);
    const out = [];
    for (let idx = 1; idx < lines.length; idx++) {
        const vals = splitLine(lines[idx]);
        const row = {};
        for (let c = 0; c < headers.length; c++) {
            if (headers[c]) row[headers[c]] = vals[c] ?? '';
        }
        out.push(row);
    }
    return out;
}

function inferMitre(text, explicitTags = '') {
    const techniques = new Set();
    const tactics = new Set();
    const combined = `${explicitTags}\n${text}`;
    for (const m of combined.matchAll(/\bT\d{4}(?:\.\d{3})?\b/gi)) {
        techniques.add(m[0].toUpperCase());
    }
    for (const rule of MITRE_RULES) {
        if (rule.re.test(combined)) {
            techniques.add(rule.id);
            tactics.add(rule.tactic);
        }
    }
    return {
        techniques: [...techniques],
        tactics: [...tactics],
    };
}

function normalizeSeverityLevel(raw) {
    const s = String(raw ?? '').trim().toLowerCase();
    if (['crit', 'critical', 'high', 'alert'].includes(s)) return 'high';
    if (['med', 'medium', 'warn', 'warning'].includes(s)) return 'medium';
    return 'info';
}

function normalizeRecordFromRow(row, sourceFile) {
    const events = [];
    const anomalies = [];
    const base = path.basename(sourceFile);

    // 1. MFTECmd ($MFT CSV)
    if ('Created0x10' in row || 'LastModified0x10' in row || ('ParentPath' in row && 'FileName' in row)) {
        const fullPath = `${row.ParentPath || ''}\\${row.FileName || ''}`.replace(/\\\\+/g, '\\');
        const siCreate = parseForensicTimestamp(row.Created0x10);
        const fnCreate = parseForensicTimestamp(row.Created0x30);
        const ts = siCreate || parseForensicTimestamp(row.LastModified0x10) || fnCreate;
        const flaggedStomp = String(row.Timestomped ?? '').toLowerCase() === 'true'
            || (siCreate && fnCreate && fnCreate.epochMs - siCreate.epochMs > 2000);
        if (ts) {
            const summary = `MFT Entry: ${fullPath}${flaggedStomp ? ' [TIMESTOMPED: $SI < $FN]' : ''}`;
            const mitre = inferMitre(summary);
            events.push({
                epochMs: ts.epochMs,
                tsIso: ts.iso,
                artifactType: 'mft',
                sourceFile: base,
                severity: flaggedStomp ? 'high' : 'info',
                host: '',
                summary,
                mitreTechniques: mitre.techniques,
                mitreTactics: mitre.tactics,
            });
        }
        if (flaggedStomp) {
            anomalies.push({
                kind: 'TIMESTOMP_SI_BEFORE_FN',
                tsIso: (fnCreate ?? siCreate)?.iso ?? '',
                sourceFile: base,
                target: fullPath,
                detail: `$SI Created (${row.Created0x10 || '?'}) 早于真实目录项 $FN Created (${row.Created0x30 || '?'})，疑似攻击者时间回拨伪造（T1070.006）`,
            });
        }
        return { events, anomalies };
    }

    // 2. PECmd (Prefetch CSV)
    if ('ExecutableName' in row && ('LastRun' in row || 'RunCount' in row)) {
        const ts = parseForensicTimestamp(row.LastRun);
        if (ts) {
            const summary = `Prefetch Execution: ${row.ExecutableName} (RunCount=${row.RunCount || '1'}${row.Hash ? `, Hash=${row.Hash}` : ''})`;
            const mitre = inferMitre(summary);
            if (!mitre.tactics.length) mitre.tactics.push('Execution');
            events.push({
                epochMs: ts.epochMs,
                tsIso: ts.iso,
                artifactType: 'prefetch',
                sourceFile: base,
                severity: 'medium',
                host: '',
                summary,
                mitreTechniques: mitre.techniques,
                mitreTactics: mitre.tactics,
            });
        }
        return { events, anomalies };
    }

    // 3. LECmd (LNK Shortcut CSV)
    if ('LocalPath' in row && ('SourceCreated' in row || 'TargetCreated' in row)) {
        const ts = parseForensicTimestamp(row.SourceCreated || row.TargetModified || row.TargetCreated);
        if (ts) {
            const summary = `LNK Access: ${row.LocalPath}${row.Arguments ? ` ${row.Arguments}` : ''} (from ${row.SourceFile || base})`;
            const mitre = inferMitre(summary);
            if (!mitre.tactics.length) mitre.tactics.push('Initial Access');
            events.push({
                epochMs: ts.epochMs,
                tsIso: ts.iso,
                artifactType: 'lnk',
                sourceFile: base,
                severity: 'info',
                host: '',
                summary,
                mitreTechniques: mitre.techniques,
                mitreTactics: mitre.tactics,
            });
        }
        return { events, anomalies };
    }

    // 4. AmcacheParser / AppCompatCacheParser (Shimcache)
    if (('SHA1' in row && 'FullPath' in row) || ('ControlSet' in row && 'Path' in row && 'LastModifiedTimeUTC' in row)) {
        const ts = parseForensicTimestamp(row.FileKeyLastWriteTimestamp || row.LastModifiedTimeUTC || row.Created);
        const p = row.FullPath || row.Path || '';
        if (ts && p) {
            const kind = 'SHA1' in row ? 'amcache' : 'shimcache';
            const summary = `${kind === 'amcache' ? 'Amcache' : 'Shimcache'}: ${p}${row.SHA1 ? ` (SHA1=${row.SHA1})` : ''}`;
            const mitre = inferMitre(summary);
            if (!mitre.tactics.length) mitre.tactics.push('Execution');
            events.push({
                epochMs: ts.epochMs,
                tsIso: ts.iso,
                artifactType: kind,
                sourceFile: base,
                severity: 'info',
                host: '',
                summary,
                mitreTechniques: mitre.techniques,
                mitreTactics: mitre.tactics,
            });
        }
        return { events, anomalies };
    }

    // 5. Hayabusa / EvtxECmd / Chainsaw / Zircolite / Generic Timestamped Log
    const rawTs = row.Timestamp ?? row.TimeCreated ?? row.timestamp ?? row.SystemTime ?? row['@timestamp'] ?? row.Date ?? row.time ?? '';
    const ts = parseForensicTimestamp(rawTs);
    if (!ts) return { events, anomalies };

    const eventId = String(row.EventID ?? row.EventId ?? row.event_id ?? '').trim();
    const title = row.RuleTitle ?? row.MapDescription ?? row.title ?? row.name ?? row.Channel ?? '';
    const details = row.Details ?? row.PayloadData1 ?? row.CommandLine ?? row.message ?? row.summary ?? '';
    const host = String(row.Computer ?? row.Hostname ?? row.host ?? '').trim();
    const explicitTags = [row.MitreTags, row.MitreTactics, Array.isArray(row.tags) ? row.tags.join(',') : row.tags].filter(Boolean).join(' ');
    const summary = [
        eventId ? `EventID=${eventId}` : '',
        title ? String(title).trim() : '',
        details ? String(details).trim().slice(0, 220) : '',
    ].filter(Boolean).join(' · ');

    const mitre = inferMitre(summary, explicitTags);
    const sev = normalizeSeverityLevel(row.Level ?? row.level ?? (mitre.techniques.length ? 'medium' : 'info'));

    if (eventId === '1102' || eventId === '104') {
        anomalies.push({
            kind: 'EVENT_LOG_CLEARED',
            tsIso: ts.iso,
            sourceFile: base,
            target: host || 'Windows Event Log',
            detail: `检测到事件日志清空记录（EventID ${eventId}）：${summary}（T1070.001）`,
        });
    } else if (eventId === '4616') {
        anomalies.push({
            kind: 'SYSTEM_CLOCK_CHANGED',
            tsIso: ts.iso,
            sourceFile: base,
            target: host || 'System Clock',
            detail: `检测到系统时间修改记录（EventID 4616）：${summary}（T1070.006）`,
        });
    }

    events.push({
        epochMs: ts.epochMs,
        tsIso: ts.iso,
        artifactType: 'evtx_or_alert',
        sourceFile: base,
        severity: (eventId === '1102' || eventId === '104' || eventId === '4616') ? 'high' : sev,
        host,
        summary: summary || JSON.stringify(row).slice(0, 220),
        mitreTechniques: mitre.techniques,
        mitreTactics: mitre.tactics,
    });
    return { events, anomalies };
}

function collectInputFiles(target) {
    const resolved = path.resolve(target);
    if (!fs.existsSync(resolved)) throw new Error(`路径不存在：${resolved}`);
    const st = fs.statSync(resolved);
    if (st.isFile()) return [resolved];

    const out = [];
    const walk = (dir, depth) => {
        if (depth > 3 || out.length >= 60) return;
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
            if (out.length >= 60) break;
            if (e.name === 'node_modules' || e.name === '.git') continue;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
                if (e.name === '.solo-index') {
                    const db = path.join(full, 'case-index.db');
                    if (fs.existsSync(db)) out.push(db);
                } else {
                    walk(full, depth + 1);
                }
            } else if (/\.(?:csv|jsonl|ndjson|json)$/i.test(e.name) || e.name === 'case-index.db') {
                // 跳过非时间线元数据小配置
                if (/^(?:package(?:-lock)?|tsconfig|crs-candidates|coc-ledger)\.json$/i.test(e.name)) continue;
                if (fs.statSync(full).size <= 25 * 1024 * 1024) {
                    out.push(full);
                }
            }
        }
    };
    walk(resolved, 0);
    return out;
}

function loadEventsFromCaseIndexDb(dbPath, limit = 1500) {
    const events = [];
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
        const rows = db.prepare(`SELECT app, category, actor, ts, content FROM records WHERE ts IS NOT NULL AND ts != '' ORDER BY ts ASC LIMIT ?`).all(limit);
        for (const r of rows) {
            const parsed = parseForensicTimestamp(r.ts);
            if (!parsed) continue;
            const summary = `[${r.app || 'artifact'}/${r.category || 'record'}]${r.actor ? ` ${r.actor}:` : ''} ${String(r.content ?? '').replace(/\s+/g, ' ').slice(0, 200)}`;
            const mitre = inferMitre(summary);
            events.push({
                epochMs: parsed.epochMs,
                tsIso: parsed.iso,
                artifactType: `db:${r.app || 'record'}`,
                sourceFile: 'case-index.db',
                severity: mitre.techniques.length ? 'medium' : 'info',
                host: r.actor || '',
                summary,
                mitreTechniques: mitre.techniques,
                mitreTactics: mitre.tactics,
            });
        }
    } catch { }
    finally {
        db.close();
    }
    return events;
}

/**
 * 跨证据源聚合超级时间线、识别反取证异常（Timestomping / 清日志）并自动聚类攻击突破窗口（Pivot Clusters）。
 */
export function correlateForensicTimeline(target, { windowSeconds = 300, maxEvents = 120, from = '', to = '' } = {}) {
    const files = collectInputFiles(target);
    const allEvents = [];
    const allAnomalies = [];
    const ingestedSources = [];

    const fromBound = from ? parseForensicTimestamp(from)?.epochMs ?? null : null;
    const toBound = to ? parseForensicTimestamp(to)?.epochMs ?? null : null;

    for (const file of files) {
        if (file.endsWith('case-index.db')) {
            const dbEvs = loadEventsFromCaseIndexDb(file);
            if (dbEvs.length) {
                allEvents.push(...dbEvs);
                ingestedSources.push({ file: path.basename(file), count: dbEvs.length });
            }
            continue;
        }
        let raw = '';
        try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
        let rows = [];
        if (/\.csv$/i.test(file)) {
            rows = parseCsvRows(raw, 4000);
        } else if (/\.(?:jsonl|ndjson)$/i.test(file)) {
            rows = raw.split(/\r?\n/).filter(l => l.trim()).slice(0, 4000).flatMap(l => {
                try { return [JSON.parse(l)]; } catch { return []; }
            });
        } else if (/\.json$/i.test(file)) {
            try {
                const parsed = JSON.parse(raw);
                rows = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.events) ? parsed.events : (Array.isArray(parsed?.results) ? parsed.results : []));
            } catch { rows = []; }
        }
        let fileCount = 0;
        for (const r of rows) {
            if (!r || typeof r !== 'object') continue;
            const { events, anomalies } = normalizeRecordFromRow(r, file);
            if (events.length) {
                allEvents.push(...events);
                fileCount += events.length;
            }
            if (anomalies.length) allAnomalies.push(...anomalies);
        }
        if (fileCount > 0 || allAnomalies.length > 0) {
            ingestedSources.push({ file: path.basename(file), count: fileCount });
        }
    }

    const filtered = allEvents
        .filter(ev => (fromBound === null || ev.epochMs >= fromBound) && (toBound === null || ev.epochMs <= toBound))
        .sort((a, b) => a.epochMs - b.epochMs);

    // 滑动时间窗聚类：找出短时间内跨 >=2 类证据源或命中 >=1 项高危/ATT&CK 技术的攻击爆发链
    const winMs = Math.max(10, Number(windowSeconds) || 300) * 1000;
    const pivotClusters = [];
    let idx = 0;
    while (idx < filtered.length) {
        const startEv = filtered[idx];
        let endIdx = idx;
        while (endIdx + 1 < filtered.length && filtered[endIdx + 1].epochMs - startEv.epochMs <= winMs) {
            endIdx++;
        }
        const slice = filtered.slice(idx, endIdx + 1);
        const artifactSet = new Set(slice.map(x => x.artifactType));
        const techSet = new Set(slice.flatMap(x => x.mitreTechniques));
        const tacticSet = new Set(slice.flatMap(x => x.mitreTactics));
        const hasHigh = slice.some(x => x.severity === 'high');
        if ((artifactSet.size >= 2 && (techSet.size >= 1 || slice.length >= 3)) || techSet.size >= 2 || hasHigh) {
            const orderedTactics = [...tacticSet].sort((a, b) => (TACTIC_STAGE_ORDER[a] ?? 99) - (TACTIC_STAGE_ORDER[b] ?? 99));
            pivotClusters.push({
                startIso: slice[0].tsIso,
                endIso: slice[slice.length - 1].tsIso,
                eventCount: slice.length,
                artifactTypes: [...artifactSet],
                mitreTactics: orderedTactics,
                mitreTechniques: [...techSet],
                highlights: slice.slice(0, 6).map(e => `[${e.tsIso} · ${e.artifactType}] ${e.summary}`),
            });
            idx = endIdx + 1;
        } else {
            idx++;
        }
    }

    const mitreMatrix = [...new Set(filtered.flatMap(e => e.mitreTechniques))];
    return {
        ingestedSources,
        totalEvents: filtered.length,
        anomalies: allAnomalies.slice(0, 40),
        pivotClusters: pivotClusters.slice(0, 20),
        mitreTechniques: mitreMatrix,
        timeline: filtered.slice(0, Math.max(1, Math.min(500, Number(maxEvents) || 120))),
    };
}

export function formatCorrelatedTimelineReport(result) {
    const lines = [
        `多源电子取证超级时间线与攻击链关联报告（共摄入 ${result.ingestedSources.length} 个证据源，归一化 ${result.totalEvents} 条 UTC 事件）`,
        result.ingestedSources.length
            ? `- 证据源：${result.ingestedSources.map(s => `${s.file}(${s.count})`).join(', ')}`
            : '- 证据源：(未发现可解析的 CSV/JSONL/JSON 或 case-index.db)',
        result.mitreTechniques.length
            ? `- 命中的 MITRE ATT&CK 技术：${result.mitreTechniques.join(', ')}`
            : '- 命中的 MITRE ATT&CK 技术：(无显式高危规则命中)',
    ];

    if (result.anomalies.length) {
        lines.push('', `⚠️ 反取证与时间异常告警（${result.anomalies.length} 项）：`);
        for (const a of result.anomalies) {
            lines.push(`- [${a.kind}] ${a.tsIso ? `${a.tsIso} · ` : ''}${a.target} — ${a.detail}`);
        }
    }

    if (result.pivotClusters.length) {
        lines.push('', `🔗 跨证据攻击链爆发窗口（Pivot Clusters，共 ${result.pivotClusters.length} 段）：`);
        result.pivotClusters.forEach((c, i) => {
            lines.push(`${i + 1}. ${c.startIso} ~ ${c.endIso}（${c.eventCount} 条事件 · 跨源: ${c.artifactTypes.join('+')} · 战术链: ${c.mitreTactics.join(' → ') || 'Multi-Artifact'} · ATT&CK: ${c.mitreTechniques.join(', ') || '-'}）`);
            for (const h of c.highlights) {
                lines.push(`   - ${h}`);
            }
        });
    }

    if (result.timeline.length) {
        lines.push('', `🕒 统一 UTC 超级时间线明细（前 ${result.timeline.length} 条）：`);
        for (const ev of result.timeline) {
            const tag = ev.mitreTechniques.length ? ` [${ev.mitreTechniques.join(',')}]` : '';
            lines.push(`- ${ev.tsIso} | ${ev.artifactType} | ${ev.summary}${tag}`);
        }
    }

    return lines.join('\n');
}
