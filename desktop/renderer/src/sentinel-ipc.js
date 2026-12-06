/**
 * 全链哨兵 v2.3.7 渲染层共享 IPC 适配、强校验与安全降级工具。
 * 全部经由既有 window.solo.invoke(method, payload) 通信，不修改 preload.cjs。
 */
import { call } from './api.js';

export const SENTINEL_METHODS = Object.freeze({
    trafficList: 'sentinel.traffic.list',
    trafficDetail: 'sentinel.traffic.detail',
    trafficSearch: 'sentinel.traffic.search',
    trafficExport: 'sentinel.traffic.export',
    mitmGetConfig: 'sentinel.mitm.getConfig',
    mitmSaveConfig: 'sentinel.mitm.saveConfig',
    mitmStart: 'sentinel.mitm.start',
    mitmStop: 'sentinel.mitm.stop',
    mitmStatus: 'sentinel.mitm.status',
    reportListTemplates: 'sentinel.report.listTemplates',
    reportValidateTemplate: 'sentinel.report.validateTemplate',
    reportRenderHtml: 'sentinel.report.renderHtml',
    reportExport: 'sentinel.report.export',
    vulnList: 'sentinel.vuln.list',
    vulnSubmit: 'sentinel.vuln.submit',
    vulnReview: 'sentinel.vuln.review',
    vulnRank: 'sentinel.vuln.rank',
    vulnGetNotifyConfig: 'sentinel.vuln.getNotifyConfig',
    vulnSaveNotifyConfig: 'sentinel.vuln.saveNotifyConfig',
    worklinkList: 'sentinel.worklink.list',
    worklinkResolve: 'sentinel.worklink.resolve',
    modelTest: 'sentinel.model.test',
});

export const DEFAULT_REPORT_TEMPLATES = Object.freeze([
    {
        id: 'tpl-pentest-html',
        name: '渗透测试交付报告',
        kind: 'html',
        builtin: true,
        category: 'pentest',
        accent: '#1d7a5a',
        description: '覆盖测试范围、风险概览、漏洞详情、一键复现脚本与修复建议的标准交付模板。',
        sections: ['执行摘要', '测试范围与方法', '高危发现与复现路径', '修复优先级建议'],
        fields: [
            { name: 'client', label: '委托方', placeholder: '例如：安全研发中心' },
            { name: 'reportNo', label: '报告编号', placeholder: '例如：PT-2026-001' },
            { name: 'classification', label: '密级', placeholder: '例如：内部受控' },
        ],
    },
    {
        id: 'tpl-redteam-html',
        name: '红队攻防演练报告',
        kind: 'html',
        builtin: true,
        category: 'redteam',
        accent: '#b93842',
        description: '面向红队实战演练，聚焦攻击路径、突破点、横向移动链路、目标达成与蓝队检测改进。',
        sections: ['演练背景与目标', '攻击路径时间线', '关键突破与凭据链', '防御加固与检测建议'],
        fields: [
            { name: 'client', label: '演练单位', placeholder: '例如：企业安全运营部' },
            { name: 'reportNo', label: '演练编号', placeholder: '例如：RT-2026-009' },
            { name: 'classification', label: '密级', placeholder: '例如：机密' },
        ],
    },
    {
        id: 'tpl-web-audit-html',
        name: 'Web 代码与安全审计报告',
        kind: 'html',
        builtin: true,
        category: 'web-audit',
        accent: '#1d4ed8',
        description: '面向白盒/灰盒 Web 审计，结构化展示接口攻击面、鉴权边界、源码定位与补丁对比。',
        sections: ['审计对象与基线', '核心接口与鉴权模型', '漏洞源码定位与 PoC', '代码修复方案'],
        fields: [
            { name: 'client', label: '项目团队', placeholder: '例如：核心网关组' },
            { name: 'reportNo', label: '审计编号', placeholder: '例如：WA-2026-014' },
            { name: 'classification', label: '密级', placeholder: '例如：内部' },
        ],
    },
    {
        id: 'tpl-ir-html',
        name: '安全事件应急响应报告',
        kind: 'html',
        builtin: true,
        category: 'ir',
        accent: '#a16207',
        description: '遵循 NIST SP 800-61，串联事件时间线、IOC 指标、遏制根除动作与长效复盘。',
        sections: ['事件概述与定级', '入侵时间线与 IOC', '遏制与根除记录', '恢复验证与防复发措施'],
        fields: [
            { name: 'client', label: '受影响业务', placeholder: '例如：生产认证集群' },
            { name: 'reportNo', label: '事件编号', placeholder: '例如：IR-2026-003' },
            { name: 'classification', label: '密级', placeholder: '例如：受限' },
        ],
    },
]);

