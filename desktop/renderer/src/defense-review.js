import {h, clear} from './dom.js';
import {readDefenseReceipt} from './defense-receipt.js';

export function createDefenseReview() {
    const labels = {recorded:'记录齐备 · 等待人工验收', expired:'授权记录已过期', incomplete:'记录未齐', review:'需要复核'};
    const states = {ok:'记录一致', missing:'未记录', failed:'未通过或不一致'};
    let ticket = 0;
    const verdict = h('p', {class:'ar-status',role:'status','aria-live':'polite'}, '未选择事务记录。');
    const list = h('ul', {class:'ar-list'});
    const reset = h('button', {type:'button',class:'btn sm',onclick:() => {
        ++ticket; input.value=''; clear(list); verdict.textContent='未选择事务记录。'; reset.disabled=true;
    }}, '清除记录');
    const input = h('input', {type:'file',accept:'.json,application/json',onchange:async () => {
        const current = ++ticket, file = input.files?.[0]; clear(list);
        reset.disabled = !file;
        if (!file) {verdict.textContent='未选择事务记录。'; return;}
        verdict.textContent = '正在本地读取…';
        try {
            const v = await readDefenseReceipt(file);
            if (ticket !== current) return;
            verdict.textContent = labels[v.status] + (v.expiresAt ? '；记录有效期至 ' + v.expiresAt + '（UTC）' : '；有效期无效');
            list.append(...v.gates.map(g => h('li',null, g.label + '：' + states[g.state])));
        } catch (e) { if (ticket === current) verdict.textContent = e.message; }
    }});
    reset.disabled = true;
    return h('section', {class:'ar-block','data-defense-review':''},
        h('h2',null,'防守验收'),
        h('p', {class:'ar-status'},'选择本地 AWDP 事务目录中的 state.json，核对基线、候选检查、补丁重建和回滚演练是否对应同一版本。'),
        h('label', {class:'ar-field'},h('span',null,'选择防守事务记录'), input),
        h('div',{class:'ar-actions'}, reset), verdict, list,
        h('p',{class:'ar-status'},'仅按导入时刻复核文件中的记录，不验证文件来源或当前磁盘状态，不运行命令、不上传，也不表示线上服务健康。关闭此页后不会保留导入的内容。'));
}
