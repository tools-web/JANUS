import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { makeBrowserTool } from '../desktop/main/browser.js';

// Inject a synthetic renderer through the existing BrowserWindow hook.
// Reading an editable value or an unsanitized subtree fails the fixture.
const text = value => ({ nodeType:3, nodeValue:value });
function node(tag, attrs = {}, ...children) {
    const el = {
        nodeType:1, localName:tag, tagName:tag.toUpperCase(), childNodes:children, attrs:{...attrs},
        type:attrs.type?.toLowerCase(), checked:!!attrs.checked, disabled:!!attrs.disabled,
        get value() { throw Error('snapshot read a form value'); },
        get innerText() { throw Error('snapshot read unfiltered text'); },
        getAttribute:k=>el.attrs[k] ?? null, hasAttribute:k=>Object.hasOwn(el.attrs,k),
        setAttribute:(k,v)=>{el.attrs[k]=v;}, removeAttribute:k=>{delete el.attrs[k];},
        getBoundingClientRect:()=>({width:150,height:30}),
        matches(selector) {
            if (['input','textarea','select'].includes(tag) || attrs.contenteditable === 'true' ||
                ['textbox','searchbox','combobox','spinbutton'].includes(attrs.role)) return true;
            return (tag === 'button' && selector.split(',').includes('button')) ||
                (tag === 'a' && selector.includes('a[href]'));
        },
        querySelectorAll() {
            return children.flatMap(c => c.nodeType === 1 ? [c, ...c.querySelectorAll('*')] : []);
        },
    };
    for (const child of children) child.parentElement = el;
    return el;
}

function fixture(...children) {
    const location = { href:'https://example.invalid/receipt?session=PRIVATE_QUERY#PRIVATE_HASH' };
    const body = node('body',{},...children);
    const f = { events:new Map(), calls:[], location, fallback:false };
    const document = {
        body, title:'示例 · OTP: 704512', baseURI:location.href, documentElement:{scrollHeight:42},
        querySelectorAll:()=>[body,...body.querySelectorAll('*')],
    };
    const sandbox = { document, location, URL, scrollY:0, innerHeight:600,
        getComputedStyle:el=>({display:el.localName==='div'?'block':'inline',...el.style}) };
    class MockWindow {
        webContents = {
            setWindowOpenHandler(){}, stop(){}, on:(kind,fn)=>f.events.set(kind,fn),
            getURL:()=>location.href, getTitle:()=>document.title, isLoading:()=>false,
            loadURL:async url=>{ location.href=url; f.load?.(); },
            executeJavaScript:async code=>{
                f.calls.push(code);
                if (f.fallback) throw Error('renderer unavailable');
                const result = runInNewContext(code,sandbox,{timeout:1000});
                if (result?.elements) f.lastSnapshot=result;
                return result;
            },
        };
        setMenuBarVisibility() {} on() {} isDestroyed(){ return false; } destroy() {}
    }
    f.tool=makeBrowserTool({BrowserWindow:MockWindow,visible:()=>false,title:()=>'fixture'});
    f.run=(action,options={})=>f.tool.run({action,...options});
    return f;
}

test('ordinary field labels and references survive while values and editor subtrees stay out of snapshots',async()=>{
    const field=node('input',{'aria-label':'搜索'});
    const rich=node('div',{contenteditable:'true'},text('PRIVATE_EDITOR'),node('button',{},text('PRIVATE_INNER_BUTTON')));
    const dropdown=node('select',{'aria-label':'选择'},node('option',{},text('PRIVATE_CHOICE')));
    dropdown.options=[{get value(){throw Error('read an option');}}];
    const f=fixture(node('div',{},text('欢迎使用')),field,dropdown,rich,
        node('textarea',{placeholder:'备注'},text('PRIVATE_DEFAULT')),
        node('div',{role:'textbox'},text('PRIVATE_CUSTOM')),
        node('input',{type:'checkbox',checked:true}),node('button',{},text('继续')));
    const result=await f.run('snapshot');
    assert.ok(f.lastSnapshot);
    assert.doesNotMatch(JSON.stringify(f.lastSnapshot),/PRIVATE_|value=|selected=/);
    assert.match(result.content,/欢迎使用/);
    assert.match(result.content,/\[1\] input "搜索"/);
    assert.match(result.content,/备注/);
    assert.match(result.content,/\(checked\)/);
    assert.match(result.content,/继续/);
    assert.equal(field.attrs['data-solo-ref'],'1');
    assert.equal(rich.childNodes[1].attrs['data-solo-ref'],undefined);
    assert.equal(rich.childNodes[0].nodeValue,'PRIVATE_EDITOR');
});

