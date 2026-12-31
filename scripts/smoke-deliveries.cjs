const assert = require('node:assert/strict');

exports.seed = async home => {
    process.env.SOLO_HOME = home;
    process.env.SOLO_NO_AUDIT = '1';
    const { AgentTeam } = await import('../src/agent-team.js');
    const { SpecContractEngine } = await import('../src/spec-oracle.js');
    const team = new AgentTeam('20261220-102200-ax00', { home });
    const task = (id, title, role, files, blockedBy = [], requiredChecks = []) =>
        ({ id, title, role, files, blockedBy, requiredChecks });
    team.createTeam({ name: 'Atlas · 列表体验升级', goal: '保留筛选位置，让长列表滚动和键盘操作更流畅。', tasks: [
        task('T1', '约定列表数据结构', 'architect', ['src/types.ts']),
        task('T2', '按可见范围渲染列表', 'builder-a', ['src/list.ts', 'test/list.test.ts'], ['T1'], ['test', 'types']),
        task('T3', '切换筛选后恢复阅读位置', 'builder-b', ['src/filters.ts'], ['T1'], ['test']),
        task('T4', '补齐键盘导航', 'builder-b', ['src/keys.ts'], ['T1']),
        task('T5', '检查窄窗口下的焦点顺序', 'tester', [], ['T2']),
        task('T6', '验证超长列表滚动', 'tester', [], ['T2', 'T3']),
        task('T7', '更新快捷键说明', 'architect', ['docs/keys.md'], ['T1']),
        task('T8', '比对两套主题的间距', 'reviewer', [], ['T1']),
    ] });
    function deliver(id, checks, result, review = false) {
        const task = team.getTask(id), specOracle = new SpecContractEngine({ cwd: home });
        const lease = team.beginAssignment(task, 1, task.role, review);
        for (const file of task.files) specOracle.checkFileScope(file);
        for (const check of checks)
            specOracle.recordOracleRun({ command: 'npm run ' + check, check, passed: true });
        team.finishAssignment(lease, { status: 'done', result, agent: { specOracle } });
    }
    deliver('T1', ['types'], '已确定行标识、可见区间和锚点的数据结构。');
    deliver('T2', ['test', 'types', 'lint'], '滚动时仅绘制可见行和上下各 6 行。新增空列表、滚动到底部和快速切换筛选的测试，等待复核后继续验证焦点。', true);
    deliver('T3', ['lint'], '按行标识恢复阅读位置。已检查样式与代码规范。');
    deliver('T4', ['test', 'types'], '支持 Home、End 与方向键，保留原有快捷键。');
    deliver('T7', [], '补齐列表快捷键与滚动说明。');
    team.claimTask('T8', 'reviewer');
    team.failTask('T8', { reason: '缺少高对比度主题样例。' });
};

