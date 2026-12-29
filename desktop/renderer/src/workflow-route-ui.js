import { h, icon } from './dom.js';
import { openDialog } from './ui.js';
import { destinationResolver, previewRoute } from './workflow-graph.js';

const kinds = new Map([
    ['agent', 'AI 步骤'], ['approval', '人工确认'], ['route', '分支选择'],
    ['review', '审查循环'], ['parallel', '并行步骤'], ['command', '命令步骤'],
    ['team', '多智能体团队'], ['ralph', 'Ralph 迭代'],
]);
const short = (value, fallback) => typeof value === 'string' && value.trim()
    ? value.trim().replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 160) : fallback;

/** The choices live only in this launch dialog. Nothing here has access to a dispatch hook. */
export function createRoutePreview(workflow, stepButtons, selected) {
    const { steps } = workflow;
    const resolve = destinationResolver(steps);
    const decisions = [];
    const title = i => short(steps[i]?.title, '第 ' + (i + 1) + ' 步');
    const trigger = h('button', { type: 'button', class: 'wfl-route-open', 'aria-haspopup': 'dialog',
        title: '推演分支与复核点，不执行工作流', onclick: open }, icon('branch'), '预演路线');
    let showing = false;
    function open() {
        if (showing || trigger.disabled) return;
        showing = true;
        let closed = false, destination = trigger;
        const checkpoints = selected();
        const summary = h('div', { class: 'wrp-summary', role: 'status', 'aria-atomic': 'true' });
        const path = h('ol', { class: 'wrp-path', 'aria-label': '按到达顺序列出的步骤', tabindex: '0' });
        const side = h('div', { class: 'wrp-side' });
        const undo = h('button', { class: 'btn sm wrp-undo', type: 'button',
            onclick: () => revise(decisions.length - 1) }, icon('undo'), '上一个分支');
        const reset = h('button', { class: 'btn sm wrp-reset', type: 'button',
            onclick: () => revise(0) }, '重新预演');
        const back = h('button', { class: 'btn sm wrp-back', type: 'button', onclick: () => close() }, '返回设置');
        const body = h('div', { class: 'wrp-preview' },
            h('div', { class: 'wrp-description' }, '仅推演模板连线，不执行命令或调用模型。这里的选择不影响实际运行，模型仍可选择其他路线或回退。'),
            summary, h('div', { class: 'wrp-columns' },
                h('section', { class: 'wrp-journey' }, h('h4', null, '经过的步骤'), path), side),
            h('div', { class: 'wrp-foot' }, undo, reset, back));
        const name = '预演路线 · ' + short(workflow.name, '工作流');
        const close = openDialog({ title: name, wide: true, containKeys: true, body, onClose() {
            closed = true;
            showing = false;
            if (destination?.isConnected && !destination.disabled && !destination.closest?.('.leaving')) {
                destination.scrollIntoView?.({ block: 'nearest' });
                destination.focus({ preventScroll: true });
            }
        } });
        body.closest?.('.dialog')?.setAttribute('aria-label', name);
        function locate(index) {
            if (closed || !stepButtons[index]) return;
            destination = stepButtons[index];
            close();
        }
        function revise(n) {
            if (closed || n < 0 || n >= decisions.length) return;
            decisions.length = n;
            render();
        }
        function visit(item) {
            const step = steps[item.index];
            const choice = item.choice === undefined ? null : step.routes[item.choice];
            const badge = (text, cls) => h('span', { class: 'wrp-tag ' + cls }, text);
            const jump = item.next !== undefined && item.next >= 0 && item.next !== item.index + 1;
            const meta = h('div', { class: 'wrp-meta' },
                h('span', null, kinds.get(step.kind) ?? '步骤'),
                item.stop && badge('执行前复核', 'wrp-stop'),
                item.visit > 1 && badge('第 ' + item.visit + ' 次到达', 'wrp-repeat'),
                jump && h('span', null, (item.next <= item.index ? '回到' : '跳至') + '第 ' + (item.next + 1) + ' 步'));
            return h('li', { class: 'wrp-visit', 'data-step': item.index, 'data-visit': item.visit },
                h('span', { class: 'wrp-number' }, String(item.index + 1)),
                h('div', { class: 'wrp-node' },
                    h('button', { type: 'button', class: 'wrp-locate', title: '返回设置并定位这一步',
                        'aria-label': '返回并定位第 ' + (item.index + 1) + ' 步「' + title(item.index) + '」',
                        onclick: () => locate(item.index) }, h('span', { dir: 'auto' }, title(item.index)), icon('target')),
                    meta,
                    choice && h('button', { type: 'button', class: 'wrp-revise', title: '退回这个分支，重新预演后续步骤',
                        onclick: () => revise(item.choiceAt) }, icon('branch'),
                        h('span', { dir: 'auto' }, short(choice.label, '路线 ' + (item.choice + 1))), '改选')));
        }
        function choices(result) {
            const at = result.cursor, routes = steps[at].routes;
            const list = h('div', { class: 'wrp-options', role: 'group', 'aria-label': '选择预演路线' });
            let offset = 0;
            const more = h('button', { type: 'button', class: 'btn sm wrp-more', onclick: () => fill(true) }, '显示更多路线');
            function fill(moveFocus) {
                const start = offset;
                const end = Math.min(routes.length, offset + 12);
                while (offset < end) {
                    const idx = offset++;
                    const route = routes[idx], next = resolve(route.to, at);
                    const dest = next === steps.length ? '结束' :
                        (next <= at ? '回到' : '前往') + '第 ' + (next + 1) + ' 步 · ' + title(next);
                    const label = short(route.label, '路线 ' + (idx + 1));
                    const button = h('button', { type: 'button', class: 'wrp-option', onclick: () => {
                        if (closed || !list.isConnected || decisions.length !== result.choices) return;
                        decisions.push(idx);
                        render();
                    } }, h('strong', { dir: 'auto' }, label), h('small', null, dest), icon('right'));
                    list.appendChild(button);
                }
                more.hidden = offset >= routes.length;
                if (moveFocus) list.children[start]?.focus();
            }
            fill(false);
            return [h('h4', null, '选择一条路线'), h('div', { class: 'wrp-decision' }, '第 ' + (at + 1) + ' 步 · ' + title(at)), list, more];
        }
        function interactions(result) {
            const stops = result.path.filter(item => item.stop || steps[item.index].kind === 'approval');
            if (!stops.length) return [];
            return [
                h('h4', null, '复核与确认顺序'),
                h('ol', { class: 'wrp-interactions' }, stops.map(item => {
                    const approval = steps[item.index].kind === 'approval';
                    const action = approval && item.stop ? '先复核，再确认' : approval ? '人工确认' : '执行前复核';
                    return h('li', null,
                        h('span', null, '第 ' + (item.index + 1) + ' 步' + (item.visit > 1 ? ' · 第 ' + item.visit + ' 次到达' : '')),
                        h('strong', null, action));
                })),
            ];
        }
        function render() {
            const result = previewRoute(workflow, decisions, checkpoints);
            decisions.length = result.choices;
            const choosing = result.state === 'choice';
            const done = result.state === 'end';
            const state = {
                choice: '等待选路', end: '到达终点', cycle: '遇到固定回环', limit: '达到预演上限', incomplete: '路线不完整',
            }[result.state];
            summary.replaceChildren(
                h('strong', { class: 'wrp-state is-' + result.state }, icon(done ? 'check' : choosing ? 'branch' : 'flow'), state),
                h('span', null, '经过 ' + result.distinct + ' / ' + steps.length + ' 个节点'),
                h('span', null, '复核 ' + result.reviews + ' 次'), h('span', null, '人工确认 ' + result.approvals + ' 次'));
            path.replaceChildren(...result.path.map(visit));
            const detail = {
                end: '实际运行仍需核对输入和权限。外部工具可能另行请求授权。',
                cycle: '接下来会回到第 ' + (result.cursor + 1) + ' 步。模板在这一段没有新的分支，预演到此停止。',
                limit: '已展示 256 次节点访问，仅限制本次预演。',
                incomplete: '缺少步骤或可选路线，请返回检查模板。',
            }[result.state];
            const missing = result.unvisitedStops;
            side.replaceChildren(...(choosing ? choices(result) : [
                h('h4', null, done ? '运行前核对' : '预演已停止'), h('div', { class: 'wrp-decision' }, detail),
                ...interactions(result),
            ]), h('div', { class: 'wrp-check' },
                h('h4', null, checkpoints.length ? missing.length ? '尚未经过的复核点' : '全部复核点均已到达' : '未选复核点'),
                missing.length ? h('div', { class: 'wrp-rest' }, missing.map(index =>
                    h('button', { type: 'button', class: 'wrp-find', title: title(index),
                        'aria-label': '返回并定位第 ' + (index + 1) + ' 步「' + title(index) + '」', onclick: () => locate(index) },
                        icon('checkpoint'), '第 ' + (index + 1) + ' 步'))) : null,
                h('small', null, '点步骤名回到设置，再点旗标选择停点。重复到达同一步时会再次复核。')));
            reset.disabled = undo.disabled = !decisions.length;
            path.scrollTop = path.scrollHeight;
            side.scrollTop = 0;
            const focus = choosing ? side.querySelector('.wrp-option') : decisions.length ? undo : back;
            focus?.focus({ preventScroll: true });
            focus?.scrollIntoView?.({ block: 'nearest' });
        }
        render();
    }
    return trigger;
}
