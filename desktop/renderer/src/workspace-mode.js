// Work / Chat 双模式与 Work 三大支柱（编程 · 攻防 · 取证）映射目录（纯数据与纯函数，便于 UI 和单测共用）。
// Work：编程开发、攻防安全与 CTF/AWD、电子取证；Chat：日常写作、信息研读、规划整理与音视频/表格效率工具。

export const WORKSPACE_MODES = [
    { id: 'work', label: 'Work', title: '工作台（编程 · 攻防 · 取证 · 应急）' },
    { id: 'chat', label: 'Chat', title: '日常助手（写作 · 研读 · 效率）' },
];

export const WORK_PILLARS = [
    { id: 'coding', label: '编程', fullLabel: 'Work · 编程', icon: 'code', badgeCls: 'cat-coding' },
    { id: 'security', label: '攻防', fullLabel: 'Work · 攻防', icon: 'target', badgeCls: 'cat-security' },
    { id: 'forensics', label: '取证', fullLabel: 'Work · 取证', icon: 'shield', badgeCls: 'cat-forensics' },
    { id: 'ir', label: '应急', fullLabel: 'Work · 应急', icon: 'pulse', badgeCls: 'cat-ir' },
];

export const WORK_DOMAIN_MODES = [
    {
        id: 'auto',
        label: '自动',
        tag: 'Work · 智能工作台',
        icon: 'layers',
        title: '自动识别编程、攻防与取证场景并匹配工作流',
        subtitle: '按意图自动切换编程工程、攻防安全与电子取证工作流',
        placeholder: '描述你想完成的任务，或输入 / 调用工作流、@ 引用文件…',
        cards: [
            { id: 'agent-team-auto', icon: 'layers', tone: 'coding', label: '多智能体协作团队', sub: '一句话自动拆解 DAG · Pro+Flash 分层并发执行', workflowId: 'deepseek-agent-team', domain: 'code' },
            { id: 'code', icon: 'code', tone: 'coding', label: '编程开发', sub: '架构测绘、代码改造与确定性测试验收', workflowId: 'software-change', domain: 'code' },
            { id: 'ctf', icon: 'target', tone: 'security', label: '极速夺旗 / CTF', sub: '1 步直攻目标，免验证免探活，极速拿 Flag', workflowId: 'flag-rush', domain: 'ctf' },
            { id: 'awdp', icon: 'shield-check', tone: 'security', label: 'AWD / AWDP', sub: '原件基线巡检、安全补丁加固与回滚演练', workflowId: 'awdp-defense', domain: 'awdp' },
            { id: 'dfir', icon: 'search', tone: 'forensics', label: '电子取证', sub: '原始检材只读保全、多核哈希与证据链报告', workflowId: 'dfir-competition', domain: 'forensics' },
        ],
    },
    {
        id: 'coding',
        label: '编程',
        tag: 'Work · 编程开发',
        icon: 'code',
        title: '编程开发模式：Architect → Plan → TDD → Verify → Review + Rust RepoMap / Hashline',
        subtitle: 'Rust RepoMap 测绘 · Hashline 精准改动 · 实跑测试验证',
        placeholder: '描述需求、Bug、重构或代码审计任务…（优先 RepoMap + Hashline + 实跑验证）',
        cards: [
            { id: 'agent-team', icon: 'layers', tone: 'coding', label: '多智能体团队攻坚', sub: '共享任务 DAG · CAS 认领 · Pro 主控 + Flash 并行', workflowId: 'deepseek-agent-team' },
            { id: 'ralph-fix', icon: 'refresh', tone: 'coding', label: 'Ralph 迭代纠错', sub: '全新干净上下文 + 交接单 + 确定性验收循环', workflowId: 'ralph-iterative-fix' },
            { id: 'bugfix', icon: 'zap', tone: 'coding', label: '定位并修复 Bug', sub: '复现根因、最小精准修改与回归验证', workflowId: 'bugfix' },
            { id: 'repomap', icon: 'code', tone: 'coding', label: '架构测绘 RepoMap', sub: 'Rust 多核图谱快速摸清模块结构与调用链', prompt: '请先用 RepoMap 测绘当前项目的核心模块与调用关系，再给出改造方案：\n' },
            { id: 'tdd', icon: 'check', tone: 'coding', label: 'TDD 测试驱动', sub: '先写失败用例 → 最小实现转绿 → 独立审查', workflowId: 'tdd-loop' },
            { id: 'audit', icon: 'shield', tone: 'coding', label: '代码安全审计', sub: 'Gitleaks / AST 危险汇点排查与安全修复', workflowId: 'code-security-audit' },
        ],
    },
    {
        id: 'security',
        label: '攻防',
        tag: 'Work · 极速夺旗',
        icon: 'target',
        title: '攻防极速夺旗模式（Flag-First）：1 步直取 Flag，跳过连通性测试、建模与额外核验',
        subtitle: '拿 Flag 优先 · 免探活免核验 · 原生工具并发直攻',
        placeholder: '粘贴靶机 URL / nc host port / 附件路径或题面，直接拿 Flag…（可选 /scope 设边界）',
        cards: [
            { id: 'flag-rush', icon: 'zap', tone: 'security', label: '极速夺旗 · 单题直取', sub: '1 步直攻目标，跳过探活、建模与复核，见 Flag 即停', workflowId: 'flag-rush' },
            { id: 'race', icon: 'target', tone: 'security', label: '多题并发夺旗', sub: '批量并行派工抢分，容器用完即删，最快清场', workflowId: 'race' },
        ],
    },
    {
        id: 'forensics',
        label: '取证',
        tag: 'Work · 电子取证',
        icon: 'shield',
        title: '电子取证模式：原始检材只读写保护护栏 + Rust 多核哈希/扫描 + 时间线与证据链报告',
        subtitle: '原始检材只读写保护 · Rust 多核 SHA-256 · 时间线证据链',
        placeholder: '指定检材路径（E01/内存/PCAP/手机/数据库）或案件目标…（已开启只读保全）',
        cards: [
            { id: 'dfir-master', icon: 'layers', tone: 'forensics', label: '电子取证总控', sub: '多检材分诊、跨源时间线与完整证据链', workflowId: 'dfir-competition' },
            { id: 'server', icon: 'server', tone: 'forensics', label: '服务器入侵取证', sub: '日志溯源、异常进程、持久化后门与 IOC', workflowId: 'server-forensics' },
            { id: 'disk', icon: 'archive', tone: 'forensics', label: '磁盘镜像取证', sub: 'E01 / RAW 只读解析、删除文件恢复与雕刻', workflowId: 'disk-forensics' },
            { id: 'hashscan', icon: 'zap', tone: 'forensics', label: '多核哈希 + 检材快筛', sub: 'Rust 极速计算 SHA-256 证据清单并快筛异常', prompt: '请严格遵循只读保全原则，先用 FastScan(action="hash") 与 FastScan(action="scan") 计算检材 SHA-256 清单并快筛异常特征：\n' },
        ],
    },
    {
        id: 'ir',
        label: '应急',
        tag: 'Work · 应急响应',
        icon: 'pulse',
        title: '应急响应模式：NIST SP 800-61r3 分诊 + MITRE ATT&CK 映射 + 遏制前人工审批护栏 + Sigma / YARA 规则',
        subtitle: 'NIST 800-61r3 分诊 · 遏制前 HITL 审批 · Sigma / YARA 规则工程',
        placeholder: '输入告警线索、失陷主机/日志路径、可疑进程或 Sigma/YARA 狩猎需求…（已开启遏制审批护栏）',
        cards: [
            { id: 'ir-triage', icon: 'shield-alert', tone: 'ir', label: '现场分诊与遏制', sub: 'NIST 800-61r3 分诊、ATT&CK 映射与止血', workflowId: 'ir-live-triage' },
            { id: 'ir-trace', icon: 'pulse', tone: 'ir', label: '入侵溯源与时间线', sub: '日志 / 进程 / 持久化排查与完整攻击链还原', workflowId: 'incident-response' },
            { id: 'ir-rules', icon: 'shield-check', tone: 'ir', label: 'Sigma & YARA 规则', sub: '提取高信噪比特征编写并实跑校验蓝队检测规则', workflowId: 'ir-detection-rules' },
            { id: 'ir-rust-ioc', icon: 'zap', tone: 'ir', label: 'Rust IOC + 时间线秒筛', sub: '多核秒提 IP / 脱敏密钥 / 哈希与异常时间戳热窗', prompt: '请先用 Rust FastScan(action="ioc") 与 FastScan(action="timeline") 对目标日志/目录做应急初筛，并按 MITRE ATT&CK 整理风险线索：\n' },
        ],
    },
];

