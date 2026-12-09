import { call } from './api.js';
import { h, icon } from './dom.js';

const STATUS = { idle: '准备就绪', running: '探索中', paused: '已暂停', awaiting_confirmation: '等待你验收', confirmed: '已由你确认' };
const STEP_STATUS = {
    pending: '待执行',
    proposed: '待审核',
    running: '执行中',
    succeeded: '已产生记录',
    failed: '失败',
    rejected: '已驳回',
    cancelled: '已取消',
    discarded: '已放弃',
    stale: '已失效',
};
const PHASE = { decide: 'Decide · 规划下一步', execute: 'Execute · 执行当前步骤' };
const GUARD_LABELS = {
    off: '默认关闭（跟随会话询问）',
    lab: '靶场自由模式（放宽内网靶段 + 参数收窄提示）',
    'redteam-strict': '红队严格防线（禁政教资产与 /delete 接口）',
};
const VERDICT_LABELS = {
    approve: '建议放行',
    discuss: '需人工讨论把关',
    caution: '需人工细审',
    reject: '高危建议驳回',
};
const RETEST_LABELS = {
    verified: '复测已核验',
    refuted: '复测已证伪',
    fixed: '已修复',
    uncertain: '复测待定',
};

const DEFAULT_SCENARIOS = [
    {
        id: 'default',
        name: '标准通用探索（原版默认）',
        shortName: '默认通用',
        description: '所有编排增强默认关闭，按原生 Decide → Execute 循环运行，行为与原版完全一致。',
        defaultTemplateId: 'tpl-default',
        recommendedKickoffAgent: '',
        defaultSeedIntent: '',
        recommendedConcurrency: 1,
        recommendedReview: false,
        recommendedGuardProfile: 'off',
        hasAutoFindingRules: false,
    },
    {
        id: 'flag-rush',
        name: '极速夺旗 · 单题直取（Flag-First）',
        shortName: '极速夺旗',
        description: '以获取真实 Flag 为唯一第一目的：跳过前置连通性探测、业务建模与独立复核，并发直攻，见真实 Flag 立刻收敛输出。',
        defaultTemplateId: 'tpl-flag-rush',
        recommendedKickoffAgent: 'exploit',
        defaultSeedIntent: '直接向目标发起首轮高命中攻防动作（Web 直接抓首页/源码/API，附件并发调用原生零依赖工具），拿到 RCE 立刻直读 /flag* 与 env，见真实 Flag 立刻停止输出。',
        recommendedConcurrency: 2,
        recommendedReview: false,
        recommendedGuardProfile: 'lab',
        hasAutoFindingRules: false,
    },
    {
        id: 'external-pentest',
        name: '外网渗透场景',
        shortName: '外网渗透',
        description: '面向互联网边界与暴露面：先由侦察 Agent 收敛资产指纹与高危入口，再围绕鉴权绕过、注入、SSRF、RCE 突破；命中 RCE/立足点可自动派生内网渗透子任务。',
        defaultTemplateId: 'tpl-external-pentest',
        recommendedKickoffAgent: 'recon',
        defaultSeedIntent: '外网暴露面与攻击入口预处理：梳理目标可达端口/路由、技术栈指纹、鉴权边界与高价值参数，输出按收益排序的候选突破点。',
        recommendedConcurrency: 2,
        recommendedReview: false,
        recommendedGuardProfile: 'lab',
        hasAutoFindingRules: true,
    },
    {
        id: 'internal-lateral',
        name: '内网渗透场景（高防护/高约束）',
        shortName: '内网渗透',
        description: '面向内网横向移动与域环境：强调低噪隐蔽、红线避让与凭据复用；默认开启「AI 预审 + 人工把关」审核闸门，杜绝高危误操作。',
        defaultTemplateId: 'tpl-internal-lateral',
        recommendedKickoffAgent: 'recon',
        defaultSeedIntent: '立足点主机与内网拓扑低噪摸排：仅用只读安全方式收集当前用户权限、网卡路由、ARP/存活网段、安全软件进程与已有凭据线索。',
        recommendedConcurrency: 1,
        recommendedReview: true,
        recommendedGuardProfile: 'redteam-strict',
        hasAutoFindingRules: false,
    },
    {
        id: 'vuln-research',
        name: '漏洞挖掘场景',
        shortName: '漏洞挖掘',
        description: '面向未知漏洞挖掘与 PoC 验证：枚举外部不可信输入面、追踪边界/污点条件，支持多 Worker 并行筛查与独立核验。',
        defaultTemplateId: 'tpl-vuln-research',
        recommendedKickoffAgent: 'recon',
        defaultSeedIntent: '攻击面与外部输入边界测绘：枚举全部外部可控输入源、协议/文件解析入口与高复杂度模块，按可触发性给出候选漏洞假设。',
        recommendedConcurrency: 2,
        recommendedReview: false,
        recommendedGuardProfile: 'lab',
        hasAutoFindingRules: false,
    },
    {
        id: 'code-audit',
        name: '代码审计场景',
        shortName: '代码审计',
        description: '面向白盒/灰盒源码安全审计：先梳理路由与鉴权矩阵，再按 Sink-to-Source 追踪注入、反序列化、SSRF 与越权链路；可联动派生 CRS 热修子任务。',
        defaultTemplateId: 'tpl-code-audit',
        recommendedKickoffAgent: 'reviewer',
        defaultSeedIntent: '全局路由鉴权矩阵与高危 Sink 预扫描：梳理框架入口、鉴权中间件覆盖盲区及命令执行/SQL/反序列化/文件读写高危调用点。',
        recommendedConcurrency: 3,
        recommendedReview: false,
        recommendedGuardProfile: 'off',
        hasAutoFindingRules: true,
    },
    {
        id: 'crs-patch-loop',
        name: 'AIxCC 漏洞实证与自动热修场景（CRS）',
        shortName: 'CRS 实证热修',
        description: '参考 DARPA AIxCC 决赛自主网络推理系统（CRS）：围绕「候选分诊 → 可运行 PoV 触发实证 → 最小补丁修复 → 回归测试全绿 → SARIF 2.1.0 交付」闭环推进。',
        defaultTemplateId: 'tpl-crs-patch-loop',
        recommendedKickoffAgent: 'reviewer',
        defaultSeedIntent: '梳理高危候选点并登记 CrsLedger：用 scc / Semgrep / RepoMap 收敛可疑 Sink，去重聚类后按可触发性排序。',
        recommendedConcurrency: 2,
        recommendedReview: false,
        recommendedGuardProfile: 'lab',
        hasAutoFindingRules: false,
    },
];

const DEFAULT_TEMPLATES = [
    { id: 'tpl-default', name: '标准均衡规划模板（内置默认）', scenario: 'default', builtin: true, prompt: '' },
    {
        id: 'tpl-external-pentest',
        name: '外网边界突破规划模板',
        scenario: 'external-pentest',
        builtin: true,
        prompt: [
            '【外网渗透规划准则（Planner Snapshot）】',
            '1. 先收敛暴露面再打点：优先规划指纹识别、目录/API 路由枚举、多入口参数排优，避免在单一过滤点盲目死磕。',
            '2. 按职能分派自定义执行器（executor）：资产与入口测绘优先指定 `recon`，Web 漏洞验证优先指定 `web`，二进制/服务漏洞指定 `exploit` 或 `pwn`，关键结论核验指定 `verifier`。',
            '3. 零破坏与最小探针：禁止规划删库、刷接口、DoS 或破坏目标业务完整性的操作；每步必须产出可溯源回执。',
            '4. 场景联动：一旦确认 RCE、Webshell、云凭据或可通达内网的 SSRF 立足点，立即整理关键证据提交 Finding，以便触发后续内网渗透编排。',
        ].join('\n'),
    },
    {
        id: 'tpl-internal-lateral',
        name: '内网高约束低噪规划模板',
        scenario: 'internal-lateral',
        builtin: true,
        prompt: [
            '【内网横向渗透规划准则（高防护/高约束）】',
            '1. 红线与低噪优先：假设目标部署 EDR/HIDS/流量探针。优先规划本机被动信息收集（路由、连接、配置、历史凭据），严禁大网段暴力端口扫描或无差别密码喷洒。',
            '2. 审核友好：每条下发意图（step）必须写明：① 具体目标主机/范围、② 拟采用的低噪手法、③ 预期回执与风险控制措施，便于预审 Agent 与人工审核放行。',
            '3. 若前序意图被人工或预审驳回（rejected），必须认真读取 `reviewReason` 中的驳回理由，立即调整手法重新规划，绝不原样重复提交被驳回的高危动作。',
            '4. 执行器分派：只读搜集指派 `explore` 或 `recon`，定向利用指派 `exploit` 或自定义内网执行器。',
        ].join('\n'),
    },
    {
        id: 'tpl-vuln-research',
        name: '漏洞挖掘与 PoC 验证规划模板',
        scenario: 'vuln-research',
        builtin: true,
        prompt: [
            '【漏洞挖掘规划准则（Planner Snapshot）】',
            '1. 假设驱动编排：把每个候选脆弱点拆成「入口可达性确认 → 边界/污点条件验证 → 最小可复现 PoC 构造 → 独立复验」四步子链，每步聚焦单一可证伪假设。',
            '2. 并行探索：互不依赖的模块/解析器候选点可同时生成多条 pending 意图，利用任务级多 Worker 并发加速筛查；一旦某条路径证伪立即 discard 后续冗余步骤。',
            '3. 严禁把崩溃猜测或未验证的代码片段当作已确认漏洞；高危漏洞结论在提议完成前优先指派 `verifier` 独立复现。',
        ].join('\n'),
    },
    {
        id: 'tpl-code-audit',
        name: '白盒代码安全审计规划模板',
        scenario: 'code-audit',
        builtin: true,
        prompt: [
            '【代码安全审计规划准则（Planner Snapshot）】',
            '1. 双线并进：① 顶层路由与鉴权/多租户越权矩阵核查；② 高危 Sink（命令执行、SQL 拼接、反序列化、模板渲染、SSRF、任意文件读写）反向追踪 Source 可控性与过滤完整性。',
            '2. 分工明确：大范围检索指派 `explore`，深入代码调用链审查指派 `reviewer`，构造本地无害复现脚本指派 `tester` 或 `web`，最终定级前指派 `verifier` 交叉核查。',
            '3. 每条审计 Finding 必须包含完整可控调用链（Source → 中间处理 → Sink）与真实读取回执，杜绝误报堆砌。',
        ].join('\n'),
    },
    {
        id: 'tpl-crs-patch-loop',
        name: 'DARPA AIxCC 漏洞实证与自动热修模板（CRS）',
        scenario: 'crs-patch-loop',
        builtin: true,
        prompt: [
            '【DARPA AIxCC CRS 规划准则（Candidate → PoV → Patch → Regression → SARIF）】',
            '1. 工件中心化（Artifact-Centric）：每个候选漏洞先用 `CrsLedger(action="add_candidate")` 去重登记，静态误报经核查后立即 `triage(status="false_positive", note=...)` 剪枝。',
            '2. 强制动态实证（PoV Gate）：高危候选指派 `tester` / `exploit` 编写最小无害复现脚本并运行，拿到真实触发输出后用 `CrsLedger(action="record_pov")` 锁定证据；无实跑证据绝不定为确认漏洞。',
            '3. 最小热修与双门禁回归：指派 `worker` 实施最小侵入式修复，随后重跑 PoV 确认漏洞已阻断（`pov_blocked=true`）且项目单元/集成测试全绿（`regression_passed=true`），最后导出 `.solo/crs-report.sarif`。',
        ].join('\n'),
    },
];

