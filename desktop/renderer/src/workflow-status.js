const aliases = new Map([['canceled', 'cancelled'], ['resuming', 'resumed'], ['error', 'failed'],
    ['completed', 'done'], ['succeeded', 'done']]);

export const STEP_LABEL = Object.freeze({
    starting: '启动中', pending: '', running: '进行中', resumed: '断点恢复', waiting: '等待确认',
    done: '已完成', failed: '失败', stopped: '已停止', cancelled: '已取消', skipped: '已跳过',
});

export function flowStatus(value) {
    const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return aliases.get(raw) || raw;
}

export function stepStatus(value, fallback = 'pending') {
    const state = flowStatus(value);
    return Object.hasOwn(STEP_LABEL, state) ? state : fallback;
}

const results = new Set(['done', 'failed', 'stopped', 'cancelled', 'paused']);
export function runResult(value) {
    const state = flowStatus(value);
    return state === 'aborted' ? 'stopped' : results.has(state) ? state : 'unknown';
}