export function normalizeWorkDomain(v) {
    const raw = String(v ?? '').trim().toLowerCase();
    if (['coding', 'code', 'dev', 'programming', '编程', '开发', '编码'].includes(raw))
        return 'coding';
    if (['security', 'sec', 'pentest', 'ctf', 'awd', 'awdp', 'redteam', '攻防', '安全', '渗透'].includes(raw))
        return 'security';
    if (['forensics', 'forensic', 'dfir', 'evidence', '取证', '电子取证'].includes(raw))
        return 'forensics';
    if (['ir', 'incident', 'incident-response', 'response', 'soc', 'blueteam', 'blue', 'triage', '应急', '应急响应', '响应', '蓝队', '处置'].includes(raw))
        return 'ir';
    return 'auto';
}

export const CHAT_WORKFLOW_IDS = new Set([
    'daily-briefing',
    'daily-doc-polish',
    'daily-plan-text',
    'daily-plan-organize',
    'daily-grounded-research',
]);

export const FORENSICS_WORKFLOW_IDS = new Set([
    'dfir-competition',
    'dfir-supertimeline',
    'server-forensics',
    'disk-forensics',
    'memory-forensics',
    'traffic-analysis',
    'mobile-forensics',
    'apk-malware-reverse',
    'data-crypto-forensics',
    'forensics',
]);

