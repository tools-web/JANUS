// 从本机 DeepSeek Harness (~/.dsh) 导入配置：权限规则、Hooks、MCP 服务器、模型服务、全局说明。
// 只读取本地配置文件，导入时合并进 JANUS 的配置（已有的同名项不覆盖）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PATHS, readJSON, writeJSON } from '../../src/config.js';
const home = os.homedir();
const read = (p) => {
    try {
        return fs.readFileSync(p, 'utf8');
    }
    catch {
        return null;
    }
};
const json = (p) => {
    const t = read(p);
    if (!t)
        return null;
    try {
        return JSON.parse(t);
    }
    catch {
        return null;
    }
};
// ── 极简 TOML 解析（表、字符串、数字、布尔、字符串数组、行内表） ──
export function parseToml(text) {
    const root = {};
    let cur = root;
    const lines = text.split(/\r?\n/);
    const value = (v) => {
        v = v.trim();
        if (v.startsWith('"'))
            return JSON.parse(v.replace(/\\(?!["\\/bfnrtu])/g, '\\\\'));
        if (v.startsWith("'"))
            return v.slice(1, v.lastIndexOf("'"));
        if (v === 'true' || v === 'false')
            return v === 'true';
        if (/^[+-]?\d+(\.\d+)?$/.test(v))
            return Number(v);
        if (v.startsWith('['))
            return splitTop(v.slice(1, v.lastIndexOf(']'))).map(value);
        if (v.startsWith('{')) {
            const o = {};
            for (const kv of splitTop(v.slice(1, v.lastIndexOf('}')))) {
                const i = kv.indexOf('=');
                if (i > 0)
                    o[unquote(kv.slice(0, i).trim())] = value(kv.slice(i + 1));
            }
            return o;
        }
        return v;
    };
    for (let i = 0; i < lines.length; i++) {
        let line = stripComment(lines[i]).trim();
        if (!line)
            continue;
        const t = line.match(/^\[([^\[\]]+)\]$/);
        if (t) {
            cur = root;
            for (const k of splitKey(t[1]))
                cur = cur[k] ??= {};
            continue;
        }
        const eq = line.indexOf('=');
        if (eq < 0)
            continue;
        let raw = line.slice(eq + 1);
        while (depth(raw) > 0 && i + 1 < lines.length)
            raw += ' ' + stripComment(lines[++i]).trim();
        const keys = splitKey(line.slice(0, eq).trim());
        let o = cur;
        for (const k of keys.slice(0, -1))
            o = o[k] ??= {};
        try {
            o[keys[keys.length - 1]] = value(raw);
        }
        catch { }
    }
    return root;
}
const unquote = (k) => k.replace(/^["']|["']$/g, '');
const splitKey = (k) => k.split('.').map(s => unquote(s.trim()));
function stripComment(l) {
    let q = null;
    for (let i = 0; i < l.length; i++) {
        const c = l[i];
        if (q) {
            if (c === q && l[i - 1] !== '\\')
                q = null;
        }
        else if (c === '"' || c === "'")
            q = c;
        else if (c === '#')
            return l.slice(0, i);
    }
    return l;
}
function depth(s) {
    let d = 0;
    let q = null;
    for (const c of s) {
        if (q) {
            if (c === q)
                q = null;
        }
        else if (c === '"' || c === "'")
            q = c;
        else if (c === '[' || c === '{')
            d++;
        else if (c === ']' || c === '}')
            d--;
    }
    return d;
}
function splitTop(s) {
    const out = [];
    let d = 0;
    let q = null;
    let cur = '';
    for (const c of s) {
        if (q) {
            if (c === q)
                q = null;
        }
        else if (c === '"' || c === "'")
            q = c;
        else if (c === '[' || c === '{')
            d++;
        else if (c === ']' || c === '}')
            d--;
        else if (c === ',' && d === 0) {
            if (cur.trim())
                out.push(cur.trim());
            cur = '';
            continue;
        }
        cur += c;
    }
    if (cur.trim())
        out.push(cur.trim());
    return out;
}
function deepseekHarnessConfig() {
    const out = {};
    const dshDir = path.join(home, '.dsh');
    const settings = json(path.join(dshDir, 'config.json')) ?? json(path.join(dshDir, 'settings.json')) ?? {};
    const allow = (settings.permissions?.allow ?? settings.allow ?? []).filter((x) => typeof x === 'string');
    const deny = (settings.permissions?.deny ?? settings.deny ?? []).filter((x) => typeof x === 'string');
    if (allow.length || deny.length)
        out.permissions = { allow, deny };
    if (settings.hooks && typeof settings.hooks === 'object') {
        const supported = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop', 'StopFailure', 'SessionStart', 'PreCompact', 'SubagentStop'];
        const hooks = Object.fromEntries(Object.entries(settings.hooks).filter(([k, v]) => supported.includes(k) && Array.isArray(v)));
        if (Object.keys(hooks).length)
            out.hooks = hooks;
    }
    const env = settings.env ?? {};
    const key = env.DEEPSEEK_API_KEY || settings.apiKey || settings.deepseekApiKey;
    const baseURL = env.DEEPSEEK_BASE_URL || settings.baseURL || settings.baseUrl;
    const model = env.DEEPSEEK_MODEL || settings.model;
    if (baseURL || key || model) {
        const isMessages = !baseURL || /\/anthropic\b/i.test(baseURL);
        const p = {
            type: isMessages ? 'anthropic' : 'openai',
            baseURL: baseURL || (isMessages ? 'https://api.deepseek.com/anthropic' : 'https://api.deepseek.com'),
            model: model || (isMessages ? 'deepseek-v4-pro' : 'deepseek-reasoner'),
            ...(key ? { apiKey: key } : {}),
        };
        out.provider = { name: 'deepseek-dsh', profile: p };
    }
    const mcpSrc = { ...(settings.mcpServers ?? {}), ...(json(path.join(dshDir, 'mcp.json'))?.mcpServers ?? {}) };
    const mcp = {};
    for (const [name, s] of Object.entries(mcpSrc)) {
        if (s?.command && (!s.type || s.type === 'stdio'))
            mcp[name] = { command: s.command, args: s.args, env: s.env };
    }
    if (Object.keys(mcp).length)
        out.mcp = mcp;
    const mdPath = [path.join(dshDir, 'AGENTS.md'), path.join(dshDir, 'DEEPSEEK.md')].find(p => read(p)?.trim());
    if (mdPath) {
        const md = read(mdPath);
        if (md?.trim())
            out.memory = { path: mdPath, text: md.trim() };
    }
    return out;
}
function candidates(src, source, prefix) {
    const out = [];
    if (src.permissions)
        out.push({ id: `${prefix}:permissions`, source, title: '权限规则', detail: `${src.permissions.allow.length} 条允许、${src.permissions.deny.length} 条拒绝` });
    if (src.hooks)
        out.push({ id: `${prefix}:hooks`, source, title: 'Hooks', detail: Object.keys(src.hooks).join('、') });
    if (src.mcp)
        out.push({ id: `${prefix}:mcp`, source, title: 'MCP 服务器', detail: Object.keys(src.mcp).join('、') });
    if (src.provider)
        out.push({ id: `${prefix}:provider`, source, title: '模型服务', detail: `${src.provider.profile.baseURL ?? '默认地址'} · ${src.provider.profile.model ?? '默认模型'}（导入为「${src.provider.name}」）` });
    if (src.memory)
        out.push({ id: `${prefix}:memory`, source, title: '全局说明', detail: `${src.memory.path}（${src.memory.text.length} 字），追加到 ~/.solo/SOLO.md` });
    return out;
}
export function detectImports() {
    return [...candidates(deepseekHarnessConfig(), 'DeepSeek Harness', 'dsh')];
}
export function applyImports(ids) {
    const raw = readJSON(PATHS.config, {});
    const done = [];
    const sources = { dsh: [deepseekHarnessConfig(), 'DeepSeek Harness'] };
    for (const id of ids) {
        const [prefix, what] = id.split(':');
        const [src, label] = sources[prefix] ?? [];
        if (!src)
            continue;
        if (what === 'permissions' && src.permissions) {
            raw.allow = [...new Set([...(raw.allow ?? []), ...src.permissions.allow])];
            raw.deny = [...new Set([...(raw.deny ?? []), ...src.permissions.deny])];
            done.push(`${label} 的权限规则`);
        }
        else if (what === 'hooks' && src.hooks) {
            const h = (raw.hooks ?? {});
            for (const [ev, groups] of Object.entries(src.hooks))
                h[ev] = [...(h[ev] ?? []), ...groups];
            raw.hooks = h;
            done.push(`${label} 的 Hooks`);
        }
        else if (what === 'mcp' && src.mcp) {
            raw.mcpServers ??= {};
            const added = Object.entries(src.mcp).filter(([n]) => !raw.mcpServers[n]);
            for (const [n, s] of added)
                raw.mcpServers[n] = s;
            done.push(`${label} 的 ${added.length} 个 MCP 服务器`);
        }
        else if (what === 'provider' && src.provider) {
            raw.providers ??= {};
            raw.providers[src.provider.name] = { ...raw.providers[src.provider.name], ...src.provider.profile };
            done.push(`${label} 的模型服务（${src.provider.name}）`);
        }
        else if (what === 'memory' && src.memory) {
            const p = path.join(PATHS.home, 'SOLO.md');
            const cur = read(p) ?? '';
            if (!cur.includes(src.memory.text.slice(0, 200))) {
                fs.mkdirSync(PATHS.home, { recursive: true });
                fs.writeFileSync(p, `${cur.trim() ? `${cur.trim()}\n\n` : ''}<!-- 从 ${label} 导入：${src.memory.path} -->\n${src.memory.text}\n`);
            }
            done.push(`${label} 的全局说明`);
        }
    }
    writeJSON(PATHS.config, raw);
    return done;
}
