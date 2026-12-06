// 工作流运行前检查（后端入口）：桌面渲染层的那份纯实现原样共享，保证预览与启动同一套规则；
// 这里再补「报告模板必须强制选择」的注册表与启动前校验，供工程型 / 报告类工作流与 FGS 运行共用。
//
// 模板约定：内置 tpl-pentest-html、tpl-redteam-html、tpl-web-audit-html、tpl-ir-html；
// 自定义模板用 registerReportTemplate 注册，外部报告中心可用 setReportTemplateValidator 注入自己的校验器
// （内置校验永远先跑，校验器只能进一步收紧，不能放行未知模板）。
export { workflowPreflight, workflowInputValue, assertWorkflowPreflight } from '../desktop/renderer/src/workflow-preflight.js';
import { workflowPreflight as basePreflight } from '../desktop/renderer/src/workflow-preflight.js';

export const BUILTIN_REPORT_TEMPLATE_IDS = Object.freeze([
    'tpl-pentest-html',
    'tpl-redteam-html',
    'tpl-web-audit-html',
    'tpl-ir-html',
]);

export const BUILTIN_REPORT_TEMPLATES = Object.freeze([
    Object.freeze({
        id: 'tpl-pentest-html', name: 'Web 渗透测试报告（HTML）', kind: 'pentest', scope: 'report', builtin: true,
        description: '外部授权渗透：范围与 RoE、攻击面、逐条发现（含一键复现脚本）、修复建议与复测结论。',
        sections: Object.freeze(['范围与授权', '攻击面与入口', '发现与复现', '风险定级', '修复与复测']),
    }),
    Object.freeze({
        id: 'tpl-redteam-html', name: '红队攻防演练报告（HTML）', kind: 'redteam', scope: 'engineering', builtin: true,
        description: '攻防演练 / 批量打点：时间线、打点与横向路径、权限与凭据、蓝队可见性、处置建议。',
        sections: Object.freeze(['演练范围与规则', '打点与时间线', '横向与权限', '蓝队可见性', '处置建议']),
    }),
    Object.freeze({
        id: 'tpl-web-audit-html', name: 'Web 业务安全审计报告（HTML）', kind: 'web-audit', scope: 'report', builtin: true,
        description: '白盒 / 灰盒业务建模与代码审计：路由鉴权矩阵、Source→Sink 链路、业务影响与修复优先级。',
        sections: Object.freeze(['业务与数据流建模', '鉴权矩阵', 'Source→Sink 链路', '业务影响', '修复优先级']),
    }),
    Object.freeze({
        id: 'tpl-ir-html', name: '应急响应报告（HTML）', kind: 'ir', scope: 'report', builtin: true,
        description: '自动化应急响应：检材与保管链、时间线、IOC、遏制与根除、恢复与复盘。',
        sections: Object.freeze(['检材与保管链', '时间线与影响面', 'IOC 与 ATT&CK', '遏制与根除', '恢复与复盘']),
    }),
]);

const TEMPLATE_ID_RE = /^tpl-[A-Za-z0-9][A-Za-z0-9-]{0,60}$/;
const REPORT_SCOPES = new Set(['engineering', 'report']);
const MAX_TEMPLATES = 200;

/** 默认要求报告模板的内置工作流：工程交付 / 报告中心会产出 HTML 报告的模板。 */
export const REPORT_CENTRIC_WORKFLOW_IDS = Object.freeze([
    'web-pentest-ctf', 'awd-attack-defense', 'binary-pwn-reverse', 'code-security-audit',
    'agentic-mcp-security-audit', 'sbom-supply-chain-audit', 'ad-attack-path-audit', 'aixcc-crs-loop',
    'incident-response', 'ir-live-triage', 'ir-detection-rules',
    'server-forensics', 'disk-forensics', 'memory-forensics', 'traffic-analysis', 'mobile-forensics',
    'apk-malware-reverse', 'data-crypto-forensics', 'dfir-competition', 'dfir-supertimeline', 'forensics',
    'sentinel-web-pentest', 'sentinel-attack-defense', 'sentinel-auto-ir', 'sentinel-business-model', 'sentinel-vuln-repro',
]);

const customTemplates = new Map();
let externalValidator = null;

const cleanText = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

function normalizeTemplate(template, { builtin = false } = {}) {
    if (!template || typeof template !== 'object' || Array.isArray(template)) throw new Error('报告模板必须是对象');
    const id = cleanText(template.id, 80);
    if (!TEMPLATE_ID_RE.test(id)) throw new Error(`报告模板 ID 必须以 tpl- 开头且只含字母、数字、-：${JSON.stringify(id.slice(0, 60))}`);
    const name = cleanText(template.name, 120);
    if (!name) throw new Error('报告模板缺少名称');
    const scope = REPORT_SCOPES.has(template.scope) ? template.scope : 'report';
    const sections = (Array.isArray(template.sections) ? template.sections : [])
        .map(item => cleanText(item, 120)).filter(Boolean).slice(0, 40);
    const workflowIds = (Array.isArray(template.workflowIds) ? template.workflowIds : [])
        .map(item => cleanText(item, 120)).filter(Boolean).slice(0, 50);
    return Object.freeze({
        id,
        name,
        kind: cleanText(template.kind, 40) || 'custom',
        scope,
        builtin,
        description: cleanText(template.description, 600),
        sections: Object.freeze(sections),
        workflowIds: Object.freeze(workflowIds),
    });
}

