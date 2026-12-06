/**
 * 全链哨兵 v2.3.7 桌面端全功能面板集合：
 * 1. 执行与审计 · 流量（Traffic Audit）
 * 2. MITM 中心与下游代理（MITM & Downstream Proxy）
 * 3. 报告中心、强制模板与沙箱化 HTML 预览（Report Center）
 * 4. 漏洞中枢（强制一键复现脚本 + 综合评比 + 通知条件）
 * 5. 持续目标与工程工作链路可视化（Persistent Goals & Work Links）
 * 6. 一体化全链哨兵工作台（Sentinel Hub）
 */
import { call } from './api.js';
import { h, icon } from './dom.js';
import { S, currentLoc, currentView } from './state.js';
import { copyText } from './ui.js';
import {
    DEFAULT_MITM_CONFIG,
    DEFAULT_NOTIFY_CONFIG,
    DEFAULT_REPORT_TEMPLATES,
    SENTINEL_METHODS,
    buildHighlightedPocFragment,
    computeVulnRanking,
    formatBytes,
    formatTime,
    normalizeMitmConfig,
    normalizeReportTemplates,
    normalizeSeverity,
    normalizeTrafficList,
    normalizeVulnList,
    normalizeWorkLinks,
    parseMultilineList,
    renderLocalSandboxHtml,
    safeSentinelCall,
    validateMitmConfigInput,
    validateReportTemplateSelection,
    validateVulnSubmission,
} from './sentinel-ipc.js';

const SEV_LABELS = { critical: '严重', high: '高危', medium: '中危', low: '低危', info: '信息' };
const VULN_STATUS_LABELS = {
    pending: '待确认',
    confirmed: '已确认',
    dubious: '存疑',
    false_positive: '误报',
    fixed: '已修复',
};
const GOAL_STATUS_LABELS = {
    active: '进行中',
    running: '运行中',
    met: '已达成',
    completed: '已完成',
    paused: '已暂停',
    exhausted: '已暂停 · 轮数上限',
    blocked: '已阻塞',
    stale: '待重新验收',
};
const PAUSE_REASON_LABELS = {
    limit: '轮数上限',
    'no-progress': '空转熔断',
    interrupted: '会话重建',
    'loop-guard': '输出重复',
};

function makeAlert(kind, title, text) {
    const ic = kind === 'danger' ? 'shield-alert' : kind === 'warn' ? 'alert' : kind === 'ok' ? 'shield-check' : 'info';
    return h('div', { class: `sn-alert is-${kind}`, role: kind === 'danger' ? 'alert' : 'status' },
        icon(ic),
        h('div', { class: 'sn-alert-copy' },
            title ? h('strong', null, title) : null,
            text ? h('span', null, text) : null));
}

function makeMetric(label, value, note, { iconName = 'pulse', tone = '', onClick = null } = {}) {
    const tag = onClick ? 'button' : 'div';
    const cls = `sn-metric${tone ? ` is-${tone}` : ''}${onClick ? ' sn-metric-btn' : ''}`;
    return h(tag, { class: cls, ...(onClick ? { type: 'button', onclick: onClick } : {}) },
        h('span', { class: 'sn-mlabel' }, icon(iconName), label),
        h('strong', { class: 'sn-mvalue' }, String(value ?? '0')),
        h('span', { class: 'sn-mnote' }, String(note ?? '')));
}

function statusClass(code) {
    const n = Number(code);
    if (!Number.isFinite(n)) return 's-err';
    if (n >= 500) return 's-5xx';
    if (n >= 400) return 's-4xx';
    if (n >= 300) return 's-3xx';
    if (n >= 200) return 's-2xx';
    return 's-err';
}

function safeCopy(text, statusEl, okText = '已复制到剪贴板') {
    const content = String(text ?? '');
    if (!content) return;
    if (typeof copyText === 'function' && typeof navigator !== 'undefined' && navigator?.clipboard?.writeText) {
        void copyText(content).then(() => {
            if (statusEl) statusEl.textContent = okText;
        }).catch(() => {
            if (statusEl) statusEl.textContent = '复制失败，请手动选中复制。';
        });
        return;
    }
    if (statusEl) statusEl.textContent = okText;
}

// =========================================================================
// 1. 「执行与审计」-「流量」视图
// =========================================================================

export function createTrafficAuditView(el, { invoke = call, projectId = '', compact = false } = {}) {
    let disposed = false;
    let epoch = 0;
    let rows = [];
    let selectedId = null;
    let totalCount = 0;
    let storageBytes = 0;
    let captureState = 'idle';

    const hostInput = h('input', { class: 'input', type: 'search', placeholder: '主机 / 域名（如 api.example.com）', 'aria-label': '主机过滤', 'data-testid': 'traffic-host' });
    const queryInput = h('input', { class: 'input', type: 'search', placeholder: '路径 / URL / 参数关键词', 'aria-label': '路径与参数关键词', 'data-testid': 'traffic-query' });
    const bodyInput = h('input', { class: 'input', type: 'search', placeholder: '请求体 / 响应体正文关键词', 'aria-label': '正文关键词', 'data-testid': 'traffic-body' });
    const methodSelect = h('select', { class: 'select', 'aria-label': 'HTTP 方法', 'data-testid': 'traffic-method' },
        ['', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT'].map(m => h('option', { value: m }, m || '全部方法')));
    const statusSelect = h('select', { class: 'select', 'aria-label': '状态码筛选', 'data-testid': 'traffic-status' },
        [['', '全部状态码'], ['2xx', '2xx 成功'], ['3xx', '3xx 重定向'], ['4xx', '4xx 客户端错误'], ['5xx', '5xx 服务端错误'], ['error', '连接异常 / 无响应']].map(([v, l]) => h('option', { value: v }, l)));

    const noticeSlot = h('div');
    const metricBar = h('div', { class: 'sn-metricbar', 'data-testid': 'traffic-metrics' });
    const statusLine = h('p', { class: 'sn-status-line', role: 'status', 'data-testid': 'traffic-status-line' }, '正在读取流量审计记录…');
    const tbody = h('tbody', { 'data-testid': 'traffic-tbody' });
    const emptyBox = h('div', { class: 'sn-empty', hidden: true });
    const detailCard = h('section', { class: 'sn-card', 'data-testid': 'traffic-detail-card', hidden: true });

    const currentFilter = () => ({
        projectId: projectId || currentLoc() || '',
        host: hostInput.value.trim(),
        query: queryInput.value.trim(),
        body: bodyInput.value.trim(),
        method: methodSelect.value.trim(),
        status: statusSelect.value.trim(),
    });

    function paintMetrics() {
        const okCount = rows.filter(r => Number(r.status) >= 200 && Number(r.status) < 300).length;
        const errCount = rows.filter(r => !r.status || Number(r.status) >= 400 || Boolean(r.error)).length;
        const stateText = captureState === 'running' ? '捕获中' : captureState === 'disabled' ? '未开启' : '待机';
        metricBar.replaceChildren(
            makeMetric('匹配流量', totalCount || rows.length, '按时间倒序排列', { iconName: 'pulse' }),
            makeMetric('2xx 正常', okCount, '当前页统计', { iconName: 'check', tone: okCount ? 'ok' : '' }),
            makeMetric('4xx/5xx 异常', errCount, '含错误与无响应连接', { iconName: 'alert', tone: errCount ? 'warn' : '' }),
            makeMetric('存储与状态', stateText, storageBytes ? `占用 ${formatBytes(storageBytes)}` : '支持正文检索与导出', { iconName: 'layers' }),
        );
    }

    function paintDetail(detail, errMsg = '') {
        if (!detail && !errMsg) {
            detailCard.hidden = true;
            detailCard.replaceChildren();
            return;
        }
        detailCard.hidden = false;
        if (errMsg) {
            detailCard.replaceChildren(
                h('div', { class: 'sn-card-head' },
                    h('h3', null, icon('file'), '流量报文详情'),
                    h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { selectedId = null; paintDetail(null); paintRows(); } }, '关闭')),
                h('div', { class: 'sn-card-body' }, makeAlert('danger', '加载报文详情失败', errMsg)));
            return;
        }
        const copyStatus = h('span', { class: 'sn-status-line', role: 'status' });
        const reqText = typeof detail.request === 'string'
            ? detail.request
            : (detail.request?.raw || [
                `${detail.method || 'GET'} ${detail.path || '/'}${detail.query ? `?${detail.query}` : ''} HTTP/1.1`,
                detail.host ? `Host: ${detail.host}${detail.port ? `:${detail.port}` : ''}` : '',
                ...Object.entries(detail.requestHeaders || detail.request?.headers || {}).map(([k, v]) => `${k}: ${v}`),
                '',
                String(detail.requestBody ?? detail.request?.body ?? ''),
            ].filter(x => x !== undefined).join('\n'));
        const respText = typeof detail.response === 'string'
            ? detail.response
            : (detail.response?.raw || [
                `HTTP/1.1 ${detail.status ?? '—'}`,
                ...Object.entries(detail.responseHeaders || detail.response?.headers || {}).map(([k, v]) => `${k}: ${v}`),
                '',
                String(detail.responseBody ?? detail.response?.body ?? ''),
            ].join('\n'));
        const fullTarget = `${detail.scheme ? `${detail.scheme}://` : ''}${detail.host || ''}${detail.port ? `:${detail.port}` : ''}${detail.path || '/'}${detail.query ? `?${detail.query}` : ''}`;
        detailCard.replaceChildren(
            h('div', { class: 'sn-card-head' },
                h('h3', null, icon('file'), `报文详情 · ${detail.method || 'HTTP'} ${detail.status ?? '—'}`),
                h('div', { class: 'sn-actions-row' },
                    copyStatus,
                    h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { selectedId = null; paintDetail(null); paintRows(); } }, '关闭详情'))),
            h('div', { class: 'sn-card-body' },
                h('dl', { class: 'sn-kv-grid' },
                    h('div', { class: 'sn-kv-item' }, h('dt', null, '目标地址'), h('dd', null, fullTarget || '—')),
                    h('div', { class: 'sn-kv-item' }, h('dt', null, '记录时间'), h('dd', null, formatTime(detail.ts))),
                    h('div', { class: 'sn-kv-item' }, h('dt', null, '发送 / 接收'), h('dd', null, `${formatBytes(detail.reqSize)} / ${formatBytes(detail.respSize)}`)),
                    h('div', { class: 'sn-kv-item' }, h('dt', null, '耗时'), h('dd', null, detail.durationMs != null ? `${detail.durationMs} ms` : '—'))),
                detail.error ? h('div', { style: 'margin-top:10px' }, makeAlert('warn', '连接异常', detail.error)) : null,
                h('div', { class: 'sn-raw-split' },
                    h('section', { class: 'sn-raw-pane', 'aria-label': '请求报文' },
                        h('div', { class: 'sn-raw-head' },
                            h('span', null, '请求报文（Request）'),
                            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => safeCopy(reqText, copyStatus, '已复制请求报文') }, '复制')),
                        h('pre', { class: 'sn-raw-pre', 'data-testid': 'traffic-detail-request' }, reqText || '（无请求报文内容）')),
                    h('section', { class: 'sn-raw-pane', 'aria-label': '响应报文' },
                        h('div', { class: 'sn-raw-head' },
                            h('span', null, '响应报文（Response）'),
                            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => safeCopy(respText, copyStatus, '已复制响应报文') }, '复制')),
                        h('pre', { class: 'sn-raw-pre', 'data-testid': 'traffic-detail-response' }, respText || '（无响应报文内容）')))));
    }

    async function inspectFlow(row) {
        selectedId = row.id;
        paintRows();
        const ticket = epoch;
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.trafficDetail, {
            id: row.id,
            projectId: projectId || currentLoc() || '',
        }, row);
        if (disposed || ticket !== epoch) return;
        if (res.ok && res.data) {
            paintDetail(res.data.detail ?? res.data);
        }
        else if (res.unavailable) {
            paintDetail(row);
        }
        else {
            paintDetail(null, res.error);
        }
    }

    function paintRows() {
        tbody.replaceChildren(...rows.map(row => {
            const method = String(row.method || 'GET').toUpperCase();
            const target = `${row.host || ''}${row.port ? `:${row.port}` : ''}${row.path || '/'}${row.query ? `?${row.query}` : ''}`;
            const statusText = row.status != null ? String(row.status) : (row.error ? 'ERR' : '—');
            return h('tr', {
                class: `sn-traffic-row${selectedId === row.id ? ' is-selected' : ''}`,
                'data-flow-id': String(row.id ?? ''),
                tabindex: 0,
                onclick: () => void inspectFlow(row),
                onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void inspectFlow(row); } },
            },
            h('td', { class: 'sn-mono', title: formatTime(row.ts) }, formatTime(row.ts).slice(5)),
            h('td', null, h('span', { class: `sn-method m-${method}` }, method)),
            h('td', null, h('span', { class: `sn-http-status ${statusClass(row.status)}` }, statusText)),
            h('td', { class: 'sn-mono', title: target }, target || '—'),
            h('td', { class: 'sn-mono' }, `${formatBytes(row.reqSize)} / ${formatBytes(row.respSize)}`),
            h('td', { class: 'sn-mono' }, row.durationMs != null ? `${row.durationMs} ms` : '—'));
        }));
        emptyBox.hidden = rows.length > 0;
        if (!rows.length) {
            emptyBox.replaceChildren(
                h('strong', null, '暂无匹配流量记录'),
                h('span', null, '调整主机、方法、状态码或正文关键词后重试；也可在 MITM 中心开启代理开始捕获。'));
        }
        paintMetrics();
    }

    async function loadTraffic({ forceSearch = false } = {}) {
        const ticket = ++epoch;
        const filter = currentFilter();
        const useSearch = forceSearch || Boolean(filter.body || filter.query || filter.host || filter.method || filter.status);
        const method = useSearch ? SENTINEL_METHODS.trafficSearch : SENTINEL_METHODS.trafficList;
        statusLine.textContent = useSearch ? '正在检索匹配流量…' : '正在加载流量列表…';
        noticeSlot.replaceChildren();
        const res = await safeSentinelCall(invoke, method, filter, { items: [], total: 0, state: 'idle' });
        if (disposed || ticket !== epoch) return;
        if (res.ok) {
            const norm = normalizeTrafficList(res.data);
            rows = norm.items;
            totalCount = norm.total;
            storageBytes = norm.storageBytes;
            captureState = norm.state;
            statusLine.textContent = `已加载 ${rows.length} / 共 ${totalCount} 条流量记录。`;
        }
        else {
            rows = [];
            totalCount = 0;
            storageBytes = 0;
            captureState = 'disabled';
            statusLine.textContent = res.unavailable ? '流量审计接口尚未连接（降级空态）。' : `流量加载失败：${res.error}`;
            noticeSlot.replaceChildren(makeAlert(res.unavailable ? 'info' : 'danger',
                res.unavailable ? '流量审计服务待连接' : '流量读取失败',
                res.error));
        }
        paintRows();
    }

    async function exportTraffic() {
        const filter = currentFilter();
        statusLine.textContent = '正在导出流量记录…';
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.trafficExport, filter, null);
        if (disposed) return;
        if (res.ok) {
            const outPath = res.data?.path || res.data?.filePath || '';
            const count = res.data?.count ?? rows.length;
            statusLine.textContent = outPath
                ? `已导出 ${count} 条流量记录至：${outPath}`
                : `已触发导出（${count} 条流量记录）。`;
        }
        else {
            statusLine.textContent = res.unavailable
                ? '导出接口尚未就绪，后端联调接入 sentinel.traffic.export 后即可直接落盘。'
                : `导出失败：${res.error}`;
        }
    }

    const searchBtn = h('button', { type: 'submit', class: 'btn sm primary', 'data-testid': 'traffic-search-btn' }, icon('search'), '检索');
    const resetBtn = h('button', {
        type: 'button', class: 'btn sm ghost', 'data-testid': 'traffic-reset-btn',
        onclick: () => {
            hostInput.value = '';
            queryInput.value = '';
            bodyInput.value = '';
            methodSelect.value = '';
            statusSelect.value = '';
            selectedId = null;
            paintDetail(null);
            void loadTraffic({ forceSearch: false });
        },
    }, '重置');
    const refreshBtn = h('button', { type: 'button', class: 'btn sm', 'data-testid': 'traffic-refresh-btn', onclick: () => void loadTraffic() }, icon('refresh'), '刷新');
    const exportBtn = h('button', { type: 'button', class: 'btn sm', 'data-testid': 'traffic-export-btn', onclick: () => void exportTraffic() }, icon('download'), '一键导出');

    const filterForm = h('form', {
        class: 'sn-traffic-filters',
        onsubmit: e => { e.preventDefault(); void loadTraffic({ forceSearch: true }); },
    }, hostInput, queryInput, bodyInput, methodSelect, statusSelect, h('div', { class: 'sn-actions-row' }, searchBtn, resetBtn));

    const root = h('section', { class: 'sn-root', 'data-sentinel-view': 'traffic' },
        !compact ? h('header', { class: 'sn-head' },
            h('div', { class: 'sn-head-copy' },
                h('span', { class: 'sn-kicker' }, 'EXECUTION & AUDIT  /  TRAFFIC'),
                h('h1', null, '透明流量审计'),
                h('p', { class: 'sn-lead' }, '按主机、路径、HTTP 方法、状态码及请求/响应正文关键词检索捕获流量，支持原始报文检查与一键导出。')),
            h('div', { class: 'sn-head-actions' }, refreshBtn, exportBtn)) : h('div', { class: 'sn-actions-row', style: 'justify-content:space-between' },
            h('strong', null, 'HTTP / HTTPS 透明流量审计'),
            h('div', { class: 'sn-actions-row' }, refreshBtn, exportBtn)),
        noticeSlot,
        metricBar,
        h('section', { class: 'sn-card' },
            h('div', { class: 'sn-card-head' },
                h('h3', null, icon('search'), '流量筛选与正文检索'),
                statusLine),
            h('div', { class: 'sn-card-body' }, filterForm),
            h('div', { class: 'sn-traffic-table-wrap' },
                h('table', { class: 'sn-traffic-table' },
                    h('thead', null, h('tr', null,
                        h('th', { style: 'width:130px' }, '时间'),
                        h('th', { style: 'width:82px' }, '方法'),
                        h('th', { style: 'width:76px' }, '状态'),
                        h('th', null, '主机与路径'),
                        h('th', { style: 'width:136px' }, '请求 / 响应'),
                        h('th', { style: 'width:76px' }, '耗时'))),
                    tbody)),
            emptyBox),
        detailCard);

    el.replaceChildren(root);
    void loadTraffic({ forceSearch: false });
    return () => { disposed = true; ++epoch; };
}