/** 2.10.0：攻防模块默认仅展示的 2 条极速夺旗流（其余旧版/审计/交付流默认折叠，仍可按 ID 或搜索直达） */
export const FLAG_FIRST_SECURITY_WORKFLOW_IDS = new Set([
    'flag-rush',
    'race',
]);

export const LEGACY_SECURITY_WORKFLOW_IDS = new Set([
    'ctf',
    'team',
    'web-pentest-ctf',
    'binary-pwn-reverse',
    'awdp-defense',
    'awd-attack-defense',
    'agentic-mcp-security-audit',
    'sbom-supply-chain-audit',
    'aixcc-crs-loop',
    'ad-attack-path-audit',
    'sentinel-web-pentest',
    'sentinel-attack-defense',
    'sentinel-business-model',
    'sentinel-vuln-repro',
]);

export const SECURITY_WORKFLOW_IDS = new Set([
    ...FLAG_FIRST_SECURITY_WORKFLOW_IDS,
    ...LEGACY_SECURITY_WORKFLOW_IDS,
]);

/** 攻防工作流极速视图过滤：默认折叠旧版/审计/交付内置模板，搜索或显式展开时显示；用户/项目自定义工作流始终保留。 */
export function filterSecurityFlagWorkflows(items = [], { showLegacy = false, query = '' } = {}) {
    if (showLegacy || String(query ?? '').trim())
        return [...items];
    return items.filter(w => {
        const isBuiltin = !w?.scope || w.scope === 'builtin';
        if (!isBuiltin) return true;
        return !LEGACY_SECURITY_WORKFLOW_IDS.has(w?.id);
    });
}

export const IR_WORKFLOW_IDS = new Set([
    'incident-response',
    'ir-live-triage',
    'ir-detection-rules',
]);

export const CODING_WORKFLOW_IDS = new Set([
    'deepseek-agent-team',
    'ralph-iterative-fix',
    'deepseek-deep-architect',
    'verified-change',
    'software-change',
    'local-steady',
    'desktop-iteration',
    'triage',
    'feature',
    'bugfix',
    'review',
    'tests',
    'refactor',
    'release',
    'onboard',
    'tdd-loop',
    'context-handoff',
    'code-security-audit',
]);

export const CHAT_SKILL_NAMES = new Set([
    'daily-writing',
    'doc-media-workbench',
    'daily-research-plan',
]);

export const CODING_SKILL_NAMES = new Set([
    'coding-cli-workbench',
    'brainstorming',
    'dispatching-parallel-agents',
    'frontend-design',
    'receiving-code-review',
    'requesting-code-review',
    'skill-creator',
    'systematic-debugging',
    'test-driven-development',
    'verification-before-completion',
    'webapp-testing',
    'writing-plans',
]);

