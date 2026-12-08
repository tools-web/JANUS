// 0.99.38：从服务端“上下文超限”报错里学到模型真实的上下文上限。
// 起因：solo 对没登记的模型按家族猜窗口（GLM-5.4、本机 qwen3.8 都猜成 100 万），真实可能只有 20 万，
// LM Studio 默认加载更只有 4096 —— 自动压缩永远等不到，每次都带着巨大的上下文发、撞了墙才压。
// 报错里通常写着真实上限（“maximum context length 202752”“context length of only 4096”）：读出来，
// 本会话立刻改用；云端模型记到 ~/.solo/context-limits.json，以后新会话也用。本机模型只在本会话用（加载参数随时会变）。
import fs from 'node:fs';
import path from 'node:path';
import { resolveSoloHome } from './solo-home.js';

const file = () => path.join(resolveSoloHome(), 'context-limits.json');
let cache = null;
const keyOf = (baseURL, model) => {
    let host = String(baseURL ?? '');
    try {
        host = new URL(host).host;
    }
    catch { }
    return `${host}|${String(model ?? '').toLowerCase()}`;
};
function load() {
    if (cache)
        return cache;
    try {
        const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
        cache = j && typeof j === 'object' && !Array.isArray(j) ? j : {};
    }
    catch {
        cache = {};
    }
    return cache;
}
/** 之前学到的上限（没有返回 undefined） */
export function learnedContextLimit(baseURL, model) {
    const v = load()[keyOf(baseURL, model)]?.ctx;
    return Number.isSafeInteger(v) && v > 0 ? v : undefined;
}
export function recordContextLimit(baseURL, model, ctx) {
    const all = load();
    all[keyOf(baseURL, model)] = { ctx, at: new Date().toISOString() };
    try {
        fs.mkdirSync(path.dirname(file()), { recursive: true });
        fs.writeFileSync(file(), JSON.stringify(all, null, 2));
    }
    catch { }
}
/** 测试用 */
export function resetContextLimits() {
    cache = null;
}
const LIMIT_PATTERNS = [
    /maximum context length (?:is |of )?(\d{4,8})/i, // OpenAI / DeepSeek / GLM 1210
    /context length of only (\d{4,8})/i, // LM Studio
    /exceeds the context \((\d{4,8})\)/i, // Strata / Basalt overflow_error
    /in the context \((\d{4,8})\)/i, // Basalt room_error
    /exceed context limit: \d+ \+ \d+ > (\d{4,8})/i, // Anthropic：input + max_tokens > limit
    /tokens? > (\d{4,8}) maximum/i, // Anthropic：prompt is too long: N tokens > M maximum
    /context window (?:is |of )?(\d{4,8})/i,
    /model token limit:? (\d{4,8})/i, // Kimi
    /n_ctx\W{1,4}(\d{4,8})/i, // llama.cpp
    /最大上下文(?:长度)?(?:为|是)?\s*(\d{4,8})/,
];
/** 报错里写着的真实上下文上限（读不出返回 undefined） */
export function contextLimitFrom(message) {
    const s = String(message ?? '');
    for (const re of LIMIT_PATTERNS) {
        const m = s.match(re);
        if (m) {
            const n = Number(m[1]);
            if (n >= 1024 && n <= 20_000_000)
                return n;
        }
    }
    return undefined;
}