export function listReportTemplates() {
    return [...BUILTIN_REPORT_TEMPLATES.map(template => ({ ...template, sections: [...template.sections], workflowIds: [...(template.workflowIds ?? [])] })),
        ...[...customTemplates.values()].map(template => ({ ...template, sections: [...template.sections], workflowIds: [...template.workflowIds] }))];
}

export function getReportTemplate(id) {
    const key = typeof id === 'string' ? id.trim() : '';
    if (!key) return null;
    const found = BUILTIN_REPORT_TEMPLATES.find(template => template.id === key) ?? customTemplates.get(key);
    return found ? { ...found, sections: [...found.sections], workflowIds: [...(found.workflowIds ?? [])] } : null;
}

/** 注册自定义报告模板（内置 ID 不可覆盖）。返回注册后的快照。 */
export function registerReportTemplate(template, { replace = false } = {}) {
    const normalized = normalizeTemplate(template);
    if (BUILTIN_REPORT_TEMPLATE_IDS.includes(normalized.id)) throw new Error(`内置报告模板不可覆盖：${normalized.id}`);
    if (customTemplates.has(normalized.id) && !replace) throw new Error(`报告模板已存在：${normalized.id}`);
    if (customTemplates.size >= MAX_TEMPLATES && !customTemplates.has(normalized.id)) throw new Error(`自定义报告模板最多 ${MAX_TEMPLATES} 个`);
    customTemplates.set(normalized.id, normalized);
    return { ...normalized };
}

export function unregisterReportTemplate(id) {
    return customTemplates.delete(typeof id === 'string' ? id.trim() : '');
}

/**
 * 注入外部模板校验器（例如报告中心的 sentinel-report-templates.js）：
 * 入参 (id, template)，返回 true / false / { ok, reason }；抛错视为校验失败。
 * 传 null 撤销。返回之前的校验器，便于接线时保存与恢复。
 */
export function setReportTemplateValidator(validator) {
    if (validator !== null && typeof validator !== 'function') throw new Error('外部模板校验器必须是函数或 null');
    const previous = externalValidator;
    externalValidator = validator;
    return previous;
}

export function getReportTemplateValidator() {
    return externalValidator;
}

/** 只读校验：未知 ID、外部校验器拒绝都返回 ok:false 与可读原因。 */
export function validateReportTemplateId(id) {
    const key = typeof id === 'string' ? id.trim() : '';
    if (!key) return { ok: false, id: '', reason: '未选择报告模板' };
    const template = getReportTemplate(key);
    if (!template) {
        return { ok: false, id: key, reason: `报告模板「${key}」不存在；可选：${BUILTIN_REPORT_TEMPLATE_IDS.join('、')}` };
    }
    if (!TEMPLATE_ID_RE.test(key)) return { ok: false, id: key, reason: `报告模板 ID 不合法：${key}` };
    if (externalValidator) {
        let verdict;
        try {
            verdict = externalValidator(key, template);
        }
        catch (error) {
            return { ok: false, id: key, reason: `外部模板校验失败：${error?.message ?? error}` };
        }
        if (verdict === false) return { ok: false, id: key, reason: `外部校验器拒绝报告模板「${key}」` };
        if (verdict && typeof verdict === 'object' && verdict.ok === false) {
            return { ok: false, id: key, reason: cleanText(verdict.reason, 400) || `外部校验器拒绝报告模板「${key}」` };
        }
    }
    return { ok: true, id: key, template };
}

/** 这个工作流是否属于「工程型 / 报告类」：只有它们才强制先选报告模板。
 *  权威信号是工作流自己的元数据（requiresReportTemplate / reportTemplate.required /
 *  必填的 reportTemplateId 输入）；REPORT_CENTRIC_WORKFLOW_IDS 只作为产品侧接线时的
 *  建议清单（reportCentric），不会被自动当成强制——否则没接模板参数的老工作流会直接起不来。 */
export function reportTemplateRequirement(workflow) {
    const wf = workflow && typeof workflow === 'object' ? workflow : {};
    const meta = wf.reportTemplate && typeof wf.reportTemplate === 'object' ? wf.reportTemplate : null;
    const id = typeof wf.id === 'string' ? wf.id : '';
    const inputRequires = Array.isArray(wf.inputs)
        && wf.inputs.some(input => input?.name === 'reportTemplateId' && input?.required === true && wf.requiresReportTemplate !== false);
    const required = wf.requiresReportTemplate === true || meta?.required === true
        || (inputRequires && wf.requiresReportTemplate !== false);
    const recommendedCandidate = cleanText(meta?.recommended ?? meta?.defaultTemplateId, 80);
    const recommended = recommendedCandidate && getReportTemplate(recommendedCandidate) ? recommendedCandidate : BUILTIN_REPORT_TEMPLATE_IDS[0];
    const scope = REPORT_SCOPES.has(meta?.scope) ? meta.scope
        : wf.category === 'coding' || id === 'verified-change' ? 'engineering' : 'report';
    return {
        required,
        scope,
        recommended,
        workflowId: id,
        reportCentric: REPORT_CENTRIC_WORKFLOW_IDS.includes(id),
        templates: listReportTemplates(),
    };
}

