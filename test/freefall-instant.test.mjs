import test from 'node:test';
import assert from 'node:assert/strict';
import { chatInstant, parseInstant } from '../desktop/main/freefall-instant.js';
import { chatInstant as composerInstant } from '../desktop/renderer/src/freefall-instant.js';
import { makeComputerTool } from '../desktop/main/computer.js';

function match(text, action, previous) {
    const result = parseInstant(text, previous);
    assert.deepEqual(result?.action, action, text);
    assert.ok(result.summary && result.summary.length <= 90);
    return result;
}

test('chat and composer share a complete prefix grammar even without a remembered window', () => {
    assert.equal(composerInstant, chatInstant);
    assert.deepEqual(chatInstant(' 电脑： 向下滚动 '), { text: '向下滚动', repeat: false });
    assert.deepEqual(chatInstant('Freefall: again'), { text: 'again', repeat: true });
    assert.deepEqual(chatInstant('电脑: 再来一点'), { text: '再来一点', repeat: true });
    assert.equal(chatInstant('电脑：复制', [{ text: 'attachment' }]), null);
    for (const text of ['电脑', '电脑：', '再来一点', '请电脑：下一页', 'Freefall, again', '电脑：放大吗？',
        'Freefall: click Preview and copy', '电脑：点击预览然后查找', '电脑：下一页\n', '电脑：下一页\r\n上一页',
        '电脑：滚动', 'Freefall: type hello']) assert.equal(chatInstant(text), null, text);
});

test('Freefall scroll commands use bounded Windows wheel amounts and exact phrases', () => {
    for (const [direction, amount, ...commands] of [
        ['up', 3, 'scroll up', '请向上滚动', '往上滚。'],
        ['down', 3, 'Freefall, scroll down!', '请帮我向下滚动三格', '下滚3次', 'scroll down by 3 notches'],
        ['left', 1, 'Please scroll left a little bit.', '往左滚动一点', '左滚一下'],
        ['right', 20, 'scroll right by 20 lines', '向右滚动 二十 格', '往右滚动２０格'],
        ['down', 8, 'scroll down a lot', 'scroll down eight times'],
        ['up', 2, '往上滚两格', 'scroll up two steps'],
        ['up', 16, '向上滚动十六格'],
    ]) {
        for (const text of commands) match(text, { action: 'scroll', direction, amount });
    }
    for (const text of ['scroll up 0', 'scroll down 21', 'scroll down 1.5', 'scroll up -2',
        '向右滚动二十一格', '向下滚动零格', '往上滚动-3', '往上滚动几格', 'scroll around'])
        assert.equal(parseInstant(text), null, text);
});

test('repeat constructs a new scroll and never inherits a different target, coordinates or side effects', () => {
    const previous = Object.freeze({ action:'scroll', direction:'left', amount:5,
        hwnd:100, pid:44, x:91, y:5, screenshot_after:true });
    for (const text of ['again', '再来一次', '继续滚动', 'one more time'])
        match(text, {action:'scroll',direction:'left',amount:5}, previous);
    for (const text of ['再来一点', 'a little more', '再滚动一点'])
        match(text, {action:'scroll',direction:'left',amount:3}, previous);
    match('再来一点', {action:'scroll',direction:'right',amount:1}, {action:'scroll',direction:'right',amount:1});
    for (const prior of [undefined,null,{}, {action:'key',text:'ctrl+c'}, {action:'click_element'},
        {...previous,direction:'__proto__'}, {...previous,amount:0}, {...previous,amount:'1'}, {...previous,amount:21}]) {
        assert.equal(parseInstant('again', prior), null);
        assert.equal(parseInstant('再来一点', prior), null);
    }
});

test('only the fixed navigation, copy and find shortcuts reach the Windows key backend', async () => {
    const events = [];
    const tool = makeComputerTool({
        nut:null, platform:'win32', screen:{},
        runUia:async p => {
            assert.equal(p.action, 'focus_window');
            assert.equal(p.hwnd, 17);
            return {ok:true,activated:true,window:{hwnd:17,pid:105,fg:true}};
        },
        windowsInput:async event => { events.push(event); return {ok:true}; },
    });
    try {
        for (const [text, keys, ...commands] of [
            ['ctrl+tab', [162,9], '下一个标签页', '切换到下一标签', 'switch to the next tab', 'NEXT TAB'],
            ['ctrl+shift+tab', [162,160,9], '上个标签', '上一个标签页', 'previous tab', 'go to the prev tab'],
            ['ctrl+=', [162,187], '放大', '放大页面', 'zoom in'],
            ['ctrl+-', [162,189], '缩小', 'zoom out please'],
            ['ctrl+0', [162,48], '重置缩放', 'reset zoom'],
            ['pageup', [33], '上一页', '向上翻一页', '往上滚动一页', 'page up'],
            ['pagedown', [34], '下一页', '下翻页', 'scroll down a page', 'page down'],
            ['ctrl+c', [162,67], '复制', '复制选中内容', 'copy selection'],
            ['ctrl+f', [162,70], '查找', '页内查找', 'open the find bar', 'find in this page'],
        ]) {
            for (const command of commands) match(command,{action:'key',text});
            const {action} = parseInstant(commands[0]);
            await tool.run({...action, hwnd:17, pid:105});
            assert.deepEqual(events.pop(),{action:'key',keys});
        }
        await tool.run({...parseInstant('向右滚动三格').action, hwnd:17, pid:105});
        assert.deepEqual(events,[{action:'scroll',direction:'right',amount:3}]);
    } finally { tool.dispose(); }
});

test('visible names are literal selectors, preserve case, and never yield raw coordinates or typed text', () => {
    for (const [text,name] of [
        ['点击预览','预览'], ['请点击“保存副本”按钮。','保存副本'], ['单击「文件」','文件'],
        ['Click the "Save As" button.', 'Save As'], ['click Go to Page','Go to Page'],
        ['Click “JANUS  2026”','JANUS  2026'], ['点一下 更多','更多'],
    ]) match(text,{action:'click_element',selector:{name}});
    for (const [text,name] of [
        ['等待预览完成', '预览完成'], ['等到“完成”出现','完成'], ['等待文字「预览完成」','预览完成'],
        ['Wait for Done', 'Done'], ['wait for "File ready" to appear','File ready'],
    ]) match(text,{action:'wait_for',selector:{name,role:'Text'}});
});

test('questions, chained requests, malformed labels, arbitrary chords, typing, and applications are not instant', () => {
    for (const text of [
        undefined, null, 75, {}, [], '', ' ', '点击', 'click', 'click here', 'click that',
        'click ""', '点击按钮', '点击这个', '点击「确认”', '点击“下一步”“保存”', 'click "OK" now',
        'can you scroll down', 'could you click Preview?', '向下滚动？', '请问怎么点击预览', '点击预览可以吗',
        'click what', '等待多少秒呢', 'click the button and then go back', 'click Save and Close',
        '向下滚动三格再点确认', '点击“预览”再关闭', '点击保存后返回', '点击预览并等待', '点击预览 点击保存', '点击确认 按下回车',
        '点击取消，向下滚动', 'click Save; copy', 'click Save then wait', 'click Save\n', '点击预览\u200b',
        'press ctrl+c', 'press win+r', '键入文本', '输入密码', 'type hello', 'open Notepad', '打开计算器',
        'click 100,100', 'click 100 100', 'click #4', '点击运行', '点击删除', '点击付款', 'click Password',
        'scroll\tup', 'click a/b', 'click ' + 'z'.repeat(61), ' '.repeat(500) + 'copy',
    ]) assert.equal(parseInstant(text), null, String(text));
});
