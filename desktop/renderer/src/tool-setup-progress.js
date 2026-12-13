import { call, onEvent } from './api.js';
import { clear, h, icon } from './dom.js';
import { errorToast } from './ui.js';
import { queueItems, progressUpdate, finishQueue } from './tool-setup-model.js';

const labels = {
    pending: '等待中', running: '准备中', downloading: '下载中', extracting: '解压中',
    installing: '安装中', done: '已就绪', cancelled: '已取消', skipped: '未执行', error: '失败',
};

export async function runSetupQueue({ dialog, plan, request, actions, complete, back, close }) {
    const jobId = crypto.randomUUID?.() || 'job-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    const items = queueItems(plan, request);
    const nodes = new Map();
    const title = h('h3', null, '正在配置环境');
    const count = h('b', { class: 'ts-count' });
    const meter = h('progress', { max: 100, value: 0, 'aria-label': '整批任务进度' });
    const batch = h('b', null, '总体进度 0%');
    const activity = h('span', null, '正在准备任务…');
    const list = h('div', { class: 'ts-list', role: 'list', 'aria-label': '任务队列', tabindex: 0 });
    const footer = h('div', { class: 'ts-foot' });
    const summary = h('span', { class: 'ts-summary', role: 'status' });
    const cancel = h('button', { type: 'button', class: 'btn', onclick: async () => {
        cancel.disabled = true;
        cancel.textContent = '正在取消…';
        try { await call('tools.installCancel', jobId); }
        catch (error) {
            cancel.disabled = false;
            cancel.textContent = '取消安装';
            errorToast(error);
        }
    } }, '取消安装');
    footer.append(h('span', { class: 'ts-summary' }, '失败的工具可直接指定本地程序。已完成的更改会保留。'), cancel);
    dialog.replaceChildren(
        h('div', { class: 'ts-heading' },
            h('div', { class: 'ts-heading-text' }, title,
                h('small', { title: request.installRoot }, '安装目录 · ' + request.installRoot)), count),
        h('div', { class: 'ts-meter' }, h('div', null, activity, batch), meter), list, footer);
    cancel.focus();
    let finished = false;
    let cancelled = false;
    let interrupted = false;
    let onlyPending = false;
    const toggle = h('button', { type: 'button', class: 'btn sm', 'aria-pressed': 'false', onclick: () => {
        onlyPending = !onlyPending;
        summarize();
        list.scrollTop = 0;
    } });

    function summarize() {
        const rows = [...items.values()];
        const ready = rows.filter(row => row.status === 'done').length;
        const failed = rows.filter(row => row.status === 'error').length;
        count.textContent = ready + ' / ' + rows.length + ' 就绪';
        if (!finished) return;
        if (ready === rows.length) onlyPending = false;
        toggle.hidden = ready === rows.length;
        toggle.setAttribute('aria-pressed', String(onlyPending));
        toggle.textContent = onlyPending ? '显示全部' : '只看未完成（' + (rows.length - ready) + '）';
        for (const row of rows) nodes.get(row.id).hidden = onlyPending && row.status === 'done';
        title.textContent = interrupted ? '配置中断' : cancelled ? '安装已取消'
            : ready === rows.length ? '配置完成' : '部分任务未完成';
        activity.textContent = ['已就绪 ' + ready + ' 项', failed ? '失败 ' + failed + ' 项' : '',
            rows.length > ready + failed ? '未完成 ' + (rows.length - ready - failed) + ' 项' : ''].filter(Boolean).join(' · ');
        summary.textContent = title.textContent + ' · ' + activity.textContent;
    }

    function paint(item) {
        let node = nodes.get(item.id);
        if (!node) {
            node = h('div', { role: 'listitem' });
            nodes.set(item.id, node);
            list.append(node);
        }
        const bad = item.status === 'error';
        const badge = item.status === 'downloading' && item.transfer != null
            ? '下载 ' + item.transfer + '%' : labels[item.status] || '处理中';
        const tool = plan.items.find(t => t.id === item.id);
        node.className = 'ts-row ts-job is-' + item.status;
        clear(node,
            h('span', { class: 'ts-job-icon' }, icon(bad ? 'alert' : item.status === 'done' ? 'check'
                : item.status === 'pending' ? 'clock' : 'zap')),
            h('div', { class: 'ts-info' },
                h('b', null, item.label),
                item.detail ? h('small', { title: item.detail }, item.detail) : null),
            h('span', { class: 'ts-state' }, item.linked ? '已添加' : badge),
            bad && tool ? actions(tool, () => {
                Object.assign(item, { linked: true, status: 'done', detail: tool.path });
                paint(item);
                summarize();
                list.focus({ preventScroll: true });
            }) : null);
    }

    function setProgress(value) {
        meter.value = Math.min(100, Math.max(meter.value, Number(value) || 0));
        batch.textContent = '总体进度 ' + Math.round(meter.value) + '%';
    }

    items.forEach(paint);
    summarize();
    function update(event) {
        setProgress(event.overallPercent);
        if (!event.itemId) return;
        if (items.get(event.itemId)?.linked) return;
        const item = progressUpdate(items.get(event.itemId), event);
        items.set(item.id, item);
        paint(item);
        if (['done', 'error', 'cancelled'].includes(item.status)) summarize();
        else activity.textContent = (labels[item.status] || '正在处理') + ' · ' + item.label;
    }
    // Coalesce byte notifications without delaying phase changes. A late frame
    // must not overwrite an extraction, failure, or final install result.
    const downloads = new Map();
    let frame = 0;
    function flush() {
        frame = 0;
        downloads.forEach(update);
        downloads.clear();
    }
    const off = onEvent(event => {
        if (event?.type !== 'install-progress' || event.jobId !== jobId || event.done) return;
        if (event.itemStatus === 'downloading') {
            downloads.set(event.itemId, event);
            if (!frame) frame = requestAnimationFrame(flush);
        } else {
            downloads.delete(event.itemId);
            update(event);
        }
    });
    let result;
    try {
        result = await call('tools.installStart', { ...request, jobId });
    } catch (error) {
        interrupted = true;
        result = { failed: [{ id: '__error__', label: '安装流程', error: error?.message || String(error) }] };
    } finally {
        off();
        if (frame) cancelAnimationFrame(frame);
        downloads.clear();
    }
    cancelled = Boolean(result.cancelled);
    finishQueue(items, result);
    finished = true;
    if (!cancelled && !interrupted) setProgress(100);
    items.forEach(paint);
    summarize();
    complete();
    const done = h('button', { type: 'button', class: 'btn primary', onclick: close }, '完成');
    footer.replaceChildren(summary, toggle,
        h('button', { type: 'button', class: 'btn', onclick: back }, '返回工具列表'), done);
    (toggle.hidden ? done : toggle).focus();
}
