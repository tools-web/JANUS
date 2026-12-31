/**
 * 解析 /goal 的参数：`/goal 所有测试通过 --check "npm test" --max 5`；
 * 空 = 查看，clear / off / stop / 清除 / 结束 = 取消目标。
 */
export function parseGoalArgs(arg) {
    let s = arg.trim();
    if (!s) return { action: 'show' };
    if (/^(clear|off|stop|done|cancel|清除|取消|结束)$/i.test(s)) return { action: 'clear' };
    let check;
    let maxRounds;
    s = s.replace(/(?:^|\s)--check(?:=|\s+)(?:"([^"]*)"|'([^']*)'|(\S+))/, (_m, a, b, c) => {
        check = a ?? b ?? c;
        return ' ';
    });
    s = s.replace(/(?:^|\s)--max(?:=|\s+)(\d+)/, (_m, n) => {
        maxRounds = Number(n);
        return ' ';
    });
    s = s.trim();
    if (!s && check)
        s = `\`${check}\` 运行通过`;
    return { action: 'set', text: s, check, maxRounds };
}
