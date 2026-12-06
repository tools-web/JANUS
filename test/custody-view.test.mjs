import test from 'node:test';
import assert from 'node:assert/strict';
import { readCustodyView } from '../desktop/renderer/src/custody-view.js';

test('未建账与空账本分别呈现，即使调用复验也不能报通过', async () => {
    for (const [ledgerState, text] of [['missing', '尚未建账'], ['empty', '账本为空']]) {
        for (const verify of [false, true]) {
            const view = await readCustodyView(async (channel, cwd) => {
                assert.equal(channel, verify ? 'forensics.cocVerify' : 'forensics.cocStatus');
                assert.equal(cwd, 'fixture');
                return { ledgerState, ok: false };
            }, 'fixture', verify);
            assert.ok(view.label.includes(text)); assert.notEqual(view.tone, 'ok');
            assert.equal(view.canRegister, true);
        }
    }
});

test('损坏、读失败、IPC 拒绝或空响应不能伪装成空账本或允许登记', async () => {
    for (const verify of [false, true]) {
        for (const [load, expected, detail] of [
            [async () => ({ ledgerState: 'invalid', reason: '格式无效' }), '损坏', '格式无效'],
            [async () => ({ ledgerState: 'unreadable', reason: '无法读取' }), '读取失败', '无法读取'],
            [async () => { throw new Error('unauthorized fixture'); }, '读取失败', 'unauthorized fixture'],
            [async () => null, '读取失败', ''],
        ]) {
            const view = await readCustodyView(load, 'fixture', verify);
            assert.equal(view.tone, 'bad'); assert.equal(view.canRegister, false);
            assert.equal(view.detail, detail); assert.ok(view.label.includes(expected));
        }
    }
});

test('登记不等于通过；只有非空且逐件 VERIFIED 的复验才显示绿色', async () => {
    const show = (data, verify = true) => readCustodyView(async () => ({ ledgerState: 'ready', ...data }), 'fixture', verify);
    assert.notEqual((await show({ exhibits: [{ name: 'example' }] }, false)).tone, 'ok');
    const valid = { ok:true, total:1, verifiedCount:1, results:[{ status:'VERIFIED' }] };
    assert.equal((await show(valid)).tone, 'ok');
    assert.equal((await show({ ...valid, results:[] })).tone, 'bad');
    assert.equal((await show({ ...valid, ok:false, results:[{ status:'TAMPERED' }] })).tone, 'bad');
    assert.equal((await show({ ...valid, results:[{ status:'MISSING' }] })).tone, 'bad');
});