// =========================================================================
// 2. MITM 中心与「下游代理」设置面板
// =========================================================================

export function createMitmCenterView(el, { invoke = call, projectId = '', compact = false } = {}) {
    let disposed = false;
    let state = {
        running: false,
        capturedCount: 0,
        activeConnections: 0,
        config: { ...DEFAULT_MITM_CONFIG, downstream: { ...DEFAULT_MITM_CONFIG.downstream } },
    };

    const noticeSlot = h('div');
    const metricBar = h('div', { class: 'sn-metricbar' });
    const chainBar = h('div', { class: 'sn-chain-bar', 'data-testid': 'mitm-chain-bar' });
    const statusMsg = h('p', { class: 'sn-status-line', role: 'status', 'data-testid': 'mitm-status-msg' }, '正在读取 MITM 代理状态…');

    const listenHost = h('input', { class: 'input mono', value: state.config.listenHost, placeholder: '127.0.0.1 或 0.0.0.0', 'aria-label': '监听地址', 'data-testid': 'mitm-listen-host' });
    const listenPort = h('input', { class: 'input mono', type: 'number', min: '1', max: '65535', value: String(state.config.listenPort), 'aria-label': '监听端口', 'data-testid': 'mitm-listen-port' });
    const hostFilters = h('textarea', { class: 'textarea mono', rows: 3, placeholder: '每行或逗号分隔需要重点捕获/过滤的 Host，例如：\napi.example.com\n*.target.local', 'aria-label': 'Host 过滤规则', 'data-testid': 'mitm-host-filters' });
    const filterStatic = h('input', { type: 'checkbox', checked: true, 'aria-label': '过滤常见静态资源' });

    const dsEnabled = h('input', { type: 'checkbox', 'aria-label': '启用下游代理', 'data-testid': 'mitm-downstream-enabled' });
    const dsProto = h('select', { class: 'select', 'aria-label': '下游代理协议', 'data-testid': 'mitm-downstream-proto' },
        [['http', 'HTTP'], ['https', 'HTTPS'], ['socks5', 'SOCKS5']].map(([v, l]) => h('option', { value: v }, l)));
    const dsUrl = h('input', { class: 'input mono', placeholder: 'http://127.0.0.1:8080 或 socks5://127.0.0.1:1080', 'aria-label': '下游代理 URL', 'data-testid': 'mitm-downstream-url' });
    const dsBypass = h('textarea', { class: 'textarea mono', rows: 2, placeholder: 'localhost, 127.0.0.1, *.internal（每行或逗号分隔）', 'aria-label': '下游代理绕过规则', 'data-testid': 'mitm-downstream-bypass' });
    const dsUser = h('input', { class: 'input', placeholder: '可选认证账号', 'aria-label': '下游代理账号', 'data-testid': 'mitm-downstream-user' });
    const dsPass = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: '可选密码（留空保留已存密钥）', 'aria-label': '下游代理密码', 'data-testid': 'mitm-downstream-pass' });
    const replaydUrl = h('input', { class: 'input mono', placeholder: '可选外部 replayd 地址，例如 http://127.0.0.1:18080', 'aria-label': '外部 replayd 地址', 'data-testid': 'mitm-replayd-url' });

    const dsDetailBox = h('div', { class: 'sn-form-grid', style: 'margin-top:12px', 'data-testid': 'mitm-downstream-fields' });
    const certInfo = h('dl', { class: 'sn-kv-grid' });

    const startBtn = h('button', { type: 'button', class: 'btn sm primary', 'data-testid': 'mitm-start-btn', onclick: () => void toggleProxy(true) }, icon('play'), '启动代理');
    const stopBtn = h('button', { type: 'button', class: 'btn sm', 'data-testid': 'mitm-stop-btn', onclick: () => void toggleProxy(false) }, icon('stop'), '停止代理');
    const refreshBtn = h('button', { type: 'button', class: 'btn sm ghost', 'data-testid': 'mitm-refresh-btn', onclick: () => void loadMitm() }, icon('refresh'), '刷新状态');
    const saveBtn = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'mitm-save-btn', onclick: () => void saveMitm() }, icon('check'), '保存代理与下游配置');

    function readDraftConfig() {
        return {
            projectId: projectId || currentLoc() || '',
            listenHost: listenHost.value.trim(),
            listenPort: Number(listenPort.value),
            hostFilters: parseMultilineList(hostFilters.value),
            filterStatic: Boolean(filterStatic.checked),
            replaydUrl: replaydUrl.value.trim(),
            downstream: {
                enabled: Boolean(dsEnabled.checked),
                url: dsUrl.value.trim(),
                bypassRules: parseMultilineList(dsBypass.value),
                username: dsUser.value.trim(),
                ...(dsPass.value ? { password: dsPass.value } : {}),
            },
        };
    }

    function paintChain() {
        const hostText = `${listenHost.value.trim() || '127.0.0.1'}:${listenPort.value || 8888}`;
        const dsOn = Boolean(dsEnabled.checked);
        const dsText = dsOn ? (dsUrl.value.trim() || '未填写下游 URL') : '直连目标（未启用下游代理）';
        chainBar.replaceChildren(
            h('span', { class: 'sn-chain-node' }, icon('globe'), '浏览器 / 测试设备'),
            h('span', { class: 'sn-chain-arrow' }, '→'),
            h('span', { class: `sn-chain-node${state.running ? ' is-active' : ''}` }, icon('shield'), `MITM (${hostText})`),
            h('span', { class: 'sn-chain-arrow' }, '→'),
            h('span', { class: `sn-chain-node${dsOn ? ' is-active' : ' is-dim'}` }, icon('link'), dsOn ? `下游代理 (${dsText})` : dsText),
            h('span', { class: 'sn-chain-arrow' }, '→'),
            h('span', { class: 'sn-chain-node' }, icon('target'), '目标站点'));
        dsDetailBox.hidden = !dsOn;
    }

    function paintMetricsAndCert() {
        const cfg = state.config;
        const addr = `${cfg.listenHost}:${cfg.listenPort}`;
        metricBar.replaceChildren(
            makeMetric('代理状态', state.running ? '运行中' : '已停止', addr, { iconName: 'pulse', tone: state.running ? 'ok' : '' }),
            makeMetric('下游代理', cfg.downstream.enabled ? '已启用' : '未启用', cfg.downstream.enabled ? (cfg.downstream.url || '待填写') : '直连出口', { iconName: 'link', tone: cfg.downstream.enabled ? 'ok' : '' }),
            makeMetric('已捕获流量', state.capturedCount, `活动连接 ${state.activeConnections}`, { iconName: 'layers' }),
            makeMetric('HTTPS 证书', cfg.certInstalled ? '已信任' : '待安装', cfg.caFingerprint ? cfg.caFingerprint.slice(0, 18) + '…' : '见下方证书引导', { iconName: 'shield-check', tone: cfg.certInstalled ? 'ok' : 'warn' }),
        );
        startBtn.disabled = state.running;
        stopBtn.disabled = !state.running;
        certInfo.replaceChildren(
            h('div', { class: 'sn-kv-item' }, h('dt', null, '当前代理监听地址'), h('dd', null, `http://${addr}`)),
            h('div', { class: 'sn-kv-item' }, h('dt', null, 'CA 证书路径'), h('dd', null, cfg.caPath || '启动代理后自动生成于配置目录 mitm/ca.crt')),
            h('div', { class: 'sn-kv-item' }, h('dt', null, 'SHA-256 指纹'), h('dd', null, cfg.caFingerprint || '待代理初始化后生成')));
        paintChain();
    }

    function hydrateForm(cfg) {
        listenHost.value = cfg.listenHost;
        listenPort.value = String(cfg.listenPort);
        hostFilters.value = (cfg.hostFilters || []).join('\n');
        filterStatic.checked = Boolean(cfg.filterStatic);
        dsEnabled.checked = Boolean(cfg.downstream?.enabled);
        dsUrl.value = cfg.downstream?.url || '';
        const protoMatch = dsUrl.value.match(/^(https?|socks5)/i);
        if (protoMatch) dsProto.value = protoMatch[1].toLowerCase();
        dsBypass.value = (cfg.downstream?.bypassRules || []).join(', ');
        dsUser.value = cfg.downstream?.username || '';
        dsPass.value = '';
        replaydUrl.value = cfg.replaydUrl || '';
    }

    async function loadMitm() {
        statusMsg.textContent = '正在同步 MITM 与下游代理配置…';
        noticeSlot.replaceChildren();
        const payload = { projectId: projectId || currentLoc() || '' };
        const [stRes, cfgRes] = await Promise.all([
            safeSentinelCall(invoke, SENTINEL_METHODS.mitmStatus, payload, null),
            safeSentinelCall(invoke, SENTINEL_METHODS.mitmGetConfig, payload, DEFAULT_MITM_CONFIG),
        ]);
        if (disposed) return;
        const cfg = normalizeMitmConfig(cfgRes.ok ? cfgRes.data : (stRes.ok ? stRes.data?.config : DEFAULT_MITM_CONFIG));
        state.config = cfg;
        if (stRes.ok && stRes.data) {
            state.running = Boolean(stRes.data.running ?? stRes.data.state === 'running');
            state.capturedCount = Number(stRes.data.capturedCount ?? stRes.data.flows ?? 0) || 0;
            state.activeConnections = Number(stRes.data.activeConnections ?? 0) || 0;
        }
        else {
            state.running = Boolean(cfg.enabled);
        }
        hydrateForm(cfg);
        paintMetricsAndCert();
        if (!stRes.ok && stRes.unavailable && !cfgRes.ok && cfgRes.unavailable) {
            statusMsg.textContent = 'MITM 后端接口尚未注册，当前展示默认配置预览。';
            noticeSlot.replaceChildren(makeAlert('info', 'MITM 代理服务待连接', cfgRes.error));
        }
        else if (!stRes.ok && !stRes.unavailable) {
            statusMsg.textContent = `状态获取异常：${stRes.error}`;
            noticeSlot.replaceChildren(makeAlert('danger', '无法读取代理状态', stRes.error));
        }
        else {
            statusMsg.textContent = state.running
                ? `MITM 代理运行中（${cfg.listenHost}:${cfg.listenPort}）${cfg.downstream.enabled ? ` · 下游代理 ${cfg.downstream.url}` : ''}`
                : 'MITM 代理已停止，修改配置保存后可随时启动。';
        }
    }

    async function saveMitm() {
        const draft = readDraftConfig();
        const check = validateMitmConfigInput(draft);
        if (!check.ok) {
            noticeSlot.replaceChildren(makeAlert('danger', '配置校验未通过', check.errors.join(' ')));
            statusMsg.textContent = check.errors[0];
            return;
        }
        noticeSlot.replaceChildren();
        statusMsg.textContent = '正在保存 MITM 配置…';
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.mitmSaveConfig, draft, null);
        if (disposed) return;
        if (res.ok) {
            state.config = normalizeMitmConfig(res.data?.config ?? draft);
            dsPass.value = '';
            paintMetricsAndCert();
            noticeSlot.replaceChildren(makeAlert('ok', '配置已保存', state.running ? '已应用至运行中的 MITM 代理。' : '下次启动代理时生效。'));
            statusMsg.textContent = 'MITM 与下游代理配置已保存。';
        }
        else {
            noticeSlot.replaceChildren(makeAlert(res.unavailable ? 'warn' : 'danger',
                res.unavailable ? '后端保存接口尚未就绪' : '保存失败', res.error));
            statusMsg.textContent = res.error;
        }
    }

    async function toggleProxy(start) {
        const draft = readDraftConfig();
        if (start) {
            const check = validateMitmConfigInput(draft);
            if (!check.ok) {
                noticeSlot.replaceChildren(makeAlert('danger', '无法启动代理', check.errors.join(' ')));
                return;
            }
        }
        const method = start ? SENTINEL_METHODS.mitmStart : SENTINEL_METHODS.mitmStop;
        statusMsg.textContent = start ? '正在启动 MITM 代理…' : '正在停止 MITM 代理…';
        const res = await safeSentinelCall(invoke, method, draft, null);
        if (disposed) return;
        if (res.ok) {
            state.running = Boolean(res.data?.running ?? start);
            state.config = normalizeMitmConfig(res.data?.config ?? draft);
            paintMetricsAndCert();
            statusMsg.textContent = state.running ? `代理已启动（${state.config.listenHost}:${state.config.listenPort}）` : '代理已停止。';
            noticeSlot.replaceChildren(makeAlert('ok', state.running ? 'MITM 代理已启动' : 'MITM 代理已停止', statusMsg.textContent));
        }
        else {
            noticeSlot.replaceChildren(makeAlert(res.unavailable ? 'warn' : 'danger',
                start ? '启动代理失败' : '停止代理失败', res.error));
            statusMsg.textContent = res.error;
        }
    }

    dsProto.addEventListener('change', () => {
        const raw = dsUrl.value.trim().replace(/^(https?|socks5h?):\/\//i, '');
        dsUrl.value = raw ? `${dsProto.value}://${raw}` : `${dsProto.value}://127.0.0.1:${dsProto.value === 'socks5' ? '1080' : '8080'}`;
        paintChain();
    });
    for (const ctrl of [listenHost, listenPort, dsEnabled, dsUrl]) {
        ctrl.addEventListener('input', paintChain);
        ctrl.addEventListener('change', paintChain);
    }

    dsDetailBox.append(
        h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '快捷协议前缀'), dsProto),
        h('label', { class: 'sn-field' },
            h('span', { class: 'sn-field-lbl' }, '下游代理 URL', h('span', { class: 'sn-req' }, '*')),
            dsUrl,
            h('span', { class: 'sn-field-hint' }, '链路：浏览器 → MITM → 下游代理 → 目标。连接失败直接报错，不自动直连。')),
        h('label', { class: 'sn-field is-full' },
            h('span', { class: 'sn-field-lbl' }, '绕过规则（Bypass Rules）'),
            dsBypass,
            h('span', { class: 'sn-field-hint' }, '匹配的域名/IP 将绕过下游代理（逗号或换行分隔）。')),
        h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '代理账号（可选）'), dsUser),
        h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '代理密码（可选）'), dsPass));

    const root = h('section', { class: 'sn-root', 'data-sentinel-view': 'mitm' },
        h('header', { class: `sn-head${compact ? ' is-compact' : ''}` },
            h('div', { class: 'sn-head-copy' },
                h('span', { class: 'sn-kicker' }, 'ASSETS & TOOLS  /  MITM CENTER'),
                h('h1', null, 'MITM 中心与下游代理'),
                h('p', { class: 'sn-lead' }, '管理本机抓包代理启停、监听范围、Host 过滤、HTTPS 根证书引导，以及转发至上游/Burp/企业出口的「下游代理」链路。')),
            h('div', { class: 'sn-head-actions' }, startBtn, stopBtn, refreshBtn)),
        noticeSlot,
        metricBar,
        chainBar,
        h('div', { class: 'sn-grid-main' },
            h('div', { class: 'sn-stack' },
                h('section', { class: 'sn-card' },
                    h('div', { class: 'sn-card-head' },
                        h('h3', null, icon('sliders'), '本机代理与 Host 过滤'),
                        statusMsg),
                    h('div', { class: 'sn-card-body' },
                        h('div', { class: 'sn-form-grid' },
                            h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '监听地址', h('span', { class: 'sn-req' }, '*')), listenHost),
                            h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '监听端口', h('span', { class: 'sn-req' }, '*')), listenPort),
                            h('label', { class: 'sn-field is-full' }, h('span', { class: 'sn-field-lbl' }, 'Host 过滤规则'), hostFilters),
                            h('label', { class: 'sn-field is-full' },
                                h('span', { class: 'sn-field-lbl' }, '外部 replayd 地址（可选）'),
                                replaydUrl,
                                h('span', { class: 'sn-field-hint' }, '如需对接独立部署的 replayd 抓包重放引擎，请填写其 HTTP 管理地址；留空使用内置引擎。')),
                            h('div', { class: 'sn-field is-full' },
                                h('label', { class: 'sn-switch-row' },
                                    h('span', { class: 'sn-switch-copy' },
                                        h('strong', null, '过滤常见静态资源'),
                                        h('small', null, '跳过图片、CSS、字体与音视频，仍完整记录 HTML / JSON / JS 与错误响应。')),
                                    filterStatic))))),
                h('section', { class: 'sn-card', 'data-testid': 'mitm-downstream-section' },
                    h('div', { class: 'sn-card-head' },
                        h('h3', null, icon('link'), '下游代理（Downstream Proxy）'),
                        h('span', { class: 'sn-pill is-info' }, 'v2.3.7 新增')),
                    h('div', { class: 'sn-card-body' },
                        h('label', { class: 'sn-switch-row' },
                            h('span', { class: 'sn-switch-copy' },
                                h('strong', null, '启用下游代理转发'),
                                h('small', null, '开启后 MITM 捕获的 HTTP/HTTPS 流量将强制经由指定下游代理发出，失败不回退直连。')),
                            dsEnabled),
                        dsDetailBox,
                        h('div', { class: 'sn-actions-row', style: 'margin-top:14px' }, saveBtn)))),
            h('section', { class: 'sn-card' },
                h('div', { class: 'sn-card-head' }, h('h3', null, icon('shield-check'), 'HTTPS 证书安装引导')),
                h('div', { class: 'sn-card-body' },
                    certInfo,
                    h('ol', { class: 'sn-cert-steps' },
                        h('li', null, '点击上方「启动代理」，系统自动生成本项目独立的 CA 公钥证书（不暴露私钥）。'),
                        h('li', null, '在浏览器（如 Chrome/Edge/Firefox）或受控测试设备的网络设置中，将 HTTP/HTTPS 代理指向监听地址。'),
                        h('li', null, '导入 CA 证书至「受信任的根证书颁发机构」（iOS 需在“关于本机 → 证书信任设置”启用完全信任）。'),
                        h('li', null, '若同时启用下游 HTTPS 代理（例如链式接入 Burp），需确保下游代理证书同样受信任。'))))));

    el.replaceChildren(root);
    paintMetricsAndCert();
    void loadMitm();
    return () => { disposed = true; };
}

