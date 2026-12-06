// MITRE ATT&CK → MITRE D3FEND × NIST SP 800-61 Rev.3 (CSF 2.0) × CISA Playbook 蓝队防御对策映射引擎
// 零外部依赖：支持从自由文本或技术编号（如 T1059.001 / PowerShell / Webshell / 勒索）即时输出标准蓝队检测、遏制与加固动作。

export const ATTACK_TO_D3FEND = [
    {
        attack: 'T1059.001',
        name: 'PowerShell 恶意脚本执行',
        tactic: 'Execution',
        csf2: ['DE.CM', 'RS.MI', 'PR.PS'],
        d3fend: [
            { id: 'D3-PSA', name: 'Process Spawn Analysis（进程树异常分析）' },
            { id: 'D3-ET', name: 'Execution Isolation / Constrained Language Mode' },
            { id: 'D3-SRA', name: 'Script Execution Analysis（4104 脚本块审计）' },
        ],
        cisaContainment: '核实父进程与外连句柄，审批后终止异常 powershell.exe 进程；立即开启 Script Block Logging (Event ID 4104) 与 AMSI 核查。',
        soloCmd: '& $env:SOLO_TOOL_ZIRCOLITE -e <EVTX目录> && & $env:SOLO_TOOL_OSQUERY --json "SELECT pid,parent,name,cmdline FROM processes WHERE name LIKE \'%powershell%\'"',
        keywords: ['powershell', 'encodedcommand', '-enc', 'iex', '4104', 'amsi'],
    },
    {
        attack: 'T1053.005',
        name: '计划任务持久化（Scheduled Task / Cron）',
        tactic: 'Persistence / Privilege Escalation',
        csf2: ['DE.AE', 'RS.MI', 'RC.RP'],
        d3fend: [
            { id: 'D3-SJA', name: 'Scheduled Job Analysis（计划任务基线比对）' },
            { id: 'D3-FIM', name: 'File Integrity Monitoring（任务目录完整性监控）' },
        ],
        cisaContainment: '先导出 XML/crontab 定义及关联载荷哈希留证；经人工审批后禁用（而非直接删除）异常计划任务并隔离载荷。',
        soloCmd: '& $env:SOLO_TOOL_SYSINTERNALS -accepteula -a t -c -h -s && & $env:SOLO_TOOL_OSQUERY --json "SELECT name,action,path,state FROM scheduled_tasks"',
        keywords: ['schtasks', 'scheduled task', 'crontab', '计划任务', '4698', 'cron'],
    },
    {
        attack: 'T1547.001',
        name: '注册表自启动项 / 启动文件夹持久化',
        tactic: 'Persistence',
        csf2: ['DE.CM', 'RS.MI'],
        d3fend: [
            { id: 'D3-SRA', name: 'System Init Config Analysis（启动项签名校验）' },
            { id: 'D3-FA', name: 'File Analysis（未签名启动载荷静态分析）' },
        ],
        cisaContainment: '导出 Run/RunOnce 键值与文件 SHA-256 后，按 HITL 审批移除恶意键值并隔离落地二进制。',
        soloCmd: '& $env:SOLO_TOOL_SYSINTERNALS -accepteula -a l -c -h -s',
        keywords: ['runonce', 'currentversion\\run', 'autoruns', '启动项', 'startup'],
    },
    {
        attack: 'T1505.003',
        name: 'Web Shell 后门植入',
        tactic: 'Persistence',
        csf2: ['DE.CM', 'RS.MI', 'PR.AA'],
        d3fend: [
            { id: 'D3-FA', name: 'File Analysis（YARA / 熵值与 Web 目录差量扫描）' },
            { id: 'D3-NTA', name: 'Network Traffic Analysis（Web 访问日志异常 POST 溯源）' },
            { id: 'D3-NI', name: 'Network Isolation（前置 WAF 封禁恶意来源与虚拟补丁）' },
        ],
        cisaContainment: '保留 Webshell 样本与 mtime/access.log 证据，审批后隔离文件、封堵上传/反序列化入口并轮换数据库/应用密钥。',
        soloCmd: '& $env:SOLO_TOOL_LOKI -p <Web目录> --noprocscan && & $env:SOLO_TOOL_YARAX scan <规则> <Web目录>',
        keywords: ['webshell', '冰蝎', '哥斯拉', '蚁剑', 'jsp', 'aspx', 'eval(', 'behind'],
    },
    {
        attack: 'T1003',
        name: '凭据转储（LSASS / SAM / NTDS / /etc/shadow）',
        tactic: 'Credential Access',
        csf2: ['DE.AE', 'RS.MI', 'PR.AA'],
        d3fend: [
            { id: 'D3-PH', name: 'Process Hardening（RunAsPPL / Credential Guard）' },
            { id: 'D3-CR', name: 'Credential Revocation（受影响域/本地凭据双次轮换）' },
            { id: 'D3-MFA', name: 'Multi-factor Authentication（高权账户强制 MFA）' },
        ],
        cisaContainment: '将受波及主机标记为高危凭据失陷：立即强制重置受影响账号及 KRBTGT（如涉域控需间隔双次重置）、吊销所有活跃会话令牌。',
        soloCmd: '& $env:SOLO_TOOL_HAYABUSA csv-timeline -d <EVTX目录> -o timeline.csv',
        keywords: ['lsass', 'mimikatz', 'procdump', 'ntds', 'sam', 'credential dump', '凭据转储'],
    },
    {
        attack: 'T1071',
        name: '应用层协议 C2 通信（HTTP/HTTPS/DNS 信标）',
        tactic: 'Command and Control',
        csf2: ['DE.CM', 'RS.MI', 'PR.IR'],
        d3fend: [
            { id: 'D3-DNSAL', name: 'DNS Allowlisting / Sinkholing（恶意域名拦截）' },
            { id: 'D3-NTF', name: 'Inbound/Outbound Traffic Filtering（出口防火墙阻断 C2）' },
            { id: 'D3-NTA', name: 'Network Traffic Analysis（Zeek 信标周期与 JA3/JA4 研判）' },
        ],
        cisaContainment: '先留存进程 PID、Socket 五元组与 PCAP，经审批后在主机/边界防火墙封禁 C2 IP/域名并在全网检索同目标外连。',
        soloCmd: '& $env:SOLO_TOOL_SURICATA -r <capture.pcap> -l out_suri && & $env:SOLO_TOOL_ZEEK -r <capture.pcap>',
        keywords: ['c2', 'beacon', '信标', '外连', 'cobalt', 'sliver', 'dns tunnel'],
    },
    {
        attack: 'T1021',
        name: '远程服务横向移动（RDP / SMB / WinRM / SSH）',
        tactic: 'Lateral Movement',
        csf2: ['ID.AM', 'DE.AE', 'RS.MI'],
        d3fend: [
            { id: 'D3-NI', name: 'Network Segmentation / Isolation（限制东西向 445/3389/5985）' },
            { id: 'D3-UAB', name: 'User Account Permissions（清理异常特权与跳板信任）' },
        ],
        cisaContainment: '梳理 4624 (Type 3/10) 与 auth.log 源 IP 拓扑，划定受波及主机清单，审批后临时收敛东西向管理端口并吊销受污染 SSH 密钥。',
        soloCmd: '& $env:SOLO_TOOL_ZIRCOLITE -e <EVTX目录> && & $env:SOLO_TOOL_OSQUERY --json "SELECT * FROM logged_in_users"',
        keywords: ['rdp', 'smb', 'psexec', 'winrm', 'wmi', '横向', 'lateral', '4624', 'ssh'],
    },
    {
        attack: 'T1070.001',
        name: '清空事件日志 / 反取证擦除痕迹',
        tactic: 'Defense Evasion',
        csf2: ['GV.OC', 'DE.AE', 'PR.DS'],
        d3fend: [
            { id: 'D3-AL', name: 'Audit Log Protection（独立只追加远端 SIEM 日志转发）' },
            { id: 'D3-FA', name: 'File Carving / Shadow Copy & $MFT 时间线交叉印证' },
        ],
        cisaContainment: '命中 Event ID 1102 / 104 即升级为高危入侵：立即保全磁盘镜像/内存与外围防火墙/代理日志，严禁重启覆盖易失证据。',
        soloCmd: '& $env:SOLO_TOOL_EVTXECMD -d <EVTX目录> --csv out_evtx',
        keywords: ['1102', 'wevtutil', 'clear-eventlog', '清日志', '日志被清', 'timestomp'],
    },
    {
        attack: 'T1486',
        name: '勒索加密破坏数据（Ransomware Impact）',
        tactic: 'Impact',
        csf2: ['RS.MI', 'RC.RP', 'PR.DS'],
        d3fend: [
            { id: 'D3-NI', name: 'Network Isolation（立即切断受感染网段防 SMB 蠕虫扩散）' },
            { id: 'D3-SBR', name: 'System Backup Restoration（离线不可变备份核验恢复）' },
        ],
        cisaContainment: '立即断网隔离受感染主机（勿直接断电，保留内存以便提取可能残留密钥），保护离线备份并排查卷影副本删除（vssadmin）。',
        soloCmd: 'FastScan(action="timeline") 锁定批量加密爆发时间窗 + 保留勒索信与加密前样本头',
        keywords: ['ransom', '勒索', 'vssadmin', 'shadowcopy', '加密文件', 'locked'],
    },
    {
        attack: 'T1136',
        name: '创建隐藏/后门账号（Create Account）',
        tactic: 'Persistence',
        csf2: ['DE.CM', 'RS.MI', 'PR.AA'],
        d3fend: [
            { id: 'D3-LAM', name: 'Local Account Monitoring（4720/4732 组变更审计）' },
            { id: 'D3-AL', name: 'Account Locking（先禁用后核查关联会话与公钥）' },
        ],
        cisaContainment: '记录新账号 SID/UID、创建时间及登录日志（4720 / /etc/passwd / authorized_keys），审批后优先禁用账号而非直接删除。',
        soloCmd: '& $env:SOLO_TOOL_OSQUERY --json "SELECT uid,username,directory,shell FROM users"',
        keywords: ['net user', 'useradd', '4720', '4732', '影子账号', '后门账号', 'authorized_keys'],
    },
    {
        attack: 'T1055',
        name: '进程注入 / 无文件内存驻留',
        tactic: 'Defense Evasion / Privilege Escalation',
        csf2: ['DE.AE', 'RS.AN'],
        d3fend: [
            { id: 'D3-PA', name: 'Process Analysis（内存镜像 malfind / 未映射可执行段检测）' },
            { id: 'D3-PH', name: 'Process Hardening（CFG / ACG / EDR 内存保护）' },
        ],
        cisaContainment: '切勿先杀进程！先对主机或目标进程做只读内存转储并用 HollowsHunter 导出注入模块，再用 StarMem / Volatility 3 提取 Shellcode 与 C2 配置后再审批终止。',
        soloCmd: '& $env:SOLO_TOOL_HOLLOWSHUNTER /dir out_hh /json && & $env:SOLO_TOOL_LOKI --onlyrelevant',
        keywords: ['injection', 'malfind', 'shellcode', '进程注入', '无文件', 'hollowing'],
    },
    {
        attack: 'T1041',
        name: '敏感数据外带（Exfiltration Over C2 / Web）',
        tactic: 'Exfiltration',
        csf2: ['GV.OV', 'DE.AE', 'RS.CO'],
        d3fend: [
            { id: 'D3-NTA', name: 'Outbound Traffic Analysis（异常大流量上行与分片外传审计）' },
            { id: 'D3-DLP', name: 'Data Loss Prevention & Secret Rotation（涉事凭据/数据合规通报）' },
        ],
        cisaContainment: '核实外传字节数、打包压缩痕迹（.7z/.rar/.tar）与目标 IP，阻断出口并按法规/治理要求启动影响评估与通报（CSF GV/RS.CO）。',
        soloCmd: '& $env:SOLO_TOOL_ZEEK -r <capture.pcap> 统计 conn.log orig_bytes Top 外连',
        keywords: ['exfil', '外带', '数据泄露', '窃取', 'orig_bytes', 'rclone'],
    },
];

/**
 * 根据输入文本（可含 ATT&CK 编号如 T1059.001 / T1505.003 或中文/英文现象关键词）
 * 确定性映射为 MITRE D3FEND 防御对策 + NIST SP 800-61r3 (CSF 2.0) + CISA 处置建议。
 */
export function mapAttackToD3fend(query = '') {
    const raw = String(query || '').trim();
    if (!raw)
        return ATTACK_TO_D3FEND.slice(0, 6);
    const low = raw.toLowerCase();
    const idHits = new Set([...raw.toUpperCase().matchAll(/\bT\d{4}(?:\.\d{3})?\b/g)].map(m => m[0]));
    const scored = [];
    for (const item of ATTACK_TO_D3FEND) {
        let score = 0;
        const baseId = item.attack.split('.')[0];
        if (idHits.has(item.attack))
            score += 20;
        else if (idHits.has(baseId))
            score += 12;
        if (item.name.toLowerCase().includes(low) || item.tactic.toLowerCase().includes(low))
            score += 8;
        for (const kw of item.keywords) {
            if (low.includes(kw.toLowerCase()))
                score += 6;
        }
        if (score > 0)
            scored.push({ score, item });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map(x => x.item);
}