exports.check = async ({ app, p, action, resize, capture }) => {
    await resize(1440, 880);
    await p.locator('.start-row[data-session]').first().click();
    await p.locator('.ops-cockpit').waitFor();
    await p.locator('.oc-review').click({ timeout: 4000 });
    await p.locator('.tw-delivery').waitFor();
    await p.keyboard.press('Escape');
    await p.locator('.tw-delivery').waitFor({ state: 'detached' });
    await p.keyboard.press('Control+k');
    const search = p.locator('.cc-window input');
    await search.fill('交接复核');
    await p.locator('.cc-window [role=option]').filter({ hasText: '交接复核' }).first().click({ timeout: 3800 });
    await p.locator('.tw-delivery').waitFor({ timeout: 3800 });
    await p.keyboard.press('Escape');
    await p.locator('.tw-delivery').waitFor({ state: 'detached' });
    await p.keyboard.press('Alt+t');
    const tab = name => p.getByRole('tab', { name, exact: true });
    const root = p.locator('.tw-delivery');
    const detail = p.locator('.tw-receipt');
    const note = p.getByRole('textbox', { name: '复核意见' });
    const row = id => root.locator('[data-receipt="' + id + '"]');
    const btn = name => root.getByRole('button', { name, exact: true });
    const noOverflow = async () => {
        const overflow = await p.evaluate(() => [...document.querySelectorAll('.tw-tabs,.tw-body,.tw-delivery,.tw-receipt,.tw-receipt-actions,.tw-delivery-queue,.tw-map,.tw-canvas,.tw-route')]
            .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 2).map(el => el.className));
        assert.deepEqual(overflow, []);
    };
    await tab('任务看板').press('ArrowRight');
    await root.waitFor({ timeout: 5000 });
    assert.equal(await tab('交接复核').getAttribute('aria-selected'), 'true');
    assert.match(await detail.innerText(), /按可见范围渲染列表/);
    assert.match(await detail.innerText(), /test\/list.test.ts/);
    assert.match(await detail.innerText(), /缺少|待复核/);
    assert.equal(await root.locator('[data-receipt]').count(), 6);
    await noOverflow();
    await capture('deliveries');
    await note.fill('保留筛选后的焦点');
    assert.match(await detail.innerText(), /必验 · 测试、类型检查/);
    const map = p.locator('.tw-map');
    const show = id => map.locator('[data-current="' + id + '"]').waitFor({ timeout: 4500 });
    const node = id => map.locator('[data-neighbor="' + id + '"]');
    await btn('协作图').click();
    await show('T2');
    await noOverflow();
    assert.equal(await map.locator('.tw-wires path').count(), 3);
    assert.match(await node('T6').innerText(), /还等 T3/);
    assert.match(await node('T5').innerText(), /通过后解锁/);
    await capture('map');
    await node('T1').click();
    await show('T1');
    await map.getByRole('group', { name: '下游任务' }).waitFor();
    await map.getByRole('button', { name: '下一页' }).click();
    await node('T8').waitFor();
    await map.getByRole('searchbox').fill('test/list.test.ts');
    await show('T2');
    await node('T6').click();
    await show('T6');
    assert.equal(await map.getByRole('searchbox').inputValue(), '');
    await node('T2').press('Enter');
    await show('T2');
    await resize(540, 680);
    await noOverflow();
    await capture('map-540');
    await map.getByRole('button', { name: '返回任务导航' }).click();
    await map.locator('[data-task=T2]').click();
    await map.getByRole('button', { name: '交接复核' }).click();
    await root.waitFor();
    await resize(1440, 880);
    assert.equal(await note.inputValue(), '保留筛选后的焦点');
    await row('T2').press('ArrowDown');
    await detail.getByText('切换筛选后恢复阅读位置', { exact: true }).waitFor();
    assert.equal(await note.inputValue(), '');
    assert.match(await detail.innerText(), /缺少测试/);
    assert.ok(await btn('确认通过').isDisabled());
    await capture('review');
    await note.fill('补测无匹配结果的场景');
    await btn('下一项待复核').click({ timeout: 2200 });
    assert.equal(await note.inputValue(), '保留筛选后的焦点');
    await btn('下一项待复核').click();
    assert.equal(await note.inputValue(), '补测无匹配结果的场景');
    await action('sendMessage', { to: 'captain', content: 'fixture refresh' });
    await p.waitForTimeout(550);
    assert.equal(await note.inputValue(), '补测无匹配结果的场景');
    await row('T2').click();
    assert.equal(await note.inputValue(), '保留筛选后的焦点');
    await detail.locator('[data-upstream="T1"]').click();
    await p.locator('.tw-task[data-task-id=T1].is-highlight').waitFor();
    const task = id => p.locator('.tw-task[data-task-id=' + id + ']');
    await task('T5').getByRole('button', { name: '编辑' }).click();
    const editor = p.locator('.tw-editor');
    await editor.getByLabel('类型检查', { exact: true }).check();
    await editor.getByLabel('构建', { exact: true }).check();
    await capture('required');
    await editor.getByRole('button', { name: '保存任务' }).click();
    await editor.waitFor({ state: 'detached' });
    assert.deepEqual((await action('get')).team.tasks.find(t => t.id === 'T5').requiredChecks, ['types', 'build']);
    await task('T5').locator('.tw-task-id').click();
    await show('T5');
    assert.match(await detail.innerText(), /必验 · 类型检查、构建/);
    await node('T2').click();
    await map.getByRole('button', { name: '定位任务' }).click();
    await task('T2').getByRole('button', { name: '查看交接' }).click();
    await root.waitFor();
    assert.equal(await note.inputValue(), '保留筛选后的焦点');
    await resize(540, 680);
    await noOverflow();
    await capture('deliveries-540');
    await btn('返回交付列表').click();
    await root.getByRole('searchbox').fill('filters.ts');
    assert.equal(await root.locator('[data-receipt]').count(), 1);
    await row('T3').click();
    assert.equal(await btn('下一项待复核').count(), 0);
    await noOverflow();
    await btn('退回修改').click();
    await p.waitForFunction(() => !document.querySelector('[data-receipt=T3]'));
    const afterReturn = (await action('get')).team;
    assert.equal(afterReturn.tasks.find(t => t.id === 'T3').reviewNote, '补测无匹配结果的场景');
    await resize(1400, 880);
    await root.getByRole('searchbox').fill('');
    await row('T2').click();
    await btn('确认通过').click();
    await p.waitForFunction(() => document.querySelector('[data-receipt=T2]')?.textContent.includes('已完成'));
    await p.getByText('T2 已通过，已解锁 T5', { exact: true }).waitFor({ timeout: 2000 });
    const result = (await action('get')).team;
    assert.equal(result.tasks.find(t => t.id === 'T2').reviewNote, '保留筛选后的焦点');
    assert.deepEqual(result.readyTaskIds.sort(), ['T3','T5']);
    await action('dissolve', 'fixture complete');
    await detail.getByText('已解散 · 只读', { exact: false }).last().waitFor({ timeout: 3000 });
    assert.equal(await btn('定位任务').count(), 0);
    await p.keyboard.press('Escape');
    await root.waitFor({ state: 'detached' });
    await checkHeader(app, p);
    console.log('OK: live header, review queue, proof, keyboard, scoped drafts, dependency navigation, approval and return at 540/1400');
};

