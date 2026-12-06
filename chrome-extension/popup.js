const $ = id => document.getElementById(id);
function paint(s) {
    const ok = (s.status || '').startsWith('已连接');
    $('dot').className = 'dot' + (ok ? ' on' : '');
    $('stt').textContent = '状态：' + (s.status || '未连接');
}
chrome.storage.local.get(['base', 'token', 'enabled', 'status']).then(s => {
    $('base').value = s.base || 'http://127.0.0.1:8777';
    $('token').value = s.token || '';
    $('enabled').checked = s.enabled !== false && !!s.token;
    paint(s);
});
$('save').onclick = async () => {
    await chrome.storage.local.set({
        base: ($('base').value.trim() || 'http://127.0.0.1:8777').replace(/\/+$/, ''),
        token: $('token').value.trim(),
        enabled: $('enabled').checked,
    });
    $('stt').textContent = '状态：正在连接…';
    // 叫醒后台 service worker 立刻重连
    try { chrome.runtime.sendMessage({ type: 'reconnect' }); } catch { }
    setTimeout(() => chrome.storage.local.get(['status']).then(paint), 1500);
};
chrome.storage.onChanged.addListener((ch) => { if (ch.status) chrome.storage.local.get(['status']).then(paint); });