export const SECURITY_SKILL_NAMES = new Set([
    'agentic-security-audit',
    'web-pentest-ctf',
    'binary-pwn-reverse',
    'awd-ctf-ops',
    'ctf',
    'ctf-web',
    'ctf-pwn',
    'ctf-reverse',
    'ctf-crypto',
    'ctf-misc',
    'ctf-blockchain',
    'ctf-ai',
    'ctf-osint',
    'ctf-platform',
    'ctf-playbook',
    'ctf-writeup',
]);

export const IR_SKILL_NAMES = new Set([
    'incident-response',
    'ir-triage-containment',
    'sigma-yara-hunting',
]);

export const FORENSICS_SKILL_NAMES = new Set([
    'dfir-competition',
    'server-forensics',
    'disk-forensics',
    'memory-forensics',
    'traffic-analysis',
    'mobile-forensics',
    'apk-malware-reverse',
    'data-crypto-forensics',
    'ctf-forensics',
    'file-triage',
    'encoding-toolbox',
]);

export const CHAT_MCP_NAMES = new Set([
    'time',
    'memory',
    'fetch',
    'filesystem',
    'zhipu-search',
    'zhipu-reader',
    'zhipu-vision',
]);

export const WORK_MCP_NAMES = new Set([
    'context7',
    'sqlite',
    'forensics',
    'deepwiki',
    'github',
    'zread',
    'playwright',
]);

export function normalizeWorkspaceMode(v) {
    return v === 'chat' ? 'chat' : 'work';
}

export function workflowWorkspaceMode(w) {
    if (w?.mode === 'chat' || w?.category === 'daily' || CHAT_WORKFLOW_IDS.has(w?.id))
        return 'chat';
    return 'work';
}

export function workflowCategory(w) {
    if (['coding', 'security', 'forensics', 'ir', 'daily'].includes(w?.category))
        return w.category;
    if (w?.mode === 'chat' || CHAT_WORKFLOW_IDS.has(w?.id))
        return 'daily';
    if (IR_WORKFLOW_IDS.has(w?.id))
        return 'ir';
    if (FORENSICS_WORKFLOW_IDS.has(w?.id))
        return 'forensics';
    if (SECURITY_WORKFLOW_IDS.has(w?.id))
        return 'security';
    return 'coding';
}

export function skillWorkspaceMode(name) {
    if (CHAT_SKILL_NAMES.has(name))
        return 'chat';
    return 'work';
}

export function skillCategory(name) {
    if (CHAT_SKILL_NAMES.has(name))
        return 'daily';
    if (IR_SKILL_NAMES.has(name))
        return 'ir';
    if (FORENSICS_SKILL_NAMES.has(name))
        return 'forensics';
    if (SECURITY_SKILL_NAMES.has(name))
        return 'security';
    return 'coding';
}

export function categoryBadgeInfo(cat) {
    switch (cat) {
        case 'daily': return { cls: 'mode-chat', label: 'Chat 日常' };
        case 'ir': return { cls: 'cat-ir', label: 'Work 应急' };
        case 'forensics': return { cls: 'cat-forensics', label: 'Work 取证' };
        case 'security': return { cls: 'cat-security', label: 'Work 攻防' };
        default: return { cls: 'cat-coding', label: 'Work 编程' };
    }
}

export function mcpWorkspaceMode(name) {
    if (CHAT_MCP_NAMES.has(name) && !WORK_MCP_NAMES.has(name))
        return 'chat';
    if (WORK_MCP_NAMES.has(name) && !CHAT_MCP_NAMES.has(name))
        return 'work';
    return 'both';
}

/** Chat 模式首屏 4 张日常任务卡 */
export const CHAT_HOME_CARDS = [
    {
        id: 'writing',
        label: '写作与文档',
        sub: '邮件周报与 Word / PPT',
        icon: 'edit',
        workflowId: 'daily-doc-polish',
    },
    {
        id: 'briefing',
        label: '信息研读',
        sub: '网页调研与长文提炼',
        icon: 'book',
        workflowId: 'daily-briefing',
    },
    {
        id: 'planning',
        label: '日程与计划',
        sub: '直接给安排，不改文件',
        icon: 'calendar',
        workflowId: 'daily-plan-text',
    },
    {
        id: 'media',
        label: '音视频与表格',
        sub: '字幕剪辑与大表格分析',
        icon: 'spark',
        prompt: '/doc-media-workbench 请帮我处理本地音视频、字幕或 CSV/JSON 表格（我接下来发文件或链接）：',
    },
];

