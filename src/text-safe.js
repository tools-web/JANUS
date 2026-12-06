// 2.6.34：对代理对安全的截头 / 截尾（对照 T3 Code 0.1.13 一批「不再切出半个 emoji」修复）。
// 截断点落在 emoji 或 𠮷 这类扩展汉字的两半之间会留下孤立代理项：显示成 �，发给模型服务还可能 400。
// 与 context.js 里的私有同名函数一致（那边保持不动，避免循环依赖）。
export function safeHead(s, max) {
    if (max <= 0) return '';
    if (s.length <= max) return s;
    const c = s.charCodeAt(max - 1);
    return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
}
export function safeTail(s, max) {
    if (max <= 0) return '';
    if (s.length <= max) return s;
    let start = s.length - max;
    const c = s.charCodeAt(start);
    if (c >= 0xdc00 && c <= 0xdfff) start++;
    return s.slice(start);
}
