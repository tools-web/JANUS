// 2.6.23：工具名纠正（agent 执行前、文本里的工具调用解析时共用）。
// 本机模型常借用别家 agent 的工具名（bash / shell / read_file / execute_command …）。只做无歧义的对应：
// 大小写 / 分隔符不同的同名、别名表、唯一的 MCP 短名；编辑距离「差不多」的不算（Writer ≠ Write，猜错代价大）。
export const normToolName = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** 别家 agent / 本机模型训练数据里常见的工具名 → solo 的工具（按「去掉分隔符、小写」比） */
export const TOOL_NAME_ALIASES = {
    readfile: 'Read', viewfile: 'Read', openfile: 'Read',
    writefile: 'Write', createfile: 'Write',
    editfile: 'Edit', strreplace: 'Edit', strreplaceeditor: 'Edit', replaceinfile: 'Edit',
    runcommand: 'Bash', runshellcommand: 'Bash', shellcommand: 'Bash', shell: 'Bash', terminal: 'Bash', executecommand: 'Bash', executebash: 'Bash', runterminalcmd: 'Bash',
    listfiles: 'Glob', findfiles: 'Glob',
    searchfiles: 'Grep', grepsearch: 'Grep', search: 'Grep',
    websearch: 'WebSearch', fetchurl: 'WebFetch', webfetch: 'WebFetch',
    todo: 'TodoWrite', todowrite: 'TodoWrite',
    subagent: 'Task', delegate: 'Task', spawnagent: 'Task', runsubagent: 'Task',
    searchtools: 'ToolSearch', loadtool: 'ToolSearch',
    vulnreport: 'SentinelVulnReport', reportvuln: 'SentinelVulnReport', submitvuln: 'SentinelVulnReport', sentinelvuln: 'SentinelVulnReport',
    trafficquery: 'SentinelTrafficQuery', querytraffic: 'SentinelTrafficQuery', searchtraffic: 'SentinelTrafficQuery',
    httpreplay: 'SentinelReplay', replayrequest: 'SentinelReplay', trafficreplay: 'SentinelReplay',
    bizmodel: 'SentinelBizModel', businessmodel: 'SentinelBizModel',
    fingerprint: 'WebFingerprint', httpfingerprint: 'WebFingerprint',
    binaryanalysis: 'BinaryTriage', checksec: 'BinaryTriage', elftriage: 'BinaryTriage',
    cyberchef: 'CyberDecode', decode: 'CyberDecode',
    cryptosolver: 'CryptoSolve',
    stego: 'StegoMedia', stegoanalyze: 'StegoMedia',
    pcapanalyze: 'Pcap', tshark: 'Pcap',
    memoryforensics: 'Memory', volatility: 'Memory',
    diskforensics: 'Disk', sleuthkit: 'Disk',
    ocr: 'OcrRead',
    portablekb: 'PortableCheck',
    doctor: 'AgentDoctor', selfdiagnose: 'AgentDoctor', trajectorydoctor: 'AgentDoctor', selfoptimize: 'AgentDoctor',
};
/** 能无歧义对上就返回真工具名，否则 undefined。Bash 的别名在只有 PowerShell 的会话里对到 PowerShell（executebash 除外） */
export function canonicalToolName(name, names = []) {
    const n = normToolName(name);
    if (!n)
        return undefined;
    const exact = names.filter(t => normToolName(t) === n);
    if (exact.length === 1)
        return exact[0];
    let alias = TOOL_NAME_ALIASES[n];
    if (alias === 'Bash' && !names.includes('Bash') && names.includes('PowerShell') && n !== 'executebash')
        alias = 'PowerShell';
    if (alias && names.includes(alias))
        return alias;
    const mcp = names.filter(t => t.startsWith('mcp__') && normToolName(t.split('__').pop()) === n);
    return mcp.length === 1 ? mcp[0] : undefined;
}