export const DEFAULT_MITM_CONFIG = Object.freeze({
    enabled: false,
    listenHost: '127.0.0.1',
    listenPort: 8888,
    hostFilters: [],
    filterStatic: true,
    certInstalled: false,
    caFingerprint: '',
    caPath: '',
    downstream: {
        enabled: false,
        url: '',
        bypassRules: ['localhost', '127.0.0.1', '*.local'],
        username: '',
        hasPassword: false,
    },
    replaydUrl: '',
});

export const DEFAULT_NOTIFY_CONFIG = Object.freeze({
    enabled: false,
    notifyAfterReview: true,
    requirePoc: true,
    minSeverity: 'high',
    cooldownSeconds: 300,
    channels: {
        dingtalk: { enabled: false, webhook: '', secret: '', keyword: '' },
        feishu: { enabled: false, webhook: '', secret: '', keyword: '' },
        wecom: { enabled: false, webhook: '' },
        webhook: { enabled: false, url: '' },
    },
});

const UNAVAILABLE_RE = /(unknown method|no handler|not implemented|unsupported method|method not found|ipc.*not.*registered|未知方法|不支持的方法|未注册|未实现|暂未就绪|不可用|window\.solo)/i;

export function isMethodUnavailableError(err) {
    const msg = String(err?.message ?? err ?? '');
    return UNAVAILABLE_RE.test(msg);
}

/**
 * 统一调用哨兵 IPC，并在后端尚未注册时优雅降级，确保 0 运行时未捕获异常。
 */
export async function safeSentinelCall(invoke, method, payload = {}, fallbackData = null) {
    const fn = typeof invoke === 'function' ? invoke : call;
    try {
        if (fn === call && (typeof window === 'undefined' || typeof window?.solo?.invoke !== 'function')) {
            return { ok: false, unavailable: true, error: '当前环境未挂载桌面 IPC 通道（已切换降级预览模式）', data: fallbackData };
        }
        const data = await fn(method, payload);
        return { ok: true, unavailable: false, error: '', data };
    }
    catch (err) {
        const msg = String(err?.message ?? err ?? '请求失败');
        const unavailable = isMethodUnavailableError(err);
        return {
            ok: false,
            unavailable,
            error: unavailable ? `后端接口 ${method} 尚未就绪，已启用本地降级视图。` : msg,
            rawError: msg,
            data: fallbackData,
        };
    }
}

export function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    })[ch]);
}

export function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n < 1024) return `${Math.round(n)} B`;
    if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KiB`;
    if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
    return `${(n / 1024 ** 3).toFixed(2)} GiB`;
}

export function formatTime(ts) {
    if (!ts) return '—';
    const d = typeof ts === 'number' ? new Date(ts) : new Date(String(ts));
    if (Number.isNaN(d.getTime())) return String(ts);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function parseMultilineList(text) {
    return String(text ?? '')
        .split(/[\r\n,]+/)
        .map(s => s.trim())
        .filter(Boolean);
}

// ───────────────────────── 数据归一化（兼容前后端多种返回形态） ─────────────────────────

export function normalizeTrafficList(raw) {
    if (!raw) return { items: [], total: 0, storageBytes: 0, state: 'idle' };
    if (Array.isArray(raw)) return { items: raw, total: raw.length, storageBytes: 0, state: 'running' };
    const items = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.flows) ? raw.flows : Array.isArray(raw.records) ? raw.records : [];
    return {
        items,
        total: raw.total != null && raw.total !== '' && Number.isFinite(Number(raw.total)) ? Number(raw.total) : items.length,
        storageBytes: Number(raw.storageBytes ?? raw.storage?.usedBytes ?? 0) || 0,
        state: String(raw.state || (items.length ? 'running' : 'idle')),
    };
}

export function normalizeMitmConfig(raw) {
    const src = raw && typeof raw === 'object' ? (raw.config && typeof raw.config === 'object' ? raw.config : raw) : {};
    const ds = src.downstream && typeof src.downstream === 'object' ? src.downstream : {};
    const hostFilters = Array.isArray(src.hostFilters)
        ? src.hostFilters
        : Array.isArray(src.hosts)
            ? src.hosts
            : typeof src.hostFilter === 'string'
                ? parseMultilineList(src.hostFilter)
                : [];
    const bypassRaw = ds.bypassRules ?? ds.bypass ?? src.downstreamBypass ?? DEFAULT_MITM_CONFIG.downstream.bypassRules;
    const bypassRules = Array.isArray(bypassRaw) ? bypassRaw : parseMultilineList(bypassRaw);
    return {
        enabled: Boolean(src.enabled ?? src.running ?? false),
        listenHost: String(src.listenHost || src.host || '127.0.0.1'),
        listenPort: Number(src.listenPort ?? src.port ?? 8888) || 8888,
        hostFilters,
        filterStatic: src.filterStatic !== undefined ? Boolean(src.filterStatic) : true,
        certInstalled: Boolean(src.certInstalled ?? src.caInstalled ?? false),
        caFingerprint: String(src.caFingerprint || src.fingerprint || ''),
        caPath: String(src.caPath || src.certPath || ''),
        downstream: {
            enabled: Boolean(ds.enabled ?? src.downstreamEnabled ?? false),
            url: String(ds.url ?? src.downstreamUrl ?? ''),
            bypassRules,
            username: String(ds.username ?? ''),
            hasPassword: Boolean(ds.hasPassword ?? false),
        },
        replaydUrl: String(src.replaydUrl ?? ds.replaydUrl ?? ''),
    };
}

export function normalizeReportTemplates(raw) {
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.templates) ? raw.templates : Array.isArray(raw?.items) ? raw.items : [];
    const merged = new Map();
    for (const tpl of DEFAULT_REPORT_TEMPLATES) {
        merged.set(tpl.id, { ...tpl });
    }
    for (const item of arr) {
        if (!item || typeof item !== 'object' || !item.id) continue;
        const id = String(item.id);
        const base = merged.get(id) ?? {};
        merged.set(id, {
            ...base,
            ...item,
            id,
            name: String(item.name || base.name || id),
            kind: item.kind === 'markdown' ? 'markdown' : 'html',
            description: String(item.description || base.description || '已注册报告模板'),
            sections: Array.isArray(item.sections) ? item.sections : (base.sections ?? []),
            fields: Array.isArray(item.fields) ? item.fields : (base.fields ?? []),
        });
    }
    return [...merged.values()];
}

export function normalizeVulnList(raw) {
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : Array.isArray(raw?.vulns) ? raw.vulns : Array.isArray(raw?.ranked) ? raw.ranked : [];
    return arr.map((item, idx) => {
        const rawCvss = item.cvss ?? item.cvssScore;
        const rawScore = item.score ?? item.rankScore;
        const rawRank = item.rank;
        return {
            id: String(item.id || `vuln-${idx + 1}`),
            title: String(item.title || '未命名漏洞'),
            target: String(item.target || item.asset || '—'),
            severity: normalizeSeverity(item.severity),
            cvss: rawCvss != null && rawCvss !== '' && Number.isFinite(Number(rawCvss)) ? Number(rawCvss) : 0,
            status: String(item.status || item.reviewStatus || 'pending'),
            description: String(item.description || item.summary || ''),
            pocScript: String(item.pocScript ?? item.poc?.script ?? ''),
            pocFilename: String(item.pocFilename ?? item.poc?.filename ?? 'poc.py'),
            pocCommand: String(item.pocCommand ?? item.poc?.command ?? ''),
            pocOutput: String(item.pocOutput ?? item.poc?.output ?? ''),
            score: rawScore != null && rawScore !== '' && Number.isFinite(Number(rawScore)) ? Number(rawScore) : null,
            rank: rawRank != null && rawRank !== '' && Number.isFinite(Number(rawRank)) && Number(rawRank) > 0 ? Number(rawRank) : null,
            reviewNote: String(item.reviewNote ?? item.review?.reason ?? ''),
            updatedAt: item.updatedAt ?? item.createdAt ?? '',
        };
    });
}

export function normalizeSeverity(sev) {
    const s = String(sev || '').trim().toLowerCase();
    if (['critical', 'high', 'medium', 'low', 'info'].includes(s)) return s;
    if (s === '严重') return 'critical';
    if (s === '高危') return 'high';
    if (s === '中危') return 'medium';
    if (s === '低危') return 'low';
    return 'medium';
}

export function normalizeWorkLinks(raw) {
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : Array.isArray(raw?.links) ? raw.links : Array.isArray(raw?.workLinks) ? raw.workLinks : [];
    return arr.map((item, idx) => ({
        workLinkId: String(item.workLinkId ?? item.id ?? `wl-${idx + 1}`),
        engineeringRunId: String(item.engineeringRunId ?? item.engineId ?? item.runId ?? ''),
        taskId: String(item.taskId ?? item.sessionId ?? ''),
        title: String(item.title ?? item.name ?? item.workLinkId ?? `工程链路 #${idx + 1}`),
        status: String(item.status ?? item.state ?? 'watching'),
        intent: String(item.intent ?? item.goal ?? ''),
        updatedAt: item.updatedAt ?? '',
        nodes: Array.isArray(item.nodes) ? item.nodes : [],
    }));
}

