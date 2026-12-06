import { createHash } from 'node:crypto';

// Per resolved runtime, shared by parent/child agents but never persisted.
// Do not key by display name, or keep another copy of credentials in a cache.
const states = new WeakMap();
const positive = n => Number.isSafeInteger(n) && n > 0 ? n : null;
function identity(r) {
    return createHash('sha256').update(JSON.stringify([r.type, r.integration, r.local,
        r.baseURL, r.model, r.apiKey, r.authToken, r.headers])).digest('hex');
}
function defaults(r) {
    // A derived provider (e.g. a one-token warm-up) can deliberately request less.
    if (r.contextDefaults) return {...r.contextDefaults, maxTokens:r.maxTokens ?? r.contextDefaults.maxTokens};
    return {
        configured: positive(r.contextSource === 'user-configured' ? r.contextWindow : r.capabilities?.contextWindow),
        window: positive(r.contextWindow), maxTokens: r.maxTokens, source: 'estimate',
    };
}
function stateFor(r) {
    const key = identity(r);
    let s = states.get(r);
    if (s?.key === key) return s;
    const base = s?.base ?? defaults(r);
    if (s) {
        r.contextWindow = base.window;
        r.maxTokens = base.maxTokens;
        if (s.visionChanged && !r.visionConfigured) r.vision = s.initialVision;
    }
    s = {key, base, initialVision:r.vision, checked:0, learned:null, lastLoaded:null};
    states.set(r, s);
    return s;
}

// Explicit limits are ceilings. An automatic family estimate, unlike a saved
// limit, may grow when the backend identifies the actual loaded instance.
function decide(s) {
    const configured = positive(s.base.configured);
    const ambiguous = !!s.info?.ambiguous;
    const loaded = ambiguous ? null : positive(s.info?.loaded);
    const candidateLimit = ambiguous ? positive(s.info?.candidateLimit) : null;
    const modelMax = positive(s.info?.max);
    const choices = [];
    if (configured) choices.push([configured, '按配置上限']);
    if (loaded) choices.push([loaded, '按实例加载上限']);
    if (!configured && !loaded && positive(s.base.window))
        choices.push([s.base.window, s.base.source === 'learned' ? '按此前服务报错记录' : '按模型估计值']);
    if (candidateLimit) choices.push([candidateLimit, '按可查候选中的最小窗口保守安排']);
    if (modelMax) choices.push([modelMax, '受模型最大窗口限制']);
    if (s.provisional) choices.push([s.provisional, '暂沿用上次较小预算']);
    if (s.learned) choices.unshift([s.learned, '受本会话服务超限反馈限制']);
    const [effective, why] = choices.sort((a,b)=>a[0]-b[0])[0] ?? [null, '暂无可用上限'];
    const note = !s.checked ? '尚未判定本轮预算' : ambiguous ? '多个候选，无法确定实际实例'
        : loaded ? '实例值来自最近一次模型清单' : s.missed ? '本次未取得实例信息' : '未确认实例窗口';
    return {configured, loaded, effective, reason:note+'；'+why, probed:!!s.checked, ambiguous, candidateLimit, modelMax};
}
function apply(r, s) {
    const view = decide(s);
    if (view.effective) r.contextWindow = view.effective;
    // Always recompute from the original output allowance, never from the
    // previous temporary cap. Do not raise a smaller explicit output budget.
    const n = s.base.maxTokens, w = view.effective;
    if (n != null) r.maxTokens = w && (s.info || s.learned || s.provisional || s.missed && s.base.configured) && n > w/2
        ? Math.min(n, Math.max(1, Math.floor(w/4))) : n;
    return view;
}

// Only these non-secret scalars may cross the desktop IPC boundary.
export function contextWindowStatus(r) {
    if (!r) return decide({base:{}});
    const s = states.get(r);
    if (s?.key === identity(r)) return decide(s);
    return decide({base:s?.base ?? defaults(r)});
}

export function learnRuntimeLimit(r, limit) {
    const s = stateFor(r);
    s.learned = positive(limit);
    s.checked = Date.now();
    return apply(r, s);
}

export async function refreshContextWindow(r, {read, force=false, current=()=>true}={}) {
    const s = stateFor(r);
    if (!read) {
        s.checked = Date.now();
        return null;
    }
    // Only cache a confirmed instance for a minute. A JIT-loaded model may
    // appear on the very next turn. Back off briefly on transport failures.
    const ttl = !s.info ? 5000 : positive(s.info.loaded) && !s.info.ambiguous ? 60000 : 0;
    if (!force && !s.pending && Date.now()-s.lastProbe < ttl) return null;
    // Share the read, not the initiating agent's lifetime. If the parent
    // switches provider while waiting, a still-current child can publish it.
    const pending = s.pending ??= {read: Promise.resolve().then(()=>read(s.api)).catch(()=>null)};
    const info = await pending.read;
    if (s.pending === pending) s.pending = null;
    if (pending.used || states.get(r)!==s || identity(r)!==s.key || !current()) return null;
    pending.used = true;
    const previous = decide(s);
    s.checked = s.lastProbe = Date.now();
    s.missed = !info;
    if (info) s.api = info.api;
    const loaded = info?.ambiguous ? null : positive(info?.loaded);
    // A failed read or an idle model is not a new measurement. Keep a safe
    // budget without presenting stale metadata as the current instance.
    s.provisional = !loaded && !positive(info?.candidateLimit) && previous.probed &&
        previous.effective < s.base.window ? previous.effective : null;
    s.info = info;
    if (loaded) {
        if (s.lastLoaded && loaded !== s.lastLoaded) s.learned = null;
        s.lastLoaded = loaded;
    }
    const beforeVision = r.vision;
    if (!r.visionConfigured) {
        if (typeof info?.vision === 'boolean') { r.vision=info.vision; s.visionChanged=true; }
        else if (s.visionChanged) { r.vision=s.initialVision; s.visionChanged=false; }
    }
    return {info, previous, view:apply(r,s), visionChanged:r.vision!==beforeVision};
}