// =========================================================================
// 3. 报告中心、强制模板选择与安全沙箱 HTML 预览
// =========================================================================

export function createReportCenterView(el, { invoke = call, projectId = '', onLaunchEngineering = null, compact = false } = {}) {
    let disposed = false;
    let templates = [...DEFAULT_REPORT_TEMPLATES];
    let selectedTemplateId = ''; // 严格遵循 v2.3.7 规范：默认不预选，必须显式选择模板！
    let templateValidated = false;
    let lastRenderedHtml = '';
    let previewPrintMode = false;
    const fieldValues = {};

    const noticeSlot = h('div');
    const guardBox = h('div', { 'data-testid': 'report-template-guard' });
    const tplSelect = h('select', { class: 'select', 'aria-label': '选择报告模板（必选）', 'data-testid': 'report-template-select' });
    const tplGrid = h('div', { class: 'sn-tpl-grid', 'data-testid': 'report-template-grid' });
    const dynamicFields = h('div', { class: 'sn-form-grid', style: 'margin-top:10px' });

    const titleInput = h('input', { class: 'input', placeholder: '例如：核心门户授权渗透测试交付报告', 'aria-label': '报告标题', 'data-testid': 'report-title-input' });
    const projectInput = h('input', { class: 'input', value: projectId || currentLoc() || '', placeholder: '项目名称或目录', 'aria-label': '所属项目', 'data-testid': 'report-project-input' });
    const bodyInput = h('textarea', { class: 'textarea', rows: 6, placeholder: '输入 Markdown 报告正文（留空时自动按所选模板章节结构生成骨架预览）', 'aria-label': '报告正文', 'data-testid': 'report-body-input' });

    const statusLine = h('p', { class: 'sn-status-line', role: 'status', 'data-testid': 'report-status-line' }, '请先选择报告模板后再生成预览或启动工程。');
    const renderBtn = h('button', { type: 'button', class: 'btn primary', disabled: true, 'data-testid': 'report-render-btn', onclick: () => void renderPreview() }, icon('eye'), '生成并预览 HTML 报告');
    const exportBtn = h('button', { type: 'button', class: 'btn', disabled: true, 'data-testid': 'report-export-btn', onclick: () => void exportReport() }, icon('download'), '一键导出 HTML');
    const launchBtn = h('button', { type: 'button', class: 'btn', disabled: true, 'data-testid': 'report-launch-engineering-btn', onclick: () => launchEngineering() }, icon('play'), '按此模板启动工程');
    const widthBtn = h('button', {
        type: 'button', class: 'btn sm ghost', 'data-testid': 'report-preview-width-btn',
        onclick: () => {
            previewPrintMode = !previewPrintMode;
            previewWrap.classList.toggle('is-print', previewPrintMode);
            widthBtn.textContent = previewPrintMode ? '切回全宽预览' : 'A4 打印宽度';
        },
    }, 'A4 打印宽度');

    // 安全沙箱 iframe：sandbox="" 彻底禁止脚本执行、同源访问、表单提交与顶层跳转
    const iframe = h('iframe', {
        class: 'sn-report-iframe',
        sandbox: '',
        title: 'HTML 报告安全沙箱预览',
        'data-testid': 'report-preview-iframe',
    });
    const previewWrap = h('div', { class: 'sn-report-iframe-wrap', hidden: true }, iframe);
    const previewEmpty = h('div', { class: 'sn-empty', 'data-testid': 'report-preview-empty' },
        h('strong', null, '尚未生成 HTML 报告预览'),
        h('span', null, '在上方选择必填报告模板并点击「生成并预览 HTML 报告」，预览内容将运行在严格 sandbox="" 安全沙箱中。'));

    const selectedTemplate = () => templates.find(t => t.id === selectedTemplateId) || null;

    function syncTemplateGuard(extraErr = '') {
        const local = validateReportTemplateSelection(selectedTemplateId, templates);
        const ready = local.ok && templateValidated && !extraErr;
        renderBtn.disabled = !ready;
        launchBtn.disabled = !ready;
        exportBtn.disabled = !ready;
        if (!local.ok) {
            guardBox.replaceChildren(makeAlert('warn', '运行前必须先选择报告模板', local.reason));
            statusLine.textContent = local.reason;
        }
        else if (extraErr) {
            guardBox.replaceChildren(makeAlert('danger', '模板校验未通过', extraErr));
            statusLine.textContent = extraErr;
        }
        else if (!templateValidated) {
            guardBox.replaceChildren(makeAlert('info', '正在校验所选模板…', `模板 ID：${selectedTemplateId}`));
        }
        else {
            const tpl = selectedTemplate();
            guardBox.replaceChildren(makeAlert('ok', `已锁定强制模板：${tpl?.name || selectedTemplateId}`, `模板 ID：${selectedTemplateId} · 类型：${String(tpl?.kind || 'html').toUpperCase()}，已允许运行报告中心与工程任务。`));
            statusLine.textContent = `模板校验通过（${selectedTemplateId}），可生成预览或启动工程。`;
        }
    }

    function paintDynamicFields() {
        const tpl = selectedTemplate();
        if (!tpl || !tpl.fields?.length) {
            dynamicFields.replaceChildren();
            return;
        }
        dynamicFields.replaceChildren(...tpl.fields.map(f => {
            const inp = h('input', { class: 'input', value: fieldValues[f.name] ?? '', placeholder: f.placeholder || '' });
            inp.addEventListener('input', () => { fieldValues[f.name] = inp.value; });
            return h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, f.label || f.name), inp);
        }));
    }

    function paintTemplates() {
        tplSelect.replaceChildren(
            h('option', { value: '' }, '—— 请先选择必填报告模板 ——'),
            ...templates.map(t => h('option', { value: t.id }, `${t.name} (${t.id}) · ${String(t.kind || 'html').toUpperCase()}`)));
        tplSelect.value = selectedTemplateId;
        tplGrid.replaceChildren(...templates.map(t => h('button', {
            type: 'button',
            class: `sn-tpl-card${selectedTemplateId === t.id ? ' is-selected' : ''}`,
            'data-template-id': t.id,
            'aria-pressed': String(selectedTemplateId === t.id),
            onclick: () => void selectTemplate(t.id),
        },
        h('div', { class: 'sn-tpl-card-head' },
            h('strong', null, t.name),
            h('span', { class: 'sn-pill is-info' }, String(t.kind || 'html').toUpperCase())),
        h('span', { class: 'sn-tpl-id' }, t.id),
        h('p', null, t.description || ''))));
        paintDynamicFields();
    }

    async function selectTemplate(id) {
        selectedTemplateId = String(id || '').trim();
        templateValidated = false;
        paintTemplates();
        const local = validateReportTemplateSelection(selectedTemplateId, templates);
        if (!local.ok) {
            syncTemplateGuard();
            return;
        }
        syncTemplateGuard();
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.reportValidateTemplate, {
            templateId: selectedTemplateId,
            projectId: projectInput.value.trim(),
        }, { valid: true, templateId: selectedTemplateId });
        if (disposed || selectedTemplateId !== id) return;
        if (res.ok) {
            const valid = res.data?.valid !== false && res.data?.ok !== false;
            templateValidated = valid;
            syncTemplateGuard(valid ? '' : String(res.data?.reason || res.data?.error || '后端拒绝了该模板。'));
        }
        else if (res.unavailable) {
            templateValidated = true;
            syncTemplateGuard();
        }
        else {
            templateValidated = false;
            syncTemplateGuard(res.error);
        }
    }

    async function loadTemplates() {
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.reportListTemplates, {
            projectId: projectId || currentLoc() || '',
        }, DEFAULT_REPORT_TEMPLATES);
        if (disposed) return;
        templates = normalizeReportTemplates(res.ok ? res.data : DEFAULT_REPORT_TEMPLATES);
        if (!res.ok && res.unavailable) {
            noticeSlot.replaceChildren(makeAlert('info', '已加载默认内置 HTML 报告模板', '后端报告服务未就绪时，仍可使用 4 套标准 HTML 模板执行校验与本地安全沙箱预览。'));
        }
        else if (!res.ok) {
            noticeSlot.replaceChildren(makeAlert('danger', '读取模板列表失败', res.error));
        }
        paintTemplates();
        syncTemplateGuard();
    }

    async function renderPreview() {
        const check = validateReportTemplateSelection(selectedTemplateId, templates);
        if (!check.ok || !templateValidated) {
            syncTemplateGuard();
            return;
        }
        const tpl = selectedTemplate();
        statusLine.textContent = '正在渲染安全 HTML 报告…';
        const payload = {
            templateId: selectedTemplateId,
            title: titleInput.value.trim() || `${tpl?.name || '安全报告'} · 预览`,
            project: projectInput.value.trim() || '当前工作区',
            markdown: bodyInput.value,
            fields: { ...fieldValues },
        };
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.reportRenderHtml, payload, null);
        if (disposed) return;
        const html = (res.ok && typeof (res.data?.html ?? res.data) === 'string' && String(res.data?.html ?? res.data).trim())
            ? String(res.data?.html ?? res.data)
            : renderLocalSandboxHtml({ template: tpl, ...payload });
        lastRenderedHtml = html;
        iframe.setAttribute('sandbox', '');
        iframe.setAttribute('srcdoc', html);
        previewWrap.hidden = false;
        previewEmpty.hidden = true;
        statusLine.textContent = res.ok
            ? `已由后端渲染完成并载入安全沙箱（模板：${selectedTemplateId}）。`
            : `已使用本地安全沙箱渲染预览（模板：${selectedTemplateId}）。`;
    }

    async function exportReport() {
        if (!validateReportTemplateSelection(selectedTemplateId, templates).ok || !templateValidated) {
            syncTemplateGuard();
            return;
        }
        const tpl = selectedTemplate();
        const payload = {
            templateId: selectedTemplateId,
            title: titleInput.value.trim() || `${tpl?.name || '安全报告'}`,
            project: projectInput.value.trim() || '当前工作区',
            markdown: bodyInput.value,
            fields: { ...fieldValues },
            html: lastRenderedHtml || renderLocalSandboxHtml({
                template: tpl,
                title: titleInput.value.trim(),
                project: projectInput.value.trim(),
                markdown: bodyInput.value,
                fields: fieldValues,
            }),
        };
        statusLine.textContent = '正在导出 HTML 报告…';
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.reportExport, payload, null);
        if (disposed) return;
        if (res.ok) {
            statusLine.textContent = res.data?.path ? `报告已导出至：${res.data.path}` : 'HTML 报告导出成功。';
        }
        else if (res.unavailable) {
            // 浏览器/渲染器降级导出：触发本地 Blob 下载，确保用户体验完整且 0 报错
            try {
                if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                    const blob = new Blob([payload.html], { type: 'text/html;charset=utf-8' });
                    const url = URL.createObjectURL(blob);
                    const a = h('a', { href: url, download: `${selectedTemplateId}.html` });
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    statusLine.textContent = `已通过本地安全导出下载 ${selectedTemplateId}.html（后端导出接口未就绪降级）。`;
                    return;
                }
            }
            catch { /* 非浏览器环境单测忽略 Blob 下载 */ }
            statusLine.textContent = '导出接口尚未就绪，已完成 HTML 内容准备。';
        }
        else {
            statusLine.textContent = `导出失败：${res.error}`;
        }
    }

    function launchEngineering() {
        const check = validateReportTemplateSelection(selectedTemplateId, templates);
        if (!check.ok || !templateValidated) {
            syncTemplateGuard();
            return;
        }
        if (typeof onLaunchEngineering === 'function') {
            onLaunchEngineering({ templateId: selectedTemplateId, template: selectedTemplate(), projectId: projectInput.value.trim() });
            return;
        }
        statusLine.textContent = `已按强制模板 ${selectedTemplateId} 就绪，可在工作流工程启动弹窗中直接启动。`;
    }

    tplSelect.addEventListener('change', () => void selectTemplate(tplSelect.value));

    const root = h('section', { class: 'sn-root', 'data-sentinel-view': 'reports' },
        h('header', { class: `sn-head${compact ? ' is-compact' : ''}` },
            h('div', { class: 'sn-head-copy' },
                h('span', { class: 'sn-kicker' }, 'ASSETS & TOOLS  /  REPORT CENTER'),
                h('h1', null, '报告中心与 HTML 报告模板'),
                h('p', { class: 'sn-lead' }, '运行报告中心与工程任务前必须强制选择报告模板；内置 4 套标准 HTML 交付模板，支持严格 sandbox="" 沙箱实时预览与一键导出。')),
            h('div', { class: 'sn-head-actions' }, launchBtn, exportBtn, renderBtn)),
        noticeSlot,
        guardBox,
        h('section', { class: 'sn-card' },
            h('div', { class: 'sn-card-head' },
                h('h3', null, icon('file'), '01 · 选择强制报告模板'),
                h('div', { style: 'min-width:240px; max-width:100%' }, tplSelect)),
            h('div', { class: 'sn-card-body' }, tplGrid)),
        h('div', { class: 'sn-grid-main' },
            h('section', { class: 'sn-card' },
                h('div', { class: 'sn-card-head' }, h('h3', null, icon('edit'), '02 · 报告内容与模板字段')),
                h('div', { class: 'sn-card-body' },
                    h('div', { class: 'sn-form-grid' },
                        h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '报告标题'), titleInput),
                        h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '所属项目'), projectInput),
                        h('label', { class: 'sn-field is-full' }, h('span', { class: 'sn-field-lbl' }, '报告正文（Markdown）'), bodyInput)),
                    dynamicFields,
                    h('div', { class: 'sn-actions-row', style: 'margin-top:12px' }, statusLine))),
            h('section', { class: 'sn-card' },
                h('div', { class: 'sn-card-head' },
                    h('h3', null, icon('shield-check'), '03 · 安全沙箱 HTML 预览'),
                    h('div', { class: 'sn-actions-row' }, h('span', { class: 'sn-pill is-ok' }, 'sandbox=""'), widthBtn)),
                h('div', { class: 'sn-card-body' }, previewEmpty, previewWrap))));

    el.replaceChildren(root);
    paintTemplates();
    syncTemplateGuard();
    void loadTemplates();
    return () => { disposed = true; };
}

