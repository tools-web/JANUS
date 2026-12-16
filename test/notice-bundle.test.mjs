import test from 'node:test';
import assert from 'node:assert/strict';
import { appendRoutineNotice, noticeSummary, replaceNoticeNode, routineNotice } from '../desktop/renderer/src/notice-bundle.js';

const command = '后台命令已结束：npm run build（退出码 0）';
const info = text => ({ kind: 'notice', level: 'info', text });

test('only routine completions and known history housekeeping are compacted', () => {
    for (const text of [command, command + '。JANUS 接着处理结果。', command + '。下次发消息时 JANUS 会看到它的输出。',
        '后台命令已结束：echo "a\nb"（退出码 0）'])
        assert.equal(routineNotice(info(text)), 'command', text);
    for (const text of [
        '缓存闲置已超 TTL，趁自然过期免费清理了 6 个早期工具结果，省约 12.6k tokens 冷重建输入（原文存档：demo.txt）',
        '已对 12 条较长历史工具输出折叠中间冗余段（保留首尾关键内容），释放约 1.2M tokens（原文已存档在 demo.txt，可随时 Recall）',
        '已清理 9 个较早的工具结果，腾出约 90 tokens 上下文（需要时模型会重新读取）',
        '已清理 2 张较早历史工具图片（原图保留在磁盘，释放约 340 KB 载荷）',
        '已自动卸载 4 张较早的工具图片缓存（原文件仍在磁盘，省下 2.1 MB 会话体积）',
    ]) assert.equal(routineNotice(info(text)), 'cleanup', text);
    assert.equal(routineNotice(info('后台任务的结果到了，JANUS 接着处理')), 'resume');
    assert.equal(noticeSummary({ command: 3, cleanup: 2, resume: 0 }), '后台命令成功 3 次 · 整理上下文 2 次');
});

test('warnings and errors are preserved even if their level or text looks routine', () => {
    for (const text of [command.replace(' 0', ' 10'), command.replace(' 0', ' 未知'), command + '（退出码 1）',
        command + '。需要确认。', '连续 3 次调用失败，已提醒 JANUS 先找原因、换个思路', '请批准', '已清理 1 张较早历史工具图片，存档失败'])
        assert.equal(routineNotice(info(text)), null, text);
    for (const patch of [{ level: 'warn' }, { level: 'error' }, { kind: 'user' }, { kind: 'assistant' },
        { role: 'user' }, { approval: {} }, { action: 'ask' }, { parentId: 'task' }, { text: {} }])
        assert.equal(routineNotice({ ...info(command), ...patch }), null);
});

test('live appends preserve the open group, and an error patch splits just that group', t => {
    class Element {
        constructor(tag) { this.tag = tag; }
        open = false;
        dataset = {};
        children = [];
        get lastElementChild() { return this.children.at(-1); }
        setAttribute() {}
        addEventListener() {}
        appendChild(child) {
            if (child.parentElement)
                child.parentElement.children.splice(child.parentElement.children.indexOf(child), 1);
            child.parentElement = this;
            this.children.push(child);
        }
        replaceWith(next) {
            const parent = this.parentElement;
            const nodes = next.tag === 'fragment' ? next.children : [next];
            parent.children.splice(parent.children.indexOf(this), 1, ...nodes);
            this.parentElement = null;
            for (const n of nodes) n.parentElement = parent;
        }
    }
    const original = { Node: globalThis.Node, document: globalThis.document };
    t.after(() => {
        for (const [k, v] of Object.entries(original)) {
            if (v === undefined) delete globalThis[k];
            else globalThis[k] = v;
        }
    });
    globalThis.Node = Element;
    globalThis.document = {
        createElement: tag => new Element(tag),
        createElementNS: (_, tag) => new Element(tag),
        createDocumentFragment: () => new Element('fragment'),
    };
    const root = new Element('div');
    const items = Array.from({ length: 5 }, () => new Element('div'));
    for (const item of items) item.dataset.routine = 'command';
    root.appendChild(items[0]);
    assert.ok(appendRoutineNotice(root.lastElementChild, items[1], false));
    const group = root.lastElementChild;
    group.open = true;
    for (const item of items.slice(2)) assert.ok(appendRoutineNotice(root.lastElementChild, item, false));
    assert.equal(root.lastElementChild, group);
    assert.equal(group.open, true);
    assert.equal(group.children[0].lastElementChild.textContent, '后台命令成功 5 次');
    const error = new Element('div');
    assert.equal(appendRoutineNotice(group, error, false), false);
    replaceNoticeNode(items[2], error);
    const [left, mid, right] = root.children;
    assert.equal(mid, error);
    assert.deepEqual(left.children.slice(1), items.slice(0, 2));
    assert.deepEqual(right.children.slice(1), items.slice(3));
    assert.equal(left.open && right.open, true);
});
