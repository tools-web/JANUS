import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    CookieJar,
    buildAutonomousPlatformPrompt,
    buildChallengeDispatchPrompt,
    crawlCtfPlatform,
    detectCaptchaGate,
    downloadChallengeAttachments,
    normalizePlatformUrl,
    writeTempPlatformCredentials,
} from '../src/ctf-crawler.js';

function startMockServer(handler) {
    return new Promise((resolve) => {
        const srv = http.createServer(handler);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            resolve({
                url: `http://127.0.0.1:${addr.port}`,
                close: () => new Promise(r => srv.close(r)),
            });
        });
    });
}

test('normalizePlatformUrl validates schemes and blocks embedded credentials and metadata IPs', () => {
    assert.equal(normalizePlatformUrl('ctf.example.com').href, 'https://ctf.example.com/');
    assert.equal(normalizePlatformUrl('127.0.0.1:8000').href, 'http://127.0.0.1:8000/');
    assert.throws(() => normalizePlatformUrl('file:///etc/passwd'));
    assert.throws(() => normalizePlatformUrl('https://user:pass@ctf.example.com'));
    assert.throws(() => normalizePlatformUrl('http://169.254.169.254/latest/meta-data/'));
});

test('detectCaptchaGate detects human verification gates without false positives', () => {
    assert.equal(detectCaptchaGate(200, '<form><input name="name"><input type="password" name="password"></form>').captchaRequired, false);
    assert.equal(detectCaptchaGate(200, '<div class="cf-turnstile" data-sitekey="abc"></div>').captchaRequired, true);
    assert.equal(detectCaptchaGate(200, '<input name="captcha_code" placeholder="验证码">').captchaRequired, true);
    assert.equal(detectCaptchaGate(403, 'Just a moment... Checking your browser').captchaRequired, true);
});

test('CookieJar parses Set-Cookie and handles Max-Age=0 deletion', () => {
    const jar = new CookieJar('a=1; b=2');
    assert.equal(jar.toHeader(), 'a=1; b=2');
    jar.captureFromResponse({ headers: { getSetCookie: () => ['session=xyz; HttpOnly; Path=/', 'a=; Max-Age=0'] } });
    assert.equal(jar.toHeader(), 'b=2; session=xyz');
});

