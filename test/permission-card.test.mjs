import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Mount the real card code without starting Electron or executing any tools.
const src = readFileSync(new URL('../desktop/renderer/src/main.js', import.meta.url), 'utf8');
const code = src.slice(src.indexOf('const permShownAt ='), src.indexOf('function questionCard('));
function fixture(changes = {}) {
    const req = { pid: 'demo', tool: 'Bash', label: 'echo report', alwaysRule: 'Bash(echo report*)', ...changes };
    const v = { sid: 'session', state: {}, perms: [req] };
    const calls = [], askCards = new Map(), ids = new Map();
    function h(tag, props, ...children) {
        const node = {
            tag, props, children, dataset: {}, isConnected: true,
            addEventListener() {}, focus() {}, setAttribute(name, value) { props[name] = value; },
        };
        if (props?.['data-testid']) ids.set(props['data-testid'], node);
        return node;
    }
    const api = vm.runInNewContext(code + '\n;({permCard,permissionDisplay})', {
        h, askCards, S: {screen: 'session'}, document: {querySelector: () => null}, currentView: () => v,
        act: fn => fn(), icon: () => null, permPreview: display => display,
        call: (...args) => calls.push(args),
    });
    const card = api.permCard(v, req);
    askCards.set('p:session:demo', card);
    return { req, v, card, ids, calls, display: api.permissionDisplay, click: id => ids.get(id).props.onclick() };
}

test('permission cards mask inline assignments before rendering labels, accessibility text, input and session rules', () => {
    const command = 'echo start && export SAMPLE_JOB_TOKEN=fictionalValue && echo report';
    const input = Object.freeze({ command, description: '结果概览' });
    const f = fixture({ label: command, alwaysRule: 'Bash(' + command + ')', input, note: 'pwd=fictionalValue', danger: '--api-key fictionalValue' });
    const markup = JSON.stringify(f.card);
    assert.doesNotMatch(markup, /fictionalValue/);
    assert.match(f.card.props['aria-label'], /SAMPLE_JOB_TOKEN=‹已隐藏› && echo report/);
    assert.match(markup, /执行和规则匹配仍使用原值/);
    f.click('perm-scope-open');
    assert.equal(f.ids.get('perm-scope-rule').children[0], 'Bash(echo start && export SAMPLE_JOB_TOKEN=‹已隐藏› && echo report)');
    assert.equal(f.req.input.command, command);
    assert.equal(f.req.alwaysRule, 'Bash(' + command + ')');
    f.click('perm-scope-confirm');
    assert.deepEqual(f.calls, [['chat.permission', 'session', 'demo', 'always']]);
});

test('the live rule check compares original values even if their displayed copies are identical', () => {
    const f = fixture({alwaysRule: 'Bash(SAMPLE_TOKEN=demo-one)'});
    f.click('perm-scope-open');
    f.req.alwaysRule = 'Bash(SAMPLE_TOKEN=demo-two)';
    f.click('perm-scope-confirm');
    assert.deepEqual(f.calls, []);
});

test('quotes, flags, headers, URL credentials, truncated labels and nested input are redacted without mutating input', () => {
    const { display } = fixture();
    const commands = [
        'task --api-key "fictional phrase" --report',
        '$env:APP_SECRET = \'fictional phrase\'; Show-Report',
        'set "APP_SECRET=fictional phrase" && echo report',
        'task --password="fictional phrase',
        'example -H "Authorization: Bearer fictional" -H "Cookie: sid=fictional; key=fictional"',
        'https://user:fictional@demo.invalid/task?access_token=fictional&view=summary',
    ];
    const input = {
        edits: [{ old_string: 'secret=fictional', new_string: 'password="fictional phrase"' }],
        env: { API_KEY: 'fictional', max_tokens: 200 },
        headers: { Authorization: 'fictional', 'X-Other': 'preserved' },
        argv: ['sample', '--token', 'fictional', '--max-tokens', '42'],
    };
    const before = JSON.stringify(input);
    for (const command of commands) {
        const shown = display({ label: command, input, alwaysRule: command }, 'auth_key=fictional');
        assert.equal(shown.masked, true);
        assert.doesNotMatch(JSON.stringify(shown), /fictional|phrase/);
        assert.equal(shown.input.headers['X-Other'], 'preserved');
        assert.equal(shown.input.env.max_tokens, 200);
        assert.equal(shown.input.argv.at(-1), '42');
    }
    assert.equal(JSON.stringify(input), before);
});

test('ordinary names, punctuation and quoted non-secret options remain legible', () => {
    const { display } = fixture();
    const label = 'report --max-tokens=100 --token-url="demo.invalid" && echo "Basic report"';
    const shown = display({ label, input: { tokenizer: 'name', token_url: 'local' } });
    assert.equal(shown.masked, false);
    assert.equal(shown.label, label);
    assert.equal(shown.input.tokenizer, 'name');
    assert.equal(shown.input.token_url, 'local');
});

test('direct command mode is opt-in per eligible card and sends one reply without a second dialog', () => {
    for (const changes of [{}, {canDirect: false}, {canDirect: 'true'}, {canDirect: true, danger: '需核对'}]) {
        const f = fixture(changes);
        assert.equal(f.ids.has('perm-direct'), false);
        assert.deepEqual(f.calls, []);
    }
    const f = fixture({canDirect: true});
    assert.deepEqual(f.calls, []);
    f.click('perm-direct');
    f.click('perm-direct');
    assert.deepEqual(f.calls, [['chat.permission', 'session', 'demo', 'direct']]);
    assert.equal(f.ids.get('perm-direct').disabled, true);
});

test('an expired command or withdrawn permission cannot enable direct mode', () => {
    for (const invalidate of [
        f => f.v.perms = [], f => f.req.canDirect = false, f => f.req.danger = '重新核对',
        f => f.card.isConnected = false, f => f.v.sid = 'another',
    ]) {
        const f = fixture({canDirect: true});
        invalidate(f);
        f.click('perm-direct');
        assert.deepEqual(f.calls, []);
    }
});
