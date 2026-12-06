// 选择工作位置：本机文件夹，或 SSH 服务器上的目录（远程目录浏览器）
import { call } from './api.js';
import { S } from './state.js';
import { clear, h, icon, isRemote, locLabel, locName } from './dom.js';
import { errorToast, openDialog, showMenu } from './ui.js';
/** 浏览服务器上的目录，返回选中的位置（ssh://服务器/目录） */
export function pickRemoteFolder(server, start) {
    return new Promise(resolve => {
        let picked = null;
        let cur = '';
        const pathIn = h('input', { class: 'input mono', placeholder: '/home/me/project' });
        const list = h('div', { class: 'dirs' }, h('div', { class: 'empty', style: 'padding:14px' }, h('span', { class: 'spinner' }), ' 正在连接…'));
        const status = h('span', { class: 'test-result' });
        const go = async (dir) => {
            list.replaceChildren(h('div', { class: 'empty', style: 'padding:14px' }, h('span', { class: 'spinner' })));
            try {
                const r = await call('ssh.browse', server, dir);
                cur = r.dir;
                pathIn.value = r.dir;
                clear(list, r.parent ? h('button', { class: 'dir', onclick: () => void go(r.parent) }, icon('left'), '..') : null, ...r.entries.map(n => h('button', { class: 'dir', ondblclick: () => void go(`${r.dir.replace(/\/$/, '')}/${n}`), onclick: () => void go(`${r.dir.replace(/\/$/, '')}/${n}`) }, icon('folder'), n)));
                if (!r.entries.length)
                    list.append(h('div', { class: 'empty', style: 'padding:10px 12px' }, '（没有子目录）'));
                status.textContent = '';
            }
            catch (e) {
                list.replaceChildren(h('div', { class: 'empty', style: 'padding:14px; color: var(--red)' }, String(e.message)));
            }
        };
        pathIn.addEventListener('keydown', e => {
            if (e.key === 'Enter')
                void go(pathIn.value.trim() || undefined);
        });
        const close = openDialog({
            title: `选择 ${server} 上的项目目录`,
            message: 'JANUS 会在这台服务器上读写文件、运行命令；你的电脑上不会有改动。',
            wide: true,
            onClose: () => resolve(picked),
            body: h('div', { class: 'browser' }, h('div', { class: 'crumb' }, pathIn, h('button', { class: 'btn', onclick: () => void go(pathIn.value.trim() || undefined) }, '前往'), h('button', { class: 'btn ghost', title: '主目录', onclick: () => void go('~') }, '~')), list, h('div', { class: 'actions', style: 'display:flex; gap:8px; justify-content:flex-end; align-items:center' }, status, h('span', { class: 'grow' }), h('button', { class: 'btn ghost', onclick: () => close() }, '取消'), h('button', { class: 'btn primary', onclick: () => {
                    if (!cur)
                        return errorToast('还没有连上服务器');
                    picked = `ssh://${encodeURIComponent(server)}${cur}`;
                    close();
                } }, '在这里打开'))),
        });
        void go(start);
    });
}
/** 工作位置菜单：最近的项目、打开文件夹、SSH 服务器 */
export function workspaceMenu(anchor, o) {
    const recent = S.prefs.recentProjects.filter(Boolean).slice(0, 8);
    const servers = S.config?.sshServers ?? [];
    const items = [{ header: '最近的项目' }];
    for (const loc of recent)
        items.push({ label: locName(loc), sub: locLabel(loc), icon: isRemote(loc) ? 'server' : 'folder', checked: loc === o.current, onClick: () => o.pick(loc) });
    if (!recent.length)
        items.push({ label: '（还没有）', disabled: true, onClick() { } });
    items.push({ sep: true }, { label: '打开本机文件夹…', icon: 'folder', desc: 'Ctrl+Shift+O', onClick: () => o.openFolder() });
    items.push({ sep: true }, { header: 'SSH 服务器' });
    for (const s of servers) {
        items.push({ label: s.name, sub: `${s.user}@${s.host}${s.port !== 22 ? `:${s.port}` : ''}`, icon: 'server', onClick: async () => {
                const loc = await pickRemoteFolder(s.name);
                if (loc)
                    o.pick(loc);
            } });
    }
    items.push({ label: servers.length ? '管理服务器…' : '添加 SSH 服务器…', icon: 'plus', onClick: () => o.addServer() });
    return showMenu(anchor, items, { width: 320, formPicker: o.formPicker });
}
