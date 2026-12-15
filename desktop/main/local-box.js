import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// On Windows a fresh Chromium profile can encrypt before its first Local State
// write. A crash in this interval loses the ability to read a just-saved file
// (electron/electron#55978). Observe file metadata only, never inspect keys.
export async function awaitProfileState(userData, timeout = 15_000) {
    const file = path.join(userData, 'Local State');
    const until = performance.now() + timeout;
    for (;;) {
        try {
            const stat = await fs.lstat(file);
            if (stat.isFile() && stat.size > 0) return;
        } catch (e) {
            if (e.code !== 'ENOENT') throw new Error('无法核对本机加密状态。');
        }
        if (performance.now() >= until) throw new Error('系统尚未完成首次加密设置，内容尚未保存，请稍后重试。');
        await delay(120);
    }
}

// Storage adapters keep their own record formats, validation and error messages.
export function createLocalBox({ storage, userData, platform = process.platform }, unavailable) {
    async function ready() {
        try {
            if (platform === 'linux' && !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']
                .includes(storage.getSelectedStorageBackend?.())) throw unavailable();
            if (await storage.isAsyncEncryptionAvailable()) return;
        } catch { /* No plaintext fallback. */ }
        throw unavailable();
    }
    async function encrypt(plain, maxBytes) {
        await ready();
        let cipher;
        try { cipher = await storage.encryptStringAsync(plain); } catch { throw unavailable(); }
        if (!Buffer.isBuffer(cipher) || !cipher.length || cipher.length >= maxBytes) throw unavailable();
        if (platform === 'win32' && userData) await awaitProfileState(userData);
        return cipher;
    }
    return { ready, encrypt };
}