test('password and OTP fields, code wrappers, composite labels and open shadow DOM are protected',async()=>{
    const host=node('custom-element');
    host.shadowRoot=node('shadow',{},node('input',{autocomplete:'one-time-code',placeholder:'PRIVATE_OTP'}),
        node('button',{},text('完成'),node('textarea',{},text('PRIVATE_NESTED'))));
    const f=fixture(host,node('input',{type:'PASSWORD',title:'PRIVATE_PASS'}),
        node('input',{autocomplete:'new-password','aria-label':'PRIVATE_NEW'}),
        node('div',{class:'otp-digits'},node('span',{},text('PRIVATE_DIGITS'))),
        node('div',{},text('验证码为 381 294')),node('div',{},text('订单编号 120935')),
        node('span',{'aria-hidden':'true'},text('PRIVATE_HIDDEN')));
    const {content}=await f.run('snapshot');
    assert.ok(f.lastSnapshot);
    assert.doesNotMatch(JSON.stringify(f.lastSnapshot),/PRIVATE_|704512|381|294/);
    assert.match(content,/密码框/);
    assert.match(content,/验证码/);
    assert.match(content,/完成/);
    assert.match(content,/订单编号 120935/);
    assert.equal(host.shadowRoot.childNodes[0].attrs['data-solo-ref'],'1');
    assert.equal((await f.run('snapshot')).content,content);
});

test('display-only URLs drop credentials, query and fragment including renderer fallback, without changing navigation',async()=>{
    const f=fixture(node('a',{href:'https://PRIVATE_USER:PRIVATE_PASS@example.invalid/next?x=PRIVATE_LINK#PRIVATE_FRAGMENT'},
        text('https://example.invalid/next?x=PRIVATE_VISIBLE_LINK#PRIVATE_TEXT')),
        node('a',{href:'data:text/plain,PRIVATE_PAYLOAD'},text('文件')));
    const url='https://example.invalid/report?x=PRIVATE_NAV#PRIVATE_ANCHOR';
    f.load=()=>f.events.get('console-message')({level:'error',message:'PRIVATE_CONSOLE'});
    const first=await f.run('navigate',{url});
    assert.equal(f.location.href,url);
    assert.match(first.content,/https:\/\/example.invalid\/next/);
    assert.match(first.content,/Console errors: 1/);
    assert.doesNotMatch(JSON.stringify(first),/PRIVATE_|704512/);
    f.fallback=true;
    const backup=await f.run('snapshot');
    assert.match(backup.content,/脚本快照超时/);
    assert.doesNotMatch(JSON.stringify(backup),/PRIVATE_|704512/);
});

test('external labels within an editor remain private while public preformatted text and refs remain usable', async()=>{
    const label=node('label',{},text('PRIVATE_LABEL'));
    const publicField=node('input');
    publicField.labels=[label];
    const pre=node('pre',{},text('first line\n    second line'));
    pre.style={whiteSpace:'pre'};
    const masked=node('span',{},text('PRIVATE_MASKED'));
    masked.style={webkitTextSecurity:'disc'};
    const buttons=Array.from({length:225},(_,i)=>node('button',{},text('B'+i)));
    buttons.at(-1).attrs['data-solo-ref']='1';
    const f=fixture(node('div',{contenteditable:'true'},label),publicField,pre,masked,
        node('div',{},text('One-time code: PRIVATE_ALNUM')), ...buttons);
    const result=await f.run('snapshot');
    assert.match(result.content,/first line\n    second line/);
    assert.doesNotMatch(result.content,/PRIVATE_/);
    assert.equal(f.lastSnapshot.elements.length,220);
    assert.equal(buttons.at(-1).hasAttribute('data-solo-ref'),false);
});

test('wait only matches public text and never assigns new refs during polling', async()=>{
    const f=fixture(node('div',{},text('Ready')),node('textarea',{},text('PRIVATE_NOTE')));
    const yes=await f.run('wait',{text:'Ready',duration:0.2});
    assert.match(yes.content,/condition matched/);
    const no=await f.run('wait',{text:'PRIVATE_NOTE',duration:0.2});
    assert.match(no.content,/timed out/);
    assert.doesNotMatch(no.content,/PRIVATE_/);
});

test('explicit eval retains its result format, stays non-read-only even with a local URL, and labels omit input data',async()=>{
    const f=fixture();
    const url='http://localhost:3000/test?x=PRIVATE_PARAM';
    for(const [action,fields] of [
        ['type',{text:'PRIVATE_TYPED'}],['select',{value:'PRIVATE_CHOICE'}],
        ['eval',{script:'PRIVATE_SCRIPT'}],['wait',{text:'PRIVATE_SEARCH'}],['navigate',{}],['snapshot',{}],
    ]) assert.doesNotMatch(f.tool.label({action,url,ref:1,...fields}),/PRIVATE_/);
    assert.equal(f.tool.readOnly({action:'eval',url}),false);
    assert.equal(f.tool.readOnly({action:'snapshot',url}),true);
    const result=await f.run('eval',{url,script:'({ok:true,count:6*7})'});
    assert.deepEqual(JSON.parse(result.content),{ok:true,count:42});
    assert.equal(f.location.href,url);
    assert.equal(f.calls.length,1);
    assert.equal((await f.run('eval',{script:'"ordinary result"'})).content,'ordinary result');
});
