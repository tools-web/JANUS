/**
 * 0.99.8（参考 ZCode docs/streaming-tool-input-preview.md）：模型还在"写"工具参数时就让界面看见。
 * 以前一个大 Write 要等参数全部流完才出现步骤卡片，期间界面一直停在"思考中"，看起来像卡死。
 * 这里只从半截 JSON 里读出"在写哪个文件、写了多少行"，**不执行任何东西**——有副作用的工具照旧等这一轮模型输出结束、
 * 参数完整、过了权限检查才运行。
 */

/** 参数短于这个长度的调用不显示草稿卡（读文件、搜索之类一闪而过，显示了反而闪烁） */
export const DRAFT_MIN_CHARS = 400;
/** 草稿卡最多每隔多久刷新一次（第一次立即显示） */
export const DRAFT_EVERY_MS = 250;

const PATH_KEYS = ['file_path', 'path', 'notebook_path'];
/** 每种工具"主体"参数：用来数行数 / 给命令预览 */
const BODY_KEYS = { Write: 'content', Edit: 'new_string', MultiEdit: 'edits', NotebookEdit: 'new_source', Bash: 'command', PowerShell: 'command', Task: 'prompt' };

/** 在半截 JSON 里找某个字符串字段的原始（未反转义）内容；字段还没写完就返回已有部分 */
export function partialStringField(json, key) {
    const m = new RegExp(`"${key}"\\s*:\\s*"`).exec(json);
    if (!m)
        return null;
    const start = m.index + m[0].length;
    for (let i = start; i < json.length; i++) {
        const c = json.charCodeAt(i);
        if (c === 92) { // 反斜杠：跳过被转义的下一个字符
            i++;
            continue;
        }
        if (c === 34)
            return { raw: json.slice(start, i), complete: true };
    }
    return { raw: json.slice(start), complete: false };
}

/** 反转义 JSON 字符串片段；末尾半截的转义（单个反斜杠、不完整的 \uXXXX）先去掉 */
export function decodeJsonFragment(raw) {
    let s = raw;
    const u = /(\\+)u[0-9a-fA-F]{0,3}$/.exec(s);
    if (u && u[1].length % 2)
        s = s.slice(0, u.index + u[1].length - 1);
    const tail = /\\+$/.exec(s)?.[0].length ?? 0;
    if (tail % 2)
        s = s.slice(0, -1);
    try {
        return JSON.parse(`"${s}"`);
    }
    catch {
        return s;
    }
}

/** 数 JSON 字符串里的换行转义（\n），奇数个反斜杠后面跟 n 才算 */
export function countEscapedNewlines(raw) {
    return raw.match(/(?<!\\)(?:\\\\)*\\n/g)?.length ?? 0;
}

/**
 * 从工具名和（可能不完整的）参数 JSON 得出草稿卡要显示的东西。
 * @returns {{ name: string, target: string, lines: number, chars: number }}
 */
export function describeToolDraft(name, json) {
    const text = String(json ?? '');
    let target = '';
    for (const k of PATH_KEYS) {
        const f = partialStringField(text, k);
        if (f?.raw) {
            target = decodeJsonFragment(f.raw.slice(0, 600));
            break;
        }
    }
    let lines = 0;
    const bodyKey = BODY_KEYS[name];
    if (bodyKey === 'edits') {
        // MultiEdit：数所有 new_string 的行
        for (const m of text.matchAll(/"new_string"\s*:\s*"/g)) {
            const f = partialStringField(text.slice(m.index), 'new_string');
            if (f)
                lines += countEscapedNewlines(f.raw) + (f.raw ? 1 : 0);
        }
    }
    else if (bodyKey) {
        const f = partialStringField(text, bodyKey);
        if (f) {
            lines = countEscapedNewlines(f.raw) + (f.raw ? 1 : 0);
            if (!target && (bodyKey === 'command' || bodyKey === 'prompt'))
                target = decodeJsonFragment(f.raw.slice(0, 400)).split('\n')[0].slice(0, 160);
        }
    }
    return { name: String(name ?? ''), target, lines, chars: text.length };
}

/**
 * 节流器：provider 每来一段参数就调 push；首次立即、之后最多每 DRAFT_EVERY_MS 一次调 emit；
 * clear 收尾（发出过草稿时 emit(null) 撤掉）。参数没到 DRAFT_MIN_CHARS 的调用从不显示。
 */
export function draftThrottle(emit, opts = {}) {
    const min = opts.minChars ?? DRAFT_MIN_CHARS;
    const every = opts.everyMs ?? DRAFT_EVERY_MS;
    let latest = null;
    let timer;
    let shown = false;
    let lastKey = '';
    const fire = () => {
        timer = undefined;
        if (!latest)
            return;
        const d = { id: latest.id ?? '', ...describeToolDraft(latest.name, latest.json) };
        const key = `${d.id}|${d.chars}`;
        if (key === lastKey)
            return;
        lastKey = key;
        shown = true;
        emit(d);
    };
    return {
        push(d) {
            if (!d?.name || typeof d.json !== 'string' || d.json.length < min)
                return;
            latest = d;
            if (!shown) {
                fire();
                return;
            }
            timer ??= setTimeout(fire, every);
        },
        clear() {
            clearTimeout(timer);
            timer = undefined;
            latest = null;
            lastKey = '';
            if (shown) {
                shown = false;
                emit(null);
            }
        },
    };
}
