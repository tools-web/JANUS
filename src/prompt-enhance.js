/**
 * 0.99.9（参考 ZCode docs/prompt-enhance.md）：发送前把输入框里的草稿交给模型润色一次——
 * 保留原意和全部具体信息（路径、名字、数字、IP、flag 格式），把含糊的地方说清楚，必要时补"目标 / 背景 / 限制 / 期望输出"结构。
 * 不回答问题、不编造事实、不替用户加要求。结果回填到输入框，用户看过再发，随时一键撤销。
 */
import { redactSecrets } from './redact.js';

export const ENHANCE_MAX_DRAFT = 20_000;
export const ENHANCE_CONTEXT_CHARS = 6_000;

export const ENHANCE_SYSTEM = `You polish a user's draft message to an AI agent (coding, security, forensics, CTF or general work) before it is sent. Rewrite it so the agent understands it on the first try.

Rules:
- Keep the user's language. A Chinese draft stays Chinese; keep code, paths, commands, identifiers and quoted text exactly as written.
- Keep the intent and every concrete detail: file paths, names, numbers, IPs, URLs, flag formats, versions, error messages, constraints, deadlines.
- Make vague references concrete only when the recent conversation makes the meaning clear ("那个文件" → the actual file). Never guess facts that are not in the draft or the conversation.
- Do not answer, solve or start the task. Do not add requirements, steps or tools the user did not imply. Do not add greetings, apologies or filler.
- When it helps, organise into short parts such as 目标 / 背景 / 要求 / 期望输出 (or Goal / Context / Constraints / Expected output). Keep a short draft short — a clear one-line request needs only light edits.
- If the draft is already clear and specific, return it almost unchanged.

Output only the rewritten message, with no preface, explanation or code fence around it.`;

// Never redact a clipped credential: scan a complete bounded message, or omit it.
// Enforce the cap while collecting text blocks, before allocating a joined string.
const CONTEXT_SCAN_LIMIT = 65_536;
function contextText(content) {
    if (typeof content === 'string') return content.length <= CONTEXT_SCAN_LIMIT ? content : '';
    if (!Array.isArray(content)) return '';
    const parts = [];
    let size = 0;
    for (const b of content) {
        if (b?.type === 'tool_result') return '';
        if (b?.type !== 'text' || typeof b.text !== 'string') continue;
        size += b.text.length + (parts.length ? 1 : 0);
        if (size > CONTEXT_SCAN_LIMIT) return '';
        parts.push(b.text);
    }
    return parts.join('\n');
}
/** 最近几轮里的文字（只取用户说的话和模型的回答，不带工具结果），从新往旧取，总长封顶；密钥打码 */
export function recentContext(messages = [], maxChars = ENHANCE_CONTEXT_CHARS) {
    const out = [];
    let used = 0;
    for (let i = messages.length - 1; i >= 0 && used < maxChars; i--) {
        const m = messages[i];
        if (m.role !== 'user' && m.role !== 'assistant')
            continue;
        let t = contextText(m.content).trim();
        if (!t || /^<system-reminder>/.test(t))
            continue;
        t = redactSecrets(t).text;
        t = t.length > 1500 ? `${t.slice(0, 1200)}\n…\n${t.slice(-300)}` : t;
        t = t.slice(0, maxChars - used);
        used += t.length;
        out.unshift(`${m.role === 'user' ? 'User' : 'Agent'}: ${t}`);
        if (out.length >= 6)
            break;
    }
    return out.join('\n\n');
}

export function enhanceRequest(draft, context = '') {
    const body = context
        ? `<recent_conversation>\n${context}\n</recent_conversation>\n\n<draft>\n${draft}\n</draft>\n\nRewrite the draft now.`
        : `<draft>\n${draft}\n</draft>\n\nRewrite the draft now.`;
    return { system: ENHANCE_SYSTEM, messages: [{ role: 'user', content: [{ type: 'text', text: body }] }] };
}

/** 去掉模型偶尔加上的代码块围栏、<draft> 标签和"以下是润色后的…"之类开场白 */
export function cleanEnhanced(text) {
    let s = String(text ?? '').trim();
    s = s.replace(/^<draft>\s*|\s*<\/draft>$/g, '').trim();
    const fence = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(s);
    if (fence)
        s = fence[1].trim();
    s = s.replace(/^(?:以下是|下面是|这是)?(?:润色|改写|优化)(?:后|过)的?(?:提示词|消息|版本|内容)?[:：]\s*\n+/, '').replace(/^(?:Here(?:'s| is) (?:the |a )?(?:rewritten|polished|improved|revised) (?:message|prompt|draft|version)[:.]?)\s*\n+/i, '');
    return s.trim();
}

/** 草稿里像是有密钥：这种时候只能发给用户本来就要发给的主模型，不发给别的服务 */
export const draftHasSecrets = draft => redactSecrets(String(draft ?? '')).count > 0;

/**
 * 调一次模型润色。provider 由调用方选（便宜模型优先；草稿里有密钥时用主模型）。
 * @returns {Promise<{ text: string, changed: boolean, usage?: object }>}
 */
export async function enhancePrompt({ provider, draft, context = '', signal }) {
    const d = String(draft ?? '').trim();
    if (!d)
        throw new Error('输入框是空的，没有可润色的内容');
    if (d.length > ENHANCE_MAX_DRAFT)
        throw new Error(`草稿太长（${d.length} 字），润色只处理 ${ENHANCE_MAX_DRAFT} 字以内的内容`);
    const req = enhanceRequest(d, context);
    const res = await provider.call({ oneShot: true, ...req, tools: [], signal, noServerTools: true, effort: 'low' }, { onText() { }, onThinking() { }, onRetry() { } });
    const out = cleanEnhanced((res.content ?? []).filter(b => b.type === 'text').map(b => b.text).join(''));
    if (!out)
        throw new Error('模型没有返回润色结果，草稿保持原样');
    if (res.stopReason === 'max_tokens' || res.stopReason === 'length')
        throw new Error('润色结果被截断了，草稿保持原样');
    return { text: out, changed: out !== d, usage: res.usage };
}