// =========================================================================
// 4. 漏洞中枢面板（强制一键复现脚本 + 综合评比 + 通知条件）
// =========================================================================

export function createVulnHubView(el, { invoke = call, projectId = '', compact = false } = {}) {
    let disposed = false;
    let activeTab = 'list';
    let vulns = [];
    let selectedId = null;
    let editingId = null;
    let notifyCfg = structuredClone(DEFAULT_NOTIFY_CONFIG);

    const noticeSlot = h('div');
    const metricBar = h('div', { class: 'sn-metricbar' });
    const sevBars = h('div', { class: 'sn-sev-bars' });
    const statusLine = h('p', { class: 'sn-status-line', role: 'status', 'data-testid': 'vuln-status-line' }, '正在加载漏洞中枢…');

    const tabBtns = new Map();
    const listPane = h('div', { class: 'sn-stack', 'data-testid': 'vuln-pane-list' });
    const formPane = h('div', { class: 'sn-stack', 'data-testid': 'vuln-pane-form', hidden: true });
    const notifyPane = h('div', { class: 'sn-stack', 'data-testid': 'vuln-pane-notify', hidden: true });

    // --- 列表与筛选控件 ---
    const searchInput = h('input', { class: 'input', type: 'search', placeholder: '搜索漏洞标题、目标或脚本关键词…', 'aria-label': '搜索漏洞' });
    const sevFilter = h('select', { class: 'select', 'aria-label': '按严重度筛选' },
        [['', '全部严重度'], ...Object.entries(SEV_LABELS)].map(([v, l]) => h('option', { value: v }, l)));
    const statusFilter = h('select', { class: 'select', 'aria-label': '按复核状态筛选' },
        [['', '全部复核状态'], ...Object.entries(VULN_STATUS_LABELS)].map(([v, l]) => h('option', { value: v }, l)));
    const vulnListHolder = h('div', { 'data-testid': 'vuln-list-holder' });
    const vulnDetailHolder = h('div', { 'data-testid': 'vuln-detail-holder' });

    // --- 上报 / 编辑漏洞表单控件 ---
    const fTitle = h('input', { class: 'input', placeholder: '例如：订单详情接口存在越权访问（IDOR）', 'aria-label': '漏洞标题', 'data-testid': 'vuln-form-title' });
    const fTarget = h('input', { class: 'input mono', placeholder: 'https://target.example.com/api/v1/orders/{id}', 'aria-label': '影响目标', 'data-testid': 'vuln-form-target' });
    const fSeverity = h('select', { class: 'select', 'aria-label': '严重度', 'data-testid': 'vuln-form-severity' },
        Object.entries(SEV_LABELS).map(([v, l]) => h('option', { value: v }, l)));
    fSeverity.value = 'high';
    const fCvss = h('input', { class: 'input mono', type: 'number', min: '0', max: '10', step: '0.1', value: '7.5', 'aria-label': 'CVSS 分数', 'data-testid': 'vuln-form-cvss' });
    const fDesc = h('textarea', { class: 'textarea', rows: 3, placeholder: '漏洞成因、影响范围与修复建议…', 'aria-label': '漏洞描述', 'data-testid': 'vuln-form-desc' });
    const fPocFile = h('input', { class: 'input mono', value: 'poc.py', placeholder: 'poc.py / poc.sh', 'aria-label': '复现脚本文件名', 'data-testid': 'vuln-form-poc-file' });
    const fPocCmd = h('input', { class: 'input mono', placeholder: 'python3 poc.py --target https://target.example.com', 'aria-label': '一键执行命令', 'data-testid': 'vuln-form-poc-cmd' });
    const fPocScript = h('textarea', {
        class: 'textarea mono', rows: 7,
        placeholder: '#!/usr/bin/env python3\n# 必填：完整可执行的一键复现脚本（严禁只写伪代码或文件路径）\nimport requests\n...',
        'aria-label': '一键复现脚本', 'data-testid': 'vuln-form-poc-script',
    });
    const fPocOutput = h('textarea', { class: 'textarea mono', rows: 3, placeholder: '可选：真实执行该脚本后的输出摘要', 'aria-label': '实际验证输出' });
    const formGuard = h('div', { 'data-testid': 'vuln-form-guard' });
    const formCopyStatus = h('span', { class: 'sn-status-line', role: 'status' });
    const formPocPreview = h('pre', { class: 'sn-poc-pre', 'data-testid': 'vuln-form-poc-preview' });
    const submitBtn = h('button', { type: 'submit', class: 'btn primary', disabled: true, 'data-testid': 'vuln-submit-btn' }, icon('check'), '提交漏洞');

    // --- 通知条件配置控件 ---
    const nEnabled = h('input', { type: 'checkbox', 'aria-label': '启用漏洞中枢通知', 'data-testid': 'notify-enabled' });
    const nAfterReview = h('input', { type: 'checkbox', checked: true, 'aria-label': '仅在复核完成后推送', 'data-testid': 'notify-after-review' });
    const nRequirePoc = h('input', { type: 'checkbox', checked: true, 'aria-label': '仅包含有效复现脚本时推送', 'data-testid': 'notify-require-poc' });
    const nMinSev = h('select', { class: 'select', 'aria-label': '最低推送严重度', 'data-testid': 'notify-min-severity' },
        Object.entries(SEV_LABELS).map(([v, l]) => h('option', { value: v }, `${l} 及以上`)));
    nMinSev.value = 'high';
    const nCooldown = h('input', { class: 'input mono', type: 'number', min: '0', max: '86400', value: '300', 'aria-label': '去重静默窗口（秒）', 'data-testid': 'notify-cooldown' });
    const nDingEnabled = h('input', { type: 'checkbox', 'aria-label': '启用钉钉通知' });
    const nDingUrl = h('input', { class: 'input mono', placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=…', 'aria-label': '钉钉 Webhook' });
    const nFeishuEnabled = h('input', { type: 'checkbox', 'aria-label': '启用飞书通知' });
    const nFeishuUrl = h('input', { class: 'input mono', placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/…', 'aria-label': '飞书 Webhook' });
    const nWecomEnabled = h('input', { type: 'checkbox', 'aria-label': '启用企业微信通知' });
    const nWecomUrl = h('input', { class: 'input mono', placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…', 'aria-label': '企业微信 Webhook' });
    const notifyStatus = h('p', { class: 'sn-status-line', role: 'status', 'data-testid': 'notify-status-line' });

    function switchTab(next) {
        activeTab = next;
        for (const [id, btn] of tabBtns) {
            const on = id === next;
            btn.classList.toggle('on', on);
            btn.setAttribute('aria-selected', String(on));
        }
        listPane.hidden = next !== 'list';
        formPane.hidden = next !== 'form';
        notifyPane.hidden = next !== 'notify';
        if (next === 'notify') void loadNotifyConfig();
        if (next === 'form') syncFormValidation();
    }

    function syncFormValidation() {
        const check = validateVulnSubmission({
            id: editingId,
            title: fTitle.value,
            target: fTarget.value,
            severity: fSeverity.value,
            cvss: fCvss.value,
            description: fDesc.value,
            pocScript: fPocScript.value,
            pocFilename: fPocFile.value,
            pocCommand: fPocCmd.value,
            pocOutput: fPocOutput.value,
        });
        const pocMissing = !fPocScript.value.trim();
        submitBtn.disabled = !check.ok;
        if (pocMissing) {
            formGuard.replaceChildren(makeAlert('warn', '一键复现脚本为必填项', '上报漏洞必须携带一键复现脚本（pocScript 不能为空）。'));
        }
        else if (!check.ok) {
            formGuard.replaceChildren(makeAlert('warn', '请补全必填字段', check.errors.join(' ')));
        }
        else {
            formGuard.replaceChildren(makeAlert('ok', '校验通过', `已携带一键复现脚本（${fPocScript.value.length} 字符），可直接提交进入评比与复核队列。`));
        }
        formPocPreview.replaceChildren(fPocScript.value.trim()
            ? buildHighlightedPocFragment(document, fPocScript.value)
            : document.createTextNode('# 在上方粘贴一键复现脚本后，此处实时高亮预览'));
        return check;
    }

    function paintStats() {
        const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
        let pending = 0, confirmed = 0, withPoc = 0;
        for (const v of vulns) {
            counts[v.severity] = (counts[v.severity] || 0) + 1;
            if (v.status === 'pending') pending++;
            if (v.status === 'confirmed') confirmed++;
            if (v.pocScript?.trim()) withPoc++;
        }
        const maxC = Math.max(1, counts.critical, counts.high, counts.medium, counts.low);
        metricBar.replaceChildren(
            makeMetric('漏洞总数', vulns.length, `已确认 ${confirmed} · 待确认 ${pending}`, { iconName: 'shield-alert' }),
            makeMetric('严重 / 高危', counts.critical + counts.high, `严重 ${counts.critical} · 高危 ${counts.high}`, { iconName: 'alert', tone: counts.critical ? 'danger' : counts.high ? 'warn' : '' }),
            makeMetric('PoC 覆盖率', vulns.length ? `${Math.round((withPoc / vulns.length) * 100)}%` : '100%', `已附一键脚本 ${withPoc} 条`, { iconName: 'code', tone: 'ok' }),
            makeMetric('通知门禁', notifyCfg.notifyAfterReview ? '复核后推送' : '实时推送', `最低 ${SEV_LABELS[notifyCfg.minSeverity] || '高危'}`, { iconName: 'pulse' }),
        );
        sevBars.replaceChildren(
            ...[['critical', '严重'], ['high', '高危'], ['medium', '中危'], ['low', '低危']].map(([key, lbl]) => h('div', { class: `sn-sev-row is-${key}` },
                h('span', null, lbl),
                h('span', { class: 'sn-sev-track' }, h('i', { style: `width:${Math.round((counts[key] / maxC) * 100)}%` })),
                h('b', null, String(counts[key])))));
    }

    function paintSelectedDetail() {
        const v = vulns.find(x => x.id === selectedId) || vulns[0] || null;
        if (!v) {
            vulnDetailHolder.replaceChildren(h('section', { class: 'sn-card' },
                h('div', { class: 'sn-card-head' }, h('h3', null, icon('code'), '漏洞详情与一键复现脚本')),
                h('div', { class: 'sn-empty' }, h('strong', null, '选择一条漏洞查看详情'), h('span', null, '右侧将展示评比得分、复核记录与语法高亮的一键复现脚本。'))));
            return;
        }
        const detailCopyMsg = h('span', { class: 'sn-status-line', role: 'status' });
        const pocPre = h('pre', { class: 'sn-poc-pre', 'data-testid': 'vuln-detail-poc-code' },
            v.pocScript?.trim() ? buildHighlightedPocFragment(document, v.pocScript) : '（未附带复现脚本）');
        vulnDetailHolder.replaceChildren(h('section', { class: 'sn-card' },
            h('div', { class: 'sn-card-head' },
                h('h3', null, icon('code'), `#${v.rank ?? '—'} · ${v.title}`),
                h('span', { class: `sn-sev-tag sn-sev-${v.severity}` }, `${SEV_LABELS[v.severity] || v.severity} · CVSS ${v.cvss.toFixed(1)}`)),
            h('div', { class: 'sn-card-body sn-stack' },
                h('dl', { class: 'sn-kv-grid' },
                    h('div', { class: 'sn-kv-item' }, h('dt', null, '综合评比'), h('dd', null, `第 ${v.rank ?? '—'} 名 · ${v.score != null ? `${v.score} 分` : '待评比'}`)),
                    h('div', { class: 'sn-kv-item' }, h('dt', null, '复核状态'), h('dd', null, VULN_STATUS_LABELS[v.status] || v.status)),
                    h('div', { class: 'sn-kv-item' }, h('dt', null, '影响目标'), h('dd', null, v.target || '—')),
                    h('div', { class: 'sn-kv-item' }, h('dt', null, '执行命令'), h('dd', null, v.pocCommand || '—'))),
                v.description ? h('p', { class: 'sn-status-line', style: 'color:var(--ink-2)' }, v.description) : null,
                h('div', { class: 'sn-poc-box' },
                    h('div', { class: 'sn-poc-head' },
                        h('span', { class: 'sn-mono' }, `一键复现脚本 · ${v.pocFilename || 'poc.py'}`),
                        h('div', { class: 'sn-actions-row' },
                            detailCopyMsg,
                            h('button', {
                                type: 'button', class: 'btn sm ghost', 'data-testid': 'vuln-copy-poc-btn',
                                onclick: () => safeCopy(v.pocScript, detailCopyMsg, '已复制一键复现脚本'),
                            }, icon('copy'), '一键复制'))),
                    pocPre),
                v.pocOutput ? h('div', { class: 'sn-poc-box' },
                    h('div', { class: 'sn-poc-head' }, h('span', null, '实际验证输出')),
                    h('pre', { class: 'sn-poc-pre' }, v.pocOutput)) : null)));
    }

    function paintVulnList() {
        const q = searchInput.value.trim().toLowerCase();
        const sev = sevFilter.value;
        const st = statusFilter.value;
        const filtered = vulns.filter(v =>
            (!sev || v.severity === sev)
            && (!st || v.status === st)
            && (!q || `${v.title} ${v.target} ${v.pocScript}`.toLowerCase().includes(q)));
        if (!filtered.length) {
            vulnListHolder.replaceChildren(h('div', { class: 'sn-empty' },
                h('strong', null, vulns.length ? '没有匹配筛选条件的漏洞' : '当前项目暂无漏洞记录'),
                h('span', null, '可切换至「上报 / 编辑漏洞」录入带一键复现脚本的已验证发现。')));
        }
        else {
            vulnListHolder.replaceChildren(...filtered.map(v => {
                const reviewSel = h('select', {
                    class: 'select',
                    style: 'width:auto; min-width:104px; height:26px; font-size:12px',
                    'aria-label': `切换「${v.title}」的复核状态`,
                    'data-vuln-review': v.id,
                    onchange: e => { e.stopPropagation(); void reviewVuln(v.id, reviewSel.value); },
                }, Object.entries(VULN_STATUS_LABELS).map(([k, l]) => h('option', { value: k }, l)));
                reviewSel.value = Object.hasOwn(VULN_STATUS_LABELS, v.status) ? v.status : 'pending';
                return h('article', {
                    class: `sn-vuln-item${selectedId === v.id ? ' is-selected' : ''}`,
                    'data-vuln-id': v.id,
                    onclick: () => { selectedId = v.id; paintVulnList(); paintSelectedDetail(); },
                },
                h('div', { class: 'sn-vuln-top' },
                    h('span', { class: `sn-rank-chip${(v.rank ?? 99) <= 3 ? ' top-rank' : ''}`, 'data-testid': `vuln-rank-${v.id}` }, `#${v.rank ?? '—'} · ${v.score != null ? `${v.score}分` : '—'}`),
                    h('span', { class: `sn-sev-tag sn-sev-${v.severity}` }, SEV_LABELS[v.severity] || v.severity),
                    h('span', { class: 'sn-vuln-title' }, v.title),
                    reviewSel,
                    h('button', {
                        type: 'button', class: 'btn sm ghost',
                        onclick: e => {
                            e.stopPropagation();
                            editingId = v.id;
                            fTitle.value = v.title;
                            fTarget.value = v.target;
                            fSeverity.value = v.severity;
                            fCvss.value = String(v.cvss);
                            fDesc.value = v.description;
                            fPocFile.value = v.pocFilename || 'poc.py';
                            fPocCmd.value = v.pocCommand || '';
                            fPocScript.value = v.pocScript || '';
                            fPocOutput.value = v.pocOutput || '';
                            submitBtn.textContent = '更新漏洞';
                            switchTab('form');
                        },
                    }, '编辑')),
                h('div', { class: 'sn-vuln-meta' },
                    h('span', { class: 'sn-mono' }, `CVSS ${v.cvss.toFixed(1)}`),
                    h('span', { class: 'sn-mono' }, v.target || '—'),
                    h('span', { class: `sn-pill ${v.pocScript?.trim() ? 'is-ok' : 'is-danger'}` }, v.pocScript?.trim() ? '含一键复现脚本' : '缺少 PoC')));
            }));
        }
        paintStats();
        paintSelectedDetail();
    }

    async function loadVulns() {
        statusLine.textContent = '正在加载漏洞列表…';
        noticeSlot.replaceChildren();
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.vulnList, { projectId: projectId || currentLoc() || '' }, []);
        if (disposed) return;
        if (res.ok) {
            vulns = computeVulnRanking(normalizeVulnList(res.data));
            if (!selectedId && vulns[0]) selectedId = vulns[0].id;
            statusLine.textContent = `已加载 ${vulns.length} 条漏洞并按综合评比排序。`;
        }
        else {
            vulns = [];
            statusLine.textContent = res.unavailable ? '漏洞中枢接口尚未连接（降级模式）。' : `加载失败：${res.error}`;
            noticeSlot.replaceChildren(makeAlert(res.unavailable ? 'info' : 'danger',
                res.unavailable ? '漏洞中枢服务待连接' : '漏洞列表读取失败', res.error));
        }
        paintVulnList();
    }

    async function rankVulns() {
        statusLine.textContent = '正在重新计算漏洞综合评比…';
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.vulnRank, {
            projectId: projectId || currentLoc() || '',
            ids: vulns.map(v => v.id),
        }, null);
        if (disposed) return;
        if (res.ok && res.data) {
            const ranked = normalizeVulnList(res.data);
            vulns = ranked.length ? computeVulnRanking(ranked) : computeVulnRanking(vulns);
            statusLine.textContent = '已完成漏洞综合评比与排名刷新。';
        }
        else {
            vulns = computeVulnRanking(vulns.map(v => ({ ...v, score: null, rank: null })));
            statusLine.textContent = res.unavailable ? '已按本地综合评分模型完成评比排序。' : `评比接口报错，已使用本地排序：${res.error}`;
        }
        paintVulnList();
    }

    async function reviewVuln(id, nextStatus) {
        statusLine.textContent = '正在更新复核状态…';
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.vulnReview, {
            id,
            status: nextStatus,
            projectId: projectId || currentLoc() || '',
        }, null);
        if (disposed) return;
        vulns = computeVulnRanking(vulns.map(v => (v.id === id ? { ...v, status: nextStatus, score: null, rank: null } : v)));
        statusLine.textContent = res.ok
            ? `已更新复核状态为「${VULN_STATUS_LABELS[nextStatus] || nextStatus}」${notifyCfg.notifyAfterReview ? '（满足条件将触发复核后通知）' : ''}。`
            : (res.unavailable ? `已在本地预览切换为「${VULN_STATUS_LABELS[nextStatus] || nextStatus}」（后端未连接）。` : `复核状态更新失败：${res.error}`);
        paintVulnList();
    }

    async function submitVuln(e) {
        e.preventDefault();
        const check = syncFormValidation();
        if (!check.ok) return;
        statusLine.textContent = '正在提交漏洞与一键复现脚本…';
        const payload = { ...check.normalized, projectId: projectId || currentLoc() || '' };
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.vulnSubmit, payload, null);
        if (disposed) return;
        if (res.ok) {
            const saved = normalizeVulnList([res.data?.vuln ?? res.data ?? { ...payload, id: payload.id || `vuln-${Date.now()}` }])[0];
            vulns = computeVulnRanking(editingId
                ? vulns.map(v => (v.id === editingId ? { ...v, ...saved, score: null, rank: null } : v))
                : [saved, ...vulns]);
            selectedId = saved.id;
            editingId = null;
            fTitle.value = '';
            fTarget.value = '';
            fDesc.value = '';
            fPocCmd.value = '';
            fPocScript.value = '';
            fPocOutput.value = '';
            submitBtn.textContent = '提交漏洞';
            statusLine.textContent = `已上报漏洞「${saved.title}」，并纳入综合评比队列。`;
            switchTab('list');
            paintVulnList();
        }
        else {
            formGuard.replaceChildren(makeAlert(res.unavailable ? 'warn' : 'danger',
                res.unavailable ? '提交接口尚未就绪' : '漏洞提交失败', res.error));
        }
    }

    async function loadNotifyConfig() {
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.vulnGetNotifyConfig, { projectId: projectId || currentLoc() || '' }, DEFAULT_NOTIFY_CONFIG);
        if (disposed) return;
        const src = res.ok && res.data ? (res.data.config ?? res.data) : DEFAULT_NOTIFY_CONFIG;
        notifyCfg = {
            ...DEFAULT_NOTIFY_CONFIG,
            ...src,
            channels: {
                dingtalk: { ...DEFAULT_NOTIFY_CONFIG.channels.dingtalk, ...(src.channels?.dingtalk || {}) },
                feishu: { ...DEFAULT_NOTIFY_CONFIG.channels.feishu, ...(src.channels?.feishu || {}) },
                wecom: { ...DEFAULT_NOTIFY_CONFIG.channels.wecom, ...(src.channels?.wecom || {}) },
                webhook: { ...DEFAULT_NOTIFY_CONFIG.channels.webhook, ...(src.channels?.webhook || {}) },
            },
        };
        nEnabled.checked = Boolean(notifyCfg.enabled);
        nAfterReview.checked = Boolean(notifyCfg.notifyAfterReview);
        nRequirePoc.checked = Boolean(notifyCfg.requirePoc);
        nMinSev.value = normalizeSeverity(notifyCfg.minSeverity);
        nCooldown.value = String(notifyCfg.cooldownSeconds ?? 300);
        nDingEnabled.checked = Boolean(notifyCfg.channels.dingtalk.enabled);
        nDingUrl.value = notifyCfg.channels.dingtalk.webhook || '';
        nFeishuEnabled.checked = Boolean(notifyCfg.channels.feishu.enabled);
        nFeishuUrl.value = notifyCfg.channels.feishu.webhook || '';
        nWecomEnabled.checked = Boolean(notifyCfg.channels.wecom.enabled);
        nWecomUrl.value = notifyCfg.channels.wecom.webhook || '';
        notifyStatus.textContent = res.ok ? '已加载通知条件配置。' : (res.unavailable ? '当前为默认通知条件预览（后端未连接）。' : `读取失败：${res.error}`);
        paintStats();
    }

    async function saveNotifyConfig() {
        const next = {
            projectId: projectId || currentLoc() || '',
            enabled: Boolean(nEnabled.checked),
            notifyAfterReview: Boolean(nAfterReview.checked),
            requirePoc: Boolean(nRequirePoc.checked),
            minSeverity: normalizeSeverity(nMinSev.value),
            cooldownSeconds: Math.max(0, Number(nCooldown.value) || 0),
            channels: {
                dingtalk: { enabled: Boolean(nDingEnabled.checked), webhook: nDingUrl.value.trim() },
                feishu: { enabled: Boolean(nFeishuEnabled.checked), webhook: nFeishuUrl.value.trim() },
                wecom: { enabled: Boolean(nWecomEnabled.checked), webhook: nWecomUrl.value.trim() },
            },
        };
        notifyStatus.textContent = '正在保存通知条件…';
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.vulnSaveNotifyConfig, next, null);
        if (disposed) return;
        notifyCfg = { ...notifyCfg, ...next };
        paintStats();
        notifyStatus.textContent = res.ok
            ? '漏洞中枢通知条件已保存。'
            : (res.unavailable ? '通知配置接口尚未就绪，当前已在本地预览生效。' : `保存失败：${res.error}`);
    }

    for (const ctrl of [searchInput, sevFilter, statusFilter]) {
        ctrl.addEventListener('input', paintVulnList);
        ctrl.addEventListener('change', paintVulnList);
    }
    for (const ctrl of [fTitle, fTarget, fSeverity, fCvss, fDesc, fPocFile, fPocCmd, fPocScript, fPocOutput]) {
        ctrl.addEventListener('input', syncFormValidation);
        ctrl.addEventListener('change', syncFormValidation);
    }

    const tabs = h('div', { class: 'sn-tabs', role: 'tablist', 'aria-label': '漏洞中枢视图' },
        ...[['list', '漏洞列表与评比', 'shield-alert'], ['form', '上报 / 编辑漏洞', 'plus'], ['notify', '通知条件配置', 'sliders']].map(([id, label, ic]) => {
            const btn = h('button', {
                type: 'button',
                role: 'tab',
                class: `sn-tab${id === activeTab ? ' on' : ''}`,
                'aria-selected': String(id === activeTab),
                'data-testid': `vuln-tab-${id}`,
                onclick: () => switchTab(id),
            }, icon(ic), label);
            tabBtns.set(id, btn);
            return btn;
        }));

    listPane.append(
        h('div', { class: 'sn-grid-main' },
            h('section', { class: 'sn-card' },
                h('div', { class: 'sn-card-head' },
                    h('h3', null, icon('list'), '漏洞评比排行'),
                    h('div', { class: 'sn-actions-row' },
                        h('button', { type: 'button', class: 'btn sm', 'data-testid': 'vuln-rank-btn', onclick: () => void rankVulns() }, icon('chart'), '重新评比'),
                        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => void loadVulns() }, icon('refresh'), '刷新'))),
                h('div', { class: 'sn-card-body', style: 'border-bottom:1px solid var(--line)' },
                    h('div', { class: 'sn-form-grid' }, searchInput, h('div', { class: 'sn-actions-row' }, sevFilter, statusFilter))),
                vulnListHolder),
            h('div', { class: 'sn-stack' },
                h('section', { class: 'sn-card' },
                    h('div', { class: 'sn-card-head' }, h('h3', null, icon('chart'), '严重度分布')),
                    h('div', { class: 'sn-card-body' }, sevBars)),
                vulnDetailHolder)));

    formPane.append(
        h('section', { class: 'sn-card' },
            h('div', { class: 'sn-card-head' },
                h('h3', null, icon('edit'), '上报 / 编辑已验证漏洞'),
                h('span', { class: 'sn-pill is-warn' }, '强制携带一键复现脚本')),
            h('form', { class: 'sn-card-body sn-stack', onsubmit: e => void submitVuln(e) },
                formGuard,
                h('div', { class: 'sn-form-grid' },
                    h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '漏洞标题', h('span', { class: 'sn-req' }, '*')), fTitle),
                    h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '目标 / 资产'), fTarget),
                    h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '严重度'), fSeverity),
                    h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, 'CVSS 分数（0.0–10.0）'), fCvss),
                    h('label', { class: 'sn-field is-full' }, h('span', { class: 'sn-field-lbl' }, '漏洞描述与影响'), fDesc),
                    h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '脚本文件名'), fPocFile),
                    h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '一键执行命令'), fPocCmd),
                    h('label', { class: 'sn-field is-full' },
                        h('span', { class: 'sn-field-lbl' }, '一键复现脚本（pocScript）', h('span', { class: 'sn-req' }, '*')),
                        fPocScript,
                        h('span', { class: 'sn-field-hint' }, 'v2.3.7 强制规范：必须提交完整、自包含、可直接复现漏洞的脚本代码，留空禁止提交。')),
                    h('label', { class: 'sn-field is-full' }, h('span', { class: 'sn-field-lbl' }, '实际验证输出（可选）'), fPocOutput)),
                h('div', { class: 'sn-poc-box' },
                    h('div', { class: 'sn-poc-head' },
                        h('span', null, '脚本语法高亮预览'),
                        h('div', { class: 'sn-actions-row' },
                            formCopyStatus,
                            h('button', { type: 'button', class: 'btn sm ghost', onclick: () => safeCopy(fPocScript.value, formCopyStatus, '已复制脚本草稿') }, icon('copy'), '一键复制'))),
                    formPocPreview),
                h('div', { class: 'sn-actions-row' },
                    submitBtn,
                    h('button', {
                        type: 'button', class: 'btn ghost',
                        onclick: () => { editingId = null; submitBtn.textContent = '提交漏洞'; switchTab('list'); },
                    }, '返回列表')))));

    notifyPane.append(
        h('section', { class: 'sn-card' },
            h('div', { class: 'sn-card-head' },
                h('h3', null, icon('sliders'), '漏洞中枢通知条件'),
                h('span', { class: 'sn-pill is-info' }, '复核门禁')),
            h('div', { class: 'sn-card-body sn-stack' },
                h('label', { class: 'sn-switch-row' },
                    h('span', { class: 'sn-switch-copy' }, h('strong', null, '启用漏洞中枢自动通知'), h('small', null, '开启后按下方过滤与复核条件自动推送到配置的群机器人。')),
                    nEnabled),
                h('label', { class: 'sn-switch-row' },
                    h('span', { class: 'sn-switch-copy' }, h('strong', null, '仅在评审 / 复核完成后推送'), h('small', null, 'v2.3.7 优化：评审中、失败或跳过时不触发误报推送，避免噪音告警。')),
                    nAfterReview),
                h('label', { class: 'sn-switch-row' },
                    h('span', { class: 'sn-switch-copy' }, h('strong', null, '仅含有效一键复现脚本时推送'), h('small', null, '未附带可验证 pocScript 的草稿不进入外部通知通道。')),
                    nRequirePoc),
                h('div', { class: 'sn-form-grid' },
                    h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '最低推送严重度'), nMinSev),
                    h('label', { class: 'sn-field' }, h('span', { class: 'sn-field-lbl' }, '同目标去重静默窗口（秒）'), nCooldown)),
                h('div', { class: 'sn-form-grid' },
                    h('div', { class: 'sn-field is-full' }, h('label', { class: 'sn-switch-row' }, h('span', { class: 'sn-switch-copy' }, h('strong', null, '钉钉机器人')), nDingEnabled), nDingUrl),
                    h('div', { class: 'sn-field is-full' }, h('label', { class: 'sn-switch-row' }, h('span', { class: 'sn-switch-copy' }, h('strong', null, '飞书机器人')), nFeishuEnabled), nFeishuUrl),
                    h('div', { class: 'sn-field is-full' }, h('label', { class: 'sn-switch-row' }, h('span', { class: 'sn-switch-copy' }, h('strong', null, '企业微信机器人')), nWecomEnabled), nWecomUrl)),
                h('div', { class: 'sn-actions-row' },
                    h('button', { type: 'button', class: 'btn primary', 'data-testid': 'notify-save-btn', onclick: () => void saveNotifyConfig() }, icon('check'), '保存通知条件'),
                    notifyStatus))));

    const root = h('section', { class: 'sn-root', 'data-sentinel-view': 'vulns' },
        h('header', { class: `sn-head${compact ? ' is-compact' : ''}` },
            h('div', { class: 'sn-head-copy' },
                h('span', { class: 'sn-kicker' }, 'ASSETS & TOOLS  /  VULNERABILITY HUB'),
                h('h1', null, '漏洞中枢'),
                h('p', { class: 'sn-lead' }, '集中管理已验证漏洞、CVSS 与综合评比排行、复核状态流转、强制一键复现脚本校验及复核后通知门禁。')),
            h('div', { class: 'sn-head-actions' }, statusLine)),
        noticeSlot,
        metricBar,
        tabs,
        listPane,
        formPane,
        notifyPane);

    el.replaceChildren(root);
    syncFormValidation();
    void loadVulns();
    return () => { disposed = true; };
}