async function checkHeader(app, p) {
    const data = await p.evaluate(async () => {
        const { sid, state } = (await import('./src/state.js')).currentView();
        return { sid, state: { ...state, teamSummary: { active: true, completed: 3, total: 8, review: 2 },
            cacheSavings: { isDeepSeek: true, totalInputTokens: 1000, hitPct: 70 },
            subagentsSummary: { total: 2, running: 1 } } };
    });
    const send = async seq => {
        await app.evaluate(({ BrowserWindow }, event) => {
            BrowserWindow.getAllWindows()[0].webContents.send('solo:event', event);
        }, { type: 'state', sid: data.sid, state: { ...data.state, fixtureSequence: seq } });
        await p.waitForFunction(async n => (await import('./src/state.js')).currentView().state.fixtureSequence === n,
            seq, { timeout: 3000 });
    };
    await send(1);
    const read = init => p.evaluate(init => {
        const nodes = ['.team-pill', '.cache-pill', '.sc-top-pill'].map(s => document.querySelector(s));
        if (init) window.headerLabels = nodes.map(n => n.lastElementChild);
        return { retained: nodes.every((n, i) => n.lastElementChild === window.headerLabels[i]),
            text: nodes.map(n => n.textContent), title: nodes[0].title };
    }, init);
    const first = await read(true);
    assert.match(first.text[2], /1 运行/);
    await send(2);
    assert.ok((await read(false)).retained, 'repeated states should keep the same visible labels');
    assert.match(first.title, /2 项待复核/);
    data.state.teamSummary.review = 1;
    data.state.subagentsSummary = { total: 2, awaitingUser: 1 };
    await send(3);
    const next = await read(false);
    assert.match(next.title, /1 项待复核/);
    assert.match(next.text[2], /1 个待细化/);
}
