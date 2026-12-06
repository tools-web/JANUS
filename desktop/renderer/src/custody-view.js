// Desktop view of an integrity check. Registration and hash verification are not equivalent.
export async function readCustodyView(call, cwd, verify = false) {
    let data;
    try {
        data = await call(verify ? 'forensics.cocVerify' : 'forensics.cocStatus', cwd);
    } catch (error) {
        data = { ledgerState: 'unreadable', reason: error?.message || String(error) };
    }

    const state = data?.ledgerState;
    const fail = label => ({
        rows: [], canRegister: false, tone: 'bad', label,
        detail: typeof data?.reason === 'string' ? data.reason : '',
    });
    if (state === 'invalid') return fail('账本损坏，不能核验或登记');
    if (!['ready', 'empty', 'missing'].includes(state)) return fail('账本读取失败，未核验');
    if (state !== 'ready') return {
        rows: [], canRegister: true, tone: '',
        label: state === 'missing' ? '尚未建账，未核验' : '账本为空，未核验', detail: '',
    };

    const rows = verify ? data.results : data.exhibits;
    if (!Array.isArray(rows) || !rows.length) return fail('账本返回数据不完整，未核验');
    if (!verify) return { rows, canRegister: true, tone: '', label: `已登记 ${rows.length} 份检材，本次未核验`, detail: '' };
    const good = data.ok === true && data.total === rows.length && data.verifiedCount === data.total &&
        rows.every(row => row?.status === 'VERIFIED');
    return {
        rows, canRegister: true, tone: good ? 'ok' : 'bad', detail: '',
        label: good ? `全部完整 ✓ (${data.verifiedCount}/${data.total})` :
            `未通过：篡改 ${data.tamperedCount ?? '未知'} / 缺失 ${data.missingCount ?? '未知'}`,
    };
}