// ───────────────────────── 前端核心业务强校验 ─────────────────────────

export function validateReportTemplateSelection(templateId, templates = DEFAULT_REPORT_TEMPLATES) {
    const id = String(templateId ?? '').trim();
    if (!id) {
        return { ok: false, reason: '必须先选择一个报告模板才能运行报告中心或启动工程。' };
    }
    if (Array.isArray(templates) && templates.length > 0 && !templates.some(t => t.id === id)) {
        return { ok: false, reason: `所选模板「${id}」不在可用模板列表中，请重新选择。` };
    }
    return { ok: true, reason: '', templateId: id };
}

export function validateMitmConfigInput(cfg) {
    const errors = [];
    const host = String(cfg?.listenHost ?? '').trim();
    if (!host) errors.push('监听地址不能为空（建议 127.0.0.1 或 0.0.0.0）。');
    const port = Number(cfg?.listenPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        errors.push('监听端口必须为 1–65535 的整数。');
    }
    const ds = cfg?.downstream ?? {};
    if (ds.enabled) {
        const url = String(ds.url ?? '').trim();
        if (!url) {
            errors.push('已启用下游代理时，必须填写下游代理 URL（例如 http://127.0.0.1:8080）。');
        }
        else if (!/^(https?|socks5h?):\/\/[^\s/$.?#].[^\s]*$/i.test(url)) {
            errors.push('下游代理 URL 格式无效，仅支持 http://、https://、socks5:// 或 socks5h:// 协议。');
        }
    }
    const replaydUrl = String(cfg?.replaydUrl ?? '').trim();
    if (replaydUrl && !/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(replaydUrl)) {
        errors.push('外部 replayd 地址必须是有效的 http:// 或 https:// URL。');
    }
    return { ok: errors.length === 0, errors };
}

export function validateVulnSubmission(draft) {
    const errors = [];
    const title = String(draft?.title ?? '').trim();
    const pocScript = String(draft?.pocScript ?? '').trim();
    const severity = normalizeSeverity(draft?.severity);
    const cvss = Number(draft?.cvss ?? 0);
    if (!title) errors.push('请填写漏洞标题。');
    if (!Number.isFinite(cvss) || cvss < 0 || cvss > 10) errors.push('CVSS 分数须在 0.0 到 10.0 之间。');
    if (!pocScript) errors.push('上报漏洞必须携带一键复现脚本（pocScript 不能为空）。');
    const filename = String(draft?.pocFilename ?? 'poc.py').trim();
    if (filename && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(filename)) {
        errors.push('复现脚本文件名仅允许字母、数字、点、下划线和短横线。');
    }
    return {
        ok: errors.length === 0,
        errors,
        normalized: {
            id: draft?.id ? String(draft.id) : undefined,
            title,
            target: String(draft?.target ?? '').trim(),
            severity,
            cvss: Number.isFinite(cvss) ? Number(cvss.toFixed(1)) : 0,
            description: String(draft?.description ?? '').trim(),
            pocScript: String(draft?.pocScript ?? ''),
            pocFilename: filename || 'poc.py',
            pocCommand: String(draft?.pocCommand ?? '').trim(),
            pocOutput: String(draft?.pocOutput ?? '').trim(),
        },
    };
}

const SEV_WEIGHT = { critical: 42, high: 32, medium: 20, low: 10, info: 4 };
const STATUS_BONUS = { confirmed: 12, fixed: 6, pending: 4, dubious: -10, false_positive: -30 };

export function computeVulnRanking(items) {
    const list = normalizeVulnList(items);
    const scored = list.map(v => {
        if (v.score !== null && v.rank !== null) return v;
        const sevScore = SEV_WEIGHT[v.severity] ?? 15;
        const cvssScore = Math.max(0, Math.min(10, Number(v.cvss) || 0)) * 4;
        const pocBonus = v.pocScript.trim() ? 10 : -15;
        const statusBonus = STATUS_BONUS[v.status] ?? 0;
        const total = Math.max(0, Math.min(100, Math.round((sevScore + cvssScore + pocBonus + statusBonus) * 10) / 10));
        return { ...v, score: v.score !== null ? v.score : total };
    });
    scored.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || (b.cvss ?? 0) - (a.cvss ?? 0));
    return scored.map((v, i) => ({ ...v, rank: v.rank ?? (i + 1) }));
}

