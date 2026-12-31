// Optional Electron/Playwright integration check. An isolated fixture profile is
// used for every launch. No real messages, model keys or user preferences.
const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');

const root = path.resolve(__dirname, '..');
const exe = path.resolve(root, '../../JANUS.exe');
const packaged = path.basename(path.dirname(root)) === 'resources' && fs.existsSync(exe);
const theme = process.argv.includes('--dark') ? 'dark' : 'light';
const captures = process.argv.includes('--screenshots');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-ui-'));
const home = path.join(temp, 'home'), project = path.join(temp, 'Atlas');
const env = { SOLO_HOME: home, SOLO_PREVIEW_PROFILE: '1', SOLO_NO_AUDIT: '1' };
for (const [key, value] of Object.entries(process.env)) {
    if (/^(systemroot|windir|path|comspec|home|homedrive|homepath|username|userprofile|temp|tmp|localappdata|appdata|programfiles|programfiles\(x86\)|programdata|pathext|processor_architecture|systemdrive|number_of_processors|display|wayland_display|xdg_runtime_dir)$/i.test(key))
        env[key] = value;
}

function seed() {
    fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
    fs.mkdirSync(project);
    const write = (file, obj) => fs.writeFileSync(path.join(home, file + '.json'), JSON.stringify(obj));
    write('desktop', { theme, homeDir: project, workDomain: 'coding', motion: 'reduced', autoCheckUpdate: false,
        updateSource: '', updateSourceCleared: true, confirmClose: false, web: false, browser: false, defaultMode: 'ask',
        notify: false, forensicsEnvNotified: true });
    write('config', { provider: 'offline', providers: {
        offline: { type: 'openai', baseURL: 'http://127.0.0.1:1/v1', model: 'offline-demo' },
    }, mcpServers: {} });
    const titles = ['优化列表渲染与滚动体验', '把搜索逻辑拆成独立模块', '补齐导出功能的回归用例', '梳理项目结构与依赖关系'];
    titles.forEach((title, i) => {
        const id = '20261220-10220' + i + '-ax0' + i, updated = Date.now() - [4, 48, 173, 1520][i] * 60000;
        const message = (role, text) => ({ role, content: [{ type: 'text', text }], ts: updated });
        write('sessions/' + id, { id, created: updated, updated, cwd: project, title, customTitle: title,
            model: 'offline-demo', workspaceMode: 'work', workDomain: 'coding',
            messages: [message('user', title), message('assistant',
                '## 列表渲染 · 示例任务\n\n先按可见行数取数据，再检查空列表和最后一屏。\n\n' +
                '```js\nexport function visibleRows(rows, start, count) {\n  return rows.slice(start, start + count);\n}\n```\n\n' +
                '右侧可以展开验收记录，核对不同修改的检查结果。这是离线演示数据。')] });
    });
}