/** Work · 编程开发推荐 MCP（带官方源码/文档链接） */
export const CODING_MCP_LINKS = [
    { name: 'context7', label: 'Context7 文档查询（内置）', builtin: true, desc: '实时拉取主流框架与库的最新官方文档和 API 示例，告别过时代码', url: 'https://context7.com/' },
    { name: 'sqlite', label: 'SQLite 只读数据库（内置）', builtin: true, desc: '直接查本地 SQLite 库表结构与调试数据，零修改风险', url: 'https://www.sqlite.org/docs.html' },
    { name: 'serena', label: 'Serena LSP 语义代码导航 MCP', builtin: false, desc: '对接项目 Language Server，按符号定义、引用关系与类型签名精准定位与重构', url: 'https://github.com/oraios/serena' },
    { name: 'github', label: 'GitHub 仓库协作', builtin: false, desc: '读取仓库源码、PR Diff、Issue 与 Actions 运行记录', url: 'https://github.com/github/github-mcp-server' },
    { name: 'deepwiki', label: 'DeepWiki 开源架构速读', builtin: false, desc: '免 Key 查阅任意 GitHub 开源项目架构文档与模块说明', url: 'https://deepwiki.com/' },
    { name: 'zread', label: '智谱 Zread 源码检索', builtin: false, desc: '中文高精度检索 GitHub 开源仓库代码与结构', url: 'https://open.bigmodel.cn/usercenter/apikeys' },
    { name: 'playwright', label: 'Playwright 浏览器自动化', builtin: false, desc: '端到端前端 UI 回归测试、页面渲染巡检与截图核验', url: 'https://github.com/microsoft/playwright-mcp' },
];

/** Work · 编程开发生态官方直链 */
export const CODING_ECOSYSTEM_LINKS = [
    { name: 'deepseek-api-docs', label: 'DeepSeek 官方 API 与推理模型文档', desc: 'DeepSeek V4 / Reasoner / Chat 协议规范、思考模式、工具调用与前缀缓存计费说明', url: 'https://api-docs.deepseek.com/' },
    { name: 'deepseek-platform', label: 'DeepSeek 开放平台控制台', desc: '管理 API Key、用量统计、缓存命中账单与模型配额', url: 'https://platform.deepseek.com/' },
    { name: 'biome-docs', label: 'Biome（Rust Lint & 格式化文档）', desc: '毫秒级 JS/TS/JSON/CSS 检查与格式化，写后自动修复闭环标配', url: 'https://biomejs.dev/' },
    { name: 'oxc-docs', label: 'Oxc / Oxlint 极速工具链', desc: '零配置 Rust 编写的 JS/TS 静态检查器与解析器，瞬间拦截低级缺陷', url: 'https://oxc.rs/' },
    { name: 'semgrep-rules', label: 'Semgrep 静态安全规则库', desc: '覆盖 OWASP Top 10 与常见并发/注入缺陷的跨语言语义扫描规则集', url: 'https://semgrep.dev/r' },
    { name: 'ast-grep-docs', label: 'ast-grep 语法树规则文档', desc: '编写跨语言 AST 搜索与安全重构规则（JS/TS/Python/Go/C/Rust）', url: 'https://ast-grep.github.io/' },
    { name: 'astral-ruff', label: 'Astral Ruff & uv 文档', desc: '新一代 Rust Python 极速 Linter 与依赖管理工具链', url: 'https://docs.astral.sh/' },
    { name: 'git-worktree-docs', label: 'Git Worktree 多 Agent 隔离指南', desc: '并行跑多个编程 Agent 时为每个任务开辟独立分支目录，彻底杜绝文件踩踏', url: 'https://git-scm.com/docs/git-worktree' },
];