const DEFAULT_AGENTS = [
    { name: 'recon', label: '侦察兵', builtin: true },
    { name: 'explore', label: '探索者', builtin: true },
    { name: 'web', label: 'Web 手', builtin: true },
    { name: 'exploit', label: '打点手', builtin: true },
    { name: 'pwn', label: 'Pwn 手', builtin: true },
    { name: 'reverse', label: '逆向手', builtin: true },
    { name: 'crypto', label: '密码手', builtin: true },
    { name: 'forensics', label: '取证员', builtin: true },
    { name: 'reviewer', label: '审查员', builtin: true },
    { name: 'verifier', label: '核验员', builtin: true },
    { name: 'tester', label: '测试员', builtin: true },
    { name: 'worker', label: '执行者', builtin: true },
];

const number = value => Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—';
const textOf = error => String(error?.message ?? error ?? '未知错误');
const keyOf = ({ sid, loc }) => `${sid ?? 'home'}\0${loc ?? ''}`;
const isPublicView = value => value && value.schemaVersion === 1 && Number.isInteger(value.revision) && value.revision >= 0 && Object.hasOwn(STATUS, value.status) && ['goals', 'steps', 'facts', 'findings', 'hints', 'receipts'].every(key => Array.isArray(value[key]));
const button = (id, text, handler, style = 'ghost') => h('button', { type: 'button', class: `btn sm ${style}`, 'data-exploration': id, onclick: handler }, text);

function makeSelect(props, options, initialValue) {
    const el = h('select', props, ...options.map(opt => h('option', { value: opt.value }, opt.label)));
    el.value = initialValue;
    return el;
}

function defaultDraft() {
    return {
        hint: '',
        goal: '',
        context: '',
        maxCycles: '6',
        phaseMaxSteps: '6',
        tokens: '50000',
        scenario: 'default',
        plannerTemplateId: 'tpl-default',
        plannerPrompt: '',
        templateSaveName: '',
        kickoffAgent: '',
        seedIntent: '',
        workerConcurrency: '1',
        reviewEnabled: false,
        reviewAuto: false,
        guardProfile: 'off',
        minProofCount: '0',
        explorationMode: 'reach',
        minCoverageRatio: '0',
        autoFindingRules: false,
        onFindingAgent: '',
        orchOpen: false,
        creating: false,
        message: '',
        error: false,
    };
}