function selectedTemplateId(inputs) {
    if (!inputs || typeof inputs !== 'object') return '';
    if (!Object.hasOwn(inputs, 'reportTemplateId')) return '';
    const value = Object.getOwnPropertyDescriptor(inputs, 'reportTemplateId')?.value;
    return typeof value === 'string' ? value.trim() : '';
}

function reportTemplateError(message, { requirement, workflow, selected = '' } = {}) {
    const ids = requirement?.templates?.map(template => template.id) ?? [...BUILTIN_REPORT_TEMPLATE_IDS];
    const labels = (requirement?.templates ?? []).map(template => `${template.id}（${template.name}）`);
    const error = new Error(`${message}\n可选报告模板：${labels.length ? labels.join('、') : ids.join('、')}\n修复：在运行输入里填 reportTemplateId${requirement?.recommended ? `（推荐 ${requirement.recommended}）` : ''}，或在报告中心选好模板后再运行。`);
    error.code = 'WORKFLOW_REPORT_TEMPLATE';
    error.workflowId = workflow?.id ?? requirement?.workflowId ?? '';
    error.templates = ids;
    error.recommended = requirement?.recommended ?? '';
    error.selected = selected;
    return error;
}

/**
 * 启动前解析并校验报告模板。
 * - 未打标的工作流：不强制（旧模板零变更）；
 * - 显式传了非法 ID：一律拒绝，避免「看起来选了模板」；
 * - 工程型 / 报告类未选模板：抛 WORKFLOW_REPORT_TEMPLATE，带可选模板列表与修复提示。
 */
export function assertReportTemplateSelected(workflow, inputs, opts = {}) {
    const requirement = reportTemplateRequirement(workflow);
    const provided = opts.reportTemplateId !== undefined && opts.reportTemplateId !== null
        ? String(opts.reportTemplateId).trim()
        : selectedTemplateId(inputs);
    if (provided) {
        const verdict = validateReportTemplateId(provided);
        if (!verdict.ok) throw reportTemplateError(`报告模板不可用：${verdict.reason}`, { requirement, workflow, selected: provided });
        return { required: requirement.required, id: verdict.id, template: verdict.template, recommended: requirement.recommended };
    }
    if (!requirement.required) return { required: false, id: '', template: null, recommended: requirement.recommended };
    throw reportTemplateError(`运行「${workflow?.name || workflow?.id || '该工作流'}」必须先选择有效的报告模板`, { requirement, workflow });
}

/** 预览用：不抛错，把模板问题作为 error issue 返回，界面可以一次列全。 */
export function workflowPreflightWithReport(workflow, inputs, opts = {}) {
    const report = basePreflight(workflow, inputs);
    let template;
    try {
        template = assertReportTemplateSelected(workflow, inputs, opts);
    }
    catch (error) {
        template = { ok: false, required: true, id: '', reason: error.message, code: error.code ?? 'WORKFLOW_REPORT_TEMPLATE' };
    }
    const issues = [...report.issues];
    if (template.ok === false) {
        issues.push({ severity: 'error', code: 'report-template', message: template.reason, workflowId: workflow?.id ?? '' });
    }
    return { ...report, ok: report.ok && template.ok !== false, issues, reportTemplate: template };
}

/** 真正的启动入口：先跑共享预检（保持原错误码 WORKFLOW_PREFLIGHT），再校验报告模板。 */
export function assertWorkflowPreflightForRun(workflow, inputs, opts = {}) {
    const report = basePreflight(workflow, inputs);
    if (!report.ok) {
        const error = new Error(`工作流运行前检查未通过：\n${report.issues.filter(issue => issue.severity === 'error').map(issue => issue.message).join('\n')}`);
        error.code = 'WORKFLOW_PREFLIGHT';
        throw error;
    }
    const template = assertReportTemplateSelected(workflow, inputs, opts);
    return { ...report, reportTemplate: template };
}

/** 给预设 / 产品接线用：给一个工作流打上「必须选报告模板」的元数据（不修改原对象）。 */
export function markWorkflowReportTemplate(workflow, { required = true, recommended = BUILTIN_REPORT_TEMPLATE_IDS[0], scope = 'report' } = {}) {
    if (!workflow || typeof workflow !== 'object') throw new Error('无效的工作流');
    if (!getReportTemplate(recommended)) throw new Error(`未知的报告模板：${recommended}`);
    return {
        ...workflow,
        ...(required ? { requiresReportTemplate: true } : {}),
        reportTemplate: { required, recommended, scope: REPORT_SCOPES.has(scope) ? scope : 'report' },
    };
}

/** 测试 / 接线重置：只清自定义模板与外部校验器，内置模板永远在。 */
export function resetReportTemplates() {
    customTemplates.clear();
    externalValidator = null;
}
