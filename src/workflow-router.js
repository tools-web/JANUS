// 智能工作流路由与参数提取器（纯函数，零 I/O，本地模型与联网模型共用）：
// 1. 根据用户问题 + 附件/路径信号 + 当前 Work/Chat 模式 + 是否为本地模型，精准匹配最适合的工作流；
// 2. 严格屏蔽简单问答与寒暄，避免误触发；
// 3. 自动从用户描述中提取必填输入草稿（文件路径、URL、题目/需求原文），支持一键启动与 Agent 自动调用。

const CHAT_IDS = new Set(['daily-briefing', 'daily-doc-polish', 'daily-plan-text', 'daily-plan-organize', 'daily-grounded-research']);
const FORENSICS_IDS = new Set([
    'dfir-competition', 'server-forensics', 'disk-forensics', 'memory-forensics',
    'traffic-analysis', 'mobile-forensics', 'apk-malware-reverse', 'data-crypto-forensics', 'forensics',
]);
export const FLAG_FIRST_SECURITY_IDS = new Set(['flag-rush', 'race']);
const SECURITY_IDS = new Set([
    'flag-rush', 'web-pentest-ctf', 'binary-pwn-reverse', 'awdp-defense', 'awd-attack-defense',
    'agentic-mcp-security-audit', 'sbom-supply-chain-audit', 'ctf', 'team', 'race',
]);
const IR_IDS = new Set([
    'incident-response', 'ir-live-triage', 'ir-detection-rules',
]);

export function workflowCategoryOf(wf) {
    if (['coding', 'security', 'forensics', 'ir', 'daily'].includes(wf?.category))
        return wf.category;
    if (wf?.mode === 'chat' || CHAT_IDS.has(wf?.id))
        return 'daily';
    if (IR_IDS.has(wf?.id))
        return 'ir';
    if (FORENSICS_IDS.has(wf?.id))
        return 'forensics';
    if (SECURITY_IDS.has(wf?.id))
        return 'security';
    return 'coding';
}

export function workflowModeOf(wf) {
    return workflowCategoryOf(wf) === 'daily' ? 'chat' : 'work';
}

export function isLocalWorkflowFriendly(wf) {
    const steps = Array.isArray(wf?.steps) ? wf.steps : [];
    let branches = 0, reviewRounds = 0;
    for (const s of steps) {
        if (s.kind === 'parallel')
            branches += Array.isArray(s.branches) ? s.branches.length : 0;
        if (s.kind === 'team')
            branches += Array.isArray(s.tasks) ? s.tasks.length : 0;
        if (s.kind === 'review')
            reviewRounds += Number.isInteger(s.maxRounds) ? s.maxRounds : 3;
    }
    return !(branches >= 3 || reviewRounds >= 5 || steps >= 10 || steps.length >= 10);
}

/**
 * 0.98：输入框每停顿一下就在主进程跑一遍这里的几十条正则；主进程一卡整个窗口就打不了字。
 * 实测 6 万字时每按一个键卡 0.7 秒、12 万字卡 6 秒——几乎全耗在一条 `1\..*2\..*取证`（带 s 标志）的回溯上。
 * 所以：① 正则只看开头 SCAN_HEAD 字 + 结尾 SCAN_TAIL 字（意图一般写在开头或"以上…帮我…"的结尾，中间多是贴的日志 / 代码）；
 * ② 「依次出现 A…B…C」这种规则改成线性的 indexOf（不回溯，和原来的语义一样）。
 */
export const SCAN_HEAD = 2000;
export const SCAN_TAIL = 1000;
export function scanWindow(text) {
    const t = String(text ?? '');
    return t.length <= SCAN_HEAD + SCAN_TAIL ? t : `${t.slice(0, SCAN_HEAD)}\n${t.slice(-SCAN_TAIL)}`;
}
/** 依次出现 parts（不区分大小写），线性时间；对象带 test() 方便和正则放在同一个数组里 */
function inOrder(...alternatives) {
    return {
        test(text) {
            const t = String(text ?? '').toLowerCase();
            return alternatives.some(parts => {
                let i = 0;
                for (const p of parts) {
                    const j = t.indexOf(p.toLowerCase(), i);
                    if (j < 0)
                        return false;
                    i = j + p.length;
                }
                return true;
            });
        },
    };
}

/** 明显是寒暄或单步简单问答时，不推荐工作流 */
const TRIVIAL_QUERY =/^(?:你好|嗨|hi|hello|在吗|谢谢|感谢|好的|收到|ok|yes|no|取消|继续|今天几号|现在几点|帮我看下第\s*\d+\s*行|什么意思|怎么用|解释一下这行|翻译一下)[\s？?！!。.]*$/i;

