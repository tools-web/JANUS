/**
 * 2.10.4：窗口不在前台时暂停“运行中”的循环动画（转圈、呼吸点、流程图发光、Flag 播报滚动……）。
 * 这些动画哪怕只动 opacity / transform，合成器也要按屏幕刷新率（高刷屏 240 Hz 以上）一直出帧；
 * 长任务时人多半在别的窗口里干活，JANUS 在后台空转既费电，也跟本机模型抢 GPU。
 * 回到窗口立刻接着播。只暂停无限循环的动画：入场、提示这类一次性动画照常播完
 * （否则新弹出的确认卡会停在透明的第一帧，人回来看不见）。
 */
export function installMotionPause({ win = globalThis.window, doc = globalThis.document, rescanMs = 1500, settleMs = 150 } = {}) {
    if (!win?.addEventListener || typeof doc?.getAnimations !== 'function')
        return () => { };
    const paused = new Set();
    let active = false, settle = 0, rescan = 0;
    const infinite = (a) => {
        try {
            return a.effect?.getTiming?.().iterations === Infinity;
        }
        catch {
            return false;
        }
    };
    const pauseAll = () => {
        for (const a of doc.getAnimations()) {
            if (a.playState !== 'running' || !infinite(a))
                continue;
            try {
                a.pause();
                paused.add(a);
            }
            catch { }
        }
    };
    const resumeAll = () => {
        for (const a of paused) {
            try {
                // 期间被页面移除 / 换掉的动画不碰（对已脱离页面的动画调 play 会让时间线白白一直跑）
                if (a.playState === 'paused' && a.effect?.target?.isConnected !== false)
                    a.play();
            }
            catch { }
        }
        paused.clear();
    };
    const background = () => Boolean(doc.hidden) || (typeof doc.hasFocus === 'function' && !doc.hasFocus());
    const apply = () => {
        settle = 0;
        const want = background();
        if (want === active)
            return;
        active = want;
        doc.documentElement?.classList?.toggle('motion-paused', active);
        if (active) {
            pauseAll();
            // 在后台期间新出现的循环动画（新的工具行转圈之类）也收掉
            rescan = win.setInterval(pauseAll, rescanMs);
        }
        else {
            win.clearInterval(rescan);
            rescan = 0;
            resumeAll();
        }
    };
    // 焦点在窗口之间来回切（弹出系统对话框之类）时稍等一下再判断，避免来回抖
    const schedule = () => {
        if (!settle)
            settle = win.setTimeout(apply, settleMs);
    };
    const winEvents = [['blur', false], ['focus', false], ['pointerdown', true], ['keydown', true]];
    for (const [name, capture] of winEvents)
        win.addEventListener(name, schedule, capture);
    doc.addEventListener('visibilitychange', schedule);
    schedule();
    return () => {
        for (const [name, capture] of winEvents)
            win.removeEventListener?.(name, schedule, capture);
        doc.removeEventListener?.('visibilitychange', schedule);
        win.clearTimeout(settle);
        win.clearInterval(rescan);
        settle = rescan = 0;
        active = false;
        doc.documentElement?.classList?.remove('motion-paused');
        resumeAll();
    };
}
