import { h, icon } from './dom.js';
import { call } from './api.js';
import { confirmDialog, openDialog } from './ui.js';
import { scopeName } from './skill-catalog.js';

const nameOf = item => item.label || item.name;
const shared = '其他应用也可能使用这个共享目录。';
const safeText = text => String(text).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ');

/** The default focus is cancel, even with a long list of pending switches.
 * Keep the affected names above the actions in their own scroll area. */
export function confirmSkillChanges(changes, items, hidden, undo = false) {
    const verb = changes[0].enabled ? '启用' : '停用';
    const title = (undo ? '撤销上次操作，' : '') + verb + ' ' + changes.length + ' 个内置技能？';
    const byName = new Map(items.map(i => [i.name, i]));
    return new Promise(resolve => {
        const cancel = h('button', { class: 'btn ghost', onclick: () => close() }, '取消');
        const commit = h('button', { class: 'btn primary', onclick: () => { accepted = true; close(); } }, '确认' + verb);
        let accepted = false;
        const body = h('div', { class: 'sk-review' },
            h('p', null, '这会改变所有项目的内置技能开关。个人和项目文件保持原样。'),
            hidden ? h('div', { class: 'sk-outside' }, icon('alert'), '包含当前筛选以外的 ' + hidden + ' 项') : null,
            h('ul', { tabindex: '0', 'aria-label': '待' + verb + '的内置技能' }, changes.map(({ name }) =>
                h('li', null, h('b', null, byName.get(name)?.label || name), h('code', null, '/' + name)))),
            h('div', { class: 'actions' }, cancel, commit));
        const close = openDialog({ title, body, containKeys: true, onClose: () => resolve(accepted) });
        body.closest('.dialog').setAttribute('aria-label', title);
        cancel.focus({ preventScroll: true });
    });
}

export async function archiveSkill(item, ensure, loc) {
    const info = await call('skills.archivePreview', item.path, loc);
    ensure();
    if (!info || info.name !== item.name || info.source !== item.origin)
        throw new Error('技能名称或来源已变化，请刷新列表。');
    const ok = await confirmDialog({
        title: '移出' + scopeName(item) + '技能「' + safeText(nameOf(item)) + '」？',
        message: [info.source === 'shared' && shared, safeText(info.dir),
            info.fallback ? '移出后将使用同名的' + scopeName(info.fallback) + '技能。\n' + safeText(info.fallback.path)
                : '移出后没有其他已启用的同名技能。',
            '整个目录会保留在本机。可以从「已移出」恢复到原位置。']
            .filter(Boolean).join('\n\n'),
        ok: '确认移出', defaultCancel: true,
    });
    if (!ok) return false;
    ensure();
    await call('skills.archive', item.path, info.revision, loc, info.scope);
    return true;
}

export async function restoreSkill(item, ensure) {
    const ok = await confirmDialog({
        title: '恢复「' + safeText(nameOf(item)) + '」？',
        message: [item.source === 'shared' && shared, safeText(item.target),
            '恢复后该目录会重新参与技能加载。若原位置已被占用，将保留两份并停止恢复。']
            .filter(Boolean).join('\n\n'),
        ok: '恢复到原位置', defaultCancel: true,
    });
    if (!ok) return false;
    ensure();
    await call('skills.unarchive', item.id, item.revision);
    return true;
}

export async function previousSkill(item, ensure) {
    const backup = item.backup;
    const ok = await confirmDialog({ title: '恢复「' + safeText(nameOf(item)) + '」的上一版？',
        message: backup.commit ? '将恢复到提交 ' + backup.commit.slice(0, 12) + '。当前版本会被替换。' : '当前版本会被上一版替换。',
        ok: '恢复上一版', defaultCancel: true });
    if (!ok) return false;
    ensure();
    await call('skills.restore', backup.name, backup.targetPath);
    return true;
}