const RULES = [
    // ── Work · 电子取证（9 项） ──
    {
        id: 'dfir-competition',
        reason: '多检材取证比武总控（认案认题认时 + 7 大模块联动）',
        strong: [/取证比武|美亚杯|盘古石|长安杯|多检材|综合取证|取证大赛|FIC.*取证/i],
        // 原来是 /Q1.*Q2|第1题.*第2题|1\..*2\..*取证/is：长文本里一堆「1.」「2.」时是立方级回溯（0.98 卡顿根因）
        medium: [inOrder(['Q1', 'Q2'], ['第1题', '第2题'], ['1.', '2.', '取证'])],
    },
    {
        id: 'server-forensics',
        reason: '服务器取证重构（SSH / Docker / Web / 数据库 / Webshell）',
        strong: [/服务器取证|ssh.*取证|容器.*取证|overlay2.*取证|网站后台.*取证|服务器镜像.*取证/i],
        medium: [/docker\s+ps|webshell.*数据库|mysql.*取证|linux.*服务器.*分析/i],
    },
    {
        id: 'disk-forensics',
        reason: '磁盘与计算机镜像取证（分区 / BitLocker / 已删恢复 / EVTX）',
        strong: [/磁盘取证|计算机取证|硬盘镜像|(?:\.(?:e01|ex01|vmdk|vhdx|vhd|qcow2|dd)\b)/i, /bitlocker|veracrypt|\$mft|\$usnjrnl|恢复.*已删|已删.*恢复/i],
        medium: [/注册表.*取证|prefetch|lnk.*取证|分区.*取证|lovelycarve/i],
    },
    {
        id: 'memory-forensics',
        reason: '内存镜像取证（StarMem / Volatility 3 / 注入 / 凭据 / Dump）',
        strong: [/内存取证|内存镜像|内存转储|(?:\.(?:vmem|dmp|lime|mem)\b)/i, /\b(?:volatility|vol3|starmem|malfind|hashdump|psscan|netscan)\b/i],
        medium: [/\.raw\b.*(?:进程|内存|凭据|密码|木马|外连|注入)/i, /(?:进程|内存|木马|注入).*\.raw\b/i],
    },
    {
        id: 'traffic-analysis',
        reason: '流量包分析（Pcap / tshark / Webshell 解密 / 盲注 / USB）',
        strong: [/流量分析|流量取证|抓包分析|(?:\.(?:pcapng|pcap|cap)\b)/i, /冰蝎|哥斯拉|蚁剑|菜刀.*流量|盲注.*流量|usb.*流量|tshark/i],
        medium: [/追踪.*流|导出.*http.*对象|数据包.*分析/i],
    },
    {
        id: 'mobile-forensics',
        reason: '手机取证（iOS / Android / 微信 / WhatsApp / 相册 / 删除记录）',
        strong: [/手机取证|移动取证|ios.*取证|android.*取证|安卓.*取证|弘连|火眼|goldeneyes|photos\.sqlite|chatstorage\.sqlite|enmicromsg|idevice_info/i],
        medium: [/微信.*聊天.*取证|whatsapp.*取证|手机备份|itunes.*备份|imei.*luhn/i],
    },
    {
        id: 'apk-malware-reverse',
        reason: 'APK 反编译与恶意程序静态逆向（DIE / JADX / Apktool / CAPA / FLOSS）',
        strong: [/apk.*(?:逆向|分析|反编译|取证|查壳|木马|涉诈)|(?:\.apk\b)/i, /恶意(?:程序|软件|样本).*(?:逆向|分析)|木马.*(?:分析|逆向|c2)|jadx|apktool/i],
        medium: [/签名.*sha1|androidmanifest|lib.*\.so.*逆向|涉诈.*app/i],
    },
    {
        id: 'data-crypto-forensics',
        reason: '数据研判与虚拟币资金追踪（DuckDB / SQLite / Python 精算 / EVTX 时间线）',
        strong: [/资金追踪|数据研判|虚拟币.*(?:追踪|取证|统计)|usdt.*(?:流水|地址|追踪)|涉案.*(?:金额|流水|充值)|钱包地址.*(?:归集|关联)/i],
        medium: [/流水.*(?:统计|汇总|去重)|evtx.*时间线|hayabusa|chainsaw|跨案.*碰撞/i],
    },
    {
        id: 'forensics',
        reason: '单题电子取证分析（线索追踪 / 隐写 / 元数据 / 检材排查）',
        strong: [/隐写.*(?:分析|提取|取证)|zsteg|steghide|binwalk|exiftool.*取证|检材分析/i],
        medium: [/取证.*(?:题目|检材|线索)|找.*隐藏.*密码/i],
    },

    // ── Work · 攻防极速夺旗（Flag-First 核心流优先） ──
    {
        id: 'flag-rush',
        reason: '极速夺旗（1 步直取 Flag，跳过连通性测试、建模与额外核验）',
        strong: [/极速.*(?:夺旗|ctf|拿.*flag)|(?:直接|快速|直取|秒|拿|找|抢|读|获取).*flag|flag\{|\bctf\b.*(?:题|解|flag|附件|靶机)|打靶|打这个靶机/i],
        medium: [/这道.*(?:ctf|题)|帮我(?:打|解).*靶/i],
    },
    {
        id: 'sbom-supply-chain-audit',
        reason: 'SBOM 资产清单与开源供应链 CVE 审计（Syft / Grype / Google OSV-Scanner / Trivy）',
        strong: [/\bsbom\b|cyclonedx|spdx|供应链.*(?:扫描|审计|漏洞)|osv-scanner|\bsyft\b|\bgrype\b|依赖.*cve.*扫描/i],
        medium: [/排查.*第三方依赖.*漏洞|sca.*扫描/i],
    },
    {
        id: 'agentic-mcp-security-audit',
        reason: 'AI Agent & MCP 防御安全审计（OWASP Agentic Top 10 2026 & MCP Top 10）',
        strong: [/owasp.*(?:mcp|agentic)|mcp.*安全审计|agent.*安全审计|tool\s*poisoning|工具投毒|prompt\s*injection.*审计|asi0[1-9]|mcp0[1-9]/i],
        medium: [/审计.*mcp.*配置|检查.*agent.*权限边界/i],
    },
    {
        id: 'web-pentest-ctf',
        reason: '授权 Web 攻防与渗透测试（HTTPX / Katana / FFUF / Nuclei / PoC）',
        strong: [/web.*(?:攻防|渗透|打点|测试)|授权渗透|靶场.*(?:渗透|测试|打点)|目录扫描|目录爆破|资产指纹|nuclei|httpx|ffuf|katana/i],
        medium: [/https?:\/\/[^\s]+.*(?:漏洞|渗透|扫描|注入|ssrf|rce|越权|测试)/i],
    },
    {
        id: 'binary-pwn-reverse',
        reason: '二进制逆向、脱壳与 Pwn 分析（DIE / UPX / CAPA / FLOSS / Ghidra / IDA）',
        strong: [/二进制逆向|逆向分析|脱壳|crackme|pwn.*(?:题|利用|exp|exploit)|(?:\.(?:elf|so|exe|dll)\b).*(?:逆向|脱壳|pwn|分析|flag)/i, /(?:逆向|脱壳|pwn|反编译).*(?:\.(?:elf|so|exe|dll)\b)|ghidra|ida.*逆向|\bupx\b/i],
        medium: [/栈溢出|堆利用|rop.*链|z3.*求解|逆向.*算法/i],
    },
    {
        id: 'awdp-defense',
        reason: 'AWDP 本地防守修复与回滚验收（原件基线 / 补丁重建 / 回滚演练）',
        strong: [/\bawdp\b|awdp.*(?:防守|修复|补丁)|健康基线.*回滚|补丁包.*回滚/i],
        medium: [/checker.*(?:防守|补丁|修复)/i],
    },
    {
        id: 'awd-attack-defense',
        reason: 'AWD 攻防加固与演练（极速排漏 / 查后门 / 副本热修补 / 防误杀）',
        strong: [/\bawd\b(?!p)|awd.*(?:加固|防守|攻防|排漏)|热修补.*防误杀|查后门.*加固/i],
        medium: [/攻防赛.*加固|批量.*查后门/i],
    },
    // ── Work · 应急响应（IR / SOC 蓝队） ──
    {
        id: 'ir-live-triage',
        reason: '应急现场快速分诊与遏制（NIST 800-61r3 / ATT&CK 映射 / HITL 止血审批）',
        strong: [/现场.*分诊|应急.*(?:遏制|止血|处置|分诊)|nist.*800-61|att&ck.*映射|失陷主机.*隔离|主机被黑.*怎么处置/i],
        medium: [/edr.*告警.*排查|可疑外连.*止血|应急处置方案/i],
    },
    {
        id: 'ir-detection-rules',
        reason: 'Sigma & YARA 蓝队检测规则工程（规则编写 / 语法校验 / SIEM 转换）',
        strong: [/sigma.*规则|yara.*规则|写.*(?:sigma|yara)|生成.*(?:sigma|yara)|检测规则.*编写|狩猎规则/i],
        medium: [/siem.*检测|splunk.*kql.*规则|webshell.*yara/i],
    },
    {
        id: 'incident-response',
        reason: '安全事件应急响应与入侵溯源（时间线 / IOC / 持久化清除 / 加固）',
        strong: [/应急响应|入侵溯源|被黑了|失陷主机|异常外连.*排查|勒索.*应急|持久化.*排查|攻击时间线/i],
        medium: [/安全事件.*处置|挖矿木马.*排查|后门.*溯源|(?:\.evtx\b).*(?:入侵|攻击|异常)/i],
    },
    {
        id: 'race',
        reason: '多题并发夺旗（1 步并发派工直取 Flag）',
        strong: [/ctf.*比赛.*(?:协调|并发|题单)|dasctf|ctfd|gzctf|比赛平台.*做题|多题并发.*flag/i],
        medium: [/多道.*ctf.*题|整场.*ctf/i],
    },
    {
        id: 'ctf',
        reason: 'CTF 极速直解（1 步直取 Flag，零多余步骤）',
        strong: [/\bctf\b.*(?:writeup|wp)/i],
        medium: [/这道.*ctf|帮我解.*题.*flag/i],
    },

    // ── Work · 编程开发（核心高频项） ──
    {
        id: 'deepseek-agent-team',
        reason: '多智能体协作团队攻坚（共享任务 DAG + CAS 认领 + 并行实现与交叉审查）',
        strong: [/多智能体|agent\s*team|共享任务板/i, /协作团队|协同攻坚|组建.*(?:协作|开发).*团队|团队协作.*(?:开发|重构|实现)/i],
        medium: [/多角色.*并行.*实现|并行.*拆解.*实现/i],
    },
    {
        id: 'ralph-iterative-fix',
        reason: 'Ralph 持久化迭代纠错闭环（全新干净上下文 + 交接单 + 确定性验收循环）',
        strong: [/\bralph\b|迭代纠错|持续迭代.*(?:修复|通过)|循环.*(?:跑测试|修复).*直到通过|自动纠错闭环/i],
        medium: [/反复.*修复.*测试.*通过|修到.*全部通过/i],
    },
    {
        id: 'deepseek-deep-architect',
        reason: '深度架构并行设计与分叉实现（subagent_fork 并行调研 + 审批 + 团队落地）',
        strong: [/深度架构.*设计|并行.*架构.*(?:调研|设计)|架构设计.*并.*实现|subagent.?fork/i],
        medium: [/重构.*架构.*落地|系统架构.*方案.*实现/i],
    },
    {
        id: 'code-security-audit',
        reason: '代码安全审计与修复（Gitleaks / ast-grep / 危险汇点 / 回归测试）',
        strong: [/代码安全审计|代码审计|审计.*(?:漏洞|安全)|查.*硬编码密钥|gitleaks|排查.*(?:注入|越权|xss|ssrf|路径穿越)/i],
        medium: [/安全漏洞.*修复|安全审查.*代码/i],
    },
    {
        id: 'tdd-loop',
        reason: 'TDD 测试驱动开发（设计用例 → 红灯测试 → 最小转绿 → 门禁审查）',
        strong: [/\btdd\b|测试驱动开发|先写.*失败测试/i],
        medium: [/红绿重构|先写测试再实现/i],
    },
    {
        id: 'bugfix',
        reason: '定位根因 → 复现并修复 Bug → 验证与复查',
        strong: [/修(?:复|一下|个).*bug|定位.*(?:报错|崩溃|异常|原因).*修|复现.*修复|排查.*bug/i],
        medium: [/报错.*帮我修|崩溃.*修复|白屏.*修|修复.*失败/i],
    },
    {
        id: 'local-steady',
        reason: '本地模型稳步开发（fd/rg 定位 → 小步拆解 → 一步一验，省上下文）',
        strong: [/本地模型.*开发|稳步开发|小步.*实现/i],
        general: [/(?:开发|实现|新增|做一个|加一个|加个).{0,24}(?:新功能|功能模块|模块|页面|接口|组件)/i],
        medium: [/修改.*代码.*测试|重构.*实现/i],
    },
    {
        id: 'software-change',
        reason: '严谨工程代码修改（保护工作区改动 → 基线 → 最小实现 → 回归审查）',
        strong: [/软件开发|代码修改.*验收|严谨.*修改.*代码/i],
        general: [/(?:开发|实现|新增|做一个|加一个|加个).{0,24}(?:新功能|功能模块|模块|页面|接口|组件)/i],
        medium: [/改一下.*功能|调整.*实现/i],
    },
    {
        id: 'feature',
        reason: '新功能开发（规划方案 → 确认 → 实现自测 → 审查总结）',
        strong: [/新功能开发|设计.*实现方案.*开发|规划.*确认.*实现/i],
        medium: [/加一个.*新功能|做一个.*新功能/i],
    },
    {
        id: 'review',
        reason: '多视角代码审查（正确性 + 安全 + 性能与可维护性）',
        strong: [/代码审查|code\s*review|审查.*(?:改动|diff|代码|pr)|多视角.*审查/i],
        medium: [/帮我\s*review|检查.*未提交.*改动/i],
    },
    {
        id: 'refactor',
        reason: '安全重构（ast-grep 盘点调用点 → 小步重构 → 行为不变验证）',
        strong: [/重构.*(?:代码|模块|函数|项目)|抽离.*公共|ast-grep.*重构/i],
        medium: [/代码重构|优化.*代码结构/i],
    },
    {
        id: 'tests',
        reason: '补充自动化单元测试（覆盖主路径、边界与异常）',
        strong: [/补充.*测试|补.*单测|写.*单元测试|增加测试覆盖/i],
        medium: [/为.*写测试|补一下.*test/i],
    },
    {
        id: 'release',
        reason: '发布前检查（Gitleaks 密钥 + 遗留 TODO + 依赖文档 + 构建测试）',
        strong: [/发布前检查|发版检查|上线前检查|release\s*check/i],
        medium: [/准备发版|发布清单/i],
    },
    {
        id: 'onboard',
        reason: '熟悉新项目（调研架构、构建与核心流程并生成 SOLO.md）',
        strong: [/熟悉.*(?:新项目|这个项目|代码库)|生成.*solo\.md|项目架构.*调研/i],
        medium: [/梳理.*项目结构|讲讲这个项目.*架构/i],
    },
    {
        id: 'context-handoff',
        reason: '长任务交接与经验沉淀（盘点进度 + 验收 + 沉淀规则 + 交接文档）',
        strong: [/长任务交接|交接文档|沉淀经验|总结进度.*交接/i],
        medium: [/新会话接续|整理.*交接/i],
    },

    // ── Chat · 日常事务 ──
    {
        id: 'daily-grounded-research',
        reason: '零幻觉有据研读与本地知识库写作（Local-First PKM / 引文核验门）',
        strong: [/有据写作|零幻觉.*(?:研读|写作|调研)|引文核验|obsidian.*知识库.*整理|zotero.*(?:文献|论文|研读)|文献综述.*引用/i],
        medium: [/核实.*doi|多篇.*(?:论文|pdf).*对比矩阵/i],
    },
    {
        id: 'daily-doc-polish',
        reason: '文档起草、润色与一键导出 Word / PPTX / PDF（Pandoc / Marp）',
        strong: [/写(?:一份|篇|个)?(?:周报|月报|邮件|总结|公文|通知|方案|演讲稿|述职)|润色.*(?:文章|周报|邮件|文档|稿件)|(?:转|导出|生成).*(?:word|docx|ppt|pptx|演示文稿|幻灯片)|pandoc|marp/i],
        medium: [/改一下.*(?:邮件|周报|文案)|帮我写.*(?:报告|发言稿|公告)/i],
    },
    {
        id: 'daily-briefing',
        reason: '网页 / 长文 / 视频字幕速读与横向调研简报（WebFetch / yt-dlp）',
        strong: [/提炼.*字幕|提取.*字幕|视频字幕|总结.*(?:视频|b站|bilibili|youtube|长文|文章|论文|网页)|知识简报|调研.*对比|横向对比/i, /(?:bilibili\.com|youtube\.com|youtu\.be)/i],
        medium: [/帮我读.*(?:网页|文章|pdf).*总结|https?:\/\/[^\s]+.*(?:总结|提炼|速读|简报)/i],
    },
    {
        id: 'daily-plan-organize',
        reason: '日程 / 旅行 / 学习规划，或大表格统计（DuckDB / jq）与文件安全归类',
        strong: [/(?:旅行|旅游|出游|行程|学习|备考|健身|日程).*(?:规划|计划|安排)|规划.*(?:行程|旅行|学习|日程)|整理.*(?:文件夹|桌面|下载目录|文件)|(?:分析|汇总|统计).*(?:账单|大表格|csv|xlsx|json)/i, /duckdb|(?:\.(?:csv|xlsx|parquet)\b).*(?:汇总|统计|分析|账单)/i],
        medium: [/帮我做个.*计划|文件归类|分类整理/i],
    },
];

// This only selects an ordinary Chat suggestion. The original input, file
// workflow and all execution/confirmation decisions are left untouched.
const PLAN_INTENT = /(?:旅行|旅游|出游|行程|学习|复习|读书|备考|健身|日程|练习|作息|课程|复盘|运动|跑步|晨跑|锻炼|训练)[^\n]{0,56}(?:规划|计划|安排|怎么排|排一下|排好|排成|排个)|(?:规划|计划|安排|排一下|排个)[^\n]{0,56}(?:行程|旅行|学习|复习|日程|练习|备考|作息|运动|跑步|晨跑|锻炼|训练)|(?:每天|每晚|每周|周末|周[一二三四五六日天])[^\n]{0,48}(?:安排|计划)/;
// A time expression alone ("明天会下雨吗") is not a request. Combine it
// with a request for sequencing, a recurring breakdown or a concrete schedule.
const TIME_CONTEXT = /时间|日程|行程|作息|假期|暑假|寒假|工作日|每天|每晚|每周|每月|周末|周[一二三四五六日天]|[今明后]天|[今明]晚|[这本上下](?:周|个月|月)|[上下]午|[早晚]上|小时|分钟|[一二三四五六七八九十两半\d]+(?:点|天|晚|日|周|个月)/;
const ARRANGEMENT = /规划|计划|安排|分配|排(?:个|好|一下|一份|出|成|下|序|一周|一天|两天|满)|怎么(?:排|安排|分配|穿插|练|学)|各占多久|各环节.{0,8}(?:占|分)|怎么轮|先后顺序|划.{0,8}时间段|拆一拆|哪几天.{0,12}哪几天|(?:时间|小时|分钟)怎么分|几点出门|先干啥|(?:按|排个|给个|列出|标出)(?:什么|先后)?(?:顺序|次序)|倒着推|分成.{0,6}(?:周|天)|每[天周].{0,12}(?:先后|该做|分工)|按(?:天|周|月|小时|时段)|分到每天|哪天.{0,12}(?:合适|好)|(?:帮我|给我|麻烦).{0,24}(?:捋|顺一下|倒推|搭配|排一排|分一下|拆开|分一分|排排)|(?:先做什么|如何安排|怎么分才|每[天周]学什么)|列.{0,16}(?:行程|日程|时间)/;
const PLAN_OUTPUT = /(?:给|列|做|排|设计|制定|生成|搭|拟|出)[^，,。；;\n]{0,32}(?:时间表|行程表?|日程表?|排班表|训练表|值日表|流程表|路线|作息表|课程表|复习表|进度表)|排(?:个|一下)?先后/;
function asksForPlan(text) {
    return PLAN_INTENT.test(text) || PLAN_OUTPUT.test(text) ||
        (TIME_CONTEXT.test(text) && (ARRANGEMENT.test(text) ||
            /(?:给我|帮我|列|做|搭).{0,24}(?:菜单|食谱|顺序|清单|餐单|打卡表|接送表)/.test(text)));
}
const PLAN_ACTION = /文件|目录|桌面|表格|账单|附件|路径|整理下载|另存|存盘|保存|存成|存为|存到|写入|落盘|加到日历|导出|生成文档|上传|发送|寄出|发出去|发出|发到|发给|发通知|发(?:一封|封|一条|条)(?:邮件|消息|通知)|转发给|发邮件|发消息|邮件|通知|润色|周报|演讲稿|打印|提醒|闹钟|日历|定时任务|待办|(?:创建|新建|添加|写入|同步)(?:一个|个)?日程|预约|预订|订票|订酒店|订房|订餐|下单|付款|购买|报名|添加到|同步|删除|移动|重命名|https?:\/\/|:[\\/]|duckdb|csv|xlsx|parquet|json|pdf|word|docx|ppt|excel/i;
// Match a whole declined action, not a negative word somewhere nearby.
// Keep questions, double negatives, and "不用保存文件并发邮件" on the normal path.
const NO_ACTION = /^(?:(?:请|你|也|先|再|暂时|暂且|就|并){0,4})(?:不要|不用|不需要|无需|不必|别|不)(?:再|真的|实际|直接)?(?:帮我|给我|替我)?(.+?)(?:了|即可|就行|就好)?$/;
const DECLINED_ITEMS = [
    /^(?:订票|订房|订餐|订酒店|预订|预约|购票|下单|付款|报名|另存)$/,
    /^(?:动|改|改动|修改|操作|更新|建)(?:我的)?(?:日历|日程|文件|目录)$/,
    /^(?:往|向|在)(?:我的)?日历(?:里|中)?(?:加|添加|写|写入)(?:东西|事项|内容|日程|提醒)?$/,
    /^(?:(?:设置|设|创建|新建|添加|开启|发|设定|建|加)(?:一个|个)?)?(?:日程|日历|打卡|定时|每日)?(?:提醒|闹钟|待办|日程)$/,
    /^(?:写入|加入|加到|添加到|同步到|同步|更新|创建)(?:我的)?(?:日历|日程)$/,
    /^(?:(?:创建|新建|建立|建|保存|存|生成|制作|导出|输出|写入|另存|提供|上传|下载|打印|做)(?:成|为)?(?:任何|一个|单独的)?)?(?:本地|实际的|实体|独立|单独)?(?:文件|文档|附件|表格|表格文件|电子表格|(?:excel|xlsx|pdf|word|docx|csv)(?:文件|表格|文档)?)$/i,
    /^(?:存|保存(?:到(?:本地|电脑|桌面|磁盘))?|落盘|存盘|导出|打印|发送|发出|发出去|寄出|真的发|实际发|代发|发|提交)$/,
    /^(?:发送|发|寄|发出|代发|推送|写|起草)(?:任何)?(?:邮件|电子邮件|消息|通知|短信|附件)$/,
];
// A table is a presentation choice only with a display cue. An uploaded
// table or a requested spreadsheet is still handled by the normal routes.
const CHAT_PLACE = /^(?:在(?:当前)?(?:聊天|对话|回复|消息)(?:框)?(?:里|中)|在这里|这里|当场)/;
const TABLE_PREFIX = /^(?:用|以|按|做成|整理成|列成|排成|写成|生成|给我|给出|列个|列|画|做|输出|展示)?(?:一张|一个|个|张)?(?:markdown)?表格/i;
function inlineTable(clause) {
    if (/^(?:聊天里|对话里|这里)(?:用|列个|给个)表格(?:就行|就好|即可)?$/.test(clause)) return true;
    if (!/表格/.test(clause) || !/聊天|对话|回复|这里|markdown|列出|展示|呈现|显示|排版|形式|格式|^用表格$/i.test(clause)) return false;
    const normalized = clause.replace(/(?:这里|聊天里|对话里|回复里)能(?:看|读|显示)的/, '');
    const body = normalized.replace(/^(?:只|就)?(?:直接)?/, '').replace(CHAT_PLACE, '').replace(/^(?:直接|给我)/, '');
    const prefix = TABLE_PREFIX.exec(body);
    if (!prefix) return false;
    const suffix = body.slice(prefix[0].length)
        .replace(/^(?:的形式|形式|格式)?(?:(?:就)?(?:列出来|列出|展示出来|展示|呈现|显示|给我|输出|回复|排版|写|贴|列|放))?/, '')
        .replace(CHAT_PLACE, '');
    return /^(?:就行|就好|即可|就可以|就够了)?$/.test(suffix);
}
// A subject or recipient often sits between the verb and the document
// (“拟一份停水公告”, “写封给物业的邮件”). Bound the gap to one short
// phrase and still check the rest of the request for real operations below.
// A document mentioned only to rule it out must not be resurrected
// by the older keyword score. Mask only the declined writing phrase for
// classification, never the following action or the actual form input.
const DECLINED_DRAFT = /(?:不是(?:要|让你|叫你|想)|没有要|不(?:想|用|需要|打算|要|必)?|无需|别|我(?:来|会自己|自己|负责))(?:再|先|给我|帮我|替我|让我|你|去|急着|真的|直接|实际){0,3}(?:写(?:作|成)?|拟(?:写)?|起草|代写|润色|改写)(?:一封|一份|一条|个|一篇|长|正式|活动|工作|群|这封|这份|任何|什么){0,3}(?:邮件|通知|公告|邀请函|短信|微信|消息|周报|月报|文案|草稿|报告|文章|正文|文稿|发言稿|长文|信)(?:的意思)?/g;
// Some requests reject a genre, others reject the entire suggestion
// ("只聊天，不用教我怎么回"). Remove only a bounded, explicitly
// declined phrase. Preserve a contrasting request and all original inputs.
const DECLINED_ADVICE = /(?:不用|不必|不要|无需|别|不需要|不是要)(?:再|先|你|帮我|替我|给我|教我|告诉我|建议我){0,3}(?:(?:怎么|如何)(?:回(?:复)?|写|说|讲|安排)|(?:列|排|做|制定|规划)(?:个|一份|一张|一下|出|成)?(?:训练表|日程表?|时间表|清单|计划|安排|路线|行程)|(?:给[^，,。；;！？!?\n]{1,10})?(?:拟|写|起草)(?:个|一份|一条|一段)?(?:通知|开场白|短信|回复|邮件|文案))/g;
function withoutDeclinedSuggestions(text) {
    const mask = (match, offset, source) => {
        const before = source.slice(Math.max(0, offset - 4), offset);
        const after = source.slice(offset + match.length, offset + match.length + 4);
        return /(?:不是|不能|不得|并非)$/.test(before) || /^(?:吗|么|[？?])/.test(after) ? match : ' ';
    };
    return text.replace(DECLINED_DRAFT, mask).replace(DECLINED_ADVICE, mask);
}

// In everyday speech the audience, medium or quoted text often comes
// before the request. Require a wording/revision cue, not just a genre.
const WRITING_CONTEXT = /通知|公告|短信|微信|邮件|请假条|邀请函|开场白|结束语|贺卡|便条|留言|寄语|祝福|回复|回信|文案|海报|标语|牌子|告示|小黑板|群里|朋友圈|简历|自我介绍|讲稿|发言|致辞|致谢|感谢信|道歉|这段|这句|这话|原文|[“”「」]/;
const WORDING_CUE = /(?:该|要|能|应该)?怎么(?:写|回|讲|说|表达|措辞)|写什么|(?:帮我|替我|麻烦|请|能不能|能给我).{0,16}(?:起草|写(?:个|一|几|下)|拟(?:个|一|下)|想想|想(?:个|一|两)|组织.{0,5}语言)|换个.{0,10}说法|改得.{0,12}(?:适合|简短|利落|得体|顺|亲切|自然|正式|好懂|客气)|只要正文/;
// An audience + a speech act or a request for ready-to-use words
// can signal drafting even when no formal document type is named.
const SPEECH_ACT = /措(?:个|一下)?辞|留(?:个|一条)?言|留(?:个|一张)?(?:便条|字条|纸条)|回(?:他|她|对方|人家|我|朋友)?(?:一|两|几)(?:句|行|条)|回得.{0,8}(?:稳妥|礼貌|自然|客气|委婉)|写(?:个|张|一张|一则).{0,12}(?:纸条|便签|字条|卡片|留言)|(?:给我|来|写)(?:一|两|几)(?:段|句|行|条).{0,12}(?:现成|能直接|可以直接|祝福|能贴|能发)/;
const REVISION_CUE = /顺一顺|捋顺|顺一下|改得像|改成.{0,8}口吻|换种说法|说得.{0,8}(?:委婉|客气|自然)|压短|精简一下|改得.{0,8}(?:像|口语|通顺|柔和|简洁)|润一润/;
const DRAFT_REQUESTS = [
    /(?:帮我|替我|给我|麻烦|请你|能不能|能否|你来)(?:先|直接|简单|想想)?(?:回(?:复)?(?:一|两|几)(?:句|条|段)|打个草稿|拟个稿|写个回复|组织.{0,6}(?:语言|措辞))/,
    /(?:润色|改写|重写|缩写|精简|改短)(?:成|为|一下|这段|这句|下面|以下|得|[：:])|(?:换|改)(?:个|一种).{0,10}说法/,
    /(?:这话|这句|这段|这样|这事).{0,12}怎么(?:讲|回|说|表达).{0,18}(?:才|能|好|合适)|(?:给我|帮我写)(?:一|两|几)句能直接(?:用|发|复制)/,
    /(?:写|拟|起草|代拟|编一|来一|给我一)[^，,。；;！？!?\n]{0,16}(?:微信|寄语|祝福|致辞|贺词|串场词|开场白|结束语|发言|致谢|道歉|回信|回复|评语|短评|简讯|邀请|感谢的话|自我介绍|朋友圈|标题|宣传语|请柬|留言|推荐信|申请信|求职信|小作文|文稿)/,
    /(?:怎么|如何)[^，,。；;！？!?\n]{0,12}(?:措辞|开口|回(?:复|答)?|说)[^，,。；;！？!?\n]{0,10}(?:得体|合适|委婉|礼貌|自然|客气)|(?:帮我|给我|替我|麻烦|请)(?:想|拟|组织|写|起|改)[^，,。；;！？!?\n]{0,16}(?:措辞|开头|结尾|说法|回法|回复|话术)|(?:给我|来|写)(?:一|两|几)(?:句|段)[^，,。；;！？!?\n]{0,12}(?:的话|能发|能用|能直接复制)/,
    /(?:这段|这句|邮件|介绍|文章|文案|说明|这封|这篇|这条|文字|原文|下面|以下)[^，,。；;\n]{0,24}(?:压到|压缩|缩短|精简|改短|改得|改写|润色|换个说法|改成.{0,8}语气)/,
    /(?:写(?!入)|拟|起草|改成|整理成|润色|修改|改一下|帮我回|回复)[^，,。；;！？!?\n]{0,24}(?:邮件|通知|公告|回信|周报|月报|邀请函|文案|演讲稿|发言稿|消息|短信|致歉信|感谢信|邀请信|申请书|请假条|说明信)/,
    /(?:邮件|通知|公告|回信|周报|月报|邀请函|文案|演讲稿|发言稿|消息|短信|致歉信|感谢信|邀请信|申请书|请假条|说明信)(?:的)?(?:草稿|初稿|文案|正文|模板|润色)/,
    /(?:润色|改写)(?:一下|这段|这句|下面|以下|得客气)|(?:这句|这段|这封|这篇|措辞|语气|文案)[^，,。；;\n]{0,24}(?:改得|改成|润色|改写)/,
    /(?:改得适合|改(?:得|成)(?:更|稍微|再)?(?:礼貌|委婉|客气|自然|正式|口语化|简洁|温和))/,
];
function asksForDraft(text) {
    if ((SPEECH_ACT.test(text) || (WRITING_CONTEXT.test(text) && REVISION_CUE.test(text))) &&
        !/(?:不用|不要|不必|无需|别)(?:你|帮我|给我|替我|教我)?(?:回|写|改|留|措|润|说)|是什么意思|有何区别/.test(text)) return true;
    if (WRITING_CONTEXT.test(text) && WORDING_CUE.test(text) &&
        !/(?:先别|不要|不用|不想|无需|不必)(?:帮我|替我)?(?:起草|写|润色|改写)/.test(text) &&
        !/(?:是什么意思|有什么区别|写作原理|格式要求|一般包括|如何设置|怎么设置)/.test(text)) return true;
    return DRAFT_REQUESTS.some(re => {
        const match = re.exec(text);
        return match && !/(?:不要|不用|不需要|无需|不必|别)(?:再)?(?:发|写|拟)/.test(match[0]) &&
            !/(?:不要|不用|不需要|无需|不必|别|不)(?:再|帮我)?$/.test(text.slice(Math.max(0, match.index - 10), match.index));
    });
}
function declinedOnly(text) {
    // Two explicit negatives may be adjacent: “不用表格也不用导出”.
    // Never treat “不用保存并发送” as two separately declined actions.
    return text.replace(/^也/, '').split(/也(?=不要|不用|不需要|无需|不必|别|不)/).every(part => {
        const negative = NO_ACTION.exec(part);
        return negative && negative[1].split(/或者|或|和/).every(item => DECLINED_ITEMS.some(re => re.test(item)));
    });
}
function presentationOnly(clause, writing, notice) {
    if (!PLAN_ACTION.test(clause)) return true;
    // Compact requests often omit the comma after the planning topic. Never
    // strip a real earlier operation, even when the last clause declines one.
    const lead = /^(.*?(?:计划|规划|安排|行程|日程|方案|文字|就行))(?=请|也|先|暂时|不要|不用|不需要|无需|不必|别|不|只|直接|在|用)/.exec(clause);
    const tail = lead && !PLAN_ACTION.test(lead[1]) ? clause.slice(lead[1].length) : clause;
    if (declinedOnly(tail) || inlineTable(tail)) return true;
    if (lead && /^(?:不|别|无需)/.test(tail)) return false;
    // A user handling a task themselves is different from asking us to do it.
    if (/^(?:邮件|消息|通知|酒店|票|文件|提醒|日历)?我(?:会)?(?:自己(?:会|来)?|来|负责)(?:发邮件|发消息|发通知|发|发送|转发|订|订票|预订|处理|保存文件|保存|设置提醒|设置|记)(?:就好|就行|即可)?$/.test(tail)) return true;
    if (!writing || /发邮件|发通知|发(?:一封|封|一条|条)(?:邮件|通知)/.test(tail)) return false;
    const recipient = /(?:写|拟|起草).{0,16}发给[^，,。；;！？!?]{1,16}的(?:短信|微信|邮件|消息|通知|信|文案)/;
    if (recipient.test(tail) && !PLAN_ACTION.test(tail.replace(recipient, ''))) return true;
    const audience = /是发给[^，,。；;！？!?\n]{1,16}的$/;
    if (audience.test(tail) && !PLAN_ACTION.test(tail.replace(audience, ''))) return true;
    // “拟通知，提醒同学…” describes the audience. A separate “通知大家”
    // or “设置提醒” can instead be an action. Do not erase those verbs.
    const directive = /^(?:请|再|然后|并|并且|同时|帮我)*(?:通知|转发)/;
    if (directive.test(tail) && !/^通知(?:草稿|正文|文案|模板)/.test(tail)) return false;
    const body = notice ? tail.replace(/^提醒(?=同学|同事|大家|家长|读者|成员|团队|住户|居民|员工|客户)/, '') : tail;
    return !PLAN_ACTION.test(body.replace(/邮件|通知|润色|周报|演讲稿/g, ''));
}
// Look for a requested change, not a bare noun. Either word order is
// common: "写进日历" / "日历里加上". Never infer permission from a match.
const FILE_TARGET = /文件|文档|目录|桌面|电脑|本地|磁盘|资料夹|表格|附件|硬盘|笔记|清单|(?:pdf|docx?|xlsx?|csv|pptx?|excel|word)\b|\.(?:md|txt|rtf|ics)\b|:[\\/]/i;
const FILE_WRITE = /写进|写入|填到|填进|追加|存进|存入|存到|存成|存为|另存|保存|落盘|导出|覆盖|更新到|放到|放进|放在|生成|做成|制成|建(?:个|好|一个|立)|新建|创建|建文件夹|整理|归类|分类|归到|分到|分进|分好|移到|移入|分文件夹|重命名/;
const CALENDAR_CHANGE = [
    /(?:设置|设个|设一|设上|设好|定个?|添加|加个|加一|创建|新建|开启|安排个|建个).{0,24}(?:提醒|闹钟|日历事项|日程|待办)/,
    /(?:提醒|闹钟|待办|日历|日程).{0,18}(?:设上|设好|加上|加入|添加|建好|创建|录入|写入|同步|登记)/,
    /(?:写进|写入|记进|记到|录进|录入|登记到|排进|放进|同步到|加入|添加到|加到|存到)(?:我(?:的)?|手机|系统|工作|个人|共享|电子){0,3}(?:日历|日程|待办)/,
    /(?:提前|每天|每周|点|开始时|到时).{0,16}(?:提醒我|叫我|弹个通知)/,
];
function changesArtifact(part) {
    return CALENDAR_CHANGE.some(re => re.test(part)) ||
        (FILE_TARGET.test(part) && FILE_WRITE.test(part)) ||
        /保存到|另存为|写入文件|导出(?:成|为)?(?:文件|文档)|落盘/.test(part);
}
// Scope a refusal to one action only. A double negative, a question,
// or two joined instructions must not be treated as a simple opt-out.
function explicitlyDeclinesChange(part) {
    if (/[？?]|不只是|不光|不仅|不是不|不能不|不得不|不要不|以外|之外|并|然后|同时|另外|还要|以及|接着|再(?:发|写|存|设|加)|或|和发|但/.test(part)) return false;
    const m = NO_ACTION.exec(part) || /^我(?:会)?(?:自己|来|负责)(.+)$/.exec(part);
    return !!(m && changesArtifact(m[1]));
}
// Skip prose that contains neither an action nor a possible destination.
// Scan each relevant clause once, even when it contains several matches.
// Keep question marks with their clause; "不保存？" is not a refusal.
// Index by change verbs rather than common nouns like “笔记”. Otherwise a
// pasted notebook makes every line go through all the refusal checks.
const SIGNAL = new RegExp([PLAN_ACTION, FILE_WRITE, /叫我|设个|录进|弹个/]
    .map(re => re.source).join('|'), 'i');
function ordinaryTextIntent(text) {
    // A how-to or definition is not an instruction. Only suppress the
    // built-in daily suggestions, never an explicitly named project template.
    if (/^(?:请问|想问一下|能解释一下)?(?:什么是|为什么|如何|怎样|怎么把|怎么在)/.test(text) &&
        /文件|日历|提醒|闹钟|表格|邮件|目录|保存|导出/.test(text) &&
        !/帮我|替我|给我|请你|麻烦你|直接|顺便|再把|并把/.test(text) &&
        !/怎么在.{0,12}(?:说|回复)/.test(text)) return 'explain';
    const writing = asksForDraft(text);
    const planning = asksForPlan(text);
    const notice = writing && /通知|公告/.test(text);
    let textOnly = true;
    const signals = new RegExp(SIGNAL.source, 'ig');
    const boundary = /[，,。；;！!、：\r\n]/;
    const question = /[？?]/;
    const parts = [];
    for (let hit; (hit = signals.exec(text));) {
        let start = hit.index, end = signals.lastIndex;
        while (start && !boundary.test(text[start - 1]) && !question.test(text[start - 1])) start--;
        while (end < text.length && !boundary.test(text[end])) {
            if (question.test(text[end++])) break;
        }
        signals.lastIndex = end;
        const clause = text.slice(start, end).replace(/[ \t　]+/g, '');
        parts.push(...clause.split(/但是|不过|改为|但(?=请|要|需|还|帮|存|写|设|加)|而是/));
    }
    const schedule = planning || /清单|计划|行程|日程|排班|时间表|文件夹|目录|归类|分类|分好|待办|闹钟/.test(text);
    for (const part of parts) {
        if (!part || declinedOnly(part) || inlineTable(part) || explicitlyDeclinesChange(part)) continue;
        if (/^我(?:把|会把|来把|先把).{1,22}发给你(?:看|参考)?$/.test(part)) continue;
        // Describing the status of a past event in a draft is not asking
        // to perform it. A separate imperative still gets its own check.
        if (writing && /^(?:说明|提到|注明|告诉|解释)/.test(part) &&
            /已经|已完成|有效|不变|已结束|已取消/.test(part) &&
            !/请|再|并|需要|帮|设置|写入|发给|发送/.test(part) && !changesArtifact(part)) continue;
        // Preserve the existing compact form "安排学习计划不用保存文件".
        // An operation before the planning noun must never be thrown away.
        const split = /^(.{1,64}?(?:计划|规划|安排|行程|日程|方案))((?:不|别|无需).+)$/.exec(part);
        if (split && !SIGNAL.test(split[1]) && (declinedOnly(split[2]) || explicitlyDeclinesChange(split[2]))) continue;
        const change = changesArtifact(part);
        if (change && !/(?:我已|已经|上次|以前|之前|刚刚|昨天我|示例|举例|例如|假如|如果|能不能不|可不可以不)/.test(part) &&
            !/(?:如何|怎么把|怎样|教程|是什么意思|举例说明|比如说)/.test(part) &&
            !/(?:不要|不用|无需|不必|别|我自己|不想|不打算|不需要|不准|禁止)/.test(part) &&
            (schedule || CALENDAR_CHANGE.some(re => re.test(part))))
            return 'daily-plan-organize';
        if (!planning && !writing) continue;
        if (change || !presentationOnly(part, writing, notice)) textOnly = false;
    }
    if (!textOnly) return null;
    return writing ? 'daily-doc-polish' : planning ? 'daily-plan-text' : null;
}

/** 从用户输入中提取常见路径与链接，自动填进工作流输入草稿 */
export function extractWorkflowInputs(wf, query) {
    const text = String(query ?? '').trim();
    const inputs = {};
    const fields = Array.isArray(wf?.inputs) ? wf.inputs : [];
    if (!fields.length || !text)
        return inputs;

    // 提取 Windows / POSIX 文件路径、@路径 与 URL
    const pathHits = [
        ...text.matchAll(/[A-Za-z]:\\[^\s"'<>|，。；;、]+/g),
        ...text.matchAll(/@([^\s"'，。；;、]+)/g),
        ...text.matchAll(/(?:^|\s)(\/[^\s"'，。；;、]+\.[A-Za-z0-9]{1,8})(?=\s|$)/g),
    ].map(m => (m[1] || m[0]).replace(/[),。；;，]+$/, ''));
    const uniqPaths = [...new Set(pathHits)];
    const urls = [...new Set([...text.matchAll(/https?:\/\/[^\s"'<>，。；;、]+/gi)].map(m => m[0].replace(/[),。；;，]+$/, '')))];

    const PATH_FIELD = /^(镜像|流量文件|检材|样本|数据源|目标目录)$/;
    const URL_OR_PATH_FIELD = /^(目标与授权|资料|检材与连接信息)$/;
    const MAIN_TEXT_FIELD = /^(需求|问题|题目|目标|任务|内容|范围|题目与检材|靶场与源码|现场与告警|比赛|反馈)$/;

    for (const f of fields) {
        if (PATH_FIELD.test(f.name)) {
            if (uniqPaths.length)
                inputs[f.name] = uniqPaths.join('\n');
            else if (f.required)
                inputs[f.name] = text;
        }
        else if (URL_OR_PATH_FIELD.test(f.name)) {
            if (urls.length || uniqPaths.length)
                inputs[f.name] = text;
            else if (f.required)
                inputs[f.name] = text;
        }
        else if (MAIN_TEXT_FIELD.test(f.name)) {
            inputs[f.name] = text;
        }
        else if (f.required && !inputs[f.name]) {
            inputs[f.name] = text;
        }
    }
    return inputs;
}

/**
 * 根据用户输入推荐最匹配的工作流（按匹配度降序，最多返回 limit 条）。
 * @returns {Array<{ id, name, category, mode, localFriendly, score, confidence, reason, inputs, requiredInputs }>}
 */
export function recommendWorkflows(query, workflows = [], { workspaceMode = 'work', workDomain = 'auto', isLocal = false, limit = 3 } = {}) {
    const text = String(query ?? '').trim();
    if (text.length < 4 || text.startsWith('/') || TRIVIAL_QUERY.test(text))
        return [];
    // 正则只扫开头 + 结尾（见 scanWindow），抽取输入草稿仍用全文
    const probe = scanWindow(text);

    const byId = new Map();
    for (const w of workflows)
        if (w?.id) byId.set(w.id, w);

    // Only specialize built-in ordinary Chat recommendations. Never change the saved organizer
    // graph, project/user templates, explicit commands, or mixed file/action requests.
    const plain = byId.get('daily-plan-text');
    const organizer = byId.get('daily-plan-organize');
    const builtin = w => !w?.scope || w.scope === 'builtin';
    const writing = byId.get('daily-doc-polish');
    const ordinary = workspaceMode === 'chat' && builtin(organizer) && builtin(plain) && builtin(writing);
    const requested = ordinary ? withoutDeclinedSuggestions(text) : text;
    const intent = ordinary ? ordinaryTextIntent(requested) : null;
    // The legacy scorer also sees words inside refusals. Rank the same
    // masked request for the built-in daily rules, while retaining the
    // original for all other rules, project overrides and form prefill.
    const dailyProbe = requested === text ? probe : scanWindow(requested);
    const textPlan = intent === 'daily-plan-text' && plain;
    const draft = intent === 'daily-doc-polish' && writing;
    const scored = new Map();
    const bump = (id, delta, reason) => {
        const wf = byId.get(id);
        if (!wf) return;
        const cur = scored.get(id) ?? { wf, score: 0, reason: '' };
        cur.score += delta;
        if (reason && !cur.reason) cur.reason = reason;
        scored.set(id, cur);
    };

    if (intent === 'daily-plan-organize' && organizer)
        bump(organizer.id, 9, '包含文件或日程操作，保留原有确认步骤');
    if (textPlan)
        bump(plain.id, 9, '按已有条件直接给文字安排，不涉及文件整理或实际执行');
    if (draft)
        bump(writing.id, 9, '按要求起草或润色文字，写草稿不等于发送');
    for (const r of RULES) {
        if ((textPlan || draft || intent === 'explain') && (r.id === 'daily-plan-organize' || r.id === 'daily-doc-polish')) continue;
        if (!byId.has(r.id)) continue;
        const subject = (r.id === 'daily-doc-polish' || r.id === 'daily-plan-organize') ? dailyProbe : probe;
        let pts = 0;
        for (const re of r.strong ?? [])
            if (re.test(subject)) pts += 9;
        for (const re of r.general ?? [])
            if (re.test(subject)) pts += 6.5;
        for (const re of r.medium ?? [])
            if (re.test(subject)) pts += 4;
        if (pts > 0)
            bump(r.id, pts, r.reason);
    }

    // 也支持匹配用户自定义 / 项目工作流（按名称关键词）
    for (const wf of workflows) {
        if (wf.scope === 'builtin' || scored.has(wf.id)) continue;
        const name = String(wf.name ?? '').trim();
        if (name.length >= 2 && text.toLowerCase().includes(name.toLowerCase()))
            bump(wf.id, 10, `匹配你的自定义工作流「${name}」`);
    }

    const out = [];
    for (const { wf, score: rawScore, reason } of scored.values()) {
        if (rawScore < 6) continue;
        const cat = workflowCategoryOf(wf);
        const mode = workflowModeOf(wf);
        const localFriendly = isLocalWorkflowFriendly(wf);
        let score = rawScore;
        // 当前 Work/Chat 模式轻微加权（但不屏蔽跨模式强命中，比如在 Chat 里贴了 .pcapng）
        if (mode === workspaceMode) score += 2;
        // 当前 Work 领域子模式（编程 / 攻防 / 取证）精准加权
        if (workspaceMode === 'work' && workDomain && workDomain !== 'auto' && cat === workDomain) score += 3.5;
        // 本地模型优先推荐轻量、一步一验的工作流
        if (isLocal) {
            if (wf.id === 'local-steady') score += 4;
            else if (localFriendly) score += 1.5;
            else score -= 2;
        }
        else if (wf.id === 'software-change' || wf.id === 'feature') {
            score += 1;
        }
        out.push({
            id: wf.id,
            name: wf.name,
            category: cat,
            mode,
            localFriendly,
            score,
            confidence: rawScore >= 9 ? 'high' : 'medium',
            reason: reason || wf.description,
            wf,
            requiredInputs: (wf.inputs ?? []).filter(x => x.required).map(x => x.name),
        });
    }

    out.sort((a, b) => b.score - a.score);
    // 只给真正返回的几条抽取输入草稿（全文），别对每个命中的工作流都扫一遍长文本
    return out.slice(0, Math.max(1, limit)).map(({ wf, ...hit }) => ({ ...hit, inputs: extractWorkflowInputs(wf, text) }));
}
