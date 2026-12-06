import { h, icon, iconBtn } from './dom.js';
import { openDialog } from './ui.js';
/** /goal 的参数：空 = 打开对话框，clear 等 = 取消，其余是目标（可以带 --check 命令、--max 轮数） */
export function parseGoalArg(arg) {
    let s = arg.trim();
    if (!s)
        return { action: 'dialog' };
    if (/^(clear|off|stop|cancel|清除|取消|结束)$/i.test(s))
        return { action: 'clear' };
    let check;
    let max;
    s = s.replace(/(?:^|\s)--check(?:=|\s+)(?:"([^"]*)"|'([^']*)'|(\S+))/, (_m, a, b, c) => {
        check = a ?? b ?? c;
        return ' ';
    });
    s = s.replace(/(?:^|\s)--max(?:=|\s+)(\d+)/, (_m, n) => {
        max = Number(n);
        return ' ';
    });
    s = s.trim();
    if (!s && check)
        s = `${check} 运行通过`;
    return { action: 'set', goal: { text: s, check, maxRounds: max } };
}
const STATUS = { active: '进行中', paused: '已暂停', met: '已达成', exhausted: '暂停', blocked: '等你处理', stale: '待重新验收' };
const PAUSE_REASON = { limit: '轮数上限', 'no-progress': '空转熔断', interrupted: '会话重建', 'loop-guard': '输出重复' };
/** 输入框上方的目标栏 */
export function renderGoalBar(el, g, hk) {
    el.hidden = !g;
    if (!g)
        return void el.replaceChildren();
    const pauseTag = g.status === 'paused' && g.pauseReason && PAUSE_REASON[g.pauseReason] ? ` · ${PAUSE_REASON[g.pauseReason]}` : '';
    const st = g.status === 'active'
        ? g.rounds ? `已续做 ${g.rounds}${g.maxRounds ? `/${g.maxRounds}` : ''} 轮` : STATUS.active
        : g.status === 'exhausted' ? `续做 ${g.rounds} 轮仍未达成` : `${STATUS[g.status] ?? g.status}${pauseTag}`;
    const how = g.check ? `检查：${g.check}` : 'AI 对照目标评估';
    const tip = [`目标：${g.text}`, how, g.maxRounds ? `最多自动续做 ${g.maxRounds} 轮` : '不限轮数，做到达成为止', g.status === 'stale' ? '历史验收已过期。不会自动重跑；点击修改并保存后重新执行目标。' : g.status === 'paused' ? `目标已暂停${pauseTag}，不会自动续做；点击修改并保存后重新开始。` : g.last ? `上次检查：${g.last.ok ? '通过' : '未通过'} · ${g.last.summary}` : '', g.pauseNote ? `暂停说明：${g.pauseNote}` : '', g.status === 'exhausted' || g.status === 'blocked' ? '回复一条消息后会接着做' : ''].filter(Boolean).join('\n');
    el.className = `goal-bar s-${g.status}`;
    const canQuickResume = (g.status === 'exhausted' || g.status === 'paused' || g.status === 'blocked') && typeof hk?.set === 'function' && !hk.running?.();
    const resumeBtn = canQuickResume
        ? h('button', {
            class: 'btn sm primary',
            title: '一键恢复并继续自动推进此目标',
            onclick: e => {
                e.stopPropagation();
                void hk.set({ text: g.text, check: g.check, maxRounds: g.maxRounds ?? 0 });
            },
        }, icon('play'), '继续推进')
        : null;
    el.replaceChildren(h('button', { class: 'goal-main', title: `${tip}\n\n点击修改`, onclick: () => goalDialog(g, hk) }, icon(g.status === 'met' ? 'check' : 'target', 'gi'), h('span', { class: 'gk' }, '目标'), h('span', { class: 'gt' }, g.text), h('span', { class: 'gs' }, st), h('span', { class: g.check ? 'gc mono' : 'gc' }, how)), resumeBtn, iconBtn('x', g.status === 'met' ? '收起（清除目标）' : '取消目标', () => void hk.set(null), 'sm'));
}
/** 设定 / 修改目标的对话框 */
export function goalDialog(cur, hk, prefill) {
    const text = h('textarea', { class: 'textarea', rows: 3, placeholder: '做到什么程度算完成，例如：登录页的表单校验全部实现，npm test 全部通过' });
    text.value = prefill?.text ?? cur?.text ?? '';
    const check = h('input', { class: 'input mono', placeholder: '例如 npm test、pytest -q、cargo build（可选）' });
    check.value = prefill?.check ?? cur?.check ?? '';
    const max = h('select', { class: 'select' }, [0, 3, 5, 8, 12, 20, 30, 50].map(n => h('option', { value: String(n) }, n ? `${n} 轮` : '不限')));
    max.value = String(prefill?.maxRounds ?? cur?.maxRounds ?? 0);
    if (!max.value)
        max.value = '0';
    const err = h('div', { class: 'goal-err', hidden: true });
    const running = hk.running();
    const submit = async () => {
        const t = text.value.trim();
        if (!t) {
            err.textContent = '先写下目标';
            err.hidden = false;
            return text.focus();
        }
        try {
            await hk.set({ text: t, check: check.value.trim() || undefined, maxRounds: Number(max.value) });
            close();
        }
        catch (e) {
            err.textContent = String(e?.message ?? e);
            err.hidden = false;
        }
    };
    text.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.ctrlKey) {
            e.preventDefault();
            void submit();
        }
    });
    const body = h('div', { class: 'goal-form' }, h('label', null, h('span', null, '目标'), text), h('label', null, h('span', null, '检查命令'), check, h('small', null, '每轮做完运行它，退出码为 0 才算达成。不填就由 AI 只看证据（命令输出、测试结果）判断，不信它自己说“做完了”。')), h('label', { class: 'row' }, h('span', null, '最多自动续做'), max, h('small', null, '没达成就把原因交回去接着做，直到达成；设了轮数就到这个轮数先停下。需要你提供信息时也会停下。按 Esc 随时停止。')), err, h('div', { class: 'actions' }, cur ? h('button', { class: 'btn ghost danger-text', onclick: () => void hk.set(null).then(close) }, '取消目标') : null, h('span', { class: 'grow' }), h('button', { class: 'btn ghost', onclick: () => close() }, '关闭'), h('button', { class: 'btn primary', onclick: () => void submit() }, running || cur ? '保存' : '开始')));
    const close = openDialog({
        title: cur ? '修改目标' : '设定目标',
        message: running ? '这一轮结束时开始检查目标。' : cur ? undefined : 'JANUS 会一直做到目标达成：每轮结束检查一次，没达成就自动接着做。',
        body,
    });
    requestAnimationFrame(() => text.focus());
}
