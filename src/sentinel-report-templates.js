import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveSoloHome } from './solo-home.js';

export const DEFAULT_REPORT_TEMPLATES = Object.freeze([
    { id: 'tpl-pentest-html', name: '渗透测试交付报告', kind: 'pentest', category: 'pentest', accent: '#1d7a5a', description: '覆盖测试范围、风险概览、漏洞详情、一键复现脚本与修复建议。', sections: ['执行摘要', '测试范围与方法', '高危发现与复现路径', '修复优先级建议'], fields: [{ name: 'client', label: '委托方' }, { name: 'reportNo', label: '报告编号' }, { name: 'classification', label: '密级' }], requiredFields: ['title', 'target', 'summary', 'findings'] },
    { id: 'tpl-redteam-html', name: '红队攻防演练报告', kind: 'redteam', category: 'redteam', accent: '#b93842', description: '呈现攻击路径、突破点、横向链路、演练目标与检测建议。', sections: ['演练背景与目标', '攻击路径时间线', '关键突破与凭据链', '防御加固与检测建议'], fields: [{ name: 'client', label: '演练单位' }, { name: 'reportNo', label: '演练编号' }, { name: 'classification', label: '密级' }], requiredFields: ['title', 'scenario', 'summary', 'findings'] },
    { id: 'tpl-web-audit-html', name: 'Web 代码与安全审计报告', kind: 'web-audit', category: 'web-audit', accent: '#1d4ed8', description: '展示接口攻击面、鉴权边界、源码定位与修复方案。', sections: ['审计对象与基线', '核心接口与鉴权模型', '漏洞源码定位与 PoC', '代码修复方案'], fields: [{ name: 'client', label: '项目团队' }, { name: 'reportNo', label: '审计编号' }, { name: 'classification', label: '密级' }], requiredFields: ['title', 'target', 'summary', 'findings'] },
    { id: 'tpl-ir-html', name: '安全事件应急响应报告', kind: 'incident-response', category: 'ir', accent: '#a16207', description: '串联事件时间线、指标、遏制根除与复盘动作。', sections: ['事件概述与定级', '入侵时间线与指标', '遏制与根除记录', '恢复验证与防复发措施'], fields: [{ name: 'client', label: '受影响业务' }, { name: 'reportNo', label: '事件编号' }, { name: 'classification', label: '密级' }], requiredFields: ['title', 'incident', 'summary', 'timeline'] },
]);

const TEMPLATE_BY_ID = new Map(DEFAULT_REPORT_TEMPLATES.map(t => [t.id, t]));
const hasValue = value => value !== undefined && value !== null && (typeof value !== 'string' || value.trim() !== '') && (!Array.isArray(value) || value.length > 0);

export function listReportTemplates() { return DEFAULT_REPORT_TEMPLATES.map(x => ({ ...x, requiredFields: [...x.requiredFields] })); }
export const getReportTemplates = listReportTemplates;

export function validateReportTemplate({ templateId, report } = {}) {
    const template = TEMPLATE_BY_ID.get(String(templateId ?? ''));
    const errors = [];
    if (!template) errors.push('必须选择有效的报告模板');
    if (report !== undefined && (!report || typeof report !== 'object' || Array.isArray(report))) errors.push('报告内容必须是对象');
    if (template && report && typeof report === 'object' && !Array.isArray(report)) {
        for (const field of template.requiredFields) if (!hasValue(report[field])) errors.push(`缺少必填字段：${field}`);
    }
    return { valid: errors.length === 0, templateId: template?.id ?? null, errors };
}
export const validateTemplate = validateReportTemplate;

export function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function textBlock(value) {
    if (Array.isArray(value)) return value.map(textBlock).join('\n');
    if (value && typeof value === 'object') return Object.entries(value).map(([key, val]) => `${key}: ${textBlock(val)}`).join('\n');
    return String(value ?? '');
}

function findingsHtml(findings = []) {
    const rows = (Array.isArray(findings) ? findings : [findings]).map((finding, index) => {
        const item = finding && typeof finding === 'object' ? finding : { description: finding };
        const title = item.title ?? item.name ?? `发现 ${index + 1}`;
        const fields = Object.entries(item).filter(([key]) => key !== 'title' && key !== 'name')
            .map(([key, value]) => `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(textBlock(value))}</dd>`).join('');
        return `<article class="finding"><h3>${escapeHtml(title)}</h3><dl>${fields || `<dd>${escapeHtml(textBlock(finding))}</dd>`}</dl></article>`;
    }).join('\n');
    return rows || '<p class="muted">暂无发现。</p>';
}

function listHtml(items = []) {
    const rows = (Array.isArray(items) ? items : [items]).map(item => `<li>${escapeHtml(textBlock(item))}</li>`).join('');
    return rows ? `<ul>${rows}</ul>` : '<p class="muted">暂无记录。</p>';
}

