// 本地模型（Qwen3 / QwQ / R1 蒸馏版 / Gemma / Seed / Phi-4…）在服务没把推理拆出来时，会把思考写在正文开头：<think>…</think> 等。
// 这里流式地把它拆出来：思考走 thinking（界面折叠显示、不塞回历史），后面的才是正文。
// 只认回复最开头的标签，且严格按配对结束标签关闭（防跨标签误截断）；正文中间出现的标签当普通文字。
const PAIRS = [
    ['<think>', '</think>'],
    ['<thinking>', '</thinking>'],
    ['<thought>', '</thought>'],
    ['<reasoning>', '</reasoning>'],
    ['<seed:think>', '</seed:think>'],
];
const OPEN = PAIRS.map(p => p[0]);
const CLOSE = PAIRS.map(p => p[1]);

/** s 的末尾有多长可能是某个标签的开头（流式时先留着，等下一片再判断） */
function pendingTail(s, tags) {
    let best = 0;
    for (const t of tags)
        for (let k = Math.min(t.length - 1, s.length); k > best; k--)
            if (s.endsWith(t.slice(0, k))) {
                best = k;
                break;
            }
    return best;
}
export function thinkSplitter() {
    let mode = 'start';
    let buf = '';
    let tagged = false;
    let thoughtYet = false;
    let activeClose = CLOSE;
    // <think> 后面紧跟的空行不算思考内容
    const trimLead = (out) => {
        if (!thoughtYet && out.thinking) {
            out.thinking = out.thinking.replace(/^\s+/, '');
            thoughtYet = Boolean(out.thinking);
        }
        return out;
    };
    const run = () => {
        const out = { text: '', thinking: '' };
        for (;;) {
            if (mode === 'start') {
                const t = buf.trimStart();
                if (!t)
                    return out;
                const pair = PAIRS.find(([open]) => t.startsWith(open));
                if (pair) {
                    buf = t.slice(pair[0].length);
                    activeClose = [pair[1]];
                    mode = 'think';
                    tagged = true;
                    continue;
                }
                if (OPEN.some(tag => tag.startsWith(t)))
                    return out; // 可能是 <think> 的前半截
                mode = 'text';
                continue;
            }
            if (mode === 'think') {
                let at = -1, len = 0;
                for (const tag of activeClose) {
                    const i = buf.indexOf(tag);
                    if (i >= 0 && (at < 0 || i < at)) {
                        at = i;
                        len = tag.length;
                    }
                }
                if (at >= 0) {
                    out.thinking += buf.slice(0, at).replace(/\s+$/, '');
                    buf = buf.slice(at + len);
                    mode = 'after';
                    continue;
                }
                // 留着：可能是 </think> 的前半截，以及它前面的空白（结束标签前的换行不算思考内容）
                let end = buf.length - pendingTail(buf, activeClose);
                while (end > 0 && /\s/.test(buf[end - 1]))
                    end--;
                out.thinking += buf.slice(0, end);
                buf = buf.slice(end);
                return out;
            }
            if (mode === 'after') {
                // </think> 后面的空行不算正文
                buf = buf.replace(/^\s+/, '');
                if (!buf)
                    return out;
                mode = 'text';
                continue;
            }
            out.text += buf;
            buf = '';
            return out;
        }
    };
    return {
        push(chunk) {
            buf += chunk;
            return trimLead(run());
        },
        /** 流结束：没闭合的思考算思考（输出上限截断了），还在判断中的算正文 */
        flush() {
            const out = run();
            if (mode === 'think')
                out.thinking += buf.replace(/\s+$/, '');
            else if (mode !== 'after')
                out.text += buf;
            buf = '';
            return trimLead(out);
        },
        get tagged() {
            return tagged;
        },
    };
}
/**
 * 模板把 <think> 放进了提示词、模型只输出了 "思考…</think>正文" 的情况：流结束后补拆一次（只用于存进历史）。
 * 没有 </think>、或者开头标签也在（正常情况已在流式时拆过）就返回 null。
 */
export function splitClosedThink(text) {
    if (OPEN.some(t => text.includes(t)))
        return null;
    for (const tag of CLOSE) {
        const i = text.indexOf(tag);
        if (i > 0)
            return { thinking: text.slice(0, i).trim(), text: text.slice(i + tag.length).replace(/^\s+/, '') };
    }
    return null;
}