/** Work · 攻防安全推荐 MCP（带官方源码/文档链接） */
export const SECURITY_MCP_LINKS = [
    { name: 'playwright', label: 'Playwright 浏览器验证 MCP', builtin: false, desc: '自动化验证 SPA 登录鉴权流程、DOM XSS、CSRF 与真实渲染态漏洞', url: 'https://github.com/microsoft/playwright-mcp' },
    { name: 'ghidra-mcp', label: 'GhidraMCP（二进制逆向 MCP）', builtin: false, desc: '向 AI 暴露反编译伪代码、函数交叉引用与符号重命名，加速逆向与 Pwn 分析', url: 'https://github.com/LaurieWired/GhidraMCP' },
    { name: 'hexstrike-mcp', label: 'HexStrike / Security CLI MCP', builtin: false, desc: '将 Nmap、Nuclei、SQLMap、Rizin 等攻防工具标准化封装为 MCP 供多 Agent 编排', url: 'https://github.com/0x4m4/hexstrike-ai' },
    { name: 'github', label: 'GitHub 白盒源码审计', builtin: false, desc: '直连目标开源仓库拉取 Commit / PR / 历史泄露做白盒安全审计', url: 'https://github.com/github/github-mcp-server' },
];

/** Work · 电子取证推荐 MCP（带官方源码/文档链接） */
export const FORENSICS_MCP_LINKS = [
    { name: 'forensics', label: 'JANUS 内置取证引擎 MCP（内置）', builtin: true, desc: '提供本机磁盘/内存/流量/检材检索库与只读分析接口，数据不出本机', url: 'https://modelcontextprotocol.io/docs/getting-started/intro' },
    { name: 'sqlite', label: 'SQLite 只读证据库 MCP（内置）', builtin: true, desc: '零修改风险只读查询微信/浏览器/手机备份/案件 SQLite 证据数据库', url: 'https://www.sqlite.org/docs.html' },
    { name: 'winforensics-mcp', label: 'Winforensics MCP（Windows 工件分析）', builtin: false, desc: '自然语言直接解析 EVTX、注册表 Hive、$MFT、Prefetch 与 Amcache 工件', url: 'https://github.com/x746b/winforensics-mcp' },
    { name: 'velociraptor-mcp', label: 'Velociraptor MCP（终端实时狩猎）', builtin: false, desc: '通过自然语言驱动 VQL 工件采集、终端状态核查与 IOC 全网碰撞', url: 'https://github.com/Velocidex/velociraptor' },
];

/** Work · 电子取证生态官方直链 */
export const FORENSICS_ECOSYSTEM_LINKS = [
    { name: 'iso-27037', label: 'ISO/IEC 27037 数字证据保全与保管链标准', desc: '国际权威电子证据识别、收集、获取与保全准则（DEFR/DES 职责与前后二次哈希验证）', url: 'https://www.iso.org/standard/44381.html' },
    { name: 'sans-dfir-posters', label: 'SANS DFIR 官方取证速查海报', desc: 'Windows 工件、内存取证、MACB 超级时间线与易失性优先级（Order of Volatility）权威参考', url: 'https://www.sans.org/posters/' },
    { name: 'eztools', label: 'Eric Zimmerman EZTools（Windows 取证金标准）', desc: '一站下载 MFTECmd / PECmd / EvtxECmd / RECmd / LECmd 全套结构化解析工具', url: 'https://ericzimmerman.github.io/#!index.md' },
    { name: 'autopsy', label: 'Autopsy & The Sleuth Kit', desc: '开源磁盘镜像与文件系统深度取证平台（支持本地 AI / MCP 扩展）', url: 'https://www.sleuthkit.org/autopsy/' },
    { name: 'plaso', label: 'Plaso / log2timeline 超级时间线', desc: '整合磁盘、日志、浏览器与注册表痕迹的跨源时间线分析引擎', url: 'https://plaso.readthedocs.io/' },
    { name: 'cyberchef-dfir', label: 'CyberChef（编码 / 加密 / 流量解码台）', desc: '快速试验 Base64 / XOR / AES / 压缩流与取证数据提取配方', url: 'https://gchq.github.io/CyberChef/' },
];