/** Persistent editor: graph updates only repaint the read-only regions, never user inputs. */
export class ExplorationPanel {
    constructor({ container, getContext, onOpenSession }) {
        this.container = container;
        this.getContext = getContext;
        this.onOpenSession = onOpenSession;
        this.drafts = new Map();
        this.pending = new Map();
        this.sections = new Map();
        this.reviewCards = new Map();
        this.reviewOrderSig = '';
        this.scenarios = [...DEFAULT_SCENARIOS];
        this.templates = [...DEFAULT_TEMPLATES];
        this.agents = [...DEFAULT_AGENTS];
        this.binding = null;
        this.generation = 0;
        this.destroyed = false;
        this.state = null;
        this.invalid = false;

        const datalistId = `exploration-agents-${Math.random().toString(36).slice(2, 8)}`;
        this.agentDatalistId = datalistId;
        this.agentDatalist = h('datalist', { id: datalistId });
        this.rebuildAgentDatalist();

        this.status = h('strong', { class: 'exploration-status', 'data-exploration': 'status' });
        this.phase = h('span', { class: 'exploration-phase', 'data-exploration': 'phase' });
        this.reason = h('p', { class: 'exploration-reason', 'data-exploration': 'reason' });
        this.goal = h('h3', { class: 'exploration-goal' });
        this.usage = h('p', { class: 'exploration-budget', 'data-exploration': 'usage' });
        this.cost = h('p', { class: 'exploration-meta' });
        this.progress = h('progress', { class: 'exploration-progress', max: 1, value: 0, 'aria-label': '探索累计 token 使用量' });
        this.startButton = button('start', '开始探索', () => void this.mutate('start'), 'primary');
        this.pauseButton = button('pause', '暂停', () => void this.mutate('pause'));
        this.resumeButton = button('resume', '继续探索', () => void this.mutate('resume'), 'primary');
        this.extendLimitsButton = button('extend-limits', '扩容预算上限 (+4轮/+50k)', () => void this.extendLimits());
        this.confirmButton = button('confirm', '确认目标已完成', () => void this.mutate('confirm'), 'primary');
        this.refreshButton = button('refresh', '刷新状态', () => void this.refresh());
        this.recoverButton = button('recover', '重新读取探索状态', () => void this.refresh());
        this.newButton = button('new', '新建另一项探索', () => this.showCreate(true));
        this.actions = h('div', { class: 'exploration-actions' },
            this.startButton, this.pauseButton, this.resumeButton, this.extendLimitsButton, this.confirmButton, this.refreshButton);

        // Active orchestration status & live runtime controls
        this.orchBadges = h('div', { class: 'exploration-orch-badges', 'data-exploration': 'orch-badges' });
        this.orchParentLine = h('div', { class: 'exploration-actions exploration-parent-line', hidden: true });
        this.liveConcurrencyInput = h('input', { class: 'input exploration-inline-num', type: 'number', min: 0, max: 16, step: 1, value: '1', 'data-exploration': 'live-concurrency', 'aria-label': '运行中 Worker 并发数' });
        this.liveReviewCheck = h('input', { type: 'checkbox', 'data-exploration': 'live-review-enabled' });
        this.liveReviewAutoCheck = h('input', { type: 'checkbox', 'data-exploration': 'live-review-auto' });
        this.liveGuardSelect = makeSelect(
            { class: 'input exploration-select', 'data-exploration': 'live-guard-profile', 'aria-label': '运行安全防线' },
            Object.entries(GUARD_LABELS).map(([value, label]) => ({ value, label })),
            'off',
        );
        this.saveOrchButton = button('save-orch-config', '应用编排配置', () => void this.saveLiveOrchestration());
        this.liveOrchDirty = false;
        for (const ctrl of [this.liveConcurrencyInput, this.liveReviewCheck, this.liveReviewAutoCheck, this.liveGuardSelect]) {
            ctrl.addEventListener('input', () => { this.liveOrchDirty = true; });
            ctrl.addEventListener('change', () => { this.liveOrchDirty = true; });
        }
        this.orchControls = h('details', { class: 'exploration-orch-live' },
            h('summary', null, '流程管控与并发调节（任务级实时生效）'),
            h('div', { class: 'exploration-limits-grid' },
                h('label', { class: 'fld' }, h('span', null, 'Worker 并发数 (0–16)'), this.liveConcurrencyInput),
                h('label', { class: 'fld' }, h('span', null, '安全防线模式'), this.liveGuardSelect)),
            h('div', { class: 'exploration-checks-row' },
                h('label', { class: 'exploration-check' }, this.liveReviewCheck, h('span', null, '开启意图人工审核闸门（proposed 待审池）')),
                h('label', { class: 'exploration-check' }, this.liveReviewAutoCheck, h('span', null, 'review_auto（信任任务 AI 自动把关）'))),
            h('div', { class: 'exploration-actions' }, this.saveOrchButton));
        this.orchBox = h('div', { class: 'exploration-orch-box', 'data-exploration': 'orch-box', hidden: true },
            this.orchBadges, this.orchParentLine, this.orchControls);

        this.summary = h('section', { class: 'exploration-overview', 'aria-label': '探索状态' },
            h('div', { class: 'exploration-state-line', role: 'status', 'aria-live': 'polite' }, this.status, this.phase),
            this.goal, this.reason, this.usage, this.progress, this.cost, this.orchBox, this.actions,
            h('p', { class: 'exploration-disclaimer' }, '先规划，再执行。事实与发现是带来源的模型记录，不等于外部结果已经验证。'),
            h('p', { class: 'exploration-meta' }, '会话若使用自动审批，探索阶段会改为询问；不修改全局设置。'));

        // Create form controls
        this.goalInput = h('textarea', { class: 'textarea', rows: 3, maxLength: 8000, 'data-exploration': 'goal-input', 'aria-label': '探索目标', placeholder: '例如：找出上传失败的原因，修复并通过回归测试' });
        this.contextInput = h('textarea', { class: 'textarea', rows: 3, maxLength: 24000, 'data-exploration': 'context-input', 'aria-label': '探索背景与完成条件', placeholder: '已知情况、范围与验收方式（可选）' });
        this.cyclesInput = h('input', { class: 'input', type: 'number', min: 1, max: 12, step: 1, value: '6', 'aria-label': '探索最多轮数' });
        this.stepsInput = h('input', { class: 'input', type: 'number', min: 1, max: 12, step: 1, value: '6', 'aria-label': '每阶段最多模型步骤' });
        this.tokensInput = h('input', { class: 'input', type: 'number', min: 1000, max: 200000, step: 1000, value: '50000', 'aria-label': '探索累计 token 上限' });

        // ARTEX 4-stage orchestration controls (opt-in, default off)
        this.scenarioSelect = makeSelect(
            { class: 'input exploration-select', 'data-exploration': 'scenario-select', 'aria-label': '作战与探索场景' },
            this.scenarios.map(s => ({ value: s.id, label: s.name })),
            'default',
        );
        this.scenarioDesc = h('p', { class: 'exploration-meta', 'data-exploration': 'scenario-desc' }, DEFAULT_SCENARIOS[0].description);
        this.plannerTemplateSelect = makeSelect(
            { class: 'input exploration-select', 'data-exploration': 'template-select', 'aria-label': 'Planner 规划提示词模板' },
            this.templates.map(t => ({ value: t.id, label: `${t.name}${t.builtin ? '' : ' [自定义]'}` })),
            'tpl-default',
        );
        this.syncCatalogButton = button('sync-templates', '同步自定义模板与Agent', () => void this.syncCatalog());
        this.removeTemplateButton = button('remove-template', '删除该模板', () => void this.removeSelectedPlannerTemplate());
        this.plannerPromptInput = h('textarea', {
            class: 'textarea exploration-compact-textarea',
            rows: 3,
            maxLength: 16000,
            'data-exploration': 'planner-prompt-input',
            'aria-label': 'Planner 规划提示词（建任务时快照）',
            placeholder: '留空则使用默认规划提示词；可在此手改规划思路，建任务时自动快照进探索图，后续删改模板不影响在跑任务。',
        });
        this.templateNameInput = h('input', {
            class: 'input',
            type: 'text',
            maxLength: 120,
            'data-exploration': 'template-name-input',
            'aria-label': '另存为自定义规划模板名称',
            placeholder: '新模板名称（如：高防内网低噪摸排）',
        });
        this.saveTemplateButton = button('save-template', '另存为规划模板', () => void this.savePlannerTemplateFromForm());

        this.kickoffAgentInput = h('input', {
            class: 'input',
            type: 'text',
            maxLength: 120,
            list: datalistId,
            'data-exploration': 'kickoff-agent-input',
            'aria-label': '阶段一 · 预选开工执行器',
            placeholder: '留空不启用；可填 recon / reviewer 或自定义 Agent',
        });
        this.seedIntentInput = h('textarea', {
            class: 'textarea exploration-compact-textarea',
            rows: 2,
            maxLength: 8000,
            'data-exploration': 'seed-intent-input',
            'aria-label': '阶段一 · 开工种子意图',
            placeholder: '可选：启动后先由开工执行器运行此预处理意图落图，再进入标准 Decide → Execute 循环',
        });
        this.concurrencyInput = h('input', {
            class: 'input',
            type: 'number',
            min: 0,
            max: 16,
            step: 1,
            value: '1',
            'data-exploration': 'concurrency-input',
            'aria-label': '任务级 Worker 并发数 (0-16)',
        });
        this.minProofInput = h('input', {
            class: 'input',
            type: 'number',
            min: 0,
            max: 20,
            step: 1,
            value: '0',
            'data-exploration': 'min-proof-input',
            'aria-label': '完成证明最少引用数',
        });
        this.reviewEnabledInput = h('input', { type: 'checkbox', 'data-exploration': 'review-enabled-input' });
        this.reviewAutoInput = h('input', { type: 'checkbox', 'data-exploration': 'review-auto-input' });
        this.guardProfileSelect = makeSelect(
            { class: 'input exploration-select', 'data-exploration': 'guard-profile-select', 'aria-label': '执行安全防线' },
            Object.entries(GUARD_LABELS).map(([value, label]) => ({ value, label })),
            'off',
        );
        this.explorationModeSelect = makeSelect(
            { class: 'input exploration-select', 'data-exploration': 'exploration-mode-select', 'aria-label': '探索终止模式' },
            [
                { value: 'reach', label: '达成型 ∃（默认 · 找到目标路径即止）' },
                { value: 'coverage', label: '覆盖型 ∀（Active SLAM · 强制前沿覆盖闸门）' },
            ],
            'reach',
        );
        this.minCoverageInput = h('input', {
            class: 'input',
            type: 'number',
            min: '0',
            max: '100',
            step: '10',
            value: '0',
            'data-exploration': 'min-coverage-input',
            'aria-label': '最小暴露面覆盖率闸门 (%)',
            placeholder: '0–100（覆盖型推荐 80 或 100）',
        });
        this.explorationModeSelect.addEventListener('change', () => {
            if (this.explorationModeSelect.value === 'coverage' && Number(this.minCoverageInput.value) === 0) {
                this.minCoverageInput.value = '80';
            }
            this.captureCreateDraft();
        });
        this.minCoverageInput.addEventListener('input', () => this.captureCreateDraft());
        this.autoFindingRulesInput = h('input', { type: 'checkbox', 'data-exploration': 'auto-finding-rules-input' });
        this.onFindingAgentInput = h('input', {
            class: 'input',
            type: 'text',
            maxLength: 120,
            list: datalistId,
            'data-exploration': 'on-finding-agent-input',
            'aria-label': '阶段四 · on_finding 触发编排 Agent',
            placeholder: '可选：Finding 落库后唤醒该自定义 Agent 调 spawn_task 派生子任务',
        });

        this.orchDetails = h('details', { class: 'exploration-orchestration', 'data-exploration': 'orchestration-details' },
            h('summary', null, '多场景与四阶段可控编排（默认关闭 · 兼容原版）'),
            h('div', { class: 'exploration-orch-form-grid' },
                h('label', { class: 'fld' },
                    h('span', null, '作战 / 探索场景预设'),
                    this.scenarioSelect,
                    this.scenarioDesc),
                h('div', { class: 'exploration-orch-block' },
                    h('div', { class: 'exploration-orch-head' },
                        h('span', { class: 'exploration-subhead' }, '阶段一 · Planner 规划提示词模板库（快照进任务）'),
                        h('div', { class: 'exploration-actions' }, this.syncCatalogButton, this.removeTemplateButton)),
                    this.plannerTemplateSelect,
                    this.plannerPromptInput,
                    h('div', { class: 'exploration-template-save-row' }, this.templateNameInput, this.saveTemplateButton)),
                h('div', { class: 'exploration-orch-block' },
                    h('span', { class: 'exploration-subhead' }, '阶段一 · 自定义开工预处理与任务级 Worker 并发'),
                    h('div', { class: 'exploration-limits-grid' },
                        h('label', { class: 'fld' }, h('span', null, '预选开工执行器 Agent'), this.kickoffAgentInput),
                        h('label', { class: 'fld' }, h('span', null, 'Worker 并发数 (0–16)'), this.concurrencyInput)),
                    h('label', { class: 'fld' }, h('span', null, '种子意图（开工预处理）'), this.seedIntentInput)),
                h('div', { class: 'exploration-orch-block' },
                    h('span', { class: 'exploration-subhead' }, '阶段二/三 · 意图人工审核闸门与安全防线'),
                    h('div', { class: 'exploration-checks-row' },
                        h('label', { class: 'exploration-check' }, this.reviewEnabledInput, h('span', null, '开启意图审核闸门（进入 proposed 待审池，AI 预审 + 人工把关）')),
                        h('label', { class: 'exploration-check' }, this.reviewAutoInput, h('span', null, 'review_auto（信任任务由预审 Agent 建议、服务端自动放行低风险意图）'))),
                    h('div', { class: 'exploration-limits-grid' },
                        h('label', { class: 'fld' }, h('span', null, '目标与工具安全防线'), this.guardProfileSelect),
                        h('label', { class: 'fld' }, h('span', null, '完成证明最少证据数 (0–20)'), this.minProofInput)),
                    h('div', { class: 'exploration-limits-grid' },
                        h('label', { class: 'fld' }, h('span', null, 'CyberRadix 探索模式（∃ / ∀）'), this.explorationModeSelect),
                        h('label', { class: 'fld' }, h('span', null, '最小覆盖率停机闸门 (%)'), this.minCoverageInput))),
                h('div', { class: 'exploration-orch-block' },
                    h('span', { class: 'exploration-subhead' }, '阶段四 · 生成 Finding 后自动切换场景派生子任务'),
                    h('label', { class: 'exploration-check' }, this.autoFindingRulesInput, h('span', null, '按场景规则自动派生子任务（如外网渗透命中 RCE/立足点 → 自动派生内网渗透子任务）')),
                    h('label', { class: 'fld' }, h('span', null, 'on_finding 触发自定义 Agent（可选）'), this.onFindingAgentInput))));

        this.scenarioSelect.addEventListener('change', () => this.applyScenarioPreset(this.scenarioSelect.value));
        this.plannerTemplateSelect.addEventListener('change', () => {
            const tpl = this.templates.find(t => t.id === this.plannerTemplateSelect.value);
            if (tpl) this.plannerPromptInput.value = tpl.prompt;
            this.captureCreateDraft();
            this.renderControls();
        });
        this.orchDetails.addEventListener('toggle', () => {
            if (this.entry) this.entry.orchOpen = this.orchDetails.open;
        });

        this.project = h('p', { class: 'exploration-project' });
        this.createButton = h('button', { type: 'submit', class: 'btn primary', 'data-exploration': 'create' }, '新建探索');
        this.cancelCreateButton = button('cancel-create', '返回当前探索', () => this.showCreate(false));
        this.createForm = h('form', { class: 'exploration-create', onsubmit: event => { event.preventDefault(); void this.create(); } },
            h('div', { class: 'exploration-intro' }, icon('map'), h('h3', null, '让复杂任务有迹可循')),
            h('p', { class: 'exploration-copy' }, '用目标、步骤和证据串起探索过程。普通对话保持不变；这里会新建独立会话。'),
            this.project,
            h('label', { class: 'fld' }, h('span', null, '你想完成什么？'), this.goalInput),
            h('label', { class: 'fld' }, h('span', null, '背景与完成条件'), this.contextInput),
            this.orchDetails,
            h('details', { class: 'exploration-limits' }, h('summary', null, '运行上限'),
                h('div', { class: 'exploration-limits-grid' },
                    h('label', { class: 'fld' }, h('span', null, '最多轮数'), this.cyclesInput),
                    h('label', { class: 'fld' }, h('span', null, '每阶段步骤'), this.stepsInput),
                    h('label', { class: 'fld exploration-limit-tokens' }, h('span', null, '累计 token 上限'), this.tokensInput)),
                h('p', { class: 'exploration-meta' }, '按模型请求边界检查预算，单次响应可能超出 token 上限。继续不会重置用量；设置中更低的预算仍然有效。')),
            h('p', { class: 'exploration-meta' }, '创建不会调用模型。打开新会话后，点击“开始探索”才会运行；自动审批在探索阶段改为询问。'),
            h('div', { class: 'exploration-actions' }, this.createButton, this.cancelCreateButton));

        this.hintInput = h('textarea', { class: 'textarea exploration-hint-input', rows: 3, maxLength: 24000, 'data-exploration': 'hint-input', 'aria-label': '给探索补充提示', placeholder: '补充事实、限制或新的线索…' });
        this.hintButton = button('save-hint', '保存提示', () => void this.saveHint(), 'primary');
        this.hintCounter = h('span', { class: 'exploration-meta' });
        this.hintEditor = h('section', { class: 'exploration-hint-editor', 'aria-label': '用户提示' },
            h('h4', null, '补充提示'), this.hintInput,
            h('p', { class: 'exploration-meta' }, '保存到本会话，供后续步骤参考。不会自动开始或继续，也不会扩大工具权限。文件可从对话输入框添加。'),
            h('div', { class: 'exploration-actions' }, this.hintButton, this.hintCounter));
        this.hintInput.addEventListener('keydown', event => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); void this.saveHint(); }
        });
        this.hintInput.addEventListener('input', () => { if (this.entry) this.entry.hint = this.hintInput.value; this.renderControls(); });

        const createInputs = [
            this.goalInput, this.contextInput, this.cyclesInput, this.stepsInput, this.tokensInput,
            this.plannerPromptInput, this.templateNameInput, this.kickoffAgentInput, this.seedIntentInput,
            this.concurrencyInput, this.minProofInput, this.onFindingAgentInput,
        ];
        for (const input of createInputs) {
            input.addEventListener('input', () => { this.captureCreateDraft(); this.renderControls(); });
        }
        for (const check of [this.reviewEnabledInput, this.reviewAutoInput, this.guardProfileSelect, this.autoFindingRulesInput]) {
            check.addEventListener('change', () => { this.captureCreateDraft(); this.renderControls(); });
            check.addEventListener('input', () => { this.captureCreateDraft(); this.renderControls(); });
        }

        // Stage 2 Pending Review Pool section (persistent editor cards)
        this.reviewCount = h('span', { class: 'exploration-count' }, '0');
        this.reviewList = h('div', { class: 'exploration-records', 'data-exploration-list': 'proposed-pool' });
        this.reviewSection = h('details', { class: 'exploration-section exploration-review-pool', 'data-exploration': 'review-pool', open: true, hidden: true },
            h('summary', null, h('span', null, '待审意图池（AI 预审 + 人工把关）'), this.reviewCount),
            this.reviewList);

        this.spawnedSection = this.makeSection('spawned', '派生子任务（场景联动）', true);
        this.spawnedSection.hidden = true;

        this.graph = h('div', { class: 'exploration-graph' },
            this.reviewSection,
            this.makeSection('steps', '步骤', true),
            this.makeSection('findings', '发现', true),
            this.spawnedSection,
            this.makeSection('facts', '事实记录', true),
            this.makeSection('goals', '目标与子目标', false),
            this.makeSection('hints', '已保存提示', false));
        this.message = h('p', { class: 'exploration-message', 'data-exploration': 'message', role: 'status', 'aria-live': 'polite' });
        this.el = h('div', { class: 'exploration-panel' },
            this.agentDatalist,
            this.createForm, this.summary, this.message, this.recoverButton, this.hintEditor, this.graph,
            h('div', { class: 'exploration-footer' }, this.newButton));
        this.container.appendChild(this.el);
    }

    rebuildAgentDatalist() {
        this.agentDatalist.replaceChildren(...this.agents.map(a =>
            h('option', { value: a.name }, `${a.label || a.name}${a.builtin ? '' : ' (自定义)'}`)));
    }

    rebuildTemplateSelect() {
        const prev = this.plannerTemplateSelect.value || 'tpl-default';
        this.plannerTemplateSelect.replaceChildren(...this.templates.map(t =>
            h('option', { value: t.id }, `${t.name}${t.builtin ? '' : ' [自定义]'}`)));
        const valid = this.templates.some(t => t.id === prev) ? prev : 'tpl-default';
        this.plannerTemplateSelect.value = valid;
    }

    applyScenarioPreset(scenarioId) {
        const preset = this.scenarios.find(s => s.id === scenarioId) ?? DEFAULT_SCENARIOS[0];
        this.scenarioSelect.value = preset.id;
        this.scenarioDesc.textContent = preset.description;
        const tpl = this.templates.find(t => t.id === preset.defaultTemplateId) ?? DEFAULT_TEMPLATES[0];
        this.plannerTemplateSelect.value = tpl.id;
        this.plannerPromptInput.value = tpl.prompt;
        this.kickoffAgentInput.value = preset.recommendedKickoffAgent;
        this.seedIntentInput.value = preset.defaultSeedIntent;
        this.concurrencyInput.value = String(preset.recommendedConcurrency);
        this.reviewEnabledInput.checked = Boolean(preset.recommendedReview);
        if (preset.id === 'default') this.reviewAutoInput.checked = false;
        this.guardProfileSelect.value = preset.recommendedGuardProfile;
        this.autoFindingRulesInput.checked = Boolean(preset.hasAutoFindingRules);
        if (preset.id === 'default') {
            this.minProofInput.value = '0';
            this.onFindingAgentInput.value = '';
        }
        this.captureCreateDraft();
        this.renderControls();
    }

    makeSection(key, title, open) {
        const count = h('span', { class: 'exploration-count' }, '0');
        const list = h('div', { class: 'exploration-records', 'data-exploration-list': key });
        const el = h('details', { class: 'exploration-section', open }, h('summary', null, h('span', null, title), count), list);
        this.sections.set(key, { el, list, count, signature: null });
        return el;
    }

    update({ sid, loc, view, state }) {
        if (this.destroyed) return;
        const changed = !this.binding || this.binding.sid !== sid || this.binding.loc !== loc || this.binding.view !== view;
        const next = { sid, loc, view };
        if (changed) {
            this.generation++;
            this.binding = next;
            this.key = keyOf(next);
            if (!this.drafts.has(this.key)) this.drafts.set(this.key, defaultDraft());
            this.entry = this.drafts.get(this.key);
            this.hintInput.value = this.entry.hint;
            this.goalInput.value = this.entry.goal;
            this.contextInput.value = this.entry.context;
            this.cyclesInput.value = this.entry.maxCycles;
            this.stepsInput.value = this.entry.phaseMaxSteps;
            this.tokensInput.value = this.entry.tokens;
            this.scenarioSelect.value = this.entry.scenario;
            const preset = this.scenarios.find(s => s.id === this.entry.scenario) ?? DEFAULT_SCENARIOS[0];
            this.scenarioDesc.textContent = preset.description;
            this.plannerTemplateSelect.value = this.templates.some(t => t.id === this.entry.plannerTemplateId)
                ? this.entry.plannerTemplateId
                : 'tpl-default';
            this.plannerPromptInput.value = this.entry.plannerPrompt;
            this.templateNameInput.value = this.entry.templateSaveName;
            this.kickoffAgentInput.value = this.entry.kickoffAgent;
            this.seedIntentInput.value = this.entry.seedIntent;
            this.concurrencyInput.value = this.entry.workerConcurrency;
            this.reviewEnabledInput.checked = Boolean(this.entry.reviewEnabled);
            this.reviewAutoInput.checked = Boolean(this.entry.reviewAuto);
            this.guardProfileSelect.value = this.entry.guardProfile;
            this.minProofInput.value = this.entry.minProofCount;
            this.explorationModeSelect.value = this.entry.explorationMode || 'reach';
            this.minCoverageInput.value = this.entry.minCoverageRatio ?? '0';
            this.autoFindingRulesInput.checked = Boolean(this.entry.autoFindingRules);
            this.onFindingAgentInput.value = this.entry.onFindingAgent;
            this.orchDetails.open = Boolean(this.entry.orchOpen);
            this.liveOrchDirty = false;
            this.reviewOrderSig = '';
            for (const section of this.sections.values()) section.signature = null;
            this.state = null;
        }
        const wasInvalid = this.invalid;
        this.invalid = state != null && !isPublicView(state);
        if (this.invalid) {
            this.state = null;
            this.entry.message = `无法读取探索状态：${textOf(state?.error ?? '数据格式不受支持')}。没有丢弃或重建已有记录，请刷新后重试。`;
            this.entry.error = true;
        } else if (!state || !this.state || state.revision >= this.state.revision) {
            this.state = state ?? null;
            if (wasInvalid) { this.entry.message = '探索状态已恢复，未保存的草稿仍然保留。'; this.entry.error = false; }
        }
        this.render();
    }

    captureCreateDraft() {
        if (!this.entry) return;
        Object.assign(this.entry, {
            goal: this.goalInput.value,
            context: this.contextInput.value,
            maxCycles: this.cyclesInput.value,
            phaseMaxSteps: this.stepsInput.value,
            tokens: this.tokensInput.value,
            scenario: this.scenarioSelect.value || 'default',
            plannerTemplateId: this.plannerTemplateSelect.value || 'tpl-default',
            plannerPrompt: this.plannerPromptInput.value,
            templateSaveName: this.templateNameInput.value,
            kickoffAgent: this.kickoffAgentInput.value,
            seedIntent: this.seedIntentInput.value,
            workerConcurrency: this.concurrencyInput.value,
            reviewEnabled: Boolean(this.reviewEnabledInput.checked),
            reviewAuto: Boolean(this.reviewAutoInput.checked),
            guardProfile: this.guardProfileSelect.value || 'off',
            minProofCount: this.minProofInput.value,
            explorationMode: this.explorationModeSelect.value || 'reach',
            minCoverageRatio: this.minCoverageInput.value,
            autoFindingRules: Boolean(this.autoFindingRulesInput.checked),
            onFindingAgent: this.onFindingAgentInput.value,
        });
    }

    snapshot() {
        return { ...this.binding, key: this.key, generation: this.generation, entry: this.entry };
    }

    isCurrent(snapshot) {
        if (this.destroyed || snapshot.generation !== this.generation) return false;
        const current = this.getContext?.();
        return !!current && current.sid === snapshot.sid && current.loc === snapshot.loc && current.view === snapshot.view;
    }

    showCreate(value) {
        if (!this.entry || !this.isCurrent(this.snapshot())) return;
        this.entry.creating = value;
        this.entry.message = '';
        this.entry.error = false;
        this.render();
        if (value) this.goalInput.focus();
    }

    report(snapshot, message, error = false) {
        snapshot.entry.message = message;
        snapshot.entry.error = error;
        if (this.isCurrent(snapshot)) this.renderMessage();
    }

    renderMessage() {
        this.message.textContent = this.entry?.message ?? '';
        this.message.hidden = !this.message.textContent;
        this.message.classList.toggle('is-error', !!this.entry?.error);
        this.message.setAttribute('role', this.entry?.error ? 'alert' : 'status');
    }

    controllerBusy() {
        // Graph status may already be awaiting_confirmation while the final
        // provider response and usage accounting are still in flight.
        return this.binding?.view?.state?.running === true;
    }

    renderControls() {
        if (!this.entry) return;
        const busy = this.pending.has(this.key);
        const controllerBusy = this.controllerBusy();
        const status = this.state?.status;
        const creating = !this.state || this.entry.creating;
        this.createForm.hidden = !creating || this.invalid;
        this.summary.hidden = !this.state || this.entry.creating;
        this.graph.hidden = !this.state || this.entry.creating;
        this.hintEditor.hidden = !this.state || this.entry.creating;
        this.newButton.hidden = !this.state || this.entry.creating;
        this.recoverButton.hidden = !this.invalid || !this.binding?.sid;
        this.recoverButton.disabled = busy;
        this.cancelCreateButton.hidden = !this.state;
        this.createButton.disabled = busy || !this.binding?.loc || !this.goalInput.value.trim();
        this.cancelCreateButton.disabled = busy;
        this.newButton.disabled = busy;

        const selectedTpl = this.templates.find(t => t.id === this.plannerTemplateSelect.value);
        this.removeTemplateButton.hidden = !selectedTpl || Boolean(selectedTpl.builtin);
        this.removeTemplateButton.disabled = busy || !selectedTpl || Boolean(selectedTpl.builtin);
        this.syncCatalogButton.disabled = busy;
        this.saveTemplateButton.disabled = busy || !this.plannerPromptInput.value.trim();

        this.startButton.hidden = status !== 'idle';
        this.resumeButton.hidden = status !== 'paused';
        this.pauseButton.hidden = status !== 'running' && !controllerBusy;
        this.confirmButton.hidden = status !== 'awaiting_confirmation';

        const budgetExhausted = status === 'paused'
            && !this.state?.usage?.accountingIncomplete
            && (this.state?.usage?.tokens >= this.state?.limits?.tokens || this.state?.usage?.cycles >= this.state?.limits?.maxCycles);
        const canExtend = budgetExhausted && ((this.state?.limits?.maxCycles ?? 6) < 24 || (this.state?.limits?.tokens ?? 50000) < 500000);
        this.extendLimitsButton.hidden = !canExtend;

        for (const item of [this.startButton, this.resumeButton, this.pauseButton, this.extendLimitsButton, this.confirmButton, this.refreshButton, this.saveOrchButton]) {
            item.disabled = busy;
        }
        for (const item of [this.startButton, this.resumeButton, this.extendLimitsButton, this.confirmButton]) {
            item.disabled = busy || controllerBusy;
        }
        if (status === 'paused' && this.state.usage?.accountingIncomplete) {
            this.resumeButton.disabled = true;
            this.resumeButton.title = '用量账本不完整，无法安全继续；记录已保留，请新建探索。';
        } else if (status === 'paused' && (this.state.usage?.tokens >= this.state.limits?.tokens || this.state.usage?.cycles >= this.state.limits?.maxCycles)) {
            this.resumeButton.disabled = true;
            this.resumeButton.title = '本次探索已达到运行上限；已保存记录保留，可新建探索。';
        } else this.resumeButton.title = '';
        this.hintButton.disabled = busy || !this.hintInput.value.trim();
        this.hintCounter.textContent = status === 'confirmed' || status === 'awaiting_confirmation' ? '新提示会转为暂停，等待你重新开始；不自动运行' : `${number(this.hintInput.value.length)} / 24,000`;
        this.el.setAttribute('aria-busy', busy ? 'true' : 'false');
    }

    renderOrchestrationOverview(state) {
        const orch = state.orchestration ?? null;
        const reviewUsage = state.reviewUsage ?? null;
        const goalProof = state.goalProof ?? null;
        const hasProposed = state.steps.some(s => s.status === 'proposed');
        const visible = Boolean(orch || hasProposed || (reviewUsage && reviewUsage.calls > 0) || goalProof);
        this.orchBox.hidden = !visible;
        if (!visible) return;

        const chips = [];
        if (orch) {
            const sc = this.scenarios.find(s => s.id === orch.scenario);
            chips.push(`场景：${sc?.shortName ?? orch.scenario}`);
            chips.push(`Worker 并发：${orch.workerConcurrency}`);
            if (orch.kickoffAgent || orch.seedIntent) {
                chips.push(`开工预处理：${orch.kickoffAgent || '默认 Worker'}${state.kickoffSeeded ? '（已落图）' : '（待启动）'}`);
            }
            if (orch.plannerPrompt) chips.push('规划模板：已快照');
            if (orch.intentReview?.enabled) {
                chips.push(orch.intentReview.reviewAuto ? '审核闸门：review_auto 自动把关' : '审核闸门：AI 预审 + 人工把关');
            }
            if (orch.guardProfile && orch.guardProfile !== 'off') {
                chips.push(`安全防线：${orch.guardProfile === 'redteam-strict' ? '红队严格' : '靶场自由'}`);
            }
            if (orch.minProofCount > 0) {
                chips.push(`完成证明阈值：≥${orch.minProofCount} 条`);
            }
            if (orch.explorationMode === 'coverage') {
                chips.push(`模式：覆盖型 ∀${orch.minCoverageRatio > 0 ? `（闸门 ≥${orch.minCoverageRatio}%）` : ''}`);
            }
            if (orch.compactView !== false) {
                chips.push('视野：增量局部快照');
            }
        }
        const cov = state.coverage;
        if (cov && (cov.total > 0 || cov.scopeWarnings?.length > 0)) {
            if (cov.total > 0) {
                chips.push(`覆盖率：${cov.ratioPct}% (${cov.closed}/${cov.total} · 盲区 ${cov.blindSpots?.length ?? (cov.total - cov.closed)})`);
            }
            if (cov.blockedPartial > 0) {
                chips.push(`局部受限 (401/403)：${cov.blockedPartial} 项未闭合`);
            }
            if (cov.scopeWarnings?.length > 0) {
                chips.push(`宽泛否定告警：${cov.scopeWarnings.length} 条`);
            }
        }
        if (reviewUsage && reviewUsage.calls > 0) {
            chips.push(`AI 预审账本：${number(reviewUsage.calls)} 次 · ${number(reviewUsage.tokens)} token`);
        }
        if (goalProof) {
            const cites = [...(goalProof.factIds ?? []), ...(goalProof.findingIds ?? [])];
            if (cites.length) chips.push(`完成证明引用：${cites.join('、')}`);
        }
        this.orchBadges.replaceChildren(...chips.map(text => h('span', { class: 'exploration-pill' }, text)));

        const parent = orch?.parentTask;
        if (parent?.sessionId) {
            this.orchParentLine.hidden = false;
            this.orchParentLine.replaceChildren(
                h('span', { class: 'exploration-meta' }, `派生自上级任务 ${parent.sessionId}（原场景：${parent.scenarioFrom || 'default'}${parent.findingId ? ` · 触发 ${parent.findingId}` : ''}）`),
                button('open-parent', '打开上级任务', () => void this.onOpenSession?.(parent.sessionId)));
        } else {
            this.orchParentLine.hidden = true;
            this.orchParentLine.replaceChildren();
        }

        if (!this.liveOrchDirty) {
            this.liveConcurrencyInput.value = String(orch?.workerConcurrency ?? 1);
            this.liveReviewCheck.checked = Boolean(orch?.intentReview?.enabled);
            this.liveReviewAutoCheck.checked = Boolean(orch?.intentReview?.reviewAuto);
            this.liveGuardSelect.value = orch?.guardProfile ?? 'off';
        }
    }

    ensureReviewCard(step) {
        const cardKey = `${this.key}\0${step.id}`;
        let card = this.reviewCards.get(cardKey);
        if (!card) {
            const headingEl = h('div', { class: 'exploration-record-heading' });
            const textEl = h('p', { class: 'exploration-review-intent-text' });
            const metaEl = h('p', { class: 'exploration-meta' });
            const preReviewEl = h('div', { class: 'exploration-prereview-box' });
            const discussionsEl = h('div', { class: 'exploration-discussions-box', hidden: true });
            const confirmCardEl = h('div', { class: 'exploration-confirm-card', 'data-exploration': 'confirm-card', hidden: true });

            const executorInput = h('input', {
                class: 'input',
                type: 'text',
                list: this.agentDatalistId,
                'data-exploration': 'review-executor-input',
                'aria-label': `意图 ${step.id} 指定执行器`,
                placeholder: '默认 Worker（可改派 recon / web / 自定义 Agent）',
            });
            executorInput.value = step.executor || step.preReview?.suggestedExecutor || '';
            let executorEdited = false;
            executorInput.addEventListener('input', () => { executorEdited = true; });

            const approveBtn = button('approve-intent', '通过放行', () => {
                void this.reviewIntent(step.id, 'approve', { executor: executorInput.value.trim() });
            }, 'primary');

            const reasonInput = h('input', {
                class: 'input',
                type: 'text',
                maxLength: 2000,
                'data-exploration': 'review-reject-reason',
                'aria-label': `驳回意图 ${step.id} 的理由`,
                placeholder: '驳回必填理由（将自动反馈给 Planner 重新规划）',
            });
            const rejectBtn = button('reject-intent', '驳回重规划', () => {
                void this.reviewIntent(step.id, 'reject', { reason: reasonInput.value });
            });

            const discussInput = h('input', {
                class: 'input',
                type: 'text',
                maxLength: 4000,
                'data-exploration': 'review-discuss-input',
                'aria-label': `与预审 Agent 讨论修改意图 ${step.id}`,
                placeholder: '和预审 Agent 聊修改要求（它的写动作会弹上方确认卡，点确认才落地）',
            });
            const discussBtn = button('discuss-intent', '与预审 Agent 讨论修改', () => {
                void this.discussIntent(step.id, discussInput.value, discussInput);
            });
            discussInput.addEventListener('keydown', event => {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    void this.discussIntent(step.id, discussInput.value, discussInput);
                }
            });

            const el = h('article', { class: 'exploration-record exploration-review-card', 'data-exploration-review': step.id },
                headingEl,
                textEl,
                metaEl,
                preReviewEl,
                discussionsEl,
                confirmCardEl,
                h('div', { class: 'exploration-review-channel' },
                    h('label', { class: 'fld' }, h('span', null, '放行执行器（留空走默认 Worker）'), executorInput),
                    h('div', { class: 'exploration-actions' }, approveBtn)),
                h('div', { class: 'exploration-review-channel' },
                    reasonInput,
                    rejectBtn),
                h('div', { class: 'exploration-review-channel' },
                    discussInput,
                    discussBtn));

            card = {
                stepId: step.id,
                el,
                headingEl,
                textEl,
                metaEl,
                preReviewEl,
                discussionsEl,
                confirmCardEl,
                executorInput,
                get executorEdited() { return executorEdited; },
                reasonInput,
                discussInput,
                approveBtn,
                rejectBtn,
                discussBtn,
            };
            this.reviewCards.set(cardKey, card);
        }

        const busy = this.pending.has(this.key);
        const controllerBusy = this.controllerBusy();
        card.approveBtn.disabled = busy;
        card.rejectBtn.disabled = busy;
        card.discussBtn.disabled = busy || controllerBusy;

        if (!card.executorEdited) {
            card.executorInput.value = step.executor || step.preReview?.suggestedExecutor || '';
        }

        card.headingEl.replaceChildren(
            h('code', null, step.id),
            h('span', { class: 'exploration-tag is-proposed' }, '待人工审核 · Worker 已拦截'),
            step.executor ? h('span', { class: 'exploration-pill' }, `指定执行器：${step.executor}`) : null,
            step.proposedBy ? h('span', { class: 'exploration-meta' }, `来源：${step.proposedBy}`) : null);
        card.textEl.textContent = step.text;
        card.metaEl.textContent = `目标 ${step.goalId} · 优先级 ${step.priority}${step.rationale ? ` · 送审说明：${step.rationale}` : ''}`;

        const pr = step.preReview;
        if (pr) {
            card.preReviewEl.replaceChildren(
                h('div', { class: 'exploration-prereview-head' },
                    h('strong', null, `AI 预审意见 · ${VERDICT_LABELS[pr.verdict] ?? pr.verdict}`),
                    h('span', { class: 'exploration-meta' }, `相关性 ${pr.relevance} · 危险度 ${pr.risk} · 执行器适配 ${pr.executorFit}${pr.suggestedExecutor ? `（推荐 ${pr.suggestedExecutor}）` : ''}`)),
                h('p', null, pr.summary),
                pr.narrowedHint ? h('p', { class: 'exploration-narrow-hint' }, `参数收窄建议：${pr.narrowedHint}`) : null);
        } else {
            card.preReviewEl.replaceChildren(
                h('p', { class: 'exploration-meta' }, '等待内置 Review Agent 生成预审摘要（运行中自动生成，也可直接人工处置或发起讨论）。'));
        }

        const discussions = Array.isArray(step.discussions) ? step.discussions : [];
        card.discussionsEl.hidden = !discussions.length;
        if (discussions.length) {
            card.discussionsEl.replaceChildren(...discussions.slice(-4).map(turn =>
                h('div', { class: 'exploration-discussion-turn' },
                    h('p', { class: 'exploration-meta' }, `你：${turn.userMessage}`),
                    h('p', null, `Review Agent：${turn.reply}`))));
        } else {
            card.discussionsEl.replaceChildren();
        }

        const pendingRev = step.pendingRevision;
        card.confirmCardEl.hidden = !pendingRev;
        if (pendingRev) {
            const applyKeepBtn = button('confirm-revision', '确认应用修改（保留待审）', () => {
                void this.reviewIntent(step.id, 'revise', { applyDraft: true });
            });
            const applyApproveBtn = button('confirm-and-approve', '确认修改并放行', () => {
                void this.reviewIntent(step.id, 'approve', { applyDraft: true });
            }, 'primary');
            applyKeepBtn.disabled = busy;
            applyApproveBtn.disabled = busy;
            card.confirmCardEl.replaceChildren(
                h('strong', null, '待确认写动作（Review Agent 候选修订卡）'),
                pendingRev.text ? h('p', null, `修订后意图：${pendingRev.text}`) : null,
                pendingRev.executor !== undefined ? h('p', { class: 'exploration-meta' }, `建议执行器：${pendingRev.executor || '默认 Worker'}`) : null,
                pendingRev.rationale ? h('p', { class: 'exploration-meta' }, `修订说明：${pendingRev.rationale}`) : null,
                h('div', { class: 'exploration-actions' }, applyKeepBtn, applyApproveBtn));
        } else {
            card.confirmCardEl.replaceChildren();
        }

        return card.el;
    }

    renderReviewPool(state) {
        const proposed = state.steps.filter(s => s.status === 'proposed');
        const showSection = proposed.length > 0 || Boolean(state.orchestration?.intentReview?.enabled);
        this.reviewSection.hidden = !showSection;
        this.reviewCount.textContent = String(proposed.length);
        if (!showSection) return;

        const nextOrderSig = proposed.length ? proposed.map(s => s.id).join('\0') : '__empty__';
        const cards = proposed.map(step => this.ensureReviewCard(step));
        if (this.reviewOrderSig !== nextOrderSig) {
            this.reviewList.replaceChildren(...(cards.length
                ? cards
                : [h('p', { class: 'exploration-empty' }, '当前待审池为空。开启审核闸门后，新生成的意图会在此等待 AI 预审与人工放行。')]));
            this.reviewOrderSig = nextOrderSig;
        }
    }

    renderStepRecord(item) {
        const badges = [
            h('code', null, item.id),
            h('span', { class: 'exploration-tag' }, STEP_STATUS[item.status] ?? item.status),
        ];
        if (item.isKickoff || item.kickoff) badges.push(h('span', { class: 'exploration-pill' }, '开工种子意图'));
        if (item.executedByLabel || item.executedBy) {
            badges.push(h('span', { class: 'exploration-pill' }, `执行器：${item.executedByLabel || item.executedBy}`));
        } else if (item.executor) {
            badges.push(h('span', { class: 'exploration-pill' }, `指定执行器：${item.executor}`));
        }
        return h('article', { class: `exploration-record exploration-step is-${item.status}`, 'data-exploration-record': item.id },
            h('div', { class: 'exploration-record-heading' }, ...badges),
            h('p', null, item.text),
            h('p', { class: 'exploration-meta' }, `目标 ${item.goalId} · 优先级 ${item.priority}${item.factIds?.length ? ` · 依据 ${item.factIds.join('、')}` : ''}`),
            item.fallbackFrom ? h('p', { class: 'exploration-fallback-warn' }, `执行器回退告警：原指定「${item.fallbackFrom}」不可用，已自动回退默认 Worker 继续执行${item.fallbackReason ? `（${item.fallbackReason}）` : ''}。`) : null,
            item.reviewReason ? h('p', { class: 'exploration-record-reason' }, `${item.status === 'rejected' ? '驳回理由' : '审核备注'}：${item.reviewReason}`) : null,
            item.reason ? h('p', { class: 'exploration-record-reason' }, item.reason) : null);
    }

    renderFindingRecord(item, state) {
        const retestTag = item.retest ? ` · ${RETEST_LABELS[item.retest.verdict] ?? item.retest.verdict}` : '';
        const tagText = item.stale ? '已失效' : `过程产物${retestTag}`;
        let actionRow = null;
        if (!item.stale) {
            const spawnScenarioSelect = makeSelect(
                { class: 'input exploration-select exploration-inline-select', 'data-exploration': 'finding-spawn-scenario', 'aria-label': `为发现 ${item.id} 选择派生子任务场景` },
                this.scenarios.filter(s => s.id !== 'default').map(s => ({ value: s.id, label: `切换至：${s.shortName}` })),
                state.orchestration?.scenario === 'external-pentest' ? 'internal-lateral' : 'vuln-research',
            );
            const verifyBtn = button('retest-finding', '标记复测已核验', () => void this.retestFinding(item.id, 'verified'));
            const refuteBtn = button('refute-finding', '标记复测证伪', () => void this.retestFinding(item.id, 'refuted'));
            const spawnBtn = button('spawn-child', '派生子任务', () => void this.spawnChildFromFinding(item.id, spawnScenarioSelect.value), 'primary');
            const busy = this.pending.has(this.key);
            verifyBtn.disabled = busy;
            refuteBtn.disabled = busy;
            spawnBtn.disabled = busy;
            actionRow = h('details', { class: 'exploration-finding-tools', 'data-exploration-source': `tools-${item.id}` },
                h('summary', null, '复测核验与场景切换派生子任务'),
                h('div', { class: 'exploration-actions' }, verifyBtn, refuteBtn, spawnScenarioSelect, spawnBtn));
        }
        return h('article', { class: 'exploration-record', 'data-exploration-record': item.id },
            h('div', { class: 'exploration-record-heading' }, h('code', null, item.id), h('span', { class: 'exploration-tag' }, tagText)),
            h('h5', null, item.title),
            h('p', null, item.text),
            item.factIds?.length ? h('p', { class: 'exploration-meta' }, `关联事实 ${item.factIds.join('、')}`) : null,
            item.retest?.summary ? h('p', { class: 'exploration-meta' }, `复测说明：${item.retest.summary}`) : null,
            this.sources(item, state),
            actionRow);
    }

    render() {
        if (!this.binding || this.destroyed) return;
        this.project.textContent = this.binding.loc ? `当前项目：${this.binding.loc}` : '请先打开或选择项目，再新建探索。';
        this.renderMessage();
        this.renderControls();
        const state = this.state;
        if (!state) return;
        const settling = this.controllerBusy() && state.status !== 'running';
        this.status.textContent = settling ? '正在收尾' : STATUS[state.status];
        this.status.dataset.status = state.status;
        this.phase.textContent = settling ? '等待当前运行退出' : state.phase ? (PHASE[state.phase] ?? state.phase) : '';
        this.goal.textContent = state.goal;
        this.reason.textContent = state.reason || (state.status === 'idle' ? '目标已保存。点击开始后才会调用模型。' : state.status === 'awaiting_confirmation' ? '模型认为目标已达到。请检查事实和实际产物，再确认完成。' : state.status === 'confirmed' ? '这是用户确认，不是平台对外部结果的自动认证。' : '');
        if (settling) this.reason.textContent += '\n会话仍在处理输入或保存最后响应与用量。请等收尾完成，再开始、继续或确认；仍可暂停或补充提示。';
        if (state.usage?.accountingIncomplete) this.reason.textContent += '\n用量账本不完整，无法安全继续此探索。已保留记录，请新建探索。';
        this.reason.hidden = !this.reason.textContent;
        this.usage.textContent = `${state.usage?.accountingIncomplete ? '用量不完整 · ' : ''}${number(state.usage?.tokens)} / ${number(state.limits?.tokens)} token · ${number(state.usage?.cycles)} / ${number(state.limits?.maxCycles)} 轮`;
        this.cost.textContent = `${!Number.isFinite(state.usage?.usd) ? '模型费用未知' : `模型估算费用 $${state.usage.usd.toFixed(4)}`} · 每阶段至多 ${number(state.limits?.phaseMaxSteps)} 步 · 恢复不重置预算`;
        this.progress.max = Math.max(1, state.limits?.tokens ?? 1);
        this.progress.value = Math.min(this.progress.max, Math.max(0, state.usage?.tokens ?? 0));

        this.renderOrchestrationOverview(state);
        this.renderReviewPool(state);

        this.renderRecords('steps', state.steps, item => this.renderStepRecord(item), '规划后，步骤会按顺序出现在这里。');
        this.renderRecords('goals', state.goals, item => h('article', { class: 'exploration-record', 'data-exploration-record': item.id },
            h('div', { class: 'exploration-record-heading' }, h('code', null, item.id), h('span', { class: 'exploration-tag' }, item.status === 'retired' ? '已撤下' : item.parentId ? '子目标' : '主目标')),
            h('p', null, item.text), item.parentId ? h('p', { class: 'exploration-meta' }, `上级目标 ${item.parentId}`) : null));
        this.renderRecords('facts', state.facts, item => {
            const sc = item.scope;
            const scopeParts = sc ? [
                sc.identity ? `身份=${sc.identity}` : '',
                sc.rawStatus ? `状态=${sc.rawStatus}` : '',
                sc.condition ? `条件=${sc.condition}` : '',
                sc.untestedHints?.length ? `待验=${sc.untestedHints.join('/')}` : '',
            ].filter(Boolean) : [];
            return h('article', { class: 'exploration-record', 'data-exploration-record': item.id },
                h('div', { class: 'exploration-record-heading' },
                    h('code', null, item.id),
                    h('span', { class: 'exploration-tag' }, item.stale ? '已失效' : (sc ? '条件化事实' : '模型记录 · 待核对'))),
                h('p', null, item.text),
                scopeParts.length ? h('p', { class: 'exploration-fact-scope' }, `作用域：${scopeParts.join(' · ')}`) : null,
                !item.stale && item.scopeWarning ? h('div', { class: 'exploration-fact-warn' }, `⚠ ${item.scopeWarning}`) : null,
                this.sources(item, state));
        }, '执行步骤后，带工具来源的事实记录会保存在这里。', state.receipts);
        this.renderRecords('findings', state.findings, item => this.renderFindingRecord(item, state), '发现是探索途中产生的结果，不等于整个目标已完成。', state.receipts);

        const spawned = Array.isArray(state.spawnedTasks) ? state.spawnedTasks : [];
        this.spawnedSection.hidden = !spawned.length && !state.orchestration?.enabled;
        this.renderRecords('spawned', spawned, task => {
            const sc = this.scenarios.find(s => s.id === task.scenario);
            return h('article', { class: 'exploration-record', 'data-exploration-record': task.id },
                h('div', { class: 'exploration-record-heading' },
                    h('code', null, task.childSessionId),
                    h('span', { class: 'exploration-pill' }, `场景：${sc?.shortName ?? task.scenario}`),
                    h('span', { class: 'exploration-tag' }, `触发：${task.triggeredBy || 'on_finding'}`)),
                h('h5', null, task.title),
                h('p', { class: 'exploration-meta' }, `${task.findingId ? `关联发现 ${task.findingId} · ` : ''}Worker 并发 ${task.workerConcurrency ?? 1}${task.kickoffAgent ? ` · 开工执行器 ${task.kickoffAgent}` : ''}${task.reviewEnabled ? ' · 含人工审核闸门' : ''}`),
                h('div', { class: 'exploration-actions' },
                    button('open-child-task', '打开子任务会话', () => void this.onOpenSession?.(task.childSessionId), 'primary')));
        }, '暂无派生子任务。Finding 触发规则或调用 spawn_task 后会在此列出。');

        this.renderRecords('hints', state.hints, item => h('article', { class: 'exploration-record', 'data-exploration-record': item.id },
            h('div', { class: 'exploration-record-heading' }, h('code', null, item.id), h('span', { class: 'exploration-tag' }, item.stale ? '已失效 · 用户补充' : '用户补充')),
            h('p', null, item.text), item.messageRef ? h('p', { class: 'exploration-meta' }, `对话输入来源 ${item.messageRef}`) : null), '还没有补充提示。');
    }

    sources(item, state) {
        const ids = item.receiptIds ?? [];
        if (!ids.length) return h('p', { class: 'exploration-meta' }, `产生于步骤 ${item.stepId}；参见关联事实来源。`);
        return h('details', { class: 'exploration-sources', 'data-exploration-source': item.id },
            h('summary', null, `来源 · ${ids.length} 条工具回执`),
            h('p', { class: 'exploration-meta' }, `产生于步骤 ${item.stepId}。回执表示工具有返回，不保证模型的解释正确。`),
            ...ids.map(id => {
                const receipt = state.receipts.find(row => row.id === id);
                return h('div', { class: 'exploration-receipt' }, h('strong', null, receipt ? `${receipt.tool} · ${receipt.ok ? '返回成功' : '返回错误'}` : `${id} · 来源不可用`),
                    receipt ? h('p', null, receipt.summary) : null,
                    h('code', null, receipt ? `${receipt.id} · ${receipt.callId}` : id),
                    receipt?.sha256 ? h('code', null, `SHA-256 ${receipt.sha256}`) : null);
            }));
    }

    renderRecords(key, items, build, empty = '暂无记录。', sources) {
        const section = this.sections.get(key);
        const signature = JSON.stringify([items, sources]);
        section.count.textContent = String(items.length);
        if (section.signature === signature) return;
        const opened = new Set([...section.list.querySelectorAll('details[open]')].map(el => el.getAttribute('data-exploration-source')));
        section.list.replaceChildren(...(items.length ? items.map(build) : [h('p', { class: 'exploration-empty' }, empty)]));
        for (const source of section.list.querySelectorAll('[data-exploration-source]')) source.open = opened.has(source.getAttribute('data-exploration-source'));
        section.signature = signature;
    }

    async request(snapshot, action, operation) {
        if (!this.isCurrent(snapshot) || this.pending.has(snapshot.key)) return;
        const token = {};
        this.pending.set(snapshot.key, token);
        this.report(snapshot, action);
        this.renderControls();
        try { return await operation(); }
        catch (error) { this.report(snapshot, `${textOf(error)}${action.includes('提示') ? ' 提示草稿已保留；刷新状态后可重试。' : ''}`, true); }
        finally {
            if (this.pending.get(snapshot.key) === token) this.pending.delete(snapshot.key);
            if (this.isCurrent(snapshot)) {
                this.renderControls();
                if (this.state) this.renderReviewPool(this.state);
            }
        }
    }

    accept(snapshot, result) {
        if (!this.isCurrent(snapshot)) return false;
        if (!isPublicView(result)) throw new Error('后端未返回有效探索状态，请刷新核对');
        if (!this.state || result.revision >= this.state.revision) this.state = result;
        this.invalid = false;
        this.render();
        return true;
    }

    async syncCatalog() {
        if (!this.binding) return;
        const snapshot = this.snapshot();
        await this.request(snapshot, '正在同步自定义规划模板与执行器…', async () => {
            const res = await call('exploration.templates.list', snapshot.loc || '');
            if (Array.isArray(res?.templates) && res.templates.length) {
                this.templates = res.templates;
                this.rebuildTemplateSelect();
            }
            if (Array.isArray(res?.agents) && res.agents.length) {
                this.agents = res.agents;
                this.rebuildAgentDatalist();
            }
            this.report(snapshot, `已同步 ${this.templates.length} 个规划模板与 ${this.agents.length} 个可用执行器。`);
        });
    }

    async savePlannerTemplateFromForm() {
        if (!this.binding) return;
        const snapshot = this.snapshot();
        const name = this.templateNameInput.value.trim();
        const prompt = this.plannerPromptInput.value.trim();
        const scenario = this.scenarioSelect.value || 'default';
        if (!name) { this.report(snapshot, '请先填写自定义规划模板名称。', true); return; }
        if (!prompt) { this.report(snapshot, '请先填写要保存的 Planner 提示词内容。', true); return; }
        await this.request(snapshot, '正在保存自定义规划模板…', async () => {
            const saved = await call('exploration.templates.save', { name, scenario, prompt });
            const idx = this.templates.findIndex(t => t.id === saved.id);
            if (idx >= 0) this.templates[idx] = saved;
            else this.templates.push(saved);
            this.rebuildTemplateSelect();
            this.plannerTemplateSelect.value = saved.id;
            this.templateNameInput.value = '';
            this.captureCreateDraft();
            this.report(snapshot, `已保存自定义规划模板「${saved.name}」。`);
        });
    }

    async removeSelectedPlannerTemplate() {
        if (!this.binding) return;
        const snapshot = this.snapshot();
        const targetId = this.plannerTemplateSelect.value;
        const tpl = this.templates.find(t => t.id === targetId);
        if (!tpl || tpl.builtin) { this.report(snapshot, '内置规划模板不可删除。', true); return; }
        await this.request(snapshot, '正在删除自定义规划模板…', async () => {
            await call('exploration.templates.remove', targetId);
            this.templates = this.templates.filter(t => t.id !== targetId);
            this.rebuildTemplateSelect();
            this.plannerTemplateSelect.value = 'tpl-default';
            this.captureCreateDraft();
            this.report(snapshot, `已删除自定义模板「${tpl.name}」（已创建任务中的快照不受影响）。`);
        });
    }

    async create() {
        if (!this.binding || this.invalid) return;
        const snapshot = this.snapshot();
        this.captureCreateDraft();
        const goal = this.goalInput.value.trim(), context = this.contextInput.value.trim();
        const limits = { maxCycles: Number(this.cyclesInput.value), phaseMaxSteps: Number(this.stepsInput.value), tokens: Number(this.tokensInput.value) };
        if (!snapshot.loc || !goal) { this.report(snapshot, '请先选择项目，并填写探索目标。', true); return; }
        if (goal.length > 8000 || context.length > 24000) { this.report(snapshot, '目标最多 8,000 字符，背景最多 24,000 字符。', true); return; }
        if (!Number.isInteger(limits.maxCycles) || limits.maxCycles < 1 || limits.maxCycles > 12 || !Number.isInteger(limits.phaseMaxSteps) || limits.phaseMaxSteps < 1 || limits.phaseMaxSteps > 12 || !Number.isInteger(limits.tokens) || limits.tokens < 1000 || limits.tokens > 200000) {
            this.report(snapshot, '轮数与阶段步数须为 1–12 的整数，token 上限须为 1,000–200,000 的整数。', true); return;
        }

        const scenario = this.scenarioSelect.value || 'default';
        const plannerTemplateId = this.plannerTemplateSelect.value || 'tpl-default';
        const plannerPrompt = this.plannerPromptInput.value.trim();
        const kickoffAgent = this.kickoffAgentInput.value.trim();
        const seedIntent = this.seedIntentInput.value.trim();
        const workerConcurrency = Number(this.concurrencyInput.value);
        const minProofCount = Number(this.minProofInput.value);
        const reviewEnabled = Boolean(this.reviewEnabledInput.checked);
        const reviewAuto = Boolean(this.reviewAutoInput.checked);
        const guardProfile = this.guardProfileSelect.value || 'off';
        const explorationMode = this.explorationModeSelect.value || 'reach';
        const minCoverageRatio = Number(this.minCoverageInput.value || 0);
        const autoFindingRules = Boolean(this.autoFindingRulesInput.checked);
        const onFindingAgent = this.onFindingAgentInput.value.trim();

        if (!Number.isInteger(workerConcurrency) || workerConcurrency < 0 || workerConcurrency > 16) {
            this.report(snapshot, '任务级 Worker 并发数须为 0–16 的整数。', true); return;
        }
        if (!Number.isInteger(minProofCount) || minProofCount < 0 || minProofCount > 20) {
            this.report(snapshot, '完成证明最少证据数须为 0–20 的整数。', true); return;
        }
        if (!Number.isInteger(minCoverageRatio) || minCoverageRatio < 0 || minCoverageRatio > 100) {
            this.report(snapshot, '最小覆盖率停机闸门须为 0–100 的整数。', true); return;
        }

        const hasOrchestration = scenario !== 'default'
            || Boolean(plannerPrompt)
            || (plannerTemplateId && plannerTemplateId !== 'tpl-default')
            || Boolean(kickoffAgent)
            || Boolean(seedIntent)
            || workerConcurrency !== 1
            || reviewEnabled
            || reviewAuto
            || guardProfile !== 'off'
            || minProofCount > 0
            || explorationMode !== 'reach'
            || minCoverageRatio > 0
            || autoFindingRules
            || Boolean(onFindingAgent);

        const payload = {
            loc: snapshot.loc,
            goal,
            context,
            limits,
            ...(hasOrchestration ? {
                orchestration: {
                    enabled: true,
                    scenario,
                    plannerTemplateId,
                    plannerPrompt,
                    kickoffAgent,
                    seedIntent,
                    workerConcurrency,
                    intentReview: { enabled: reviewEnabled, reviewAuto },
                    guardProfile,
                    minProofCount,
                    explorationMode,
                    minCoverageRatio,
                    autoFindingRules,
                    onFindingAgent,
                },
            } : {}),
        };

        await this.request(snapshot, '正在创建独立探索会话…', async () => {
            const result = await call('exploration.create', payload);
            if (!result?.id || typeof result.id !== 'string') throw new Error('创建未返回会话 ID，请刷新会话列表核对');
            if (!this.isCurrent(snapshot)) {
                this.report(snapshot, `探索已创建（${result.id}），尚未开始。当前页面已切换，没有自动跳转；可从会话列表打开。`);
                return;
            }
            this.report(snapshot, '探索已创建，尚未开始。请在新会话中点击“开始探索”。');
            snapshot.entry.creating = false;
            try { await this.onOpenSession?.(result.id); }
            catch (error) { this.report(snapshot, `探索已创建（${result.id}），但打开失败：${textOf(error)}。可从会话列表打开；尚未开始运行。`, true); }
        });
    }

    async saveLiveOrchestration() {
        if (!this.binding || !this.state || this.invalid) return;
        const snapshot = this.snapshot(), revision = this.state.revision;
        const workerConcurrency = Number(this.liveConcurrencyInput.value);
        if (!Number.isInteger(workerConcurrency) || workerConcurrency < 0 || workerConcurrency > 16) {
            this.report(snapshot, 'Worker 并发数须为 0–16 的整数。', true); return;
        }
        const reviewEnabled = Boolean(this.liveReviewCheck.checked);
        const reviewAuto = Boolean(this.liveReviewAutoCheck.checked);
        const guardProfile = this.liveGuardSelect.value || 'off';
        await this.request(snapshot, '正在保存任务编排配置…', async () => {
            const result = await call('exploration.config', snapshot.sid, {
                workerConcurrency,
                reviewEnabled,
                reviewAuto,
                guardProfile,
                expectedRevision: revision,
            });
            this.liveOrchDirty = false;
            if (!this.accept(snapshot, result)) return;
            this.report(snapshot, `已更新编排配置：Worker 并发 ${workerConcurrency}，审核闸门${reviewEnabled ? (reviewAuto ? '（review_auto 自动把关）' : '（人工把关）') : '关闭'}。`);
        });
    }

    async extendLimits() {
        if (!this.binding || !this.state || this.invalid || this.controllerBusy()) return;
        const snapshot = this.snapshot(), revision = this.state.revision;
        const nextCycles = Math.min(24, (this.state.limits?.maxCycles ?? 6) + 4);
        const nextTokens = Math.min(500000, (this.state.limits?.tokens ?? 50000) + 50000);
        await this.request(snapshot, '正在扩容本次探索的轮数与预算上限…', async () => {
            const result = await call('exploration.extendLimits', snapshot.sid, {
                maxCycles: nextCycles,
                tokens: nextTokens,
                expectedRevision: revision,
            });
            if (!this.accept(snapshot, result)) return;
            this.report(snapshot, `已扩容至最多 ${nextCycles} 轮、${number(nextTokens)} token（历史累计用量保留，现在可点击“继续探索”）。`);
        });
    }

    async reviewIntent(stepId, decision, opts = {}) {
        if (!this.binding || !this.state || this.invalid) return;
        const snapshot = this.snapshot(), revision = this.state.revision;
        const reason = opts.reason !== undefined ? String(opts.reason).trim() : undefined;
        if (decision === 'reject' && !reason) {
            this.report(snapshot, '驳回待审意图必须填写驳回理由，以便通知 Planner 重新规划。', true);
            return;
        }
        const label = decision === 'approve' ? '正在放行待审意图…' : decision === 'reject' ? '正在驳回意图并通知 Planner 重规划…' : '正在应用候选修订…';
        await this.request(snapshot, label, async () => {
            const result = await call('exploration.reviewIntent', snapshot.sid, {
                stepId,
                decision,
                ...(reason !== undefined ? { reason } : {}),
                ...(opts.executor !== undefined ? { executor: opts.executor } : {}),
                ...(opts.applyDraft ? { applyDraft: true } : {}),
                expectedRevision: revision,
            });
            if (!this.accept(snapshot, result)) return;
            this.report(snapshot, decision === 'approve'
                ? `意图 ${stepId} 已人工放行进入待执行队列。`
                : decision === 'reject'
                    ? `意图 ${stepId} 已驳回；理由已写入探索图，下一轮 Decide 将据此重新规划。`
                    : `已确认应用对意图 ${stepId} 的修订，仍留在待审池供最终把关。`);
        });
    }

    async discussIntent(stepId, rawMessage, inputEl) {
        if (!this.binding || !this.state || this.invalid || this.controllerBusy()) return;
        const snapshot = this.snapshot(), revision = this.state.revision;
        const message = String(rawMessage ?? '').trim();
        if (!message) {
            this.report(snapshot, '请先输入要与预审 Agent 讨论的修改意见。', true);
            return;
        }
        await this.request(snapshot, '正在与内置 Review Agent 讨论并生成候选修改卡…', async () => {
            const result = await call('exploration.discussIntent', snapshot.sid, {
                stepId,
                message,
                expectedRevision: revision,
            });
            if (!this.accept(snapshot, result)) return;
            if (inputEl && inputEl.value === rawMessage) inputEl.value = '';
            this.report(snapshot, `Review Agent 已回复并生成候选修改确认卡（点击确认按钮后才会正式落地修改）。`);
        });
    }

    async retestFinding(findingId, verdict) {
        if (!this.binding || !this.state || this.invalid) return;
        const snapshot = this.snapshot(), revision = this.state.revision;
        const summary = verdict === 'verified' ? '人工核对回执与复现结果确认有效' : '人工复测核对未能稳定复现或前置条件不成立';
        await this.request(snapshot, '正在记录发现复测结论…', async () => {
            const result = await call('exploration.retestFinding', snapshot.sid, {
                findingId,
                verdict,
                summary,
                expectedRevision: revision,
            });
            if (!this.accept(snapshot, result)) return;
            this.report(snapshot, `已记录发现 ${findingId} 的复测状态：${RETEST_LABELS[verdict] ?? verdict}。`);
        });
    }

    async spawnChildFromFinding(findingId, scenario) {
        if (!this.binding || !this.state || this.invalid) return;
        const snapshot = this.snapshot();
        await this.request(snapshot, '正在按新场景派生子任务会话…', async () => {
            const res = await call('exploration.spawnChild', snapshot.sid, {
                findingId,
                scenario,
                triggered_by: 'human',
            });
            if (res?.view) this.accept(snapshot, res.view);
            this.report(snapshot, `已派生子任务会话 ${res?.childSessionId ?? ''}（场景：${res?.scenario ?? scenario}），可在「派生子任务」中一键打开并启动。`);
        });
    }

    async mutate(action) {
        if (!this.binding || !this.state || this.invalid) return;
        const allowed = { start: 'idle', resume: 'paused', pause: 'running', confirm: 'awaiting_confirmation' };
        if (action === 'pause') {
            if (this.state.status !== 'running' && !this.controllerBusy()) return;
        } else if (this.state.status !== allowed[action] || this.controllerBusy()) return;
        const snapshot = this.snapshot(), revision = this.state.revision;
        await this.request(snapshot, action === 'pause' ? '正在暂停并等待当前步骤退出…' : action === 'confirm' ? '正在保存你的完成确认…' : '正在启动探索…', async () => {
            const result = await call(`exploration.${action}`, snapshot.sid, ...(action === 'pause' ? [] : [{ expectedRevision: revision }]));
            if (!this.accept(snapshot, result)) return;
            this.report(snapshot, result.status === 'paused' ? '探索已暂停，已保存的记录与累计预算保留。' : result.status === 'confirmed' ? '已记录你的完成确认。' : result.status === 'running' ? '探索已启动，可随时暂停。' : `当前状态：${STATUS[result.status]}。请查看状态说明。`);
        });
    }

    async saveHint() {
        if (!this.binding || !this.state || this.invalid) return;
        const snapshot = this.snapshot(), value = this.hintInput.value, text = value.trim(), revision = this.state.revision;
        if (!text) return;
        if (text.length > 24000) { this.report(snapshot, '提示最多 24,000 字符，请缩短后保存。草稿已保留。', true); return; }
        await this.request(snapshot, '正在保存提示…', async () => {
            const result = await call('exploration.hint', snapshot.sid, { text, expectedRevision: revision });
            if (!this.accept(snapshot, result)) {
                this.report(snapshot, '提示已保存到原会话。页面已切换，保留草稿供你核对，未自动继续运行。');
                return;
            }
            // Users may keep typing while an IPC is in flight; never erase their later edit.
            if (this.hintInput.value === value) { this.hintInput.value = ''; snapshot.entry.hint = ''; }
            this.report(snapshot, '提示已保存。不会自动开始或继续探索。');
            this.renderControls();
        });
    }

    async refresh() {
        if (!this.binding?.sid) return;
        const snapshot = this.snapshot();
        await this.request(snapshot, '正在读取已保存的探索状态…', async () => {
            const result = await call('exploration.read', snapshot.sid);
            if (!this.isCurrent(snapshot)) return;
            if (result === null) { this.state = null; this.invalid = false; this.render(); }
            else this.accept(snapshot, result);
            this.report(snapshot, '状态已刷新；未保存的文字仍然保留。');
        });
    }

    destroy() {
        this.destroyed = true;
        this.generation++;
        this.el.remove();
        // Closing a panel is not a stop command; the session controller owns execution.
    }
}
