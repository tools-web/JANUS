// The ledger viewer must be usable even when a bundled agent module fails to link.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, dialog } from 'electron';

// Check before loading profiles or any workbench module: the last install may
// have stopped between two file replacements. Never infer success from version.
function incompleteInstall() {
    if (!app.isPackaged || process.platform !== 'win32') return null;
    for (const marker of ['.janus-uninstall-v1', '.janus-upgrade-v1']) {
        try { fs.lstatSync(path.join(path.dirname(process.execPath), marker)); }
        catch (error) { if (error.code === 'ENOENT') continue; }
        return marker;
    }
    return null;
}

const pending = incompleteInstall();
if (pending) {
    if (pending === '.janus-uninstall-v1') {
        dialog.showErrorBox('JANUS 卸载尚未完成',
            '请等待卸载结束。若已中断，请再次运行原目录中的 Uninstall.exe。不要手动删除卸载记录。');
    } else {
        dialog.showErrorBox('JANUS 安装尚未完成',
            '如果正在更新，请等待安装结束。若更新已中断，请用原 Windows 账户重新运行安装器，选择原目录恢复。请勿删除恢复目录或运行旧版卸载程序。');
    }
    app.exit(1);
} else {
    await startDesktop();
}

async function startDesktop() {
    const { configureNativeProfiles } = await import('./local-profile.js');
    configureNativeProfiles(app);
    app.setName('JANUS');

    if (process.argv.includes('--text-chat')) {
        const { openTextChat } = await import('./text-chat-window.js');
        void openTextChat().catch(async () => {
            console.error('[solo] TEXT_CHAT_WINDOW_FAILED');
            (await import('electron')).app.exit(1);
        });
    } else if (process.argv.includes('--review-only')) {
        const { openReviewWindow } = await import('./review-window.js');
        openReviewWindow('');
    } else {
        try {
            await import('./main.js');
        } catch (error) {
            const linkFailure = error?.code === 'ERR_MODULE_NOT_FOUND' ||
                (error instanceof SyntaxError && /has already been declared/i.test(String(error.message)));
            if (!linkFailure) throw error;
            try {
                const home = process.env.SOLO_HOME || path.join(os.homedir(), '.solo');
                fs.mkdirSync(path.join(home, 'logs'), { recursive: true });
                fs.appendFileSync(path.join(home, 'logs', 'bootstrap.log'),
                    '[' + new Date().toISOString() + '] AGENT_RUNTIME_LINK_ERROR\n' + String(error.stack || error) + '\n');
            } catch { /* fallback must not depend on diagnostics */ }
            console.error('[solo] AGENT_RUNTIME_LINK_ERROR');
            const { openReviewWindow } = await import('./review-window.js');
            openReviewWindow('AGENT_RUNTIME_LINK_ERROR');
        }
    }
}
