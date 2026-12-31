const assert = require('node:assert/strict');

module.exports = async ({ app, p, resize, capture }) => {
    const measure = process.argv.includes('--measure-studio');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false));
    await resize(1440, 920);
    await p.locator('.start-row[data-session]').first().click();
    await p.locator('.ops-cockpit').waitFor();
    const root = p.locator('.arch-studio'), nodes = root.locator('.as-node');
    if (!measure) {
        await p.keyboard.press('Alt+g');
        await root.waitFor({ timeout: 4500 });
        await root.getByRole('button', { name: '刷新' }).click();
        await p.waitForTimeout(450);
        assert.equal(await nodes.count(), 9);
        assert.equal(await root.locator('.as-spark i').count(), 0);
        assert.match(await root.innerText(), /暂无消耗记录/);
        await p.keyboard.press('Escape');
        await root.waitFor({ state: 'detached' });
    }
    await p.evaluate(async () => {
        const { openArchStudioModal } = await import('./src/arch-studio-modal.js');
        openArchStudioModal({ liveState: { cacheSavings: { hitPct: 61 }, agentOps: {
            branchSearch: { totalBranches: 2, complexity: { score: 42, tier: 'balanced' }, branches: [
                { id: '01', label: '按视口渲染长列表', status: 'verified' }, { id: '02', label: '分批读取与回放', status: 'active' }] },
            specOracle: { revision: 2, oracleTotal: 3, oraclePassed: 3, checkGate: 'passed', repairMultiplier: 1, handoffCount: 2,
                recentChecks: [{ revision: 2, check: 'test', passed: true }, { revision: 2, check: 'types', passed: true },
                    { revision: 1, check: 'lint', passed: true }] },
            flow: { phase: 'verify', totalSteps: 18, verificationGate: 'passed' },
            episodicMemory: { totalEpisodes: 1, recallHits: 1, recent: [{ kind: 'verify_recipe', verifyCmd: 'npm run check' }] },
            spans: { totalSpans: 18, p50Ms: 12, p95Ms: 90 },
            budget: { remainingPct: 72, avgBurnPerTurn: 500, recentTokens: [200, 400, 1000, 400] },
            actionRisk: { grade: 'A_SAFE', tierCounts: { T0_READ: 14, T1_SCOPED_WRITE: 2, T2_EXTERNAL_OR_EXEC: 2, T3_HIGH_BLAST: 0 } },
        } }, onTeam() {}, onAppearance() {} });
    });
    await root.waitFor();
    if (measure) {
        const report = await root.evaluate(el => {
            const samples = [];
            for (let run = -2; run < 15; run++) {
                const t = performance.now();
                for (let i = 0; i < 9; i++) {
                    const j = (i + 1) % 9;
                    el.querySelectorAll('.as-node')[j].click();
                    const now = el.querySelectorAll('.as-node');
                    if (now.length !== 9 || !now[j].matches('.is-selected') || !el.querySelector('.as-inspector').offsetHeight)
                        throw Error('Missing topology or inspector');
                }
                if (run >= 0) samples.push(performance.now() - t);
            }
            return { samples, nodes: 9, p50: [...samples].sort((a, b) => a - b)[7] };
        });
        console.log(JSON.stringify(report));
        return;
    }
    assert.equal(await nodes.count(), 9);
    const chart = root.locator('.as-spark');
    assert.deepEqual(await chart.locator('i').evaluateAll(nodes => nodes.map(n => n.style.height)), ['20%', '40%', '100%', '40%']);
    const original = await chart.elementHandle();
    await nodes.first().press('ArrowDown');
    assert.equal(await nodes.nth(3).getAttribute('aria-pressed'), 'true');
    assert.equal(await nodes.nth(3).evaluate(el => el.matches(':focus')), true);
    assert.match(await root.locator('.as-inspector').innerText(), /验收与交接/);
    assert.match(await root.innerText(), /已过期/);
    const fitsDialog = async () => {
        const clipped = await root.evaluate(el => {
            const dialog = el.closest('[role=dialog]');
            return [dialog, el, ...el.querySelectorAll('.as-card,.as-canvas,.as-node-grid,.as-inspector,.as-quick')]
                .filter(panel => panel.scrollWidth > panel.clientWidth + 2).map(panel => panel.className);
        });
        assert.deepEqual(clipped, []);
    };
    await fitsDialog();
    await capture('studio');
    await resize(540, 720);
    for (let i = 0; i < 9; i++) {
        await nodes.nth(i).click();
        assert.equal(await nodes.nth(i).getAttribute('aria-pressed'), 'true');
        assert.equal(await root.locator('.as-svg path.lit').count() >= 1, true);
    }
    assert.equal(await original.evaluate(el => el.isConnected), true, 'switches must preserve the other four cards');
    await fitsDialog();
    await resize(880, 720);
    await fitsDialog();
    await p.keyboard.press('Escape');
    const cards = await p.evaluate(async () => {
        const { workflowCard } = await import('./src/workflows.js');
        const combinations = [['running', true], ['waiting', true], ['resuming', true], ['completed'], ['error'],
            ['stopped'], ['canceled'], ['paused'], ['interrupted']];
        return combinations.map(([raw, active = false]) => {
            const card = workflowCard({ name: 'fixture', active, index: 1, result: active ? '' : raw, phase: raw,
                steps: [{ kind: 'agent', title: 'plan', status: 'succeeded' }, { kind: 'agent', title: 'task', status: raw }] },
            { running: () => false });
            if (card.querySelector('[data-step-status]')?.dataset.stepStatus !== 'done') throw Error('step status mismatch');
            if (raw !== 'completed' && !card.querySelector('.wf-status-banner')) throw Error('missing state banner');
            return card.dataset.wfState;
        });
    });
    assert.deepEqual(cards, ['running', 'waiting', 'resumed', 'done', 'failed', 'stopped', 'cancelled', 'paused', 'interrupted']);
    console.log('OK: Alt+G, real empty state, exact chart, keyboard, stale checks, stable panels, nine workflow states and 540 px');
};