// =========================================================================
// 5. 持续目标与工程「工作链路」可视化
// =========================================================================

export function createWorkLinkGoalView(el, { invoke = call, projectId = '', getGoals = null, onOpenGoal = null, compact = false } = {}) {
    let disposed = false;
    let links = [];
    let resolvedLinkId = '';

    const noticeSlot = h('div');
    const metricBar = h('div', { class: 'sn-metricbar' });
    const goalsHolder = h('div', { 'data-testid': 'sentinel-goals-holder' });
    const linksHolder = h('div', { 'data-testid': 'sentinel-worklinks-holder' });
    const statusLine = h('p', { class: 'sn-status-line', role: 'status', 'data-testid': 'worklink-status-line' }, '正在读取工程工作链路…');
    const resolveInput = h('input', { class: 'input mono', placeholder: '输入任务 ID / 会话 ID / workLinkId 解析所属工程', 'aria-label': '解析任务归属链路', 'data-testid': 'worklink-resolve-input' });
    const resolveResult = h('div', { 'data-testid': 'worklink-resolve-result' });

    function collectGoals() {
        if (typeof getGoals === 'function') {
            const custom = getGoals();
            if (Array.isArray(custom)) return custom;
        }
        const out = [];
        const activeView = currentView();
        if (activeView?.state?.goal) {
            out.push({ sessionId: activeView.sid, title: '当前活跃会话', goal: activeView.state.goal });
        }
        for (const [sid, v] of (S.views ?? new Map()).entries()) {
            if (sid === activeView?.sid || !v?.state?.goal) continue;
            out.push({ sessionId: sid, title: v.state.title || sid, goal: v.state.goal });
        }
        return out;
    }

    function paintGoals() {
        const goals = collectGoals();
        if (!goals.length) {
            goalsHolder.replaceChildren(h('div', { class: 'sn-empty' },
                h('strong', null, '当前没有运行中的持续目标'),
                h('span', null, '可在会话输入框使用 /goal 设定持续目标，系统将在此实时追踪轮次、空转熔断与检查命令结果。')));
            return goals;
        }
        goalsHolder.replaceChildren(...goals.map(({ sessionId, title, goal }) => {
            const st = String(goal.status || 'active');
            const pauseSuffix = st === 'paused' && goal.pauseReason && PAUSE_REASON_LABELS[goal.pauseReason]
                ? ` · ${PAUSE_REASON_LABELS[goal.pauseReason]}` : '';
            const label = `${GOAL_STATUS_LABELS[st] || st}${pauseSuffix}`;
            const tone = st === 'met' || st === 'completed' ? 'is-ok' : st === 'blocked' ? 'is-danger' : st === 'paused' || st === 'exhausted' ? 'is-warn' : 'is-info';
            return h('div', { class: 'sn-wl-card', 'data-goal-session': sessionId },
                h('div', { class: 'sn-wl-head' },
                    h('strong', null, goal.text || goal.objective || '持续目标'),
                    h('span', { class: `sn-pill ${tone}` }, h('i', { class: 'sn-dot' }), label)),
                h('div', { class: 'sn-vuln-meta' },
                    h('span', null, `会话：${title}`),
                    h('span', { class: 'sn-mono' }, `轮次：${goal.rounds ?? goal.roundsUsed ?? 0}${goal.maxRounds || goal.roundLimit ? `/${goal.maxRounds ?? goal.roundLimit}` : '（不限）'}`),
                    goal.check ? h('span', { class: 'sn-mono' }, `检查：${goal.check}`) : h('span', null, 'AI 证据评估'),
                    goal.last ? h('span', null, `上次检查：${goal.last.ok ? '通过' : '未通过'}`) : null,
                    typeof onOpenGoal === 'function' ? h('button', { type: 'button', class: 'btn sm ghost', onclick: () => onOpenGoal(sessionId, goal) }, '管理目标') : null));
        }));
        return goals;
    }

    function paintLinks() {
        const goals = paintGoals();
        const activeGoals = goals.filter(g => ['active', 'running'].includes(g.goal?.status)).length;
        const mappedCount = links.filter(l => l.engineeringRunId && l.workLinkId).length;
        const totalNodes = links.reduce((sum, l) => sum + (l.nodes?.length || 0), 0);
        metricBar.replaceChildren(
            makeMetric('持续目标', goals.length, `进行中 ${activeGoals}`, { iconName: 'target', tone: activeGoals ? 'ok' : '' }),
            makeMetric('工程工作链路', links.length, `双向已绑定 ${mappedCount}`, { iconName: 'branch' }),
            makeMetric('链路节点数', totalNodes, '跨工程与子任务步骤', { iconName: 'flow' }),
            makeMetric('归属解析', resolvedLinkId ? '已定位' : '待检索', resolvedLinkId || '输入任务 ID 追踪所属工程', { iconName: 'link' }),
        );
        if (!links.length) {
            linksHolder.replaceChildren(h('div', { class: 'sn-empty' },
                h('strong', null, '暂无工程工作链路记录'),
                h('span', null, '启动工程或工作流后，所属 engineeringRunId ↔ workLinkId 映射和步骤节点将自动汇总在此。')));
            return;
        }
        linksHolder.replaceChildren(...links.map(link => {
            const highlighted = resolvedLinkId && (link.workLinkId === resolvedLinkId || link.engineeringRunId === resolvedLinkId);
            const nodeEls = [];
            (link.nodes || []).forEach((n, idx) => {
                if (idx > 0) nodeEls.push(h('span', { class: 'sn-wl-node-arrow' }, '→'));
                nodeEls.push(h('span', { class: 'sn-wl-node' },
                    h('strong', null, typeof n === 'string' ? n : (n.title || n.name || n.id || `节点 ${idx + 1}`)),
                    typeof n === 'object' && n.status ? h('small', null, `(${n.status})`) : null));
            });
            return h('article', {
                class: `sn-wl-card${highlighted ? ' is-highlighted' : ''}`,
                'data-worklink-id': link.workLinkId,
                'data-engineering-run-id': link.engineeringRunId,
            },
            h('div', { class: 'sn-wl-head' },
                h('strong', null, link.title),
                h('span', { class: `sn-pill ${link.status === 'error' ? 'is-danger' : link.status === 'watching' || link.status === 'running' ? 'is-ok' : 'is-info'}` }, link.status)),
            h('div', { class: 'sn-wl-mapping' },
                h('span', { class: 'sn-wl-id' }, `engineeringRunId: ${link.engineeringRunId || '独立会话'}`),
                h('span', null, '↔'),
                h('span', { class: 'sn-wl-id' }, `workLinkId: ${link.workLinkId}`),
                link.taskId ? h('span', { class: 'sn-wl-id' }, `taskId: ${link.taskId}`) : null),
            link.intent ? h('p', { class: 'sn-status-line' }, `当前意图：${link.intent}`) : null,
            nodeEls.length ? h('div', { class: 'sn-wl-nodes' }, ...nodeEls) : null);
        }));
    }

    async function loadWorkLinks() {
        statusLine.textContent = '正在加载工作链路…';
        noticeSlot.replaceChildren();
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.worklinkList, { projectId: projectId || currentLoc() || '' }, []);
        if (disposed) return;
        if (res.ok) {
            links = normalizeWorkLinks(res.data);
            statusLine.textContent = `已加载 ${links.length} 条工程工作链路。`;
        }
        else {
            links = [];
            statusLine.textContent = res.unavailable ? '工作链路接口尚未连接（降级空态）。' : `加载失败：${res.error}`;
            noticeSlot.replaceChildren(makeAlert(res.unavailable ? 'info' : 'danger',
                res.unavailable ? '工作链路服务待连接' : '读取工作链路失败', res.error));
        }
        paintLinks();
    }

    async function resolveLink(e) {
        e?.preventDefault();
        const query = resolveInput.value.trim();
        if (!query) {
            resolveResult.replaceChildren(makeAlert('warn', '请输入要解析的标识', '支持输入 taskId、sessionId 或 workLinkId。'));
            return;
        }
        const res = await safeSentinelCall(invoke, SENTINEL_METHODS.worklinkResolve, {
            taskId: query,
            workLinkId: query,
            projectId: projectId || currentLoc() || '',
        }, null);
        if (disposed) return;
        if (res.ok && res.data) {
            const info = res.data.link ?? res.data;
            const runId = info.engineeringRunId || info.engineId || '—';
            const wlId = info.workLinkId || info.id || query;
            resolvedLinkId = wlId;
            resolveResult.replaceChildren(makeAlert('ok', '归属工作链路解析成功', `engineeringRunId: ${runId} ↔ workLinkId: ${wlId}${info.title ? ` · ${info.title}` : ''}`));
            paintLinks();
        }
        else {
            const localMatch = links.find(l => l.taskId === query || l.workLinkId === query || l.engineeringRunId === query);
            if (localMatch) {
                resolvedLinkId = localMatch.workLinkId;
                resolveResult.replaceChildren(makeAlert('ok', '已在本地链路列表中定位归属', `engineeringRunId: ${localMatch.engineeringRunId || '—'} ↔ workLinkId: ${localMatch.workLinkId}`));
                paintLinks();
            }
            else {
                resolveResult.replaceChildren(makeAlert(res.unavailable ? 'info' : 'warn',
                    res.unavailable ? '解析接口尚未就绪' : '未找到对应归属链路',
                    res.error || `未匹配到与「${query}」关联的工程工作链路。`));
            }
        }
    }

    const resolveForm = h('form', { class: 'sn-actions-row', onsubmit: e => void resolveLink(e) },
        h('div', { style: 'flex:1 1 260px; min-width:0' }, resolveInput),
        h('button', { type: 'submit', class: 'btn sm primary', 'data-testid': 'worklink-resolve-btn' }, icon('search'), '解析所属工程'));

    const root = h('section', { class: 'sn-root', 'data-sentinel-view': 'worklinks' },
        h('header', { class: `sn-head${compact ? ' is-compact' : ''}` },
            h('div', { class: 'sn-head-copy' },
                h('span', { class: 'sn-kicker' }, 'EXECUTION & AUDIT  /  GOALS & WORK LINKS'),
                h('h1', null, '持续目标与工程工作链路'),
                h('p', { class: 'sn-lead' }, '实时追踪持续目标的生命周期与暂停原因，并清晰展示工程任务对应的 engineeringRunId ↔ workLinkId 归属拓扑。')),
            h('div', { class: 'sn-head-actions' },
                h('button', { type: 'button', class: 'btn sm', 'data-testid': 'worklink-refresh-btn', onclick: () => void loadWorkLinks() }, icon('refresh'), '刷新链路'))),
        noticeSlot,
        metricBar,
        h('section', { class: 'sn-card' },
            h('div', { class: 'sn-card-head' }, h('h3', null, icon('target'), '持续目标运行态')),
            goalsHolder),
        h('section', { class: 'sn-card' },
            h('div', { class: 'sn-card-head' },
                h('h3', null, icon('branch'), '工程工作链路映射（engineeringRunId ↔ workLinkId）'),
                statusLine),
            h('div', { class: 'sn-card-body sn-stack', style: 'border-bottom:1px solid var(--line)' }, resolveForm, resolveResult),
            linksHolder));

    el.replaceChildren(root);
    paintLinks();
    void loadWorkLinks();
    return () => { disposed = true; };
}

