// 内部实现说明
// 运行时只更新状态（节点、连线的样式类），DOM 常驻、交给 CSS 过渡，所以不闪、动画不重来。
import { h, icon } from './dom.js';
export const FLOW_KIND = {
    agent: ['spark', 'AI 步骤'],
    parallel: ['layers', '并行子 Agent'],
    team: ['layers', '多智能体团队'],
    ralph: ['refresh', 'Ralph 迭代'],
    review: ['shield', '审查循环'],
    command: ['terminal', '运行命令'],
    approval: ['pin', '等你确认'],
    route: ['branch', '分支'],
    turn: ['user', '你的消息'],
};
const NH = 54, PW = 84, PH = 30, PAD = 26;
/** 节点宽度和间距：面板只有 380px 宽，用更紧凑的尺寸，缩放后字不会太小 */
const DIMS = { normal: { NW: 196, HG: 30, VG: 56 }, compact: { NW: 166, HG: 20, VG: 46 } };
const NS = 'http://www.w3.org/2000/svg';
let uid = 0;
const svg = (tag, attrs = {}) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs))
        e.setAttribute(k, String(v));
    return e;
};
const reduced = () => document.documentElement.dataset.motion === 'reduced' || (document.documentElement.dataset.motion === 'system' && matchMedia('(prefers-reduced-motion: reduce)').matches);
/** 每一步出去的连线（和 src/workflow.js 的 edgesOf 一致）：to 是步骤序号，-1 = 结束 */
export function flowEdges(steps) {
    const n = steps.length;
    const at = (to, i) => {
        if (to === 'end')
            return -1;
        if (to && to !== 'next') {
            const j = steps.findIndex(x => x.id === to);
            if (j >= 0)
                return j;
        }
        return i + 1 < n ? i + 1 : -1;
    };
    const out = [];
    steps.forEach((st, i) => {
        if (st.kind === 'route' && st.routes?.length)
            st.routes.forEach((r, k) => out.push({ from: i, to: at(r.to, i), label: r.label || `路线 ${k + 1}` }));
        else
            out.push({ from: i, to: at(st.next, i) });
        // 0.33 侧枝：任意节点可以多分出一条边（活动图里子 Agent 的步骤），不影响主干
        if (st.branch)
            out.push({ from: i, to: at(st.branch.to, i), label: st.branch.label, side: true, color: st.branch.color });
    });
    return out;
}
/** 静态检查（和 src/workflow.js 的 checkGraph 一致），编辑器里实时提示 */
export function flowProblems(steps) {
    if (!steps.length)
        return [];
    const edges = flowEdges(steps);
    const reach = new Set([0]);
    const stack = [0];
    while (stack.length) {
        const i = stack.pop();
        for (const e of edges)
            if (e.from === i && e.to >= 0 && !reach.has(e.to)) {
                reach.add(e.to);
                stack.push(e.to);
            }
    }
    const canEnd = new Set();
    for (let changed = true; changed;) {
        changed = false;
        for (const e of edges)
            if (!canEnd.has(e.from) && (e.to === -1 || canEnd.has(e.to))) {
                canEnd.add(e.from);
                changed = true;
            }
    }
    const out = [];
    steps.forEach((st, i) => {
        const name = st.title || `第 ${i + 1} 步`;
        if (!reach.has(i))
            out.push(`「${name}」从开头永远走不到`);
        else if (!canEnd.has(i))
            out.push(`「${name}」之后再也走不到结束（会一直循环）`);
        if (st.kind === 'route' && new Set(edges.filter(e => e.from === i).map(e => e.to)).size < 2)
            out.push(`分支「${name}」的所有路线都去同一个地方`);
    });
    return out;
}
/** 分层布局：开始在最上、结束在最下；回环的连线（指回已经走过的节点）画在右侧 */
export function flowLayout(steps, dims = DIMS.normal) {
    const { NW, HG, VG } = dims;
    const n = steps.length, S = n, E = n + 1, N = n + 2;
    const edges = [{ from: S, to: n ? 0 : E }, ...flowEdges(steps).map(e => ({ ...e, to: e.to < 0 ? E : e.to }))];
    const outs = Array.from({ length: N }, () => []);
    edges.forEach(e => outs[e.from].push(e));
    const mark = new Array(N).fill(0);
    const st = [[S, 0]];
    mark[S] = 1;
    while (st.length) {
        const top = st[st.length - 1];
        const list = outs[top[0]];
        if (top[1] < list.length) {
            const e = list[top[1]++];
            if (mark[e.to] === 1)
                e.back = true;
            else if (mark[e.to] === 0) {
                mark[e.to] = 1;
                st.push([e.to, 0]);
            }
        }
        else {
            mark[top[0]] = 2;
            st.pop();
        }
    }
    const fwd = edges.filter(e => !e.back);
    const fwdOuts = Array.from({ length: N }, () => []);
    const layer = new Array(N).fill(0);
    const indeg = new Array(N).fill(0);
    for (const e of fwd) {
        fwdOuts[e.from].push(e);
        indeg[e.to]++;
    }
    const q = [];
    for (let v = 0; v < N; v++)
        if (!indeg[v]) {
            q.push(v);
            if (v !== S)
                layer[v] = 1;
        }
    for (let qi = 0; qi < q.length; qi++) {
        const v = q[qi];
        for (const e of fwdOuts[v]) {
            if (layer[v] + 1 > layer[e.to])
                layer[e.to] = layer[v] + 1;
            if (--indeg[e.to] === 0)
                q.push(e.to);
        }
    }
    let maxNonEnd = 0;
    for (let v = 0; v < N; v++)
        if (v !== E && layer[v] + 1 > maxNonEnd)
            maxNonEnd = layer[v] + 1;
    layer[E] = Math.max(layer[E], maxNonEnd);
    let maxLayer = 0;
    for (let v = 0; v < N; v++)
        if (layer[v] > maxLayer)
            maxLayer = layer[v];
    const L = maxLayer + 1;
    // 0.33 跨多层的连线在中间每层放一个虚拟占位（Sugiyama）：侧枝和主干自然左右分开，连线也不会穿过节点
    let NV = N;
    const segs = [];
    for (const e of fwd) {
        if (layer[e.to] - layer[e.from] <= 1) {
            segs.push(e);
            continue;
        }
        e.via = [];
        let prev = e.from;
        for (let l = layer[e.from] + 1; l < layer[e.to]; l++) {
            layer[NV] = l;
            e.via.push(NV);
            segs.push({ from: prev, to: NV });
            prev = NV++;
        }
        segs.push({ from: prev, to: e.to });
    }
    const rows = Array.from({ length: L }, () => []);
    for (let v = 0; v < NV; v++)
        rows[layer[v]].push(v);
    // 0.99.28：预建邻接表，把重心法从 O(V×E) 降到 O(V+E)，几百个节点也能在 1~2ms 内排完
    const inSegs = Array.from({ length: NV }, () => []);
    const outSegs = Array.from({ length: NV }, () => []);
    for (const seg of segs) {
        outSegs[seg.from].push(seg.to);
        inSegs[seg.to].push(seg.from);
    }
    // 同一层里按相邻层的平均位置排序（重心法），减少连线交叉；平局时虚拟占位排前面（主干在左、侧枝在右）
    const cpos = new Array(NV).fill(0);
    rows.forEach(r => r.forEach((v, k) => (cpos[v] = k - (r.length - 1) / 2)));
    for (let pass = 0; pass < 4; pass++) {
        const down = pass % 2 === 0;
        const start = down ? 1 : L - 2;
        const end = down ? L : -1;
        const delta = down ? 1 : -1;
        for (let li = start; li !== end; li += delta) {
            const r = rows[li];
            if (r.length <= 1)
                continue;
            const bc = new Map();
            for (const v of r) {
                const nbs = down ? inSegs[v] : outSegs[v];
                if (!nbs.length) {
                    bc.set(v, cpos[v]);
                }
                else {
                    let sum = 0;
                    for (const u of nbs)
                        sum += cpos[u];
                    bc.set(v, sum / nbs.length);
                }
            }
            r.sort((a, b) => bc.get(a) - bc.get(b) || (b >= N) - (a >= N) || a - b);
            for (let k = 0; k < r.length; k++)
                cpos[r[k]] = k - (r.length - 1) / 2;
        }
    }
    let cols = 1;
    for (const r of rows)
        if (r.length > cols)
            cols = r.length;
    const innerW = cols * NW + (cols - 1) * HG;
    const pos = new Array(NV);
    rows.forEach((r, li) => r.forEach(v => {
        const pill = v >= n && v < N;
        const w = pill ? PW : NW, hh = pill ? PH : NH;
        const cx = PAD + innerW / 2 + cpos[v] * (NW + HG);
        const cy = PAD + li * (NH + VG) + NH / 2;
        pos[v] = { x: cx - w / 2, y: cy - hh / 2, w, h: hh, cx, cy };
    }));
    const backs = edges.filter(e => e.back);
    const backIdx = new Map(backs.map((e, i) => [e, i]));
    const lane0 = PAD + innerW + 20;
    const outCount = new Map();
    const outIdx = new Map();
    fwd.forEach(e => outCount.set(e.from, (outCount.get(e.from) ?? 0) + 1));
    for (const e of edges) {
        const a = pos[e.from], b = pos[e.to];
        if (e.back) {
            const lane = lane0 + (backIdx.get(e) ?? 0) * 14;
            const x1 = a.x + a.w, y1 = a.cy, x2 = b.x + b.w + 2, y2 = b.cy;
            e.d = `M ${x1} ${y1} C ${lane} ${y1}, ${lane} ${y2}, ${x2} ${y2}`;
            e.lx = lane - 4;
            e.ly = (y1 + y2) / 2;
            const minX = Math.min(x1, x2, lane) - 4, maxX = Math.max(x1, x2, lane) + 4;
            const minY = Math.min(y1, y2) - 4, maxY = Math.max(y1, y2) + 4;
            e.bb = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
            e.approxLen = Math.ceil(Math.abs(lane - x1) + Math.abs(y2 - y1) + Math.abs(lane - x2));
            continue;
        }
        const m = outCount.get(e.from) ?? 1;
        const k = outIdx.get(e.from) ?? 0;
        outIdx.set(e.from, k + 1);
        const x1 = a.cx + (k - (m - 1) / 2) * Math.min(26, (a.w - 30) / Math.max(1, m - 1));
        const y1 = a.y + a.h, x2 = b.cx, y2 = b.y - 2;
        if (e.via?.length) {
            // 长边沿着虚拟占位走：每段一条平滑曲线，同一列里就是直线
            const pts = [[x1, y1], ...e.via.map(v => [pos[v].cx, pos[v].cy]), [x2, y2]];
            e.d = `M ${x1} ${y1}`;
            let minX = x1, maxX = x1, minY = y1, maxY = y1, len = 0;
            for (let i = 1; i < pts.length; i++) {
                const [px, py] = pts[i - 1], [qx, qy] = pts[i];
                const h2 = Math.max(12, (qy - py) / 2);
                e.d += ` C ${px} ${py + h2}, ${qx} ${qy - h2}, ${qx} ${qy}`;
                if (qx < minX) minX = qx;
                if (qx > maxX) maxX = qx;
                if (qy < minY) minY = qy;
                if (qy > maxY) maxY = qy;
                len += Math.hypot(qx - px, qy - py) * 1.08;
            }
            e.lx = (pts[0][0] + pts[1][0]) / 2;
            e.ly = (pts[0][1] + pts[1][1]) / 2;
            e.bb = { x: minX - 6, y: minY - 6, width: maxX - minX + 12, height: maxY - minY + 12 };
            e.approxLen = Math.ceil(len);
            continue;
        }
        const dy = Math.max(22, (y2 - y1) / 2);
        e.d = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
        const t = e.label ? 0.42 : 0.5, u = 1 - t;
        e.lx = u * u * u * x1 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x2;
        e.ly = u * u * u * y1 + 3 * u * u * t * (y1 + dy) + 3 * u * t * t * (y2 - dy) + t * t * t * y2;
        const minX = Math.min(x1, x2) - 6, maxX = Math.max(x1, x2) + 6;
        const minY = Math.min(y1, y2, y1 + dy, y2 - dy) - 6, maxY = Math.max(y1, y2, y1 + dy, y2 - dy) + 6;
        e.bb = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
        e.approxLen = Math.ceil(Math.hypot(x2 - x1, y2 - y1) * 1.15);
    }
    return { pos, edges, W: PAD * 2 + innerW + (backs.length ? 24 + backs.length * 14 : 0), H: PAD * 2 + L * (NH + VG) - VG };
}
const layout = flowLayout;
function nodeEl(steps, v, p) {
    const n = steps.length;
    const style = `left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h}px`;
    if (v >= n)
        return h('div', { class: 'fn pill', style }, v === n ? '开始' : '结束');
    const st = steps[v];
    const [ic, label] = FLOW_KIND[st.kind] ?? FLOW_KIND.agent;
    const sub = h('small', { class: 'fn-s' }, st.sub ?? label);
    const status = h('span', { class: 'fn-st' });
    const visits = h('span', { class: 'fn-v', hidden: true });
    const el = h('div', { class: `fn k-${st.kind}${st.color ? ` ag-${st.color}` : ''}`, 'data-i': v, title: st.title || '', style }, h('span', { class: 'fn-ic' }, icon(ic)), h('div', { class: 'fn-b' }, h('b', { class: 'fn-t' }, st.title || `第 ${v + 1} 步`), sub), status, visits);
    el._sub = sub;
    el._st = status;
    el._v = visits;
    el._base = st.sub ?? label;
    return el;
}
function normalizeFlowStatus(s) {
    const raw = typeof s === 'string' ? s.trim().toLowerCase() : '';
    if (raw === 'canceled')
        return 'cancelled';
    if (raw === 'resuming')
        return 'resumed';
    if (raw === 'error')
        return 'failed';
    if (raw === 'completed' || raw === 'succeeded')
        return 'done';
    return raw;
}
function statusIcon(s) {
    if (s === 'running' || s === 'starting')
        return [h('span', { class: 'spinner' })];
    if (s === 'resumed')
        return [icon('refresh')];
    if (s === 'done')
        return [icon('check')];
    if (s === 'failed')
        return [icon('x')];
    if (s === 'waiting')
        return [icon('pin')];
    if (s === 'stopped' || s === 'cancelled')
        return [icon('stop')];
    if (s === 'skipped')
        return [icon('right')];
    return [];
}
export class FlowView {
    el;
    stage = h('div', { class: 'flow-stage' });
    o;
    t = { x: 0, y: 0, k: 1 };
    size = { w: 0, h: 0 };
    key = '';
    nodes = [];
    edges = [];
    prevTaken = new Set();
    applied = false;
    lastIndex = -1;
    userAt = 0;
    anim = 0;
    constructor(o = {}) {
        this.o = o;
        const btn = (label, title, fn) => h('button', { title, 'aria-label': title, onclick: (e) => {
                e.stopPropagation();
                fn();
            } }, label);
        const tools = h('div', { class: 'flow-tools' }, btn('−', '缩小', () => this.zoomBy(1 / 1.2)), btn('+', '放大', () => this.zoomBy(1.2)), btn(icon('compress'), '适应窗口', () => {
            this.userAt = 0;
            this.fit(true);
        }));
        this.mini = h('div', { class: 'flow-mini', hidden: true });
        this.el = h('div', { class: `flow ${o.mode ? `flow-${o.mode}` : ''}` }, this.stage, this.mini, tools);
        this.bindPointer();
        this.bindMini();
        // 视口尺寸在 ResizeObserver 回调里读一次存起来（此时刚排完版，读取不会强制重排）。
        // 以前 fit / focus / cull / 小地图每次都直接读 clientWidth，运行中每次刷新都逼浏览器先把整页（含很长的对话）重排一遍。
        this.vp = null;
        this.ro = new ResizeObserver(() => {
            this.vp = { w: this.el.clientWidth, h: this.el.clientHeight };
            if (this.key && !this.userAt)
                this.fit(false);
            else if (this.cullOn)
                this.applyT();
        });
        this.ro.observe(this.el);
    }
    /** 视口宽高：优先用 ResizeObserver 记下的值；还没收到回调（刚创建）或记下的是 0（刚重新挂上、回调还没到）时才直接读 */
    viewport() {
        if (!this.vp?.w || !this.vp?.h)
            this.vp = { w: this.el.clientWidth, h: this.el.clientHeight };
        return this.vp;
    }
    /** 传入工作流视图（steps 带 id/kind/title/next/routes，运行时还有 status/visits、path、choices、index、active、result） */
    set(wf) {
        const key = JSON.stringify([wf.sid ?? '', wf.id ?? '', wf.steps.map(s => [s.id, s.kind, s.title, s.next ?? '', s.sub ?? '', s.color ?? '', (s.routes ?? []).map(r => [r.label, r.to]), s.branch ? [s.branch.to, s.branch.label ?? '', s.branch.color ?? ''] : ''])]);
        if (key !== this.key) {
            this.key = key;
            this.build(wf.steps);
            this.prevTaken = new Set();
            this.lastIndex = -1;
            this.userAt = 0;
            this.fit(false);
        }
        this.apply(wf);
    }
    build(steps) {
        const g = layout(steps, this.o.mode === 'panel' ? DIMS.compact : DIMS.normal);
        this.size = { w: g.W, h: g.H };
        const id = ++uid;
        this.mOff = `fa${id}`;
        this.mOn = `fa${id}on`;
        const s = svg('svg', { class: 'flow-edges', width: g.W, height: g.H, viewBox: `0 0 ${g.W} ${g.H}` });
        const defs = svg('defs');
        for (const [mid, cls] of [[this.mOff, 'fa'], [this.mOn, 'fa on']]) {
            const m = svg('marker', { id: mid, viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto' });
            m.append(svg('path', { d: 'M0 1 L9 5 L0 9 z', class: cls }));
            defs.append(m);
        }
        s.append(defs);
        this.edges = g.edges.map(e => {
            const el = svg('path', { d: e.d, class: `fe${e.back ? ' back' : ''}${e.side ? ' side' : ''}${e.color ? ` ag-${e.color}` : ''}`, style: e.color ? 'stroke: var(--ag)' : '', 'marker-end': `url(#${this.mOff})` });
            s.append(el);
            return { ...e, el };
        });
        this.nodes = [];
        for (let v = 0; v < steps.length + 2; v++)
            this.nodes.push(nodeEl(steps, v, g.pos[v]));
        const labels = this.edges.filter(e => e.label).map(e => (e.lab = h('span', { class: `fl${e.color ? ` ag-${e.color}` : ''}`, style: `left:${e.lx}px;top:${e.ly}px${e.color ? '; color: var(--ag)' : ''}`, title: e.label }, e.label)));
        this.svg = s;
        this.baseW = g.W;
        this.size = { w: g.W, h: g.H };
        this.dynMap = new Map();
        this.stage.style.width = `${g.W}px`;
        this.stage.style.height = `${g.H}px`;
        this.stage.replaceChildren(s, ...this.nodes, ...labels);
        // 0.99.28：bb 和 --len 已在纯 JS 布局阶段算好，不再对每条 SVG <path> 调 getTotalLength/getBBox（避免几千次强制同步回流卡死渲染进程）
        for (const e of this.edges) {
            e.el.style.setProperty('--len', String(Math.max(40, e.approxLen || 400)));
        }
        // 大图才做视口裁剪（只渲染看得见的那部分，不卡）；小图全画，省得来回算
        this.cullOn = this.nodes.length > 36;
        this.nrect = this.nodes.map(el => ({ l: parseFloat(el.style.left), t: parseFloat(el.style.top), w: parseFloat(el.style.width), h: parseFloat(el.style.height) }));
        this.buildMini();
        if (this.cullOn)
            this.cull();
        this.applied = false;
    }
    /** 小地图：大图时右下角显示缩略全图 + 当前视口框，点一下 / 拖一下跳到对应位置，再大也不迷路 */
    buildMini() {
        this.mini.hidden = !this.cullOn;
        if (!this.cullOn)
            return;
        const BW = this.o.mode === 'panel' ? 112 : 150, BH = this.o.mode === 'panel' ? 128 : 168, MINW = 40;
        const ms = Math.min(BW / this.size.w, BH / this.size.h);
        this.ms = ms;
        const svgW = this.size.w * ms, svgH = this.size.h * ms;
        const boxW = Math.max(svgW, MINW);
        this.miniOff = (boxW - svgW) / 2;
        const rects = this.nrect.map((r, i) => svg('rect', { x: (r.l * ms).toFixed(1), y: (r.t * ms).toFixed(1), width: Math.max(2, r.w * ms).toFixed(1), height: Math.max(1.5, r.h * ms).toFixed(1), rx: 1.2, class: 'mn', 'data-i': i }));
        const map = svg('svg', { class: 'flow-mini-map', width: svgW.toFixed(1), height: svgH.toFixed(1), style: `margin-left:${this.miniOff.toFixed(1)}px` });
        map.append(...rects);
        this.miniRects = rects;
        this.miniVp = h('div', { class: 'flow-mini-vp' });
        this.mini.style.width = `${boxW.toFixed(0)}px`;
        this.mini.style.height = `${svgH.toFixed(0)}px`;
        this.mini.replaceChildren(map, this.miniVp);
        this.updateMini();
    }
    updateMini() {
        if (!this.cullOn || !this.miniVp || !this.ms)
            return;
        const { w: vw, h: vh } = this.viewport(), k = this.t.k, ms = this.ms;
        const x = this.miniOff + (-this.t.x / k) * ms, y = (-this.t.y / k) * ms;
        this.miniVp.style.left = `${x.toFixed(1)}px`;
        this.miniVp.style.top = `${y.toFixed(1)}px`;
        this.miniVp.style.width = `${((vw / k) * ms).toFixed(1)}px`;
        this.miniVp.style.height = `${((vh / k) * ms).toFixed(1)}px`;
    }
    bindMini() {
        let on = false;
        const nav = (e) => {
            const r = this.mini.getBoundingClientRect();
            const gx = (e.clientX - r.left - this.miniOff) / this.ms, gy = (e.clientY - r.top) / this.ms;
            const { w: vw, h: vh } = this.viewport(), k = this.t.k;
            this.userAt = Date.now();
            cancelAnimationFrame(this.anim);
            this.t.x = vw / 2 - gx * k;
            this.t.y = vh / 2 - gy * k;
            this.applyT();
        };
        this.mini.addEventListener('pointerdown', (e) => {
            if (!this.cullOn)
                return;
            e.stopPropagation();
            on = true;
            this.mini.setPointerCapture(e.pointerId);
            nav(e);
        });
        this.mini.addEventListener('pointermove', (e) => { if (on) nav(e); });
        const up = (e) => { on = false; try {
            this.mini.releasePointerCapture(e.pointerId);
        }
        catch { } };
        this.mini.addEventListener('pointerup', up);
        this.mini.addEventListener('pointercancel', up);
    }
    /** 视口裁剪：屏幕外的节点 / 连线 / 标签 display:none，画布再大也只渲染看得见的一块。执行与渲染无关，Agent 照跑全程。 */
    cull() {
        if (!this.cullOn || !this.nrect)
            return;
        const { w: vw, h: vh } = this.viewport();
        if (!vw || !vh)
            return;
        const k = this.t.k, M = 160;
        const x0 = (-this.t.x - M) / k, x1 = (vw - this.t.x + M) / k;
        const y0 = (-this.t.y - M) / k, y1 = (vh - this.t.y + M) / k;
        const hit = (l, t, w, hh) => l + w >= x0 && l <= x1 && t + hh >= y0 && t <= y1;
        for (let i = 0; i < this.nodes.length; i++) {
            const r = this.nrect[i];
            this.nodes[i].style.display = hit(r.l, r.t, r.w, r.h) ? '' : 'none';
        }
        for (const e of this.edges) {
            if (e.bb)
                e.el.style.display = hit(e.bb.x, e.bb.y, e.bb.width, e.bb.height) ? '' : 'none';
            if (e.lab)
                e.lab.style.display = hit(e.lx - 60, e.ly - 10, 120, 20) ? '' : 'none';
        }
    }
    /** 运行时才出现的连线（AI 回退改道：从某步连回之前的分支）——按需画出来，画布跟着变宽（动态拉伸） */
    updateDyn(dyn) {
        const want = new Map(dyn.map(d => [`${d.from}-${d.to}`, d]));
        for (const [key, el] of this.dynMap)
            if (!want.has(key)) {
                el.path.remove();
                el.lab?.remove();
                this.dynMap.delete(key);
            }
        const geo = (v) => { const e = this.nodes[v]; return { x: parseFloat(e.style.left), y: parseFloat(e.style.top), w: parseFloat(e.style.width), h: parseFloat(e.style.height) }; };
        let lane = this.baseW + 18;
        let li = 0;
        for (const [key, d] of want) {
            const a = geo(d.from), b = geo(d.to);
            const x = lane + li * 15;
            li++;
            const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x + b.w, y2 = b.y + b.h / 2;
            const path = `M ${x1} ${y1} C ${x} ${y1}, ${x} ${y2}, ${x2 + 2} ${y2}`;
            let rec = this.dynMap.get(key);
            if (!rec) {
                const pe = svg('path', { class: 'fe back taken dyn', d: path, 'marker-end': `url(#${this.mOn})` });
                this.svg.append(pe);
                pe.style.setProperty('--len', String(Math.ceil(pe.getTotalLength?.() || 400)));
                if (!reduced()) {
                    pe.classList.add('fresh');
                    setTimeout(() => pe.classList.remove('fresh'), 760);
                }
                const lab = d.label ? h('span', { class: 'fl taken dyn', style: `left:${x + 2}px;top:${(y1 + y2) / 2}px`, title: d.label }, d.label) : null;
                if (lab)
                    this.stage.append(lab);
                rec = { path: pe, lab };
                this.dynMap.set(key, rec);
            }
            else {
                rec.path.setAttribute('d', path);
                if (rec.lab) {
                    rec.lab.style.left = `${x + 2}px`;
                    rec.lab.style.top = `${(y1 + y2) / 2}px`;
                }
            }
        }
        const need = li ? lane + (li - 1) * 15 + 16 : this.baseW;
        if (Math.abs((this.size.w ?? this.baseW) - need) > 1) {
            this.size = { w: need, h: this.size.h };
            this.svg.setAttribute('width', need);
            this.svg.setAttribute('viewBox', `0 0 ${need} ${this.size.h}`);
            this.stage.style.width = `${need}px`;
            if (!this.userAt)
                this.fit(true);
        }
    }
    apply(wf) {
        const steps = wf.steps;
        const n = steps.length;
        const path = wf.path ?? [];
        const find = (from, to, label) => this.edges.findIndex(e => e.from === from && e.to === to && (label === undefined || e.label === label));
        const taken = new Set();
        let cur = -1;
        if (path.length || wf.active || wf.result) {
            cur = find(n, n ? 0 : n + 1);
            taken.add(cur);
        }
        for (const p of path) {
            const to = p.to < 0 ? n + 1 : p.to;
            let k = find(p.from, to, p.label);
            if (k < 0)
                k = find(p.from, to);
            if (k >= 0) {
                taken.add(k);
                cur = k;
            }
        }
        const FLOW_STATUS_LABEL = { starting: '启动中', running: '运行中', resumed: '断点恢复', waiting: '等待确认', done: '已完成', failed: '失败', stopped: '已停止', cancelled: '已取消', skipped: '已跳过' };
        steps.forEach((st, i) => {
            const el = this.nodes[i];
            if (!el)
                return;
            const s = normalizeFlowStatus(st.status);
            const cls = ['fn', `k-${st.kind}`, st.color && `ag-${st.color}`, s && `s-${s}`, wf.active && i === wf.index && 'cur', wf.result && s === 'pending' && 'skip', el.classList.contains('flash') && 'flash'].filter(Boolean).join(' ');
            if (el.className !== cls)
                el.className = cls;
            const mr = this.miniRects?.[i];
            if (mr) {
                mr.classList.toggle('on', s === 'done' || s === 'running' || s === 'starting' || s === 'resumed');
                mr.classList.toggle('fail', s === 'failed');
                mr.classList.toggle('stop', s === 'stopped' || s === 'cancelled');
                mr.classList.toggle('wait', s === 'waiting');
                mr.classList.toggle('cur', wf.active && i === wf.index);
            }
            const choice = st.kind === 'route' ? wf.choices?.[i] : undefined;
            const note = typeof st.note === 'string' && st.note.trim() ? st.note.trim() : '';
            const sub = (s === 'failed' || s === 'stopped' || s === 'cancelled' || s === 'waiting' || s === 'resumed') && note
                ? note
                : s === 'cancelled' ? '已取消'
                    : s === 'stopped' ? '已停止'
                        : s === 'skipped' ? '已跳过'
                            : s === 'resumed' ? '断点恢复'
                                : s === 'starting' ? '启动中'
                                    : choice ? `→ ${choice}` : el._base;
            if (el._sub.textContent !== sub)
                el._sub.textContent = sub;
            const tip = [st.title || `第 ${i + 1} 步`, FLOW_STATUS_LABEL[s], note].filter(Boolean).join(' · ');
            if (el.title !== tip)
                el.title = tip;
            if (el._status !== s) {
                el._status = s;
                el._st.replaceChildren(...statusIcon(s));
            }
            const v = st.visits ?? 0;
            el._v.hidden = v < 2;
            if (v >= 2)
                el._v.textContent = `×${v}`;
        });
        const endResult = normalizeFlowStatus(wf.result);
        this.nodes[n]?.classList.toggle('on', taken.size > 0);
        const endPill = this.nodes[n + 1];
        if (endPill) {
            endPill.classList.toggle('on', endResult === 'done');
            endPill.classList.toggle('fail', endResult === 'failed');
            endPill.classList.toggle('stop', endResult === 'stopped' || endResult === 'cancelled');
        }
        this.edges.forEach((e, k) => {
            const on = taken.has(k);
            const chose = e.from < n && steps[e.from].kind === 'route' ? wf.choices?.[e.from] : undefined;
            const dim = !on && (chose !== undefined || Boolean(wf.result));
            e.el.classList.toggle('taken', on);
            e.el.classList.toggle('dim', dim);
            e.el.classList.toggle('cur', on && k === cur && Boolean(wf.active));
            e.el.setAttribute('marker-end', `url(#${on ? this.mOn : this.mOff})`);
            if (on && this.applied && !this.prevTaken.has(k) && !reduced()) {
                e.el.classList.add('fresh');
                setTimeout(() => e.el.classList.remove('fresh'), 760);
            }
            if (e.lab) {
                e.lab.classList.toggle('taken', on);
                e.lab.classList.toggle('dim', dim);
            }
        });
        // 运行时才出现、预设图里没有的连线（回退改道）：动态补画
        const dyn = [];
        const seen = new Set();
        for (const p of path) {
            const to = p.to < 0 ? n + 1 : p.to;
            const key = `${p.from}-${to}`;
            if (p.from < n && this.nodes[p.from] && this.nodes[to] && find(p.from, to) < 0 && !seen.has(key)) {
                seen.add(key);
                dyn.push({ from: p.from, to, label: p.label || '回退' });
            }
        }
        this.updateDyn(dyn);
        this.prevTaken = taken;
        this.applied = true;
        if (wf.active && wf.index !== this.lastIndex && wf.index < n) {
            this.lastIndex = wf.index;
            if (Date.now() - this.userAt > 5000)
                this.focus(wf.index, true);
        }
    }
    /** 编辑器里点了某一步：闪一下对应节点并移到视野里 */
    highlight(i) {
        const el = this.nodes[i];
        if (!el)
            return;
        el.classList.remove('flash');
        void el.offsetWidth;
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 900);
        this.focus(i, true);
    }
    fit(animate) {
        const { w: vw, h: vh } = this.viewport();
        if (!vw || !vh || !this.size.w)
            return;
        const all = Math.min(1, (vw - 20) / this.size.w, (vh - 20) / this.size.h);
        // 太高就按宽度适应、从顶部开始（运行时会自动跟随当前节点）
        const k = all >= 0.62 ? all : Math.max(0.45, Math.min(1, (vw - 20) / this.size.w));
        const x = (vw - this.size.w * k) / 2;
        const y = this.size.h * k <= vh ? (vh - this.size.h * k) / 2 : 6;
        this.to({ x, y, k }, animate);
    }
    focus(i, animate) {
        const el = this.nodes[i];
        const { w: vw, h: vh } = this.viewport();
        if (!el || !vw || !vh)
            return;
        const k = this.t.k;
        const cx = parseFloat(el.style.left) + parseFloat(el.style.width) / 2;
        const cy = parseFloat(el.style.top) + parseFloat(el.style.height) / 2;
        const fitsX = this.size.w * k <= vw;
        const x = fitsX ? (vw - this.size.w * k) / 2 : vw / 2 - cx * k;
        const y = this.size.h * k <= vh ? (vh - this.size.h * k) / 2 : Math.min(6, Math.max(vh - this.size.h * k - 6, vh * 0.42 - cy * k));
        this.to({ x, y, k }, animate);
    }
    zoomBy(f, ax, ay) {
        const { w: vw, h: vh } = this.viewport();
        const cx = ax ?? vw / 2, cy = ay ?? vh / 2;
        const k = Math.max(0.3, Math.min(1.8, this.t.k * f));
        const r = k / this.t.k;
        this.userAt = Date.now();
        this.to({ x: cx - (cx - this.t.x) * r, y: cy - (cy - this.t.y) * r, k }, ax === undefined);
    }
    to(t, animate) {
        cancelAnimationFrame(this.anim);
        if (!animate || reduced() || document.hidden) {
            this.t = { ...t };
            this.applyT();
            return;
        }
        const from = { ...this.t };
        const t0 = performance.now();
        const D = 420;
        const step = (now) => {
            const p = Math.min(1, (now - t0) / D);
            const e = 1 - Math.pow(1 - p, 3);
            this.t = { x: from.x + (t.x - from.x) * e, y: from.y + (t.y - from.y) * e, k: from.k + (t.k - from.k) * e };
            this.applyT();
            if (p < 1)
                this.anim = requestAnimationFrame(step);
        };
        this.anim = requestAnimationFrame(step);
    }
    applyT() {
        this.stage.style.transform = `translate(${this.t.x}px, ${this.t.y}px) scale(${this.t.k})`;
        if (this.cullOn && !this.cullRaf)
            this.cullRaf = requestAnimationFrame(() => {
                this.cullRaf = 0;
                this.cull();
                this.updateMini();
            });
    }
    bindPointer() {
        let drag = null;
        this.el.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || e.target.closest('.flow-tools'))
                return;
            drag = { x: e.clientX, y: e.clientY, tx: this.t.x, ty: this.t.y, moved: false, node: e.target.closest('.fn[data-i]') };
            this.el.setPointerCapture(e.pointerId);
        });
        this.el.addEventListener('pointermove', (e) => {
            if (!drag)
                return;
            const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
            if (!drag.moved && Math.hypot(dx, dy) < 4)
                return;
            drag.moved = true;
            this.el.classList.add('dragging');
            this.userAt = Date.now();
            cancelAnimationFrame(this.anim);
            this.t.x = drag.tx + dx;
            this.t.y = drag.ty + dy;
            this.applyT();
        });
        const up = () => {
            if (!drag)
                return;
            const d = drag;
            drag = null;
            this.el.classList.remove('dragging');
            if (!d.moved && d.node)
                this.o.onNode?.(Number(d.node.dataset.i));
        };
        this.el.addEventListener('pointerup', up);
        this.el.addEventListener('pointercancel', up);
        this.el.addEventListener('lostpointercapture', up);
        this.el.addEventListener('wheel', (e) => {
            const r = this.el.getBoundingClientRect();
            if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                this.zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
                return;
            }
            // 图比窗口小的时候不拦滚轮，让外面的面板照常滚动
            if (this.size.w * this.t.k <= r.width + 1 && this.size.h * this.t.k <= r.height + 1)
                return;
            e.preventDefault();
            this.userAt = Date.now();
            cancelAnimationFrame(this.anim);
            this.t.x -= e.deltaX;
            this.t.y -= e.deltaY;
            this.applyT();
        }, { passive: false });
    }
    dispose() {
        this.ro.disconnect();
        cancelAnimationFrame(this.anim);
        if (this.cullRaf) {
            cancelAnimationFrame(this.cullRaf);
            this.cullRaf = 0;
        }
    }
}
