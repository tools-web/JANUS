// Optional Electron/Playwright integration check. An isolated fixture profile is
// used for every launch. No real messages, model keys or user preferences.
const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');

const workspace = path.resolve(__dirname, '..');
const root = path.resolve(process.env.JANUS_SMOKE_APP_ROOT || workspace);
const exe = path.resolve(root, '../../JANUS.exe');
const packaged = path.basename(path.dirname(root)) === 'resources' && fs.existsSync(exe);
if (process.env.JANUS_SMOKE_APP_ROOT && !packaged) throw new Error('Expected an installed resources/app directory');
const theme = process.argv.includes('--dark') ? 'dark' : 'light';
const captures = process.argv.includes('--screenshots');
const measure = process.argv.includes('--measure-board');
const deliveries = process.argv.includes('--deliveries');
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
    fs.mkdirSync(path.join(home, 'trajectories'));
    const write = (file, obj) => fs.writeFileSync(path.join(home, file + '.json'), JSON.stringify(obj));
    write('desktop', { theme, homeDir: project, workDomain: 'coding', motion: 'reduced', autoCheckUpdate: false,
        updateSource: '', updateSourceCleared: true, confirmClose: false, web: false, browser: false, defaultMode: 'ask',
        notify: false, forensicsEnvNotified: true });
    write('config', { provider: 'offline', providers: {
        offline: { type: 'openai', local: false, baseURL: 'http://127.0.0.1:1/v1', model: 'offline-demo' },
    }, mcpServers: {} });
    const titles = ['优化列表渲染与滚动体验', '把搜索逻辑拆成独立模块', '补齐导出功能的回归用例', '梳理项目结构与依赖关系'];
    titles.forEach((title, i) => {
        const id = '20261220-10220' + i + '-ax0' + i, updated = Date.now() - [4, 48, 173, 1520][i] * 60000;
        const events = Array.from({ length: 350 }, (_, n) => JSON.stringify({ seq: n + 1, ts: updated + n,
            type: 'tool.end', actor: 'tester', summary: n === 5 ? 'Check 早期用例' : 'Read 列表用例 ' + n,
            status: n === 5 ? 'error' : 'ok', ms: 8 + n % 10 }));
        fs.writeFileSync(path.join(home, 'trajectories', id + '.jsonl'), events.join('\n') + '\n');
        const message = (role, text) => ({ role, content: [{ type: 'text', text }], ts: updated });
        write('sessions/' + id, { id, created: updated, updated, cwd: project, title, customTitle: title,
            model: 'offline-demo', workspaceMode: 'work', workDomain: 'coding',
            messages: [message('user', title), message('assistant',
                '## 列表渲染 · 示例任务\n\n先按可见行数取数据，再检查空列表和最后一屏。\n\n' +
                '```js\nexport function visibleRows(rows, start, count) {\n  return rows.slice(start, start + count);\n}\n```\n\n' +
                '右侧可以展开验收记录，核对不同修改的检查结果。这是离线演示数据。')] });
    });
}