/** Chat 模式专属推荐 MCP（带官方源码/文档链接） */
export const CHAT_MCP_LINKS = [
    { name: 'time', label: '时间与时区（内置）', builtin: true, desc: '实时本机时间与跨时区换算，日常日程/会议排期零误差', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/DateTimeFormat' },
    { name: 'memory', label: '个人长期记忆（内置）', builtin: true, desc: '跨会话记住你的偏好、常用资料、联系背景与习惯', url: 'https://github.com/modelcontextprotocol/servers/tree/main/src/memory' },
    { name: 'markitdown', label: 'MarkItDown 文档解析 MCP', builtin: false, desc: '微软官方 MCP，将 PDF / Office / 音频与压缩包直接转干净 Markdown 交给 AI', url: 'https://github.com/microsoft/markitdown' },
    { name: 'zotero-mcp', label: 'Zotero 本地文献与引用 MCP', builtin: false, desc: '直连本机 Zotero PDF 文献库与精确引用元数据，从源头杜绝编造 DOI 与参考文献', url: 'https://www.zotero.org/' },
    { name: 'notion', label: 'Notion 知识库与待办 MCP', builtin: false, desc: '直连个人 Notion 笔记、数据库与任务看板，在对话里直接检索和归档', url: 'https://developers.notion.com/docs/mcp' },
    { name: 'obsidian', label: 'Obsidian 本地双链笔记 MCP', builtin: false, desc: '本地优先读取和整理你的 Obsidian Markdown 知识库，隐私完全留在本地', url: 'https://obsidian.md/' },
    { name: 'fetch', label: 'Fetch 网页正文抓取', builtin: false, desc: '免 Key 把任意网页转换为干净 Markdown 供研读与总结', url: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch' },
    { name: 'filesystem', label: 'Filesystem 文件整理', builtin: false, desc: '按授权目录安全读取、分类与归档桌面/文档/下载文件夹', url: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem' },
    { name: 'zhipu-search', label: '智谱联网搜索', builtin: false, desc: '中文日常资讯、评测与比价的高质量联网检索', url: 'https://open.bigmodel.cn/usercenter/apikeys' },
    { name: 'zhipu-reader', label: '智谱网页读取', builtin: false, desc: '把长文章/公众号/博客提取为纯净结构化正文', url: 'https://open.bigmodel.cn/usercenter/apikeys' },
];

/** Chat 日常效率生态官方直链 */
export const DAILY_ECOSYSTEM_LINKS = [
    { name: 'obsidian-app', label: 'Obsidian（本地优先 Markdown 知识库）', desc: '纯文本双链笔记仓库，推荐 /Sources → /Atomized Notes → /Syntheses 结构沉淀', url: 'https://obsidian.md/' },
    { name: 'zotero-app', label: 'Zotero（本地开源文献与 DOI 管理）', desc: '配合本地 PDF 归档与引用校验，打造零幻觉有据研读与论文/报告写作闭环', url: 'https://www.zotero.org/' },
    { name: 'crossref-doi', label: 'Crossref（学术 DOI 权威核验检索）', desc: '交叉核验论文 DOI、作者与发表年份真伪，防范生成式模型幻觉引文', url: 'https://search.crossref.org/' },
    { name: 'typst-docs', label: 'Typst 现代排版文档', desc: '比 LaTeX 轻快百倍的 Rust 排版系统，让 AI 秒出高颜值 PDF 报告与简历', url: 'https://typst.app/docs/' },
    { name: 'markitdown-repo', label: 'Microsoft MarkItDown 文档转换', desc: 'Office / PDF / 音视频 / 网页转 LLM 友好 Markdown 的开源标准工具', url: 'https://github.com/microsoft/markitdown' },
    { name: 'duckdb-sql', label: 'DuckDB 本地大表 SQL 指南', desc: '无需建库，一行 SQL 秒算百万行 CSV / Excel / JSON / Parquet 账单与报表', url: 'https://duckdb.org/docs/' },
];

/** Work 攻防模块配套推荐资源（带官方链接） */
export const SECURITY_ECOSYSTEM_LINKS = [
    { name: 'owasp-agentic-2026', label: 'OWASP Top 10 for Agentic Applications (2026)', desc: '覆盖 ASI01 目标劫持、ASI02 工具滥用、ASI04 供应链与 ASI06 记忆投毒的 2026 权威框架', url: 'https://genai.owasp.org/' },
    { name: 'owasp-mcp', label: 'OWASP MCP Top 10 安全规范', desc: '防范 MCP03 Tool Poisoning、跨服凭证泄露与命令注入的 2026 Agent 协议安全基线', url: 'https://owasp.org/www-project-mcp-top-10/' },
    { name: 'nuclei-templates', label: 'Nuclei 官方模板库', desc: '更新官方 YAML 漏洞检测模板（运行 nuclei -ut 即可一键同步）', url: 'https://github.com/projectdiscovery/nuclei-templates' },
    { name: 'seclists', label: 'SecLists 常用字典集', desc: 'Web 目录/参数/子域名 Fuzz 常用开源字典集合（配合 FFUF）', url: 'https://github.com/danielmiessler/SecLists' },
    { name: 'hacktricks', label: 'HackTricks 渗透与提权手册', desc: 'Web、Linux/Windows 提权、内网横向与云安全实战速查知识库', url: 'https://book.hacktricks.wiki/' },
    { name: 'pwntools', label: 'Pwntools（Python Pwn 库）', desc: 'CTF Pwn 交互与 ELF 利用脚本标准库（pip install pwntools）', url: 'https://github.com/Gallopsled/pwntools' },
    { name: 'cyberchef', label: 'CyberChef 在线编解码台', desc: '经典编码/加密/压缩/流量数据快速试验台', url: 'https://gchq.github.io/CyberChef/' },
];

/** Work · 应急响应（IR / SOC）推荐 MCP */
export const IR_MCP_LINKS = [
    { name: 'forensics', label: 'JANUS 内置取证与检索 MCP（内置）', builtin: true, desc: '本地零外传执行检材 FTS5 全文检索、跨案 IOC 碰撞与磁盘/内存/流量只读查询', url: 'https://modelcontextprotocol.io/docs/getting-started/intro' },
    { name: 'sqlite', label: 'SQLite 只读证据库 MCP（内置）', builtin: true, desc: '只读排查导出的告警库、历史记录与本地应急证据数据库', url: 'https://www.sqlite.org/docs.html' },
    { name: 'time', label: '标准 UTC / 时区基准 MCP（内置）', builtin: true, desc: '应急时间线跨主机/跨日志时区归一化必备基准时钟', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/DateTimeFormat' },
    { name: 'markitdown', label: 'MarkItDown 告警与报告文档 MCP', builtin: false, desc: '将 PDF / Word / Outlook 钓鱼邮件与告警附件直接转为 Markdown 供快速分诊', url: 'https://github.com/microsoft/markitdown' },
    { name: 'velociraptor-mcp', label: 'Velociraptor 终端狩猎 MCP', builtin: false, desc: '对接 VQL 终端实时工件采集、内存/进程/持久化批量狩猎', url: 'https://github.com/Velocidex/velociraptor' },
];

/** Work · 应急响应（IR / SOC）2026 蓝队标准与规则生态直链 */
export const IR_ECOSYSTEM_LINKS = [
    { name: 'nist-800-61r3', label: 'NIST SP 800-61 Rev. 3（CSF 2.0 应急响应权威指南）', desc: '2025/2026 最新 CSF 2.0 六大职能（GV/ID/PR/DE/RS/RC）对齐版事件响应与治理框架', url: 'https://csrc.nist.gov/pubs/sp/800/61/r3/final' },
    { name: 'mitre-d3fend', label: 'MITRE D3FEND（蓝队防御对策知识图谱）', desc: '与 ATT&CK 精确配对的标准防御、隔离、加固与检测技术分类体系（D3-PSA / D3-NI / D3-CR）', url: 'https://d3fend.mitre.org/' },
    { name: 'cisa-playbooks', label: 'CISA 联邦安全事件与漏洞响应手册', desc: '美国 CISA 官方标准化 SOC 分诊、遏制、根除、恢复与通报操作清单', url: 'https://www.cisa.gov/resources-tools/resources/federal-government-cybersecurity-incident-and-vulnerability-response-playbooks' },
    { name: 'mitre-attack', label: 'MITRE ATT&CK Enterprise 知识矩阵', desc: '权威攻击战术与技术编号（T1059 / T1053 / T1003 / T1505）映射与缓解参考', url: 'https://attack.mitre.org/' },
    { name: 'sigmahq', label: 'SigmaHQ 官方开放检测规则库', desc: '数千条社区验证的高质量 Windows / Linux / Cloud / Web Sigma 检测规则', url: 'https://github.com/SigmaHQ/sigma' },
    { name: 'yara-forge', label: 'YARA Forge / YARA-X 规则文档', desc: 'VirusTotal 新一代 Rust YARA-X 与精选低误报蓝队恶意软件/Webshell 狩猎规则集', url: 'https://virustotal.github.io/yara-x/' },
    { name: 'sysinternals-suite', label: 'Microsoft Sysinternals 官方套件', desc: 'Autoruns / Process Explorer / ProcMon / TCPView Windows 应急必备组合', url: 'https://learn.microsoft.com/sysinternals/' },
];
