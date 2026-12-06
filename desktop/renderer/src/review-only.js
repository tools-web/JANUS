import { call } from './api.js';
import { auditReviewPage } from './audit-review.js';

const root = document.querySelector('#review'), status = document.querySelector('#source-status');
const choose = document.querySelector('#choose');
let dispose;
function mount(info) {
    dispose?.(); root.replaceChildren();
    document.querySelector('#mode').textContent = 'JANUS ' + info.version + ' · 只读复核';
    document.querySelector('#reason').textContent = info.reason
        ? '完整 Agent 未启动（AGENT_RUNTIME_LINK_ERROR）。仍可查阅和交接账本，不会运行工具；技术细节仅写入本地 logs/bootstrap.log。'
        : '独立模式只读取你选定的账本，不启动模型或工具。';
    document.querySelector('#source').textContent = '账本目录：' + info.directory;
    dispose = auditReviewPage(root);
}
choose.onclick = async () => {
    choose.disabled = true; status.textContent = '';
    try { const info = await call('review.choose'); if (info) { mount(info); status.textContent = '已切换账本目录：' + info.directory; } else { status.textContent = '已取消，账本目录未变。'; } }
    catch (e) { status.textContent = '未切换目录：' + e.message; }
    finally { choose.disabled = false; if (!document.activeElement || document.activeElement === document.body) choose.focus(); }
};
try { mount(await call('review.info')); }
catch (e) { status.textContent = '无法打开本地复核：' + e.message; }