// Measure the desktop interaction separately from bench-runtime's CPU timings.
// A fixed seed keeps both readings on the same board even when comparing shells.
async function measureBoard(app, page) {
    await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.webContents.setBackgroundThrottling(false);
        win.setContentSize(1400, 880);
    });
    await page.locator('.start-row[data-session]').first().click();
    await page.locator('.start-workspace').waitFor({ state: 'hidden' });
    await page.locator('.ops-cockpit').waitFor();
    await page.waitForTimeout(420);
    return page.evaluate(async () => {
        const { call } = await import('./src/api.js');
        const { currentView } = await import('./src/state.js');
        const { openTeamWorkbenchModal } = await import('./src/team-workbench-modal.js');
        const sid = currentView().sid, samples = [];
        // The old client ignores the extra arguments. Force a full read before measuring each reopen.
        for (let i = -2; i < 9; i++) for (const fresh of [true, false]) {
            const before = performance.now();
            const { team } = await call('team.get', sid, 'board');
            const ipcMs = performance.now() - before;
            if (team?.tasks?.length !== 512 || team.tasks.at(-1).title !== 'Check component 511' ||
                team.stats.ready !== 128 || team.dag.criticalPathDepth !== 4 || document.querySelector('.tw-modal'))
                throw Error('Unexpected board fixture or previous dialog');
            let close;
            const sample = await new Promise((resolve, reject) => {
                const timer = setTimeout(() => { observer.disconnect(); reject(Error('Layout timeout')); }, 6000);
                const observer = new MutationObserver(() => {
                    const card = document.querySelector('.tw-task');
                    if (!card) return;
                    const initialY = card.getBoundingClientRect().top;
                    const layoutMs = performance.now() - start;
                    card.scrollIntoView({ block: 'nearest', behavior: 'instant' });
                    const rect = card.getBoundingClientRect(), locateMs = performance.now() - start;
                    observer.disconnect();
                    clearTimeout(timer);
                    if (!card.textContent.includes('Check component 0') || !rect.height || !rect.width ||
                        rect.top >= innerHeight || rect.bottom <= 0) return reject(Error('Cannot locate first task'));
                    resolve({ fresh, ipcMs, initialY, layoutMs, locateMs, cards: document.querySelectorAll('.tw-task').length,
                        elements: document.querySelectorAll('.tw-modal *').length });
                });
                observer.observe(document.body, { childList: true, subtree: true });
                const start = performance.now();
                close = openTeamWorkbenchModal('board', { sid, fresh });
            });
            if (i >= 0) samples.push(sample);
            close();
            await new Promise(resolve => setTimeout(resolve, 240));
        }
        return { viewport: [innerWidth, innerHeight], samples };
    });
}

