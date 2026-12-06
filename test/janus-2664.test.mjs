// 2.6.64 回归测试：GitHub Releases 官方在线自动更新、API 限流自动降级 latest.json、默认源迁移与设置页官方源按钮
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { OFFICIAL_UPDATE_SOURCE, checkRemoteUpdate, parseUpdateSource } from '../src/updater.js';
import { loadPrefs } from '../desktop/main/store.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

test('2.6.64 parseUpdateSource distinguishes GitHub repo vs explicit latest.json feed URL and exposes fallbackFeedUrl', () => {
    assert.equal(OFFICIAL_UPDATE_SOURCE, 'tools-web/JANUS');

    const gh = parseUpdateSource('tools-web/JANUS');
    assert.equal(gh.kind, 'github');
    assert.equal(gh.repo, 'tools-web/JANUS');
    assert.equal(gh.apiUrl, 'https://api.github.com/repos/tools-web/JANUS/releases/latest');
    assert.equal(gh.fallbackFeedUrl, 'https://github.com/tools-web/JANUS/releases/latest/download/latest.json');

    const directJson = parseUpdateSource('https://github.com/tools-web/JANUS/releases/latest/download/latest.json');
    assert.equal(directJson.kind, 'feed');
    assert.equal(directJson.feedUrl, 'https://github.com/tools-web/JANUS/releases/latest/download/latest.json');
});

test('2.6.64 checkRemoteUpdate automatically falls back to releases/latest/download/latest.json when GitHub API returns 403/429', async () => {
    const fakeSha = crypto.createHash('sha256').update('janus-2.6.64-installer').digest('hex');
    const seen = [];
    const fetchImpl = async (url) => {
        seen.push(url);
        if (url.startsWith('https://api.github.com/')) {
            return { ok: false, status: 403, json: async () => ({ message: 'API rate limit exceeded' }) };
        }
        return {
            ok: true,
            status: 200,
            url: 'https://github.com/tools-web/JANUS/releases/download/v2.6.64/latest.json',
            json: async () => ({
                version: '2.6.64',
                fileName: 'JANUS-Setup.exe',
                url: 'JANUS-Setup.exe',
                sha256: fakeSha,
                size: 180500000,
                publishedAt: '2026-12-06T03:00:00Z',
                notes: '## 2.6.64\n- 支持官方在线更新',
            }),
        };
    };

    const res = await checkRemoteUpdate({ currentVersion: '2.6.63', source: 'tools-web/JANUS', fetchImpl });
    assert.deepEqual(seen, [
        'https://api.github.com/repos/tools-web/JANUS/releases/latest',
        'https://github.com/tools-web/JANUS/releases/latest/download/latest.json',
    ]);
    assert.equal(res.ok, true);
    assert.equal(res.hasUpdate, true);
    assert.equal(res.latestVersion, '2.6.64');
    assert.equal(res.fileName, 'JANUS-Setup.exe');
    assert.equal(res.downloadUrl, 'https://github.com/tools-web/JANUS/releases/download/v2.6.64/JANUS-Setup.exe');
    assert.equal(res.sha256, fakeSha);
    assert.match(res.notes, /支持官方在线更新/);
});

test('2.6.64 loadPrefs defaults updateSource to tools-web/JANUS, migrates legacy empty default, and honors explicit opt-out', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2664-prefs-'));
    try {
        const fresh = loadPrefs(path.join(dir, 'fresh.json'));
        assert.equal(fresh.updateSource, 'tools-web/JANUS');
        assert.equal(fresh.autoCheckUpdate, true);

        const legacyFile = path.join(dir, 'legacy.json');
        fs.writeFileSync(legacyFile, JSON.stringify({ theme: 'dark', updateSource: '' }), 'utf8');
        assert.equal(loadPrefs(legacyFile).updateSource, 'tools-web/JANUS');

        const clearedFile = path.join(dir, 'cleared.json');
        fs.writeFileSync(clearedFile, JSON.stringify({ theme: 'dark', updateSource: '', updateSourceCleared: true }), 'utf8');
        assert.equal(loadPrefs(clearedFile).updateSource, '');

        const customFile = path.join(dir, 'custom.json');
        fs.writeFileSync(customFile, JSON.stringify({ updateSource: 'https://mirror.example.com/janus/latest.json' }), 'utf8');
        assert.equal(loadPrefs(customFile).updateSource, 'https://mirror.example.com/janus/latest.json');
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('2.6.64 settings UI and main process expose official update source and opt-out tracking', () => {
    const settings = read('desktop/renderer/src/settings.js');
    assert.match(settings, /srcInp\.value = 'tools-web\/JANUS'/);
    assert.match(read('desktop/main/main.js'), /next\.updateSourceCleared = !String\(patch\.updateSource \?\? ''\)\.trim\(\)/);
});
