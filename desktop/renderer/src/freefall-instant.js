// Windows subset adapted from Freefall's instant commands (MIT).
// https://github.com/walidboulanouar/freefall/blob/v0.3.0/src/freefall/instant.py
// Copyright (c) 2026 Freefall contributors.
//
// Only construct a single Computer request. The caller binds the target window,
// checks permissions and supplies the last successful scroll for that window
// during Freefall's 15-second repeat interval. Never replay a previous request.
const directions = new Map([['上', 'up'], ['下', 'down'], ['左', 'left'], ['右', 'right']]);
const arrows = { up: '上', down: '下', left: '左', right: '右' };
const counts = new Map([
    ['两', 2],
    ...'一二三四五六七八九十'.split('').map((s, i) => [s, i + 1]),
    ...'one two three four five six seven eight nine ten'.split(' ').map((s, i) => [s, i + 1]),
]);

function scroll(direction, amount) {
    if (!Object.hasOwn(arrows, direction) || !Number.isInteger(amount) || amount < 1 || amount > 20) return null;
    return { summary: '向' + arrows[direction] + '滚动 ' + amount + ' 格', action: { action: 'scroll', direction, amount } };
}

function amount(text) {
    if (!text || text === 'more') return 3;
    if (/^(?:a (?:little(?: bit)?|bit)|一点(?:点)?|一下)$/.test(text)) return 1;
    if (/^(?:a lot|多一点)$/.test(text)) return 8;
    const value = text.replace(/^by /, '').replace(/ (?:times?|notches|notch|steps?|lines?)$| *(?:格|次|下|行)$/, '')
        .replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10));
    if (/^[1-9]\d?$/.test(value)) return Number(value);
    if (/^十[一二三四五六七八九]$/.test(value)) return 10 + counts.get(value[1]);
    if (value === '二十') return 20;
    return counts.get(value);
}

// Key names originate only in this table. In particular, "press <user text>"
// never reaches the keyboard backend.
const shortcuts = [
    [/^(?:page up|previous page|scroll up (?:a|one) page|(?:翻到)?上一页|(?:向|往)?上(?:翻一?页|滚动?一页))$/, 'pageup', '向上翻页'],
    [/^(?:page down|next page|scroll down (?:a|one) page|(?:翻到)?下一页|(?:向|往)?下(?:翻一?页|滚动?一页))$/, 'pagedown', '向下翻页'],
    [/^(?:(?:(?:go|switch) to )?(?:the )?next tab|(?:切换到?|跳到)?下(?:一|个|一个)标签(?:页)?)$/, 'ctrl+tab', '切换到下一个标签页'],
    [/^(?:(?:(?:go|switch) to )?(?:the )?(?:previous|prev) tab|(?:切换到?|跳到)?上(?:一|个|一个)标签(?:页)?)$/, 'ctrl+shift+tab', '切换到上一个标签页'],
    [/^(?:zoom in|放大(?:页面|一级|一点)?)$/, 'ctrl+=', '放大'],
    [/^(?:zoom out|缩小(?:页面|一级|一点)?)$/, 'ctrl+-', '缩小'],
    [/^(?:reset zoom|zoom reset|重置缩放|恢复默认缩放)$/, 'ctrl+0', '恢复默认缩放'],
    [/^(?:copy(?: (?:the )?selection| selected text)?|复制(?:选区|选中(?:的)?(?:内容|文字|文本))?)$/, 'ctrl+c', '复制选中内容'],
    [/^(?:find|find (?:on|in) (?:this |the )?page|(?:open|show) (?:the )?find(?: bar)?|search (?:on )?(?:this|the) page|查找|页(?:面|内)查找|打开查找(?:框|栏)?|在(?:本页|当前页面)查找)$/, 'ctrl+f', '打开查找'],
];

