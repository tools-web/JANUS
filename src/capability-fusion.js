// 本机能力融合快照：把 Windows 工具、WSL、取证工具和桌面操控状态压成
// 一个无凭据、可缓存、可复用的只读事实源，供系统提示和 LocalCapabilities 使用。
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { readWslEnvCache, refreshWslEnv } from './wsl-env.js';
import { resolveForensicsTools } from './forensics-env.js';

const FILE = () => path.join(PATHS.home, 'local-capabilities.json');
const MAX_TOOLS_IN_NOTE = 24;

function readJson() {
    try {
        const value = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
        return value && typeof value === 'object' ? value : null;
    }
    catch {
        return null;
    }
}

function cleanTool(tool) {
    if (!tool || typeof tool !== 'object')
        return null;
    const id = String(tool.id ?? tool.name ?? '').trim();
    if (!id)
        return null;
    return {
        id,
        label: String(tool.label ?? id).slice(0, 120),
        domain: String(tool.domain ?? 'daily'),
        found: tool.found === true,
        source: String(tool.source ?? '').slice(0, 80),
        ...(tool.path ? { path: String(tool.path).slice(0, 260) } : {}),
    };
}

function domainCounts(tools) {
    const out = {};
    for (const tool of tools) {
        const key = tool.domain || 'daily';
        const row = out[key] ??= { ready: 0, total: 0 };
        row.total++;
        if (tool.found)
            row.ready++;
    }
    return out;
}

export function buildCapabilitySnapshot({ platform = process.platform, wsl = readWslEnvCache(), windowsTools, computer } = {}) {
    const tools = (windowsTools ?? resolveForensicsTools()).map(cleanTool).filter(Boolean);
    const wslTools = Array.isArray(wsl?.tools) ? wsl.tools.map(item => String(item)).filter(Boolean) : [];
    const distros = Array.isArray(wsl?.distros) ? wsl.distros.filter(item => item && typeof item === 'object').map(item => ({
        name: String(item.name ?? ''), state: String(item.state ?? ''), version: Number(item.version) || null, isDefault: item.isDefault === true,
    })).filter(item => item.name) : [];
    const computerState = computer && typeof computer === 'object'
        ? { available: computer.ok === true || computer.available === true, ...computer }
        : { available: false, reason: '桌面操控状态未注入，使用 Computer 工具或 /env 获取实时结果' };
    return {
        version: 1,
        at: Date.now(),
        platform,
        windows: { tools, counts: domainCounts(tools) },
        wsl: {
            available: distros.length > 0,
            defaultDistro: distros.find(item => item.isDefault)?.name ?? distros[0]?.name ?? null,
            distros,
            tools: wslTools.slice(0, 120),
            python: wsl?.wslPy ?? null,
            cachedAt: Number.isFinite(wsl?.at) ? wsl.at : null,
        },
        computer: computerState,
    };
}

export function readCapabilitySnapshot() {
    return readJson();
}

export function writeCapabilitySnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object')
        throw new Error('能力快照无效');
    fs.mkdirSync(path.dirname(FILE()), { recursive: true });
    const tmp = `${FILE()}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, FILE());
    return snapshot;
}

export async function refreshCapabilitySnapshot({ force = false, computer } = {}) {
    const wsl = await refreshWslEnv({ force }).catch(() => readWslEnvCache());
    return writeCapabilitySnapshot(buildCapabilitySnapshot({ wsl, computer }));
}

function readyNames(tools, limit = MAX_TOOLS_IN_NOTE) {
    return tools.filter(tool => tool.found).map(tool => tool.id).slice(0, limit);
}

export function capabilitySummary(snapshot = readCapabilitySnapshot()) {
    if (!snapshot)
        return '';
    const lines = ['Local capability fusion snapshot (read-only, may be stale):'];
    const counts = snapshot.windows?.counts ?? {};
    const countText = Object.entries(counts).map(([domain, value]) => `${domain} ${value.ready}/${value.total}`).join(', ');
    if (countText)
        lines.push(`Windows tools ready: ${countText}.`);
    const wsl = snapshot.wsl ?? {};
    if (wsl.defaultDistro || wsl.tools?.length)
        lines.push(`WSL: ${wsl.defaultDistro ?? 'detected'}; tools: ${(wsl.tools ?? []).slice(0, MAX_TOOLS_IN_NOTE).join(', ') || 'use WslDiscoverTools'}.`);
    const computer = snapshot.computer ?? {};
    lines.push(`Computer control: ${computer.available === true ? 'available' : 'check Computer or /env before desktop actions'}.`);
    const ready = readyNames(snapshot.windows?.tools ?? []);
    if (ready.length)
        lines.push(`Windows ready examples: ${ready.join(', ')}.`);
    lines.push('Routing: coding→RepoMap/Edit/tester, security→WslEnvironment + native triage + recon/exploit, forensics→Evidence/sha256 + Disk/Memory/Pcap, ir→read-only collection + timeline + reviewer.');
    return lines.join('\n');
}

export function capabilityFilePath() {
    return FILE();
}