function markdownHtml(markdown) {
    const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let inCode = false, inList = false;
    const closeList = () => { if (inList) { out.push('</ul>'); inList = false; } };
    for (const line of lines) {
        if (line.trim().startsWith('```')) { closeList(); out.push(inCode ? '</code></pre>' : '<pre><code>'); inCode = !inCode; continue; }
        if (inCode) { out.push(`${escapeHtml(line)}\n`); continue; }
        const trimmed = line.trim();
        if (!trimmed) { closeList(); continue; }
        const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
        if (heading) { closeList(); const n = heading[1].length; out.push(`<h${n}>${escapeHtml(heading[2])}</h${n}>`); continue; }
        const list = trimmed.match(/^[-*]\s+(.+)$/);
        if (list) { if (!inList) { out.push('<ul>'); inList = true; } out.push(`<li>${escapeHtml(list[1])}</li>`); continue; }
        closeList(); out.push(`<p>${escapeHtml(trimmed)}</p>`);
    }
    closeList(); if (inCode) out.push('</code></pre>');
    return out.join('\n') || '<p>暂无正文内容。</p>';
}

function reportSections(report, kind) {
    const blocks = [];
    const add = (title, body) => blocks.push(`<section><h2>${escapeHtml(title)}</h2>${body}</section>`);
    add('摘要', `<p class="pre">${escapeHtml(report.summary)}</p>`);
    if (report.target) add('目标与范围', `<p class="pre">${escapeHtml(textBlock(report.target))}</p>`);
    if (report.scenario) add('演练场景', `<p class="pre">${escapeHtml(textBlock(report.scenario))}</p>`);
    if (report.incident) add('事件概况', `<p class="pre">${escapeHtml(textBlock(report.incident))}</p>`);
    if (report.findings) add(kind === 'redteam' ? '演练发现' : '安全发现', findingsHtml(report.findings));
    if (report.timeline) add('事件时间线', listHtml(report.timeline));
    if (report.evidence) add('证据', listHtml(report.evidence));
    if (report.recommendations) add('处置建议', listHtml(report.recommendations));
    if (report.appendix) add('附录', `<p class="pre">${escapeHtml(textBlock(report.appendix))}</p>`);
    if (report.markdown) add('报告正文', markdownHtml(report.markdown));
    if (report.fields && typeof report.fields === 'object') {
        const fields = Object.entries(report.fields).filter(([, value]) => hasValue(value));
        if (fields.length) add('报告字段', `<dl>${fields.map(([key, value]) => `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(textBlock(value))}</dd>`).join('')}</dl>`);
    }
    return blocks.join('\n');
}

export function renderReportHtml(input = {}) {
    const { templateId, report } = input;
    const check = validateReportTemplate({ templateId, report });
    if (!check.valid) throw new Error(check.errors.join('；'));
    const template = TEMPLATE_BY_ID.get(templateId);
    const data = report ?? {
        title: input.title || template.name, project: input.project || '当前工作区',
        markdown: input.markdown || '', fields: input.fields || {}, summary: input.summary || '',
        target: input.target || '', findings: input.findings, scenario: input.scenario, incident: input.incident, timeline: input.timeline,
    };
    const title = escapeHtml(data.title || template.name);
    const subtitle = escapeHtml(data.project ?? data.target ?? data.incident ?? template.name);
    return `<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>
:root{color-scheme:light;--ink:#152438;--muted:#536579;--line:#d8e0e8;--brand:#165d9c;--paper:#f3f6fa}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif}.sheet{max-width:1000px;margin:36px auto;padding:54px 64px;background:#fff;border:1px solid var(--line);box-shadow:0 10px 40px #1d35571a}header{padding:0 0 24px;border-bottom:3px solid var(--brand)}h1{margin:0;font-size:2.1rem}header p,.muted{color:var(--muted)}section{margin:30px 0}h2{font-size:1.2rem;color:var(--brand);border-bottom:1px solid var(--line);padding-bottom:8px}.pre{white-space:pre-wrap;overflow-wrap:anywhere}.finding{padding:14px 18px;margin:14px 0;border:1px solid var(--line);border-radius:8px}.finding h3{margin:0 0 8px}dl{display:grid;grid-template-columns:150px 1fr;gap:4px 12px;margin:0}dt{color:var(--muted);font-weight:600}dd{margin:0;overflow-wrap:anywhere}ul{padding-left:22px}footer{margin-top:42px;padding-top:14px;border-top:1px solid var(--line);color:var(--muted);font-size:.85rem}@media(max-width:700px){.sheet{margin:0;padding:24px 18px;border:0}dl{grid-template-columns:1fr}}
</style></head><body><main class="sheet"><header><h1>${title}</h1><p>${subtitle}</p><p>模板：${escapeHtml(template.name)}　·　生成时间：${new Date().toISOString()}</p></header>${reportSections(data, template.kind)}<footer>由 Solo 本机报告模板生成。请在授权范围内使用并按需核验报告内容。</footer></main></body></html>`;
}
export const renderHtml = renderReportHtml;

export function exportReportHtml(input, { home } = {}) {
    const html = renderReportHtml(input);
    const report = input.report ?? input;
    const slug = String(report.title || input.templateId).normalize('NFKD').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'report';
    const id = crypto.randomUUID().slice(0, 8);
    const baseHome = typeof home === 'string' && home.trim() ? home : resolveSoloHome();
    const directory = path.join(baseHome, 'sentinel', 'reports');
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `${new Date().toISOString().replace(/[:.]/g, '-')}-${slug}-${id}.html`);
    fs.writeFileSync(file, html, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return { path: file, file, bytes: Buffer.byteLength(html), templateId: input.templateId, html };
}
