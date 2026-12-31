import { h, icon } from './dom.js';
import { call } from './api.js';
import { confirmDialog, errorToast, promptDialog, toast } from './ui.js';
import { parseMcpImport } from './mcp-import.js';

export function githubCard(current, save, refresh) {
    const repo = h('input', { class: 'input mono', placeholder: 'owner/repo 或仓库主页网址', 'aria-label': 'GitHub 仓库', value: current.repo, autocomplete: 'off' });
    const result = h('span', { role: 'status' });
    const submit = h('button', { class: 'btn primary', type: 'submit' });
    const off = h('button', { class: 'btn ghost', type: 'button', onclick: () => update('') }, '断开');
    const paint = slug => {
        repo.value = slug;
        result.textContent = slug ? '已绑定 · ' + slug : '未连接';
        off.hidden = !slug;
        submit.textContent = slug ? '验证或更换' : '验证并连接';
    };
    const update = async slug => {
        const patch = { enabled: !!slug, env: { JANUS_GITHUB_REPO: slug || '-' } };
        if (await save({ builtinMcp: { 'github-local': patch } }, true)) {
            paint(slug);
            toast(slug ? '已绑定 GitHub 仓库，下一轮可以查询' : '已断开 GitHub 仓库');
            await refresh();
        }
    };
    paint(current.enabled ? current.repo : '');
    const check = async e => {
        e.preventDefault();
        if (submit.disabled) return;
        submit.disabled = repo.disabled = off.disabled = true;
        result.textContent = '验证中…';
        try {
            const r = await call('mcp.githubCheck', repo.value);
            if (!repo.isConnected) return;
            if (r.error) { result.textContent = r.error; return; }
            result.textContent = '已验证 · ' + r.repo;
            if (await confirmDialog({ title: '连接' + (r.private ? '私有' : '公开') + '仓库？', ok: '绑定仓库', defaultCancel: true,
                message: `${r.repo}\n绑定将替换此插件原有的仓库，适用于启用该插件的所有会话。查询结果可能发送给当前模型服务。` }))
                await update(r.repo);
        } catch { result.textContent = '未能确认连接状态，请刷新后重试。'; }
        finally { submit.disabled = repo.disabled = off.disabled = false; }
    };
    return h('form', { class: 'mcp-github', onsubmit: check },
        h('div', { class: 'mcp-workbench-controls' }, icon('branch'), h('strong', null, 'GitHub 仓库'), h('span', { class: 'badge accent' }, '只读'), result),
        h('div', null, '使用本机 gh 登录，查看一个仓库的概况、提交、发布、Issue 和 PR。无需粘贴令牌。'),
        h('div', { class: 'mcp-workbench-controls' }, repo, submit, off,
            h('button', { type: 'button', class: 'btn ghost', onclick: () => void call('shell.external', 'https://cli.github.com/manual/gh_auth_login') }, '登录帮助', icon('external'))));
}

export async function importPlugins(taken, refresh, entry) {
    const text = entry ? JSON.stringify({ servers: { [entry.name]: entry.cfg } }) : await promptDialog({ title: '导入 MCP 配置', message: '粘贴 mcpServers、servers 或单地址 server.json。仅导入远程 HTTPS 地址，请先移除密钥。', wide: true,
        multiline: true, rows: 7, placeholder: '{"mcpServers":{"docs":{"url":"https://learn.microsoft.com/api/mcp"}}}', ok: '预览' });
    if (!text) return;
    let entries;
    try { entries = Object.entries(parseMcpImport(text, taken)); }
    catch (e) { return errorToast(e); }
    if (!await confirmDialog({ title: `导入 ${entries.length} 个插件？`, message: h('span', { class: 'mcp-preview' }, '导入后保持停用。请核对服务提供方，再从「我的插件」启用。', entries.map(([name, c]) => h('div', null, h('b', null, name + ' · ' + c.type.toUpperCase()), h('code', null, c.url)))),
        defaultCancel: true, ok: '导入并停用' })) return;
    try {
        await call('mcp.import', text);
        await refresh();
        toast(`已导入 ${entries.length} 个插件，全部处于停用状态`);
    } catch { errorToast('无法确认导入结果，请刷新页面检查名称冲突和配置。'); }
}
