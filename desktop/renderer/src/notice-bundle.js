import { h, icon } from './dom.js';

// Some failures also arrive as "info". Only fold the known, routine
// templates emitted by the agent and the desktop background-task watcher.
const cleanup = [
    /^缓存闲置已超 TTL，趁自然过期免费清理了 \d+ 个早期工具结果，省约 [\d.]+[kM]? tokens 冷重建输入(?:（原文存档：[^\r\n]+）)?$/,
    /^已对 \d+ 条较长历史工具输出折叠中间冗余段（保留首尾关键内容），释放约 [\d.]+[kM]? tokens(?:（原文已存档在 [^\r\n]+，可随时 Recall）)?$/,
    /^已清理 \d+ 个较早的工具结果，腾出约 [\d.]+[kM]? tokens 上下文(?:，并留了一段摘要)?（(?:原文存档在 [^\r\n]+，模型需要时可以回查|需要时模型会重新读取)）$/,
    /^已清理 \d+ 张较早历史工具图片（原图保留在磁盘，释放约 \d+ KB 载荷）$/,
    /^已自动卸载 \d+ 张较早的工具图片缓存（原文件仍在磁盘，省下 [\d.]+ MB 会话体积）$/,
];

export function routineNotice(it) {
    if (it?.kind !== 'notice' || it.level !== 'info' || typeof it.text !== 'string' ||
        it.hidden || it.parentId || it.action || it.actions || it.approval || it.role === 'user')
        return null;
    if (/^后台命令已结束：[\s\S]{1,120}（退出码 0）(?:。(?:JANUS 接着处理结果。|下次发消息时 JANUS 会看到它的输出。))?$/.test(it.text))
        return 'command';
    if (it.text === '后台任务的结果到了，JANUS 接着处理')
        return 'resume';
    return cleanup.some(re => re.test(it.text)) ? 'cleanup' : null;
}

export function noticeSummary({ command, cleanup, resume }) {
    return [
        command && `后台命令成功 ${command} 次`,
        cleanup && `整理上下文 ${cleanup} 次`,
        resume && `接收后台结果 ${resume} 次`,
    ].filter(Boolean).join(' · ');
}

// Keep the original nodes and their item IDs. Appending a progress notice
// updates only the counts, without rebuilding the history or moving focus.
const bundles = new WeakMap();
export function appendRoutineNotice(last, node, expanded, manual = false) {
    const key = node.dataset.routine;
    if (!key || !last) return false;
    let bundle = bundles.get(last);
    if (!bundle) {
        const first = last.dataset.routine;
        if (!first) return false;
        const title = h('span');
        const el = h('details', { class: 'notice-bundle', open: expanded },
            h('summary', {
                onclick: () => { el.dataset.manual = '1'; },
                // Keep Space on the native summary instead of moving focus to the composer.
                onkeydown: e => { if (e.key === ' ') e.stopPropagation(); },
            }, icon('right'), title));
        if (manual) el.dataset.manual = '1';
        bundle = { el, title, totals: { command: 0, cleanup: 0, resume: 0 } };
        bundles.set(el, bundle);
        bundle.totals[first]++;
        last.replaceWith(el);
        el.appendChild(last);
    }
    bundle.totals[key]++;
    bundle.title.textContent = noticeSummary(bundle.totals);
    bundle.el.appendChild(node);
    return true;
}

// A later patch can turn a success into an error. Split just that run so a
// warning, retry button or render error can never stay under a closed summary.
export function replaceNoticeNode(old, fresh) {
    const group = old.parentElement;
    if (!bundles.has(group) || old.dataset.routine === fresh.dataset.routine) {
        old.replaceWith(fresh);
        return;
    }
    const frag = document.createDocumentFragment();
    for (const child of Array.from(group.children).slice(1)) {
        const node = child === old ? fresh : child;
        if (!appendRoutineNotice(frag.lastElementChild, node, group.open, !!group.dataset.manual))
            frag.appendChild(node);
    }
    group.replaceWith(frag);
}