// ───────────────────────── 安全 HTML 沙箱渲染（本地兜底） ─────────────────────────

function safeMarkdownToHtml(markdown) {
    const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let inCode = false;
    let inList = false;
    const closeList = () => { if (inList) { out.push('</ul>'); inList = false; } };
    for (const line of lines) {
        if (line.trim().startsWith('```')) {
            closeList();
            if (!inCode) { out.push('<pre><code>'); inCode = true; }
            else { out.push('</code></pre>'); inCode = false; }
            continue;
        }
        if (inCode) {
            out.push(`${escapeHtml(line)}\n`);
            continue;
        }
        const trimmed = line.trim();
        if (!trimmed) { closeList(); continue; }
        const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
        if (hMatch) {
            closeList();
            const lvl = hMatch[1].length;
            out.push(`<h${lvl}>${escapeHtml(hMatch[2])}</h${lvl}>`);
            continue;
        }
        const liMatch = trimmed.match(/^[-*]\s+(.+)$/);
        if (liMatch) {
            if (!inList) { out.push('<ul>'); inList = true; }
            out.push(`<li>${escapeHtml(liMatch[1])}</li>`);
            continue;
        }
        closeList();
        out.push(`<p>${escapeHtml(trimmed)}</p>`);
    }
    if (inCode) out.push('</code></pre>');
    closeList();
    return out.join('\n') || '<p>暂无正文内容。</p>';
}