const quotes = new Map([['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』']]);
// Keep captions literal. Reject ambiguous requests, chained verbs and questions
// even when dictation has omitted punctuation.
const taskWords = [
    /\b(?:and|then|or|also|after|before|next to|until|when|please|if|why|how|what|which|where|who|is|are|can|could|should|would|you|here|there|it|that)\b/iu,
    /\b(?:click|press|type|run|execute|open|delete|send|install|pay|purchase|password|scroll|wait|switch|zoom|close|shutdown|cmd|powershell)\b/iu,
    /再|然后|之后|(?<=\p{Script=Han})后(?=\p{Script=Han})|接着|并|以及|同时|或者|还是|接下来/u,
    /点击|单击|输入|执行|运行|打开|删除|发送|安装|付款|购买|密码|验证码|滚动|切换|关闭|等待|关机|按下|回车/u,
    /怎么|为何|为什么|如何|什么|哪个|哪里|是否|能否|可否|可以|请问|吗|呢|么/u,
];

function namedTarget(input) {
    const click = /^(?:click +(?:the +)?|(?:点击|单击|点一下) *)(.+)$/i.exec(input);
    const wait = !click && /^(?:wait +for +(?:the +)?|(?:等待|等到) *(?:(?:文字|提示) *(?=["'“‘「『]))?)(.+)$/i.exec(input);
    if (!click && !wait) return null;
    let name = (click || wait)[1].trim();
    if (click) name = name.replace(/(?: +button| *按钮)$/i, '').trimEnd();
    else name = name.replace(/(?: +to +appear| *出现)$/i, '').trimEnd();
    const end = quotes.get(name[0]);
    if (end) {
        if (!name.endsWith(end)) return null;
        name = name.slice(1, -1).trim();
    }
    if (!name || name.length > 60 || /^\d+ +\d+$/.test(name) || (!end && name.split(' ').length > 5) ||
        !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _·-]*$/u.test(name) || taskWords.some(pattern => pattern.test(name)) ||
        /^(?:button|the|this|a|an|按钮|这里|那个|这个|它|一下|此处)$/i.test(name)) return null;
    if (click) return { summary: '点击「' + name + '」', action: { action: 'click_element', selector: { name } } };
    return { summary: '等待文字「' + name + '」', action: { action: 'wait_for', selector: { name, role: 'Text' } } };
}

function recognize(text) {
    if (typeof text !== 'string' || text.length > 180 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return null;
    const raw = text.trim().replace(/[.!。！]$/u, '').trimEnd()
        .replace(/^(?:hey +)?freefall(?:[,，] *| +)/i, '')
        .replace(/^(?:please +|请(?:帮我)? *|帮我 *)/i, '');
    const command = raw.toLowerCase().replace(/ +/g, ' ').replace(/ please$/, '');
    for (const [pattern, key, summary] of shortcuts) {
        if (pattern.test(command)) return { summary, action: { action: 'key', text: key } };
    }

    const half = /^(?:(?:a )?(?:little|tiny|bit)(?: bit)? more|再来一点(?:点)?|再滚(?:动)?一点)$/.test(command);
    if (half || /^(?:again|once more|one more time|keep scrolling|scroll more|再来一次|再滚(?:动)?一次|继续滚动|再来一下)$/.test(command)) {
        return { repeat: half ? 'half' : 'full' };
    }

    const en = /^scroll (up|down|left|right)(?: (.+))?$/.exec(command);
    if (en) return scroll(en[1], amount(en[2]));
    const zh = /^(?:向|往)?([上下左右]) *滚(?:动)? *(.*)$/.exec(command);
    if (zh) return scroll(directions.get(zh[1]), amount(zh[2]));
    return namedTarget(raw);
}

// Recognition is independent of a live window or scroll history. An expired
// repeat is still a local command and must never silently become a model turn.
export function chatInstant(text, attachments = []) {
    if (!Array.isArray(attachments) || attachments.length || typeof text !== 'string' || text.length > 200) return null;
    const match = /^ *(?:电脑|Freefall) *[：:] *(.+?) *$/i.exec(text);
    if (!match) return null;
    const command = recognize(match[1]);
    return command ? { text: match[1], repeat: Boolean(command.repeat) } : null;
}

export const INSTANT_BUSY = '当前会话正在处理其他操作，请等本轮结束后重新发送电脑口令。';

export function parseInstant(text, previous) {
    const command = recognize(text);
    if (!command?.repeat) return command;
    if (previous?.action !== 'scroll' || typeof previous.direction !== 'string' ||
        !Number.isInteger(previous.amount) || previous.amount < 1 || previous.amount > 20) return null;
    return scroll(previous.direction, command.repeat === 'half' ? Math.ceil(previous.amount / 2) : previous.amount);
}
