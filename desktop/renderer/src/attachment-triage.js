// 2.34.0：附件拖入即诊（零 LLM、零外网、纯本地确定性分类 + 一键填入快捷指令芯片，绝不自动发送）
import { h } from './dom.js';

const TRIAGE_RULES = [
    {
        id: 'java-archive',
        badge: 'Java / Android 包',
        re: /\.(?:jar|war|ear|apk|dex|class)$/i,
        chips: [
            { label: 'JAR/APK MCP 审计（免 jadx）', prompt: '请优先使用内置 janus-java-decompiler MCP（jar_inspect → jar_audit_sinks → jar_decompile / jar_read_resource，无需启动 jadx-gui）分析已附加的 Java/Android 包，定位入口路由、高危 Sink 与隐藏凭据/Flag。' },
            { label: '反编译核心类与配置', prompt: '请用 jar_inspect 列出非第三方业务类与配置资源（application.yml / web.xml / MANIFEST.MF），反编译关键入口并总结业务逻辑与安全风险。' },
        ],
    },
    {
        id: 'binary-elf-pe',
        badge: '二进制 / 逆向样本',
        re: /\.(?:elf|bin|out|so|exe|dll|sys|o|dylib|wasm|pyc)$/i,
        chips: [
            { label: 'WSL checksec + 逆向分析', prompt: '请先对附加的二进制做只读基础识别（类型、架构、保护机制 checksec / readelf / strings；如在 Windows 上优先通过 WSL 工具或 IDA/Ghidra MCP 辅助反编译），定位主逻辑并提取关键线索或 Flag。' },
            { label: 'Pwn 漏洞利用拿 Flag', prompt: '请检查该二进制保护机制（checksec）、寻找内存破坏漏洞（栈溢出/格式化串/堆/整数溢出）并编写可在 WSL pwntools 下运行的 exploit 脚本直接验证拿 Flag。' },
        ],
    },
    {
        id: 'pcap-traffic',
        badge: '流量抓包',
        re: /\.(?:pcap|pcapng|cap)$/i,
        chips: [
            { label: '提取 HTTP / 凭证 / Flag', prompt: '请使用内置 Pcap 工具或 TShark 分析附加流量包：统计协议分布、还原 HTTP/TCP 关键会话与导出传输文件对象，提取明文凭证、异常外连或 Flag。' },
            { label: '攻击链与异常流溯源', prompt: '请对附加流量包做入侵溯源：筛选可疑扫描、Webshell/命令执行、DNS 隧道或 C2 流量，按时间线输出核心请求与响应证据。' },
        ],
    },
    {
        id: 'forensics-image',
        badge: '取证镜像 / 日志',
        re: /\.(?:e01|ex01|raw|dd|img|vmdk|vhdx|vhd|qcow2|vmem|dmp|mem|evtx|hiv|mft|pf|ad1)$/i,
        chips: [
            { label: '只读哈希建档与分诊', prompt: '请严格遵循只读取证原则（不修改原始检材）：先核对 SHA-256 与文件结构，使用内置 forensics MCP / Volatility 3 / Hayabusa / EZTools 分诊关键账户、进程、网络与持久化证据。' },
            { label: '时间线与恶意痕迹排查', prompt: '请对附加取证检材构建关键事件时间线，聚焦异常登录、可疑进程/注入、计划任务/注册表持久化及已删除文件恢复。' },
        ],
    },
    {
        id: 'stego-archive',
        badge: '压缩 / 隐写 / 杂项',
        re: /\.(?:zip|7z|rar|tar|gz|tgz|xz|bz2|wav|flac|mp3|bmp|gif|tif|tiff|pdf)$/i,
        chips: [
            { label: '结构检视与隐写排查', prompt: '请对附加样本执行只读结构与元数据检查（file / exiftool / binwalk / 压缩包伪加密与注释 / 隐写特征 zsteg·steghide·频谱），逐步剥离隐藏数据并提取最终信息。' },
            { label: '多层编码 / 密码分析', prompt: '请检查附加文件是否存在多层编码、密码学参数或弱口令保护，使用内置 CyberDecode / 脚本快速还原明文。' },
        ],
    },
    {
        id: 'source-code',
        badge: '源码文件',
        re: /\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|kt|c|cc|cpp|h|hpp|cs|php|rb|sh|ps1|sql|vue|svelte)$/i,
        chips: [
            { label: '逻辑解读与 Bug 排查', prompt: '请通读附加源码的核心逻辑、边界条件与潜在并发/空值/异常处理隐患，给出精炼的改进建议。' },
            { label: '编写回归单元测试', prompt: '请针对附加源码的关键分支与边界用例编写可直接运行的单元测试，并运行测试确认全绿。' },
            { label: '安全审计', prompt: '请审计附加源码的注入、越权、路径遍历、命令执行与密钥泄露等安全风险，并给出最小修复补丁。' },
        ],
    },
    {
        id: 'log-crash',
        badge: '运行日志 / 报错输出',
        re: /\.(?:log|err|trace|crash)$/i,
        chips: [
            { label: '提取报错根因与时间线', prompt: '请分析附加日志中的异常错误、首次故障点与关键时间线，定位根因并给出最小修复步骤。' },
            { label: '⚡ 转 /ralph 定位修复', prompt: '/ralph 根据附加日志定位根本原因并修复对应代码，直至相关测试全部通过' },
        ],
    },
    {
        id: 'data-table',
        badge: '数据表 / 数据库',
        re: /\.(?:csv|tsv|xlsx|xls|parquet|db|sqlite|sqlite3)$/i,
        chips: [
            { label: '数据结构与异常值分析', prompt: '请检视附加数据文件/数据库的字段结构、记录规模、空值与异常分布，输出核心统计摘要。' },
            { label: '写 Python/SQL 清洗统计脚本', prompt: '请编写可直接运行的 Python 或 SQL 脚本对附加数据进行清洗、聚合统计与关键指标导出。' },
        ],
    },
    {
        id: 'config-infra',
        badge: '配置 / 容器编排',
        re: /^(?:Dockerfile|docker-compose[^/\\]*\.ya?ml|Makefile|Cargo\.toml|package\.json|pyproject\.toml)$|\.(?:ya?ml|toml|ini|conf|cfg|json|xml)$/i,
        chips: [
            { label: '配置健检与安全加固', prompt: '请检查附加配置文件的语法正确性、环境变量/端口/权限暴露风险与性能参数，给出可直接应用的优化建议。' },
            { label: '排查环境与依赖冲突', prompt: '请对比附加配置与当前工作区环境，排查版本兼容、路径映射与启动失败隐患。' },
        ],
    },
];