test('crawlCtfPlatform logs into CTFd with CSRF nonce, fetches details, and downloads attachments safely', async () => {
    const srv = await startMockServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (req.method === 'GET' && url.pathname === '/login') {
            res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'pre=1; Path=/' });
            res.end('<form method="post"><input type="hidden" name="nonce" value="abc123456789"><input name="name"><input type="password" name="password"></form>');
            return;
        }
        if (req.method === 'POST' && url.pathname === '/login') {
            let body = '';
            req.on('data', c => (body += c));
            req.on('end', () => {
                const p = new URLSearchParams(body);
                if (p.get('name') === 'alice' && p.get('password') === 's3cret' && p.get('nonce') === 'abc123456789') {
                    res.writeHead(302, { Location: '/challenges', 'Set-Cookie': 'session=ctfd_ok; Path=/' });
                    res.end();
                }
                else {
                    res.writeHead(200, { 'Content-Type': 'text/html' });
                    res.end('<div class="alert-danger">Your username or password is incorrect</div>');
                }
            });
            return;
        }
        if (url.pathname === '/challenges') {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<h1>Challenges</h1>');
            return;
        }
        if (url.pathname === '/api/v1/challenges') {
            if (!String(req.headers.cookie || '').includes('session=ctfd_ok')) {
                res.writeHead(403, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                success: true,
                data: [
                    { id: 101, name: 'FogLamp', category: 'Reverse', value: 300, solved_by_me: false },
                    { id: 102, name: 'Warmup', category: 'Web', value: 100, solved_by_me: true },
                ],
            }));
            return;
        }
        if (url.pathname === '/api/v1/challenges/101') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                success: true,
                data: {
                    id: 101,
                    name: 'FogLamp',
                    category: 'Reverse',
                    value: 300,
                    solved_by_me: false,
                    description: '<p>Analyze CAN-FD gateway.</p>',
                    connection_info: 'nc 10.0.0.5 9999',
                    files: ['/files/token123/foglamp.zip'],
                    hints: [{ content: 'Check CMAC key schedule' }],
                },
            }));
            return;
        }
        if (url.pathname === '/api/v1/challenges/102') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                success: true,
                data: { id: 102, name: 'Warmup', category: 'Web', value: 100, solved_by_me: true, description: 'Solved!' },
            }));
            return;
        }
        if (url.pathname === '/files/token123/foglamp.zip') {
            if (!String(req.headers.cookie || '').includes('session=ctfd_ok')) {
                res.writeHead(403);
                res.end('forbidden');
                return;
            }
            res.writeHead(200, {
                'Content-Type': 'application/zip',
                'Content-Disposition': 'attachment; filename="../../foglamp.zip"',
            });
            res.end(Buffer.from('PK\x03\x04FAKEZIP'));
            return;
        }
        res.writeHead(404);
        res.end('not found');
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-ctf-test-'));
    try {
        const res = await crawlCtfPlatform({
            url: srv.url,
            platform: 'auto',
            authMode: 'credentials',
            username: 'alice',
            password: 's3cret',
        });
        assert.equal(res.ok, true);
        assert.equal(res.platform, 'ctfd');
        assert.equal(res.challenges.length, 2);
        const fog = res.challenges.find(c => c.name === 'FogLamp');
        assert.ok(fog);
        assert.equal(fog.category, 'Reverse');
        assert.equal(fog.points, 300);
        assert.equal(fog.solved, false);
        assert.equal(fog.connectionInfo, 'nc 10.0.0.5 9999');
        assert.deepEqual(fog.hints, ['Check CMAC key schedule']);
        assert.equal(fog.files.length, 1);

        const dl = await downloadChallengeAttachments([fog], tmpDir, { cookieHeader: res.cookieHeader });
        assert.equal(dl.errors.length, 0);
        assert.equal(dl.downloaded.length, 1);
        assert.equal(path.basename(dl.downloaded[0].filePath), 'foglamp.zip');
        assert.ok(dl.downloaded[0].filePath.startsWith(path.join(tmpDir, 'ctf_challenges')));
        assert.equal(fs.readFileSync(dl.downloaded[0].filePath, 'utf8'), 'PK\x03\x04FAKEZIP');
    }
    finally {
        await srv.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('crawlCtfPlatform stops cleanly and surfaces captchaRequired when platform has Turnstile/CAPTCHA', async () => {
    const srv = await startMockServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<form><div class="cf-turnstile"></div><input name="name"><input type="password" name="password"></form>');
    });
    try {
        const res = await crawlCtfPlatform({
            url: srv.url,
            platform: 'ctfd',
            authMode: 'credentials',
            username: 'alice',
            password: 'secret',
        });
        assert.equal(res.ok, false);
        assert.equal(res.captchaRequired, true);
        assert.match(res.message, /内置浏览器登录/);
    }
    finally {
        await srv.close();
    }
});

test('buildChallengeDispatchPrompt and buildAutonomousPlatformPrompt format clean instructions without leaking raw passwords', () => {
    const prompt = buildChallengeDispatchPrompt([
        { name: 'BabyHeap', category: 'Pwn', points: 450, connectionInfo: 'nc 1.2.3.4 9000', description: 'Classic heap pwn', localFiles: ['D:\\ctf\\babyheap.zip'] },
    ], { midSession: true, sourceLabel: '手动投放' });
    assert.match(prompt, /保留已有做题进度和已解 Flag/);
    assert.match(prompt, /\[Pwn\] BabyHeap/);
    assert.match(prompt, /nc 1\.2\.3\.4 9000/);

    const credFile = writeTempPlatformCredentials({ url: 'https://ctf.local', username: 'player1', password: 'SUPER_SECRET_PASSWORD_999' });
    try {
        assert.equal(fs.existsSync(credFile), true);
        const autoPrompt = buildAutonomousPlatformPrompt({
            url: 'https://ctf.local',
            platform: 'auto',
            credFilePath: credFile,
            midSession: true,
        });
        assert.match(autoPrompt, /严禁将密码、Cookie 或 Token 明文打印/);
        assert.equal(autoPrompt.includes('SUPER_SECRET_PASSWORD_999'), false);
    }
    finally {
        fs.rmSync(credFile, { force: true });
    }
});