async function check() {
    seed();
    if (deliveries) await require('./smoke-deliveries.cjs').seed(home);
    if (measure) {
        process.env.SOLO_HOME = home;
        process.env.SOLO_NO_AUDIT = '1';
        const { AgentTeam } = await import('../src/agent-team.js');
        const tasks = Array.from({ length: 512 }, (_, i) => ({ id: 'T' + i, title: 'Check component ' + i,
            files: ['ui/' + i % 236 + '.js'], blockedBy: i % 4 ? ['T' + (i - 1)] : [] }));
        new AgentTeam('20261220-102200-ax00', { home }).createTeam({ name: 'Atlas', goal: 'Check all components', tasks });
    }
    const app = await _electron.launch({ executablePath: packaged ? exe : require('electron'), env,
        cwd: project, timeout: 20000, args: [...(packaged ? [] : [root]), '--hidden', ...(captures || measure ? ['--force-device-scale-factor=1', '--disable-lcd-text'] : []), '--disable-background-networking',
            '--disable-component-update', '--disable-features=CalculateNativeWinOcclusion',
            '--user-data-dir=' + path.join(temp, 'chromium')] });
    try {
        const p = await app.firstWindow({ timeout: 10000 }), errors = [];
        p.setDefaultTimeout(15000);
        p.on('pageerror', error => errors.push(error.message));
        // Playwright's screenshot can wait forever for a hidden Chromium frame.
        async function capture(label) {
            const hasFixtureIdentity = await p.evaluate(() => document.querySelector('.rail-avatar')?.textContent === 'AL');
            assert.ok(hasFixtureIdentity, 'Never capture the system account');
            await p.waitForTimeout(180);
            const pixels = await app.evaluate(async ({ BrowserWindow }) => {
                const wc = BrowserWindow.getAllWindows()[0].webContents;
                wc.setBackgroundThrottling(false);
                const grab = () => wc.capturePage(undefined, { stayHidden: true, stayAwake: true });
                // Hidden windows may serve the previous frame on the first request.
                await grab();
                wc.invalidate();
                await new Promise(resolve => setTimeout(resolve, 320));
                const image = await grab();
                return image.toPNG({ scaleFactor: 1 }).toString('base64');
            });
            assert.ok(pixels.length > 1000);
            const dir = path.join(workspace, 'output', 'playwright');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, theme + '-' + label + '.png'), pixels, 'base64');
        }
        await p.waitForSelector('.start-compose');
        const profile = await p.evaluate(async () => (await import('./src/state.js')).S.boot.dataDir);
        assert.equal(path.resolve(profile), path.resolve(home));
        assert.equal(await p.locator('.start-row[data-session]').count(), 4);
        // Apply fixture identity before the first compositor resize.
        await p.evaluate(async () => {
            const { S } = await import('./src/state.js');
            S.boot.user = 'Alex';
            const greeting = document.querySelector('.start-head h1');
            greeting.textContent = greeting.textContent.split('，')[0] + '，Alex';
            document.querySelector('.rail-avatar').textContent = 'AL';
            document.querySelector('.start-compose textarea').focus();
        });
        await app.evaluate(({ BrowserWindow }) => {
            const win = BrowserWindow.getAllWindows()[0];
            win.webContents.setBackgroundThrottling(false);
            win.unmaximize();
            win.setMinimumSize(400, 400);
        });
        const palette = await p.evaluate(() => {
            const root = document.documentElement, initial = root.dataset.dark;
            const bg = () => getComputedStyle(root).getPropertyValue('--bg').trim();
            const actual = bg();
            root.dataset.dark = '0';
            const light = bg();
            root.dataset.dark = '1';
            const dark = bg();
            root.dataset.dark = initial;
            return { initial, actual, light, dark, media: matchMedia('(prefers-color-scheme: dark)').matches };
        });
        assert.equal(palette.initial, theme === 'dark' ? '1' : '0');
        assert.notEqual(palette.light, palette.dark, JSON.stringify(palette));
        assert.equal(palette.actual, palette[theme]);
        assert.equal(palette.dark, '#090b12', JSON.stringify(palette));
        if (process.argv.includes('--theme')) { console.log(palette); return; }
        if (measure) {
            const report = await measureBoard(app, p);
            assert.deepEqual(errors, []);
            console.log(JSON.stringify(report));
            return;
        }
        const action = (name, ...args) => p.evaluate(async ([name, args]) => {
            const { call } = await import('./src/api.js');
            const { currentView } = await import('./src/state.js');
            return call('team.' + name, currentView().sid, ...args);
        }, [name, args]);
        const resize = async (w, h) => {
            await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h]);
            await p.waitForFunction(w => Math.abs(innerWidth - w) < 4, w, { polling: 50 });
            await p.waitForTimeout(360);
        };
        if (process.argv.includes('--studio') || process.argv.includes('--measure-studio')) {
            await require('./smoke-studio.cjs')({ app, p, resize, capture: captures ? capture : async () => {} });
            assert.deepEqual(errors, []);
            return;
        }
        if (deliveries) {
            await require('./smoke-deliveries.cjs').check({ app, p, action, resize, capture: captures ? capture : async () => {} });
            assert.deepEqual(errors, []);
            return;
        }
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
        for (const [width, height] of [[1440, 920], [1024, 760], [720, 760], [540, 720], [1280, 850]]) {
            await resize(width, height);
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
        assert.ok((await history.locator('summary').first().textContent()).startsWith(require('../package.json').version));
        await history.locator('input').fill('v2.57.0');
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
                    staleChecks: gate === 'unverified' ? 2 : 0,
                    passedChecks: gate === 'passed' ? ['types', 'test'] : gate === 'failed' ? ['types'] : [],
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
        assert.match(await p.locator('.oc-history').innerText(), /当前通过.*类型检查.*测试/);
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
        assert.match(await evidence.innerText(), /2 项结果已过期/);
        assert.doesNotMatch(await p.locator('.oc-history').innerText(), /当前通过/);
        assert.match(await rows.first().textContent(), /测试此前版本/);
        if (process.argv.includes('--checks')) {
            assert.deepEqual(errors, []);
            console.log('OK: verification history, passing categories, stale checks and keyboard navigation');
            return;
        }
        const task = (id, title, role, file, blockedBy = [], priority = 'normal') =>
            ({ id, title, role, files: file ? [file] : [], blockedBy, priority });
        const board = {
            name: 'Atlas · 列表体验升级', goal: '让长列表滚动更流畅，切换筛选条件后保留阅读位置，并验证键盘操作。',
            tasks: [
                task('T1', '约定列表数据结构', 'architect', 'src/types.ts'),
                task('T2', '按可见范围渲染列表', 'builder-a', 'src/list.ts', ['T1'], 'high'),
                task('T3', '恢复滚动位置', 'builder-b', 'src/list.ts', ['T1']),
                task('T4', '补齐键盘导航', 'builder-b', 'src/keys.ts', ['T1']),
                task('T5', '验证空列表与最后一屏', 'tester', 'test/list.ts', ['T2', 'T3']),
                task('T6', '更新使用说明', 'builder-a', 'docs/list.md'),
                task('T7', '检查筛选项对比度', 'reviewer', 'src/theme.css', ['T1']),
                task('T8', '复核长列表交互', 'reviewer', '', ['T4', 'T5']),
            ],
        };
        await p.keyboard.press('Alt+t');
        await p.locator('.tw-presets .tw-preset-card').first().waitFor();
        await dismiss('.tw-tabs');
        await action('create', board);
        await action('completeTask', 'T1', { summary: '数据结构已确认', deliverables: ['src/types.ts'] });
        await action('claimTask', 'T4', 'builder-b', 1);
        await action('claimTask', 'T7', 'reviewer', 1);
        await action('submitReview', 'T7', { summary: '已检查两种主题，等待独立复核。', reviewer: 'architect' });
        await p.keyboard.press('Alt+t');
        await p.locator('.tw-task[data-task-id="T2"]').waitFor();
        await resize(1400, 880);
        if (captures) await capture('team');
        const boardButton = name => p.locator('.tw-body').getByRole('button', { name, exact: true });
        const card = id => p.locator('.tw-task[data-task-id="' + id + '"]');
        assert.equal(await boardButton('派发 2 项').count(), 1);
        const noClipping = async () => {
            const clipped = await p.evaluate(() => [...document.querySelectorAll(
                '.tw-tabs,.tw-body,.tw-kanban,.tw-col,.tw-overview,.tw-tools,.tw-filters,.tw-task,.tw-task-actions,.tw-editor,' +
                '.tw-roster,.tw-member,.tw-settings,.tw-form-row,.tw-event-row,.tw-kpis,.tw-timeline,.tw-ev'
            )].filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.className));
            assert.deepEqual(clipped, []);
        };
        await noClipping();
        await p.locator('.tw-chip[data-filter=delayed]').click();
        assert.equal(await p.locator('.tw-task').count(), 1);
        await card('T3').locator('.tw-wait').click();
        assert.ok(await card('T2').evaluate(el => el.matches('.is-highlight:focus')));
        const search = p.locator('.tw-search input');
        await search.fill('list.ts 恢复');
        assert.equal(await p.locator('.tw-task').count(), 1);
        await card('T3').locator('.tw-dep').click();
        assert.equal(await search.inputValue(), '');
        await p.locator('.tw-dag-node[data-node=T6]').click();
        await card('T6').getByRole('button', { name: '编辑' }).click();
        const title = p.locator('.tw-editor input').first();
        const revised = '修订使用说明';
        await title.fill(revised);
        await title.evaluate(el => el.setSelectionRange(1, 3));
        await title.dispatchEvent('compositionstart');
        await action('addTask', task('T9', '整理发布清单', 'tester', 'docs/release.md'));
        await p.waitForTimeout(400);
        assert.equal(await card('T9').count(), 0);
        await title.dispatchEvent('compositionend');
        await card('T9').waitFor({ state: 'attached' });
        assert.ok(await title.evaluate(el => el === document.activeElement && el.selectionStart === 1 && el.selectionEnd === 3));
        assert.equal(await title.inputValue(), revised);
        await boardButton('保存任务').click();
        await card('T6').getByText(revised).waitFor();
        assert.equal((await action('get')).team.tasks.find(t => t.id === 'T6').version, 2);
        await card('T6').getByRole('button', { name: '编辑' }).click();
        await title.fill('我的草稿');
        await action('updateTask', 'T6', { description: '更新后的交付条件' }, 2);
        await p.locator('.tw-conflict-note').filter({ hasText: '已更新至 v3' }).waitFor();
        assert.ok(await boardButton('保存任务').isDisabled());
        assert.equal(await title.inputValue(), '我的草稿');
        await boardButton('取消').click();
        await card('T6').getByRole('button', { name: '删除' }).click();
        const confirm = p.getByRole('dialog', { name: '删除任务 T6' });
        await confirm.waitFor();
        await p.keyboard.press('Escape');
        await confirm.waitFor({ state: 'hidden' });
        await card('T6').waitFor();
        await p.locator('.tw-tab').first().press('ArrowRight');
        await p.getByRole('tab', { name: '交接复核' }).press('ArrowRight');
        const mail = p.locator('[name=mail]');
        await mail.fill('请先核对列表边界。');
        await action('sendMessage', { from: 'tester', to: 'captain', content: '已核对最后一屏' });
        await p.locator('.tw-msg').getByText('已核对最后一屏').waitFor();
        assert.equal(await mail.inputValue(), '请先核对列表边界。');
        const effort = p.locator('[data-focus=effort-builder-a]');
        await effort.selectOption('xhigh');
        await boardButton('新增队员').click();
        await p.locator('[name=memberName]').fill('列表测试员');
        await boardButton('加入花名册').click();
        await p.locator('.tw-member-name').getByText('列表测试员').waitFor();
        assert.equal((await action('get')).team.members.find(m => m.id === 'builder-a').effort, 'xhigh');
        assert.equal(await mail.inputValue(), '请先核对列表边界。');
        await mail.press('Enter');
        await p.locator('.tw-msg').getByText('请先核对列表边界。').waitFor();
        assert.equal(await mail.inputValue(), '');
        await noClipping();
        if (captures) { await p.locator('.toast').last().waitFor({ state: 'detached' }); await resize(1390, 880); await capture('roster'); }
        await p.getByRole('tab', { name: '队员与邮箱' }).press('ArrowRight');
        const firstSeq = p.locator('.tw-ev-seq').first();
        await firstSeq.waitFor();
        const latest = Number((await firstSeq.innerText()).slice(1));
        assert.ok(latest >= 350);
        assert.equal(await p.locator('.tw-ev').count(), 160);
        if (captures) { await resize(1400, 880); await capture('trajectory'); }
        await boardButton('较早').click();
        await boardButton('回到最新').waitFor();
        assert.equal(await firstSeq.innerText(), '#' + (latest - 160));
        await action('sendMessage', { from: 'tester', to: 'captain', content: '已完成' });
        await boardButton('较早').click();
        await boardButton('较新').waitFor();
        assert.equal(await firstSeq.innerText(), '#' + (latest - 320));
        await boardButton('回到最新').click();
        await boardButton('回到最新').waitFor({ state: 'hidden' });
        await boardButton('仅错误').click();
        await p.locator('.tw-ev-sum').getByText('Check 早期用例').waitFor();
        assert.equal(await p.locator('.tw-ev').count(), 1);
        await boardButton('全部').click();
        const query = p.getByRole('searchbox', { name: '搜索轨迹' });
        await query.fill('列表用例 349');
        await p.locator('.tw-ev-sum').getByText('Read 列表用例 349').waitFor();
        await p.waitForFunction(() => document.querySelectorAll('.tw-ev').length === 1);
        assert.equal(await firstSeq.innerText(), '#350');
        await resize(540, 680);
        await noClipping();
        await p.getByRole('tab', { name: '队员与邮箱' }).click();
        await effort.waitFor();
        assert.equal(await effort.inputValue(), 'xhigh');
        await noClipping();
        await resize(1400, 880);
        await p.locator('.tw-tab').first().click();
        await card('T6').waitFor();
        for (const [w, h] of [[720, 760], [540, 680]]) {
            await resize(w, h);
            await noClipping();
            assert.equal(await p.locator('.tw-dag-waves').count(), 0);
            if (captures) await capture('team-' + w);
        }
        await boardButton('新增任务').click();
        await title.fill('保存说明');
        await noClipping();
        await boardButton('取消').click();
        await action('create', { ...board, tasks: Array.from({ length: 512 }, (_, i) =>
            task('N' + i, '列表组件 ' + i, 'builder-a', 'src/path/' + i + '.js', i % 4 ? ['N' + (i - 1)] : [])) });
        await card('N0').waitFor({ state: 'attached' });
        assert.equal(await p.locator('.tw-task').count(), 8);
        await search.fill('N511');
        await card('N511').waitFor();
        await card('N511').locator('.tw-dep').click();
        assert.ok(await card('N510').evaluate(el => el.matches('.is-highlight:focus')));
        await noClipping();
        await dismiss('.tw-tabs');
        console.log('OK: live team board, keyboard, file conflicts, drafts, 512 tasks and narrow layouts');
        // Exercise delayed IPC completions without launching a model or a real teammate.
        const drawer = await p.evaluate(async () => {
            const { SubagentChatDrawer } = await import('./src/subagent-chat.js');
            const reply = Promise.withResolvers(), late = Promise.withResolvers();
            const peers = ['A', 'B'].map(id => ({ id, type: 'worker', status: 'running', description: '组件 ' + id }));
            const history = id => ({ meta: peers.find(p => p.id === id),
                items: [{ id: 'reply', kind: 'assistant', text: '组件 ' + id, ts: Date.now() }] });
            const ui = new SubagentChatDrawer({}, async (method, sid, id) => {
                if (method === 'subagent.list') return peers;
                if (method === 'subagent.history') return id === 'late' ? late.promise : history(id);
                if (method === 'subagent.send') return reply.promise;
                throw Error('Unexpected request: ' + method);
            });
            const type = value => {
                ui.inputEl.value = value;
                ui.inputEl.dispatchEvent(new Event('input'));
            };
            await ui.open('demo', 'A');
            type('第一条');
            const sending = ui.submit();
            type('第二条');
            ui.inputEl.setSelectionRange(0, 2);
            const old = ui.select('late');
            await ui.select('B');
            type('B 的草稿');
            late.resolve(history('A'));
            reply.resolve({ agentId: 'A', mode: 'resumed' });
            await Promise.all([old, sending]);
            const result = [ui.activeId, ui.inputEl.value];
            const tab = ui.tabsEl.firstElementChild;
            for (let i = 0; i < 100; i++) {
                for (const agentId of ['A', 'B'])
                    ui.onEvent({ sid: 'demo', kind: 'delta', itemId: 'reply', agentId, delta: '.' });
            }
            await new Promise(requestAnimationFrame);
            result.push(ui.tabsEl.firstElementChild === tab, ui.streamEl.textContent.includes('.'.repeat(100)));
            await ui.select('A');
            result.push(ui.inputEl.value, ui.inputEl.selectionEnd);
            ui.close();
            ui.backdrop.remove();
            return result;
        });
        assert.deepEqual(drawer, ['B', 'B 的草稿', true, true, '第二条', 2]);
        await p.evaluate(async () => (await import('./src/settings-gateway.js')).openSettings('mcp'));
        const github = p.locator('.mcp-github');
        await github.locator('input').fill('invalid');
        await github.locator('button[type=submit]').click();
        await github.getByText(/填写 GitHub 仓库名/).waitFor();
        await dismiss('.settings-ov');
        await p.evaluate(async () => (await import('./src/settings-gateway.js')).openSettings('mcp'));
        await p.locator('.mcp-switch [data-v=market]').click();
        const catalog = p.locator('.mcp-market');
        assert.ok(await catalog.locator('.mcard').count() >= 10);
        for (const w of [540, 1400]) {
            await resize(w, w === 540 ? 720 : 925);
            for (const part of [catalog, github])
                assert.ok(await part.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        }
        if (captures) await capture('plugins');
        const lookup = catalog.getByRole('button', { name: '联网查找' });
        assert.ok(await lookup.isDisabled());
        await catalog.getByRole('searchbox').fill('bad/input');
        await lookup.click();
        await catalog.getByText(/公开插件名/).waitFor();
        await catalog.getByRole('searchbox').fill('Microsoft');
        assert.equal(await catalog.locator('.mcard').count(), 1);
        await catalog.locator('select').selectOption('本机');
        assert.equal(await catalog.locator('.mcard').count(), 0);
        await p.getByRole('button', { name: '导入 JSON' }).click();
        const config = { mcpServers: { guide: { url: 'https://docs.example.org/mcp' } } };
        await p.locator('.dialog textarea').fill(JSON.stringify(config));
        await p.locator('.dialog').getByText('预览', { exact: true }).click();
        await p.locator('.mcp-preview code').filter({ hasText: config.mcpServers.guide.url }).waitFor();
        await p.getByRole('button', { name: '导入并停用' }).click();
        await p.locator('.mcp-server-row').filter({ hasText: 'guide' }).filter({ hasText: '远程' }).getByText('已停用').waitFor();
        const stored = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
        assert.deepEqual(stored.mcpServers.guide, { type: 'http', url: config.mcpServers.guide.url, disabled: true });
        await dismiss('.settings-ov');
        console.log('OK: GitHub validation, catalog filters, disabled import and narrow settings');
        // Fake only the public catalog and files, inside this test process. Do not use gh or accounts.
        await app.evaluate(() => {
            const original = globalThis.fetch;
            globalThis.restoreCatalogFetch = () => { globalThis.fetch = original; delete globalThis.restoreCatalogFetch; };
            globalThis.fetch = async url => {
                const sha = 'a'.repeat(40);
                if (url === 'https://api.github.com/repos/demo/guide/commits/main') return Response.json({ sha });
                if (url === 'https://api.github.com/repos/demo/guide/git/trees/' + sha + '?recursive=1')
                    return Response.json({ tree: Array.from({ length: 60 }, (_, i) =>
                        ({ path: 'skills/lesson-' + i + '/SKILL.md', type: 'blob', size: 100 })) });
                if (url === 'https://raw.githubusercontent.com/demo/guide/' + sha + '/skills/lesson-59/SKILL.md')
                    return new Response('---\nname: lesson-59\ndisable-model-invocation: true\n---\nCheck the local example.');
                throw Error('Unexpected network request in the skills fixture');
            };
        });
        await p.evaluate(async () => (await import('./src/settings-gateway.js')).openSettings('skills'));
        await p.getByRole('button', { name: '从 GitHub 安装' }).click();
        const picker = p.locator('.sk-import');
        const url = picker.getByRole('textbox', { name: 'GitHub 技能链接' });
        await picker.getByRole('button', { name: 'pstack' }).click();
        assert.equal(await url.inputValue(), 'https://github.com/backnotprop/pstack/tree/main/skills');
        assert.equal(await picker.getByRole('checkbox', { name: '使用本机 gh' }).isChecked(), false);
        await url.fill('https://github.com/demo/guide/tree/main/skills');
        await url.press('Enter');
        const lookupSkill = picker.getByRole('searchbox');
        await lookupSkill.fill('lesson-59');
        await picker.getByRole('checkbox', { name: 'skills/lesson-59' }).check();
        await lookupSkill.fill('lesson-7');
        await picker.getByText(/列表外 1 项/).waitFor();
        await resize(540, 720);
        assert.ok(await picker.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        for (const accept of [false, true]) {
            await picker.getByRole('button', { name: '预览安装' }).click();
            const review = p.locator('.sk-import-review');
            await review.getByText(/仅手动/).waitFor();
            assert.equal(await p.evaluate(() => document.activeElement.textContent), '取消');
            assert.ok(!fs.existsSync(path.join(home, 'skills', 'lesson-59')));
            if (accept) await review.getByRole('button', { name: '确认安装' }).click();
            else await p.keyboard.press('Escape');
            await review.waitFor({ state: 'hidden' });
        }
        await p.locator('.skill-library > .sk-tools input').fill('lesson-59');
        await p.locator('.sk-item[data-key="skills:lesson-59"]').getByText('仅手动').waitFor();
        await app.evaluate(() => globalThis.restoreCatalogFetch());
        await dismiss('.settings-ov');
        console.log('OK: 60-skill directory, explicit selection, cancel and manual-only import');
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