async function check() {
    seed();
    const app = await _electron.launch({ executablePath: packaged ? exe : require('electron'), env,
        cwd: project, timeout: 20000, args: [...(packaged ? [] : [root]), '--hidden', ...(captures ? ['--force-device-scale-factor=1', '--disable-lcd-text'] : []), '--disable-background-networking',
            '--disable-component-update', '--disable-features=CalculateNativeWinOcclusion',
            '--user-data-dir=' + path.join(temp, 'chromium')] });
    try {
        const p = await app.firstWindow({ timeout: 10000 }), errors = [];
        p.setDefaultTimeout(15000);
        p.on('pageerror', error => errors.push(error.message));
        // Playwright's screenshot can wait forever for a hidden Chromium frame.
        async function capture(label) {
            const pixels = await app.evaluate(async ({ BrowserWindow }) => {
                const wc = BrowserWindow.getAllWindows()[0].webContents;
                wc.invalidate();
                await new Promise(resolve => setTimeout(resolve, 280));
                const image = await wc.capturePage(undefined, { stayHidden: true, stayAwake: true });
                return image.toPNG({ scaleFactor: 1 }).toString('base64');
            });
            assert.ok(pixels.length > 1000);
            const dir = path.join(root, 'output', 'playwright');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, theme + '-' + label + '.png'), pixels, 'base64');
        }
        await p.waitForSelector('.start-compose');
        const profile = await p.evaluate(async () => (await import('./src/state.js')).S.boot.dataDir);
        assert.equal(path.resolve(profile), path.resolve(home));
        assert.equal(await p.locator('.start-row[data-session]').count(), 4);
        const clipped = await p.evaluate(async () => {
            const { createStudioStatusBar } = await import('./src/studio-statusbar.js');
            const noop = () => {};
            const bar = createStudioStatusBar({ onArch: noop, onTeam: noop, onOps: noop, onAppearance: noop });
            const root = bar.el;
            Object.assign(root.style, { position: 'fixed', top: 0, left: 0 });
            document.body.append(root);
            const view = { state: {
                model: 'long-model-'.repeat(8), cwd: 'D:/Projects/' + '项目'.repeat(40), cacheSavings: { hitPct: 100 },
                flowState: { totalSteps: 7, phase: 'execute' }, agentOps: {
                    budget: { remainingPct: 100 }, branchSearch: { complexity: { tier: 'deep_reasoning' } },
                    actionRisk: { grade: 'B_MODERATE', totalAssessed: 9 },
                    episodicMemory: { totalEpisodes: 1234 }, salience: { savedTokensEst: 125000 },
                },
            } };
            const problems = [];
            bar.update({ view, running: true });
            const budget = () => root.querySelector('.ssb-meter-btn');
            budget().focus();
            bar.update({ view, waiting: true });
            if (document.activeElement !== budget()) problems.push('lost focus');
            bar.update({ view, running: true });
            for (let width = 300; width <= 1500; width += 12) {
                root.style.width = width + 'px';
                const box = root.getBoundingClientRect(), buttons = [...root.querySelectorAll('button')];
                const bounds = buttons.map(b => b.getBoundingClientRect());
                if (box.height > 60 || root.scrollWidth > root.clientWidth + 1 || buttons.length !== 8 ||
                    bounds.some((b, i) => !b.width || b.left < box.left || b.right > box.right ||
                        bounds.slice(i + 1).some(c => b.left < c.right && b.right > c.left && b.top < c.bottom && b.bottom > c.top))) {
                    problems.push([width, box.height, root.scrollWidth]);
                }
            }
            root.remove();
            return problems.slice(0, 12);
        });
        assert.deepEqual(clipped, []);
        // Apply fixture identity before the first compositor resize.
        await p.evaluate(async () => {
            const { S } = await import('./src/state.js');
            S.boot.user = 'Alex';
            const greeting = document.querySelector('.start-head h1');
            greeting.textContent = greeting.textContent.split('，')[0] + '，Alex';
            document.querySelector('.rail-avatar').textContent = 'AL';
            document.querySelector('.start-compose textarea').focus();
        });
        for (const [width, height] of [[1440, 920], [1024, 760], [720, 760], [540, 720], [1280, 850]]) {
            await app.evaluate(({ BrowserWindow }, [w, h]) => {
                const win = BrowserWindow.getAllWindows()[0];
                win.webContents.setBackgroundThrottling(false);
                win.unmaximize();
                win.setMinimumSize(400, 400);
                win.setContentSize(w, h);
            }, [width, height]);
            await p.waitForFunction(w => Math.abs(innerWidth - w) < 4, width, { polling: 50 });
            await p.waitForTimeout(320);
            const measured = await p.evaluate(() => {
                const box = selector => document.querySelector(selector);
                const bounds = selector => box(selector).getBoundingClientRect();
                const overflow = ['.scroller', '.start-inner', '.start-hero-shell', '.start-context', '.start-task-summary',
                    '.start-compose', '.start-actions', '.start-group', '.start-missions'].filter(s => box(s).scrollWidth > box(s).clientWidth + 1);
                return { width: innerWidth, overflow, overviewY: Math.round(bounds('.start-overview').top),
                    composerVisible: bounds('.start-compose').bottom < bounds('.studio-statusbar').top };
            });
            console.log(theme, measured);
            assert.equal(measured.composerVisible, true);
            assert.deepEqual(measured.overflow, []);
            if (captures && [1440, 720].includes(width)) await capture(width);
        }

        const input = p.locator('.start-compose textarea').first(), sample = '整理项目笔记 · draft 📝';
        await input.fill(sample);
        const extra = p.locator('[aria-controls="start-missions"]');
        await extra.click();
        assert.ok(await p.locator('.start-mission').count() > 4);
        await extra.click();
        await input.focus();
        await input.evaluate(el => { el.setSelectionRange(1, 3); window.testEditor = el; });
        await p.locator('.start-expand').click();
        assert.equal(await p.locator('.start-overview').isVisible(), false);
        await p.locator('.start-expand').click();
        for (const label of ['收藏', '推荐', '活跃', '本项目'])
            await p.locator('.start-choices button').filter({ hasText: label }).click();
        assert.ok(await input.evaluate(el => window.testEditor === el && el.selectionStart === 1 && el.selectionEnd === 3));

        async function dismiss(selector) {
            await p.locator(selector).first().waitFor();
            await p.keyboard.press('Escape');
            await p.locator(selector).first().waitFor({ state: 'hidden' });
        }
        for (const [key, selector] of [['Control+k', '.cc-window'], ['F8', '.run-setup'], ['Alt+p', '.studio-popover'],
            ['Alt+g', '.arch-studio'], ['Alt+t', '.tw-tabs'], ['Alt+j', '.tw-tabs']]) {
            await input.focus();
            await p.keyboard.press(key);
            await dismiss(selector);
        }
        await p.locator('.studio-statusbar [data-action=palette]').click();
        await dismiss('.studio-popover');
        for (const metric of await p.locator('.start-metric').all()) {
            const label = await metric.locator('span').innerText();
            await metric.click();
            await p.locator('.ib-tabs [aria-pressed=true]').filter({ hasText: label }).first().waitFor();
            await dismiss('.ib-tabs');
        }
        await p.evaluate(async () => (await import('./src/settings-gateway.js')).openSettings('about'));
        const history = p.locator('.release-history');
        await history.locator('details[open] > div').waitFor({ state: 'attached' });
        assert.equal(await history.locator('details').count(), 8);
        await history.locator('.release-tools button').click();
        await history.locator('progress:not([hidden])').waitFor({ state: 'attached' });
        await history.locator('input').fill('2.57.0');
        await p.waitForFunction(() => document.querySelector('.release-list summary')?.textContent.startsWith('2.57.0'), null, { polling: 50 });
        await history.locator('input').fill('');
        await history.locator(':scope > button').click();
        assert.equal(await history.locator('details').count(), 16);
        await dismiss('.settings-ov');
        assert.equal(await input.inputValue(), sample);
        await p.locator('.start-row[data-session]').first().click();
        await p.locator('.start-workspace').waitFor({ state: 'hidden' });
        await p.locator('.ops-cockpit').waitFor();
        assert.equal(await p.locator('.oc-gate').innerText(), '就绪');
        assert.ok((await p.locator('.oc-grid').innerText()).includes('尚未评估'));
        // Feed only the view model, then exercise the real panel with mouse and keyboard.
        const replay = async gate => {
            await p.evaluate(async gate => {
                const { state } = (await import('./src/state.js')).currentView();
                state.flowState = { verificationGate: gate, totalSteps: 4, stageIndex: 3, phase: 'verify' };
                const passed = gate !== 'failed';
                state.agentOps.specOracle = {
                    revision: gate === 'unverified' ? 3 : 2, oracleTotal: 3, oraclePassed: passed ? 2 : 1,
                    pendingChecks: passed ? 0 : 1, recentChecks: [
                        { check: 'test', at: Date.now(), revision: 2, passed },
                        { check: 'types', at: Date.now() - 6000, revision: 2, passed: true },
                        { check: 'test', at: Date.now() - 30000, revision: 1, passed: false },
                    ],
                };
                document.querySelector('#workspace-panel .panel-head [title="刷新"]').click();
            }, gate);
        };
        const evidence = p.locator('.oc-evidence'), toggle = p.locator('.oc-toggle');
        const rows = p.locator('.oc-history[open] li');
        await replay('failed');
        assert.match(await evidence.innerText(), /1 项待重跑/);
        await evidence.press('Enter');
        await rows.first().waitFor();
        await toggle.click();
        await replay('passed');
        await toggle.click();
        assert.match(await evidence.innerText(), /验收通过/);
        assert.match(await rows.first().textContent(), /测试当前修改通过/);
        assert.match(await rows.last().textContent(), /测试此前版本失败/);
        assert.ok(await rows.evaluateAll(items => items.length === 3 && items.every(el => el.scrollWidth <= el.clientWidth + 1)));
        if (captures) {
            await p.mouse.move(4, 4);
            await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
            await p.waitForFunction(() => innerWidth === 1440, null, { polling: 50 });
            await p.waitForTimeout(380);
            await capture('session');
        }
        await replay('unverified');
        assert.match(await evidence.innerText(), /修改后尚未运行检查/);
        assert.match(await rows.first().textContent(), /测试此前版本/);
        assert.deepEqual(errors, []);
        console.log('OK: layouts, editor, shortcuts, task filters, release history, storage and session');
    } finally {
        const child = app.process();
        await app.close();
        // The process may briefly retain its Chromium profile on Windows.
        if (child.exitCode === null && child.signalCode === null)
            await require('node:events').once(child, 'exit', { signal: AbortSignal.timeout(5000) });
    }
}

check().finally(async () => {
    if (path.dirname(temp) === path.resolve(os.tmpdir()) && path.basename(temp).startsWith('janus-ui-'))
        await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
}).catch(e => { console.error(e); process.exitCode = 1; });
