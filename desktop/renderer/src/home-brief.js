// Local-only task briefs. They describe expected deliverables; nothing is run on selection.
import { h } from './dom.js';
import { openDialog, toast } from './ui.js';

const BRIEFS = [
    ['general', 'auto', '任务拆分', '要解决的问题、交付对象', '已有文件、事实和仍缺的信息', '允许更改的范围及不做的事', '列出可检查的产物和判定完成的条件'],
    ['change', 'coding', '开发变更', '当前行为 → 期望行为', '相关模块、输入样例、已知失败测试', '本次可改模块、需兼容的接口', '列出回归用例、实际结果和回退办法'],
    ['fix-review', 'security', '赛场防守 · 修复验收', '待验收的修复及所需服务健康状态', '已有补丁、基线、日志或测试记录', '仅评阅提供的材料；更改服务前需另行确认', '对照修复前后结果，标出未验证项和回退条件'],
    ['evidence', 'forensics', '电子取证 · 证据登记', '待回答的问题和时间范围', '检材编号、来源、采集时间与时区、已知哈希', '保留原件，只分析工作副本', '每项结论注明出处、时间基准及证据缺口'],
    ['triage', 'ir', '应急响应 · 分诊交接', '告警现象、影响范围、待决事项', '资产代号、脱敏告警、日志时间窗和时区', '先分析现有记录，变更或遏制前需人工批准', '区分事实和推测，列出负责人、下一检查点和恢复条件'],
    ['writing', 'chat', '写作与文档', '读者、写作用途和所需文体', '已有稿件、必须保留的事实和专有名词', '语气、篇幅、不能披露的信息', '正文可直接交付；待核实的信息独立列出'],
    ['research', 'chat', '信息研读', '需要回答的问题、时间范围', '已提供的资料名称、版次、页码或段落', '只据给定材料作答；标记相互矛盾的说法', '结论可逐条回到出处，区分原文和推断'],
    ['planning', 'chat', '日程与计划', '要达成的结果和截止时间', '已定事项、可用时段、时区及依赖', '不可移动的安排；不自动修改日历', '计划列出时间、负责人、依赖和冲突'],
    ['media', 'chat', '音视频与表格', '需要交付的字幕、摘要或数据表', '素材名称、时间段、工作表及关键列', '保留源文件，只处理指定范围', '抽查时间码、行数或合计，并注明异常记录'],
].map(([id, group, title, goal, material, limits, check]) => ({
    id, group, title, text: `【${title}】\n目标：[${goal}]\n已有材料：[${material}]\n范围与约束：${limits}\n验收标准：${check}`,
}));

export function briefsFor(workspaceMode, workDomain) {
    if (workspaceMode === 'chat') return BRIEFS.filter(b => b.group === 'chat');
    const work = BRIEFS.filter(b => b.group !== 'chat');
    const matched = work.filter(b => b.group === workDomain);
    return workDomain !== 'auto' && matched.length ? matched : work;
}

// The preview keeps edits per template only for the lifetime of this dialog.
export function createBriefEditor(choices) {
    const edited = new Map();
    let current = choices[0];
    return {
        get text() { return edited.get(current.id) ?? current.text; },
        edit(value) { edited.set(current.id, value); },
        select(id) { current = choices.find(b => b.id === id) ?? current; },
    };
}

// Append only, never replace a selection or touch the composer's attachment list.
// Use the normal input event so draft persistence and send-button state see it.
export function appendBriefToInput(input, brief) {
    if (!input || input.disabled || input.readOnly) return 'unavailable';
    const addition = brief.trim();
    if (!addition) return 'empty';
    const before = input.value;
    if (before === addition || before.endsWith('\n\n' + addition)) return 'unchanged';
    const prefix = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    input.setRangeText(prefix + addition, before.length, before.length, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return 'added';
}

export function openHomeBrief({ workspaceMode, workDomain, getInput }) {
    const choices = briefsFor(workspaceMode, workDomain);
    const model = createBriefEditor(choices);
    const opener = document.activeElement;
    const area = h('textarea', { class: 'textarea hb-area', rows: 8, 'aria-label': '任务简报内容' });
    area.value = model.text;
    let selectedId = choices[0]?.id;
    const chipBtns = new Map();
    const selectTemplate = (id) => {
        if (id === selectedId) return;
        model.edit(area.value);
        model.select(id);
        selectedId = id;
        area.value = model.text;
        apply.disabled = !area.value.trim();
        for (const [cid, btn] of chipBtns) btn.classList.toggle('on', cid === id);
    };
    const chips = choices.length > 1
        ? h('div', { class: 'hb-chips', role: 'tablist', 'aria-label': '选择简报模板' }, ...choices.map(b => {
            const btn = h('button', {
                type: 'button',
                role: 'tab',
                class: `hb-chip${b.id === selectedId ? ' on' : ''}`,
                onclick: () => selectTemplate(b.id),
            }, b.title);
            chipBtns.set(b.id, btn);
            return btn;
        }))
        : null;
    let done = false;
    const cancel = h('button', { type: 'button', class: 'btn ghost', onclick: () => close() }, '取消');
    const apply = h('button', { type: 'button', class: 'btn primary', onclick: () => {
        if (done) return;
        const input = getInput();
        const result = appendBriefToInput(input, area.value);
        if (result === 'unavailable') return toast('首页输入框当前不可编辑，未写入草稿。', 'info');
        if (result === 'empty') return;
        done = true;
        close();
        input.focus();
        toast(result === 'unchanged' ? '相同简报已在草稿末尾，未重复追加。' : '已追加到草稿，核对后可手动发送。', 'info');
    } }, '追加到草稿');
    area.addEventListener('input', () => { apply.disabled = !area.value.trim(); });
    const body = h('div', { class: 'hb-body' },
        chips,
        h('label', { class: 'fld' }, h('span', null, '可先将方括号内的提示替换为具体信息'), area),
        h('div', { class: 'actions hb-actions' }, cancel, apply));
    const close = openDialog({
        title: '任务简报', message: '编辑后仅追加到当前首页草稿末尾，保留已有输入与附件，不会自动发送。',
        body, wide: true, onClose: () => { if (!done && opener?.isConnected) opener.focus(); done = true; },
    });
    const first = choices.length > 1 ? chipBtns.get(selectedId) : area;
    body.addEventListener('keydown', e => {
        if (e.key !== 'Tab') return;
        const last = apply.disabled ? cancel : apply;
        if ((e.shiftKey && e.target === first) || (!e.shiftKey && e.target === last)) {
            e.preventDefault();
            (e.shiftKey ? last : first).focus();
        }
    });
    first?.focus();
}