function nameOf(att) {
    if (!att || typeof att !== 'object') return '';
    return String(att.name || att.path || att.rel || '').trim();
}

/** 仅按附件名称/扩展名（零磁盘读取、零 LLM、零泄漏内容）给出场景分类与一键提示词芯片 */
export function classifyAttachmentTriage(attachments = []) {
    if (!Array.isArray(attachments) || !attachments.length)
        return null;
    const matched = [];
    const seen = new Set();
    for (const att of attachments) {
        if (!att || att.image) continue; // 图片附件已由 v2.29.0 OCR 按钮覆盖，不干扰其排版
        const raw = nameOf(att);
        if (!raw) continue;
        const base = raw.split(/[\\/]/).pop() || raw;
        const hit = TRIAGE_RULES.find(r => r.re.test(base));
        if (hit && !seen.has(hit.id)) {
            seen.add(hit.id);
            matched.push({ rule: hit, sample: base });
        }
    }
    if (!matched.length)
        return null;
    const primary = matched[0];
    const badges = matched.slice(0, 3).map(m => m.rule.badge);
    const chips = [];
    const seenLabels = new Set();
    for (const m of matched.slice(0, 2)) {
        for (const ch of m.rule.chips) {
            if (seenLabels.has(ch.label)) continue;
            seenLabels.add(ch.label);
            chips.push(ch);
            if (chips.length >= 3) break;
        }
        if (chips.length >= 3) break;
    }
    return {
        primaryId: primary.rule.id,
        badges,
        chips,
    };
}

/** 渲染紧凑型附件分诊建议条（点击芯片仅填入输入框并聚焦，绝不自动发送） */
export function renderAttachmentTriageBar(hostEl, attachments, onFillPrompt) {
    if (!hostEl) return;
    const triage = classifyAttachmentTriage(attachments);
    if (!triage) {
        hostEl.hidden = true;
        hostEl.replaceChildren();
        return;
    }
    hostEl.hidden = false;
    hostEl.replaceChildren(
        h('span', {
            style: 'font-size:11px;color:var(--fg-muted, #8b949e);white-space:nowrap',
        }, `识别到 ${triage.badges.join(' / ')}：`),
        ...triage.chips.map(ch => h('button', {
            type: 'button',
            class: 'btn sm',
            style: 'font-size:11px;padding:2px 8px;border-radius:999px;line-height:1.4',
            title: '点击填入输入框（不会自动发送，可继续补充后再回车）',
            onclick: () => onFillPrompt(ch.prompt),
        }, ch.label)),
    );
}
