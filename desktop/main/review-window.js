import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditLedgerDir, listAuditLedgerFiles } from '../../src/audit-ledger.js';
import { createAuditVerifier } from '../../src/audit-verify-async.js';
import { createAuditQuery } from '../../src/audit-query-async.js';
import { createAuditHandoff } from './audit-handoff.js';

export function openReviewWindow(reason) {
    let win, directory = auditLedgerDir(), verifier = createAuditVerifier(undefined, directory), query = createAuditQuery(directory);
    const page = new URL('../renderer/review.html', import.meta.url);
    const version = app.getVersion();
    if (!app.requestSingleInstanceLock()) { app.quit(); return; }
    app.on('second-instance', () => { if (win) {win.restore(); win.show(); win.focus();} });
    app.on('window-all-closed', () => app.quit());
    app.whenReady().then(async () => {
        win = new BrowserWindow({ title: 'JANUS · 行动复核', width: 1080, height: 820, minWidth: 480, minHeight: 400,
            show: false, autoHideMenuBar: true, icon: fileURLToPath(new URL(process.platform === 'win32' ? '../assets/icon.ico' : '../assets/icon.png', import.meta.url)),
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
                preload: fileURLToPath(new URL('../review-preload.cjs', import.meta.url)) } });
        win.removeMenu();
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.webContents.on('will-navigate', e => e.preventDefault());
        const info = () => ({ version, reason, directory });
        const exportCsv = createAuditHandoff(async () => {
            const r = await dialog.showSaveDialog(win, { title: '导出筛选结果', defaultPath: 'solo-review.csv',
                filters: [{ name: 'CSV 表格', extensions: ['csv'] }] });
            return r.canceled ? null : r.filePath;
        }, () => directory);
        const handlers = new Map([
            ['review.info', info],
            ['review.choose', async () => {
                const r = await dialog.showOpenDialog(win, { title: '选择包含 ledger-YYYY-MM.jsonl 的目录', properties: ['openDirectory'] });
                if (r.canceled || !r.filePaths.length) return null;
                const dir = path.resolve(r.filePaths[0]);
                if (!listAuditLedgerFiles({ strict: true, directory: dir }).length) throw new Error('该目录不包含月度审计账本。');
                directory = dir; verifier = createAuditVerifier(undefined, directory); query = createAuditQuery(directory);
                return info();
            }],
            ['audit.query', opts => query(opts)],
            ['audit.verify', () => verifier()],
            ['audit.reviewExport', exportCsv],
            ['audit.openDirectory', () => shell.openPath(directory)],
        ]);
        ipcMain.removeHandler('solo:review');
        ipcMain.handle('solo:review', async (e, method, options) => {
            if (!win || win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== e.sender.mainFrame ||
                e.senderFrame.url !== page.href || !handlers.has(method)) throw new Error('不是受支持的本地复核请求。');
            try { return await handlers.get(method)(options); }
            catch (error) {
                console.error('[solo review]', method, error);
                const codes = { 'review.choose':'AUDIT_SOURCE_INVALID', 'audit.query':'AUDIT_QUERY_FAILED',
                    'audit.verify':'AUDIT_VERIFY_FAILED', 'audit.reviewExport':'AUDIT_EXPORT_FAILED',
                    'audit.openDirectory':'AUDIT_OPEN_FAILED' };
                throw new Error(codes[method] || 'REVIEW_OPERATION_FAILED');
            }
        });
        win.once('closed', () => ipcMain.removeHandler('solo:review'));
        win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); });
        await win.loadURL(page.href);
    }).catch(error => { console.error('[solo] Review window failed:', error); app.exit(1); });
}
