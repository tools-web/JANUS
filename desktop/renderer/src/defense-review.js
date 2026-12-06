import { h, clear } from './dom.js';
import { readDefenseReceipt } from './defense-receipt.js';

export function createDefenseReview() {
    const labels = { recorded: '记录齐备 · 等待人工验收', expired: '授权记录已过期', incomplete: '记录未齐', review: '需要复核' };
    const statusTone = { recorded: 'ok', expired: 'bad', incomplete: 'warn', review: 'bad' };
    const states = { ok: ['记录一致', 'ok'], missing: ['未记录', ''], failed: ['未通过或不一致', 'bad'] };
    let ticket = 0;
    const verdict = h('div', { class: 'ar-defense-verdict', role: 'status', 'aria-live': 'polite' },
        h('span', { class: 'ar-status' }, '未选择事务记录。'));
    const list = h('div', { class: 'ar-gate-list' });
    const reset = h('button', { type: 'button', class: 'btn sm ghost', onclick: () => {
        ++ticket;
        input.value = '';
        clear(list);
        clear(verdict, h('span', { class: 'ar-status' }, '未选择事务记录。'));
        reset.disabled = true;
    } }, '清除记录');
    const input = h('input', { type: 'file', class: 'ar-file-input', accept: '.json,application/json', onchange: async () => {
        const current = ++ticket, file = input.files?.[0];
        clear(list);
        reset.disabled = !file;
        if (!file) {
            clear(verdict, h('span', { class: 'ar-status' }, '未选择事务记录。'));
            return;
        }
        clear(verdict, h('span', { class: 'ar-status' }, '正在本地读取并核验…'));
        try {
            const v = await readDefenseReceipt(file);
            if (ticket !== current) return;
            clear(verdict,
                h('span', { class: `dfir-pill ${statusTone[v.status] || ''}` }, labels[v.status] || v.status),
                h('span', { class: 'ar-status mono' }, v.expiresAt ? `有效期至 ${v.expiresAt} (UTC)` : '有效期无效'));
            list.append(...v.gates.map(g => {
                const [txt, tone] = states[g.state] || [g.state, ''];
                return h('div', { class: 'ar-gate-row' },
                    h('span', { class: 'ar-gate-label' }, g.label),
                    h('span', { class: `dfir-pill ${tone}` }, txt));
            }));
        } catch (e) {
            if (ticket === current)
                clear(verdict, h('span', { class: 'dfir-pill bad' }, '读取失败'), h('span', { class: 'ar-status' }, e.message));
        }
    } });
    reset.disabled = true;
    return h('section', { class: 'ar-block ar-defense-card', 'data-defense-review': '' },
        h('h2', null, '防守验收'),
        h('p', { class: 'ar-status' }, '选择本地 AWDP 事务目录中的 state.json，只读核对基线检查、修复候选检查、补丁包重建与回滚演练四项记录是否指向同一版本。'),
        h('div', { class: 'ar-defense-bar' },
            h('label', { class: 'ar-field' }, h('span', null, '选择防守事务记录（state.json）'), input),
            h('div', { class: 'ar-actions' }, reset)),
        verdict,
        list,
        h('p', { class: 'ar-status ar-defense-note' }, '仅按导入时刻复核文件内容，不运行命令、不联网上传；关闭此页后自动清空。'));
}