// =========================================================================
// 6. 全链哨兵一体化工作台（总控 5 子视图切换）
// =========================================================================

const HUB_TABS = [
    ['traffic', '流量审计', 'pulse'],
    ['mitm', 'MITM 与下游代理', 'link'],
    ['reports', '报告中心', 'file'],
    ['vulns', '漏洞中枢', 'shield-alert'],
    ['worklinks', '目标与工作链路', 'branch'],
];

export function createSentinelHubView(el, { invoke = call, initialTab = 'traffic', projectId = '', onLaunchEngineering = null, getGoals = null, onOpenGoal = null } = {}) {
    let disposed = false;
    let active = HUB_TABS.some(([id]) => id === initialTab) ? initialTab : 'traffic';
    let childDispose = null;

    const tabBtns = new Map();
    const contentHost = h('div', { class: 'sn-stack', 'data-testid': 'sentinel-hub-content' });

    function mountTab(tabId) {
        if (disposed) return;
        active = tabId;
        if (typeof childDispose === 'function') {
            try { childDispose(); } catch { /* ignore cleanup error */ }
            childDispose = null;
        }
        for (const [id, btn] of tabBtns) {
            const on = id === tabId;
            btn.classList.toggle('on', on);
            btn.setAttribute('aria-selected', String(on));
        }
        const holder = h('div');
        contentHost.replaceChildren(holder);
        const common = { invoke, projectId, compact: true };
        if (tabId === 'traffic') childDispose = createTrafficAuditView(holder, common);
        else if (tabId === 'mitm') childDispose = createMitmCenterView(holder, common);
        else if (tabId === 'reports') childDispose = createReportCenterView(holder, { ...common, onLaunchEngineering });
        else if (tabId === 'vulns') childDispose = createVulnHubView(holder, common);
        else childDispose = createWorkLinkGoalView(holder, { ...common, getGoals, onOpenGoal });
    }

    const nav = h('div', { class: 'sn-tabs', role: 'tablist', 'aria-label': '全链哨兵模块切换' },
        ...HUB_TABS.map(([id, label, ic]) => {
            const btn = h('button', {
                type: 'button',
                role: 'tab',
                class: `sn-tab${id === active ? ' on' : ''}`,
                'aria-selected': String(id === active),
                'data-sentinel-tab': id,
                onclick: () => mountTab(id),
            }, icon(ic), label);
            tabBtns.set(id, btn);
            return btn;
        }));

    el.replaceChildren(h('div', { class: 'page-view sn-root', 'data-testid': 'sentinel-hub' },
        h('div', { class: 'sn-head' },
            h('div', { class: 'sn-head-copy' },
                h('span', { class: 'sn-kicker' }, 'FULL-CHAIN SENTINEL  ·  V2.3.7'),
                h('h1', null, '全链哨兵安全工作台'),
                h('p', { class: 'sn-lead' }, '融合透明流量审计、MITM 与下游代理、强制模板 HTML 报告中心、漏洞中枢及工程工作链路。')),
            nav),
        contentHost));

    mountTab(active);
    return () => {
        disposed = true;
        if (typeof childDispose === 'function') {
            try { childDispose(); } catch { /* ignore */ }
            childDispose = null;
        }
    };
}
