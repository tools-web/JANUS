import { makeFileTools } from './files.js';
import { makeSearchTools } from './search.js';
import { makeRepoMapTool } from './repomap.js';
import { WebFetchTool } from './web.js';
import { AskUserTool, TodoWriteTool, makeTaskTool } from './agent.js';
import { makeShellTool } from './bash.js';
import { WaitBackgroundTool } from './wait.js';
import { NotesTool } from './notes.js';
import { TraceTool } from './trace.js';
import { makeRecallTool } from './recall.js';
import { BlockedTool } from './blocked.js';
import { makeInteractiveTool } from './interactive.js';
import { makeToolCheckTool } from './toolcheck.js';
import { makeEvidenceTool } from './evidence.js';
import { makeOcrTool } from './ocr.js';
import { makeCaseTool } from './case.js';
import { makePcapTool } from './pcap.js';
import { makeMemoryTool } from './memory.js';
import { makeDiskTool } from './disk.js';
import { makeForensicsIndexTool } from './forensics-index.js';
import { makeMobileForensicsTool } from './mobile-forensics.js';
import { makeFastScanTool } from './fastscan.js';
import { makeCrsLedgerTool } from './crs.js';
import { makeAdGraphTool } from './ad-graph.js';
import { makeBinaryTriageTool } from './binary-triage.js';
import { makeCyberDecodeTool } from './cyber-decode.js';
import { makeWebFingerprintTool } from './webfp.js';
import { makeStegoMediaTool } from './stego-media.js';
import { makeCryptoSolveTool } from './crypto-solve.js';
import { makeLocalCapabilitiesTool } from './capabilities.js';
import { makeMutekiBridgeTool } from './muteki.js';
export { detectShell } from '../shell.js';
/**
 * 某个 Host 上的全部工具。localRoots：远程会话里仍从本机读取的目录（Skills 等）。
 */
export function buildTools(host, cwd, extra = [], agents = [], localRoots = []) {
    const [Read, Edit, Write] = makeFileTools(host, localRoots);
    const Recall = makeRecallTool(host);
    const Shell = makeShellTool(host, cwd);
    return [
        Read,
        makeEvidenceTool(host),
        ...(host.kind === 'local' ? [makeOcrTool()] : []),
        Edit,
        Write,
        Shell,
        WaitBackgroundTool,
        ...makeSearchTools(host),
        makeRepoMapTool(host),
        WebFetchTool,
        TodoWriteTool,
        makeTaskTool(agents),
        NotesTool,
        TraceTool,
        makeCaseTool(host, Shell.name),
        ...(host.kind === 'local' ? [makeFastScanTool(host), makeBinaryTriageTool(host), makeCyberDecodeTool(host), makeWebFingerprintTool(host), makeCryptoSolveTool(host), makeStegoMediaTool(host), makeCrsLedgerTool(host), makeAdGraphTool(host), makePcapTool(host), makeMemoryTool(host), makeDiskTool(host), makeForensicsIndexTool(host), makeMobileForensicsTool(host)] : []),
        Recall,
        makeInteractiveTool(host, cwd),
        makeToolCheckTool(host),
        makeMutekiBridgeTool(),
        ...(host.kind === 'local' ? [makeLocalCapabilitiesTool({ platform: host.platform })] : []),
        BlockedTool,
        AskUserTool,
        ...extra,
    ];
}
// Computer tracks one verified window and takeover observer per main session.
// Children return pending desktop steps to the parent, even with an explicit tools list.
const parentOnly = new Set(['Task', 'AskUserQuestion', 'TodoWrite', 'Blocked', 'Interactive', 'Workflow', 'AgentDoctor', 'Computer']);
/** 子 agent 的工具：默认只读，自定义 agent 可以从可委派的工具中选择。 */
export function subagentTools(all, def) {
    if (!def)
        return all.filter(t => ['Read', 'LocalRead', 'Glob', 'Grep', 'RepoMap', 'FastScan', 'BinaryTriage', 'CyberDecode', 'CryptoSolve', 'StegoMedia', 'CrsLedger', 'AdGraph', 'WebFetch', 'WebSearch', 'Skill', 'Recall', 'ToolCheck', 'LocalCapabilities', 'MutekiBridge', 'WslAnalyzeFile', 'WslDiscoverTools', 'WslEnvironment', 'WslPath', 'OcrRead', 'Pcap', 'Memory', 'Disk', 'ForensicsIndex', 'MobileForensics', 'AgentTeam'].includes(t.name));
    // 子 agent 不能再派子 agent，也不能直接向用户提问；任务清单是主 agent 的。
    // 0.28：Notes 对子 agent 开放——子 agent 查到的证据也要记进共享的证据板。
    // 发起工作流（会开新会话）只给主 agent，子 agent 不能起
    const usable = all.filter(t => !parentOnly.has(t.name));
    if (!def.tools?.length)
        return usable;
    const want = new Set(def.tools.map(t => t.trim()));
    // 能抓网页就能搜索；Skill 只是读说明、Notes 记证据，总是可用
    if (want.has('WebFetch'))
        want.add('WebSearch');
    want.add('Skill');
    want.add('Notes');
    want.add('Trace');
    want.add('AgentTeam');
    if (want.has('Read')) {
        want.add('Recall');
        want.add('RepoMap');
        want.add('FastScan');
    }
    if (want.has('Disk') || want.has('Pcap') || want.has('Memory')) {
        want.add('ForensicsIndex');
        want.add('MobileForensics');
        want.add('FastScan');
        want.add('BinaryTriage');
        want.add('CyberDecode');
        want.add('CryptoSolve');
        want.add('StegoMedia');
    }
    // 远程会话里的本机工具：能读就能读本机文件，能写/能跑命令就能在本机写、传文件
    for (const n of ['Read', 'Edit', 'Write'])
        if (want.has(n))
            want.add(`Local${n}`);
    if (want.has('Write') || want.has('Bash') || want.has('Shell'))
        want.add('Transfer');
    if (want.has('Bash') || want.has('Shell'))
        want.add('WaitBackground');
    return usable.filter(t => want.has(t.name) || (t.shell && (want.has('Bash') || want.has('Shell'))));
}
