// 从 Claude Code / Codex 导入配置：权限规则、Hooks、MCP 服务器、模型服务、全局说明。
// 只读取它们的配置文件，导入时合并进 solo 的配置（已有的同名项不覆盖）。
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
// ── 极简 TOML 解析（够读 Codex 的 config.toml：表、字符串、数字、布尔、字符串数组、行内表） ──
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
        // 多行数组 / 行内表：凑齐括号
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
function claudeCode() {
    const out = {};
    const settings = json(path.join(home, '.claude', 'settings.json')) ?? {};
    const allow = (settings.permissions?.allow ?? []).filter((x) => typeof x === 'string');
    const deny = (settings.permissions?.deny ?? []).filter((x) => typeof x === 'string');
    if (allow.length || deny.length)
        out.permissions = { allow, deny };
    if (settings.hooks && typeof settings.hooks === 'object') {
        const supported = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop', 'SessionStart'];
        const hooks = Object.fromEntries(Object.entries(settings.hooks).filter(([k, v]) => supported.includes(k) && Array.isArray(v)));
        if (Object.keys(hooks).length)
            out.hooks = hooks;
    }
    const env = settings.env ?? {};
    const key = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY;
    if (env.ANTHROPIC_BASE_URL || key) {
        const p = { type: 'anthropic', baseURL: env.ANTHROPIC_BASE_URL || undefined, model: env.ANTHROPIC_MODEL || settings.model || undefined };
        if (env.ANTHROPIC_AUTH_TOKEN)
            p.authToken = env.ANTHROPIC_AUTH_TOKEN;
        if (env.ANTHROPIC_API_KEY)
            p.apiKey = env.ANTHROPIC_API_KEY;
        out.provider = { name: 'claude-code', profile: p };
    }
    const cj = json(path.join(home, '.claude.json')) ?? {};
    const mcp = {};
    for (const [name, s] of Object.entries(cj.mcpServers ?? {})) {
        if (s?.command && (!s.type || s.type === 'stdio'))
            mcp[name] = { command: s.command, args: s.args, env: s.env };
    }
    if (Object.keys(mcp).length)
        out.mcp = mcp;
    const md = read(path.join(home, '.claude', 'CLAUDE.md'));
    if (md?.trim())
        out.memory = { path: path.join(home, '.claude', 'CLAUDE.md'), text: md.trim() };
    return out;
}
function codex() {
    const out = {};
    const t = read(path.join(home, '.codex', 'config.toml'));
    if (t) {
        let c = {};
        try {
            c = parseToml(t);
        }
        catch { }
        const mcp = {};
        for (const [name, s] of Object.entries(c.mcp_servers ?? {})) {
            if (s?.command)
                mcp[name] = { command: s.command, args: s.args, env: s.env };
        }
        if (Object.keys(mcp).length)
            out.mcp = mcp;
        const pname = c.model_provider;
        const prov = pname ? c.model_providers?.[pname] : undefined;
        if (prov?.base_url) {
            out.provider = {
                name: `codex-${String(pname).replace(/[^\w-]/g, '-')}`,
                profile: { type: 'openai', baseURL: prov.base_url, model: c.model, apiKey: prov.env_key ? `env:${prov.env_key}` : undefined },
            };
        }
    }
    const md = read(path.join(home, '.codex', 'AGENTS.md'));
    if (md?.trim())
        out.memory = { path: path.join(home, '.codex', 'AGENTS.md'), text: md.trim() };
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
        out.push({ id: `${prefix}:provider`, source, title: '模型服务', detail: `${src.provider.profile.baseURL ?? '官方地址'} · ${src.provider.profile.model ?? '默认模型'}（导入为「${src.provider.name}」）` });
    if (src.memory)
        out.push({ id: `${prefix}:memory`, source, title: '全局说明', detail: `${src.memory.path}（${src.memory.text.length} 字），追加到 ~/.solo/SOLO.md` });
    return out;
}
export function detectImports() {
    return [...candidates(claudeCode(), 'Claude Code', 'cc'), ...candidates(codex(), 'Codex', 'codex')];
}
export function applyImports(ids) {
    const raw = readJSON(PATHS.config, {});
    const done = [];
    const sources = { cc: [claudeCode(), 'Claude Code'], codex: [codex(), 'Codex'] };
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