export function renderLocalSandboxHtml({ template, title, project, markdown, fields = {}, createdAt } = {}) {
    const tpl = template || DEFAULT_REPORT_TEMPLATES[0];
    const accent = /^#[0-9a-f]{6}$/i.test(String(tpl.accent || '')) ? tpl.accent : '#1d7a5a';
    const safeTitle = escapeHtml(title || `${tpl.name} · 预览`);
    const safeProject = escapeHtml(project || '当前工作区');
    const safeTime = escapeHtml(formatTime(createdAt || Date.now()));
    const safeFields = (tpl.fields || []).map(f => {
        const val = String(fields?.[f.name] ?? '').trim() || '—';
        return `<tr><th>${escapeHtml(f.label || f.name)}</th><td>${escapeHtml(val)}</td></tr>`;
    }).join('');
    const sectionsNav = (tpl.sections || []).map(s => `<li>${escapeHtml(typeof s === 'string' ? s : s.name)}</li>`).join('');
    const bodyHtml = safeMarkdownToHtml(markdown || (tpl.sections || []).map(s => `## ${typeof s === 'string' ? s : s.name}\n- 待补充本章节核验记录与证据摘要。`).join('\n\n'));
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
<style>
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px 16px 48px; background: #f3f5f8; color: #191a1d; font: 14.5px/1.7 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
.report { max-width: 820px; margin: 0 auto; padding: 36px 44px; background: #ffffff; border: 1px solid #dfe5ec; border-radius: 8px; }
.head { padding-bottom: 18px; margin-bottom: 20px; border-bottom: 2px solid ${accent}; }
.kicker { font: 600 11px/1.2 ui-monospace, Menlo, Consolas, monospace; letter-spacing: 0.1em; text-transform: uppercase; color: ${accent}; }
.head h1 { margin: 6px 0 8px; font-size: 24px; line-height: 1.3; }
.meta { margin: 0; color: #535762; font-size: 12.5px; }
.fields { width: 100%; margin: 16px 0 22px; border-collapse: collapse; font-size: 13px; }
.fields th, .fields td { padding: 7px 10px; border: 1px solid #e4e8ee; text-align: left; }
.fields th { width: 140px; background: #f7f9fb; color: #535762; font-weight: 600; }
.toc { padding: 12px 16px; margin-bottom: 22px; background: #f7f9fb; border: 1px solid #e4e8ee; border-radius: 6px; }
.toc h2 { margin: 0 0 6px; font-size: 13.5px; color: #191a1d; }
.toc ul { margin: 0; padding-left: 18px; font-size: 13px; color: #3a3d45; }
.content h1, .content h2 { margin: 24px 0 10px; padding-bottom: 5px; border-bottom: 1px solid #e4e8ee; font-size: 18px; }
.content h3, .content h4 { margin: 18px 0 8px; font-size: 15px; }
.content p { margin: 0 0 10px; }
.content ul { margin: 0 0 12px; padding-left: 20px; }
.content pre { padding: 12px 14px; background: #f5f7fa; border: 1px solid #dfe5ec; border-radius: 6px; overflow-x: auto; font: 12.5px/1.55 ui-monospace, Menlo, Consolas, monospace; }
</style>
</head>
<body>
<article class="report">
<header class="head">
  <div class="kicker">FULL-CHAIN SENTINEL · ${escapeHtml(tpl.id)}</div>
  <h1>${safeTitle}</h1>
  <p class="meta">模板：${escapeHtml(tpl.name)} · 项目：${safeProject} · 生成时间：${safeTime}</p>
</header>
${safeFields ? `<table class="fields">${safeFields}</table>` : ''}
${sectionsNav ? `<nav class="toc"><h2>模板章节大纲</h2><ul>${sectionsNav}</ul></nav>` : ''}
<main class="content">${bodyHtml}</main>
</article>
</body>
</html>`;
}

// ───────────────────────── 安全纯 DOM PoC 脚本高亮 ─────────────────────────

const POC_TOKEN_RE = /(#.*$|\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:import|from|def|class|return|if|elif|else|for|while|try|except|with|as|async|await|const|let|var|function|curl|python3?|bash|sh|export|set|echo|requests|urllib|http|https|GET|POST|PUT|DELETE)\b|\$[A-Za-z_][A-Za-z0-9_]*|\b\d+(?:\.\d+)?\b)/gm;

/**
 * 纯 DOM 词法着色（绝不使用 innerHTML，彻底免疫 XSS）。
 */
export function buildHighlightedPocFragment(doc, code) {
    const frag = doc.createElement('code');
    const text = String(code ?? '');
    let last = 0;
    for (const m of text.matchAll(POC_TOKEN_RE)) {
        const idx = m.index ?? 0;
        if (idx > last) frag.appendChild(doc.createTextNode(text.slice(last, idx)));
        const tok = m[0];
        let cls = 'sn-hl-kw';
        if (tok.startsWith('#') || tok.startsWith('//')) cls = 'sn-hl-com';
        else if (tok.startsWith('"') || tok.startsWith("'")) cls = 'sn-hl-str';
        else if (tok.startsWith('$')) cls = 'sn-hl-var';
        else if (/^\d/.test(tok)) cls = 'sn-hl-num';
        const span = doc.createElement('span');
        span.className = cls;
        span.textContent = tok;
        frag.appendChild(span);
        last = idx + tok.length;
    }
    if (last < text.length) frag.appendChild(doc.createTextNode(text.slice(last)));
    return frag;
}

export function normalizeModelTestResult(raw, elapsedMs, fallbackChannel = 'sentinel.model.test (通用 SDK)') {
    if (!raw || typeof raw !== 'object') {
        return { ok: false, ms: elapsedMs, channel: fallbackChannel, message: '未收到有效测试响应', detail: '' };
    }
    const ok = Boolean(raw.ok);
    const rawMs = raw.ms ?? raw.latencyMs ?? raw.durationMs;
    const ms = rawMs != null && rawMs !== '' && Number.isFinite(Number(rawMs)) ? Number(rawMs) : elapsedMs;
    const channel = String(raw.sdkChannel ?? raw.channel ?? raw.sdk ?? raw.transport ?? fallbackChannel);
    const message = String(raw.message ?? raw.reply ?? (ok ? '连接成功，模型响应正常' : raw.error ?? '模型连通性测试失败'));
    const detailParts = [
        raw.status != null ? `HTTP ${raw.status}` : '',
        raw.model ? `模型: ${raw.model}` : '',
        raw.detail ? String(raw.detail) : (!ok && raw.error && raw.error !== message ? String(raw.error) : ''),
    ].filter(Boolean);
    return {
        ok,
        ms,
        channel,
        message,
        detail: detailParts.join(' · '),
    };
}
