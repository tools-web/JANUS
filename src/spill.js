// 太长的工具输出存成文件：上下文里只留开头和结尾，模型需要时再用 Grep / Read 去查（参考 opencode 的 truncate）。
// 本机存在 ~/.solo/tool-output（7 天后清理），SSH 会话存在服务器的 /tmp（工具在服务器上运行，也读得到）。
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
import { safeHead, safeTail } from './text-safe.js';
const KEEP_HEAD = 12_000;
const KEEP_TAIL = 8_000;
const RETENTION_MS = 7 * 24 * 3600_000;
let cleaned = false;
function cleanupLocal(dir) {
    if (cleaned)
        return;
    cleaned = true;
    try {
        for (const f of fs.readdirSync(dir)) {
            const p = path.join(dir, f);
            try {
                if (Date.now() - fs.statSync(p).mtimeMs > RETENTION_MS)
                    fs.rmSync(p, { force: true });
            }
            catch { }
        }
    }
    catch { }
}
/**
 * 把一段文字存成文件（本机 ~/.solo/tool-output，SSH 会话是服务器的 /tmp/solo-tool-output），返回文件路径。
 * 模型之后可以用 Read / Grep 去查（压缩、清理旧结果时也用它保存原文，参考“先存盘再摘要”的做法）。
 */
export async function saveText(host, text, prefix) {
    const local = host.kind === 'local';
    const dir = local ? path.join(PATHS.home, 'tool-output') : host.path.join(await host.tmpDir(), 'solo-tool-output');
    const name = `${prefix.replace(/\W+/g, '_')}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.txt`;
    const file = local ? path.join(dir, name) : host.path.join(dir, name);
    await host.writeFile(file, text);
    if (local)
        cleanupLocal(dir);
    return file;
}
/** 存下完整输出，返回给模型看的预览和文件位置；存不下来返回 undefined（调用方自己截断） */
export async function spillOutput(host, text, tool, hint) {
    try {
        const file = await saveText(host, text, tool);
        const lines = text.split('\n').length;
        const head = safeHead(text, KEEP_HEAD), tail = safeTail(text, KEEP_TAIL); // 2.6.34：不切开 emoji
        return `${head}\n\n… [${text.length - head.length - tail.length} characters omitted] …\n\n${tail}\n\n[The output was too long (${text.length} characters, ${lines} lines), so only its beginning and end are shown above. The full output is saved at ${file}. ${hint}]`;
    }
    catch {
        return undefined;
    }
}
