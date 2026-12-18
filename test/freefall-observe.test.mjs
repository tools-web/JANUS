import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createWindowProbe } from '../desktop/main/freefall-observe.js';

const target = { hwnd:42, pid:71 };
const geometry = { x:-1550, y:50, w:1200, h:900 };
const button = { type:'Button', name:'保存', enabled:true, password:false,
    runtimeId:'rid:1,20', x:12, y:35, w:80, h:32 };

// Solid neutral grayscale JPEG. Each 8x8 block has zero DC difference and
// an immediate end-of-block, encoded by two one-bit Huffman codes.
function grayJpeg({width,height}) {
    const blocks = Math.ceil(width / 8) * Math.ceil(height / 8);
    const scan = Buffer.alloc(Math.ceil(blocks / 4));
    scan[scan.length - 1] = (1 << (scan.length * 8 - blocks * 2)) - 1;
    const codes = [1,...Array(16).fill(0)];
    return Buffer.concat([
        Buffer.from([255,216, 255,219,0,67,0,...Array(64).fill(1),
            255,192,0,11,8,height >> 8,height & 255,width >> 8,width & 255,1,1,17,0,
            255,196,0,38,0,...codes,16,...codes, 255,218,0,8,1,1,0,0,63,0]),
        scan, Buffer.from([255,217]),
    ]);
}

// Synthetic UIA responses and BGRA tiles only. Tests never load Electron,
// enumerate the host desktop or invoke Windows helpers.
function fixture() {
    const win = { ...target, ...geometry, title:'Editor', process:'fixture', fg:true, minimized:false, maximized:false };
    const screen = { index:2, id:'1', physX:-2000, physY:0, physW:2000, physH:1200, scaleFactor:1.5 };
    const area = { x:-1501, y:101, w:1000, h:800 };
    const e = {
        win, screen, area, enabled:true, time:110, rows:[win], elements:[{...button}],
        calls:[], crops:[], sizes:[], captures:0, displays:[screen],
        pixels:Buffer.alloc(128 * 96 * 4, 96), resolution:{width:1000,height:600},
        encodes:[], encode:grayJpeg, desktopEncodes:0,
        tree:({hwnd,pid} = {}) => {
            if (pid && !hwnd && e.rows.filter(w=>w.pid===pid).length!==1) return {ok:false};
            return { ok:true, window:{...win}, elements:e.elements };
        },
        list:() => ({ ok:true, windows:e.rows }),
        region:() => ({ ok:true, window:{ ...target, ...geometry, fg:true, minimized:false }, client:{...area} }),
        image:() => ({
            getSize:() => e.resolution,
            toJPEG() { e.desktopEncodes++; throw Error('must not encode a display'); },
            crop(box) {
                e.crops.push(box);
                const crop = size => ({
                    getSize:() => size,
                    resize(next) { e.sizes.push(next); return crop(next); },
                    toBitmap:() => e.pixels,
                    toJPEG() { e.encodes.push(size); return e.encode(size); },
                });
                return crop(box);
            },
        }),
    };
    e.observe = createWindowProbe({
        async runUia(request, signal, timeout) {
            e.calls.push(request);
            assert.equal(request.focus, undefined);
            assert.ok(timeout <= 4000);
            if (request.action === 'list_windows') return e.list(request);
            if (request.action === 'ui_tree') return e.tree(request);
            if (request.action === 'screen_target') return e.region(request);
            assert.fail('unexpected native operation');
        },
        getDisplays:() => e.displays,
        displayImage:async d => { e.captures++; return e.image(d); },
        screenEnabled:() => e.enabled,
        now:() => e.time,
    });
    e.actions = () => e.calls.map(r => r.action);
    return e;
}

test('one metadata query returns only the foreground window or the explicitly pinned handle', async () => {
    const e = fixture();
    e.rows.unshift({ ...e.win, hwnd:55, fg:false, title:'Beta' });
    const front = await e.observe(null, undefined, {quick:true});
    assert.deepEqual(front, { window:e.win, time:110, signature:null, visual:false, controls:[] });
    assert.deepEqual(e.actions(), ['list_windows']);
    const back = await e.observe({ hwnd:55, title:'a stale title' }, undefined, {quick:true});
    assert.equal(back.window.title, 'Beta');
    assert.equal(back.window.fg, false);
    assert.equal(e.captures, 0);
    await assert.rejects(e.observe({hwnd:55,pid:72}, undefined, {quick:true}), /窗口/);
});

test('no fuzzy titles, ambiguous foreground or duplicate matches across the 50-window boundary', async () => {
    const e = fixture();
    const quick = t => e.observe(t, undefined, {quick:true});
    await assert.rejects(quick({title:'Edit'}), /窗口/);
    await assert.rejects(quick({title:'editor'}), /窗口/);
    assert.equal((await quick({title:'Editor'})).window.hwnd, 42);
    e.rows.push({...e.win,hwnd:72});
    await assert.rejects(quick(null), /多个/);
    await assert.rejects(quick({title:'Editor'}), /多个/);
    e.list = ({all}) => ({ok:true,windows:all ? e.rows :
        [e.win,...Array.from({length:49},(_,i)=>({...e.win, hwnd:500+i, title:'Other'}))]});
    await assert.rejects(quick({title:'Editor'}), /多个/);
    assert.equal(e.calls.at(-1).all, true);
    assert.equal(e.captures, 0);
});

test('only a unique process window is accepted and app launches need one foreground check', async () => {
    const e = fixture();
    const front = await e.observe(null, undefined, {visual:false});
    assert.equal(front.window.hwnd, target.hwnd);
    assert.deepEqual(e.actions(), ['list_windows']);
    const app = await e.observe({pid:71}, undefined, {visual:false});
    assert.equal(app.window.hwnd, target.hwnd);
    assert.deepEqual(e.actions(),['list_windows','ui_tree']);
    e.rows.push({...e.win,hwnd:73,fg:false,title:'Another window'});
    await assert.rejects(e.observe({pid:71}),/多个/);
    await assert.rejects(e.observe({pid:72}),/窗口/);
    await assert.rejects(e.observe({pid:71,title:' '}),/hwnd/);
    assert.equal(e.captures, 0);
});

test('one bound UIA call detects focus, enabled state, control identity and motion without reading input text', async () => {
    const e = fixture();
    e.enabled = false;
    const edit = { type:'Edit', enabled:true, focused:false, get value(){ throw Error('must not read'); },
        get name(){ throw Error('must not read'); } };
    e.elements.push(edit);
    const first = await e.observe({...target,title:'stale'});
    assert.deepEqual(e.calls, [{action:'ui_tree',...target,maxDepth:5,maxElements:40,subAction:'observe_state'}]);
    assert.deepEqual(first.controls,[]);
    assert.match(first.signature,/^[a-f0-9]{64}$/);
    e.time++;
    const sig = async () => (await e.observe(target)).signature;
    assert.equal(await sig(),first.signature);
    for (const [obj,key,value] of [[edit,'focused',true],[e.elements[0],'enabled',false],
        [e.elements[0],'runtimeId','rid:1,21'],[e.win,'fg',false],[e.win,'x',-1530],[e.win,'title','Next']]) {
        const prior = obj[key];
        obj[key] = value;
        assert.notEqual(await sig(),first.signature);
        obj[key] = prior;
    }
    assert.equal(e.captures,0);
});

test('same-layout edits use a private per-probe tag, without exporting text, keys or intermediate digests', async () => {
    function sample() {
        const e = fixture();
        e.value = 'first';
        e.elements = [{...button,type:'Edit',name:'',focused:true,
            get value(){throw Error('raw value must not be accessed');}}];
        e.tree = request => {
            e.hidden = !Object.keys(request).includes('observeKey') && !JSON.stringify(request).includes('observeKey');
            e.tag = createHmac('sha256',request.observeKey).update(e.value).digest('base64');
            return {ok:true,window:e.win,elements:e.elements,observedText:e.tag};
        };
        return e;
    }
    const e = sample(), other = sample();
    const probe = h => h.observe(target,undefined,{visual:false,controls:true});
    const first = await probe(e);
    assert.ok(e.hidden);
    assert.ok(first.signature);
    assert.equal(first.visual,false);
    assert.equal(e.captures,0);
    assert.deepEqual(e.actions(),['ui_tree']);
    assert.ok(e.calls[0].observeKey.every(n=>n===0));
    assert.equal(JSON.stringify(first).includes(e.value),false);
    assert.equal(JSON.stringify(first).includes(e.tag),false);
    assert.equal((await probe(e)).signature,first.signature);
    assert.notEqual((await probe(other)).signature,first.signature);
    e.value = 'later';
    assert.notEqual((await probe(e)).signature,first.signature);
    e.value = 'first';
    assert.equal((await probe(e)).signature,first.signature);
});

test('ignore malformed content tags and drop tags if the source lost focus',async()=>{
    const e = fixture();
    e.elements=[];
    const tree=e.tree;
    const observe=()=>e.observe(target,undefined,{controls:true,visual:false});
    for(const tag of ['plain UI text',{},'','a'.repeat(100)]) {
        e.tree=()=>({...tree(),observedText:tag});
        assert.equal((await observe()).signature,null);
    }
    e.tree=()=>({...tree(),observedText:Buffer.alloc(32,1).toString('base64')});
    assert.ok((await observe()).signature);
    e.win.fg=false;
    assert.equal((await observe()).signature,null);
});

test('opt-in labels exclude sensitive and free-form text, and use bounded distinct commands', async () => {
    const e = fixture();
    const sensitive = {get name(){ throw Error('not a caption'); }, get value(){ throw Error('not a caption'); }};
    const hidden = props => Object.assign(Object.create(sensitive),props);
    e.elements = [button,button,hidden({type:'Edit'}),hidden({type:'Document'}),hidden({type:'Text'}),
        hidden({type:'Button',password:true,enabled:true}),hidden({type:'Button',enabled:false}),
        hidden({type:'Button',nameTruncated:true,enabled:true}),
        {...button,name:'保存 a-private-document'}, {...button,name:'private@example.com'},
        ...['OK','预览','关闭','返回','重试','刷新'].map(name => ({...button,name}))];
    const sample = await e.observe(target, undefined, {controls:true,quick:true});
    assert.deepEqual(sample.controls,['保存','OK','预览','关闭','返回','重试']);
    assert.doesNotMatch(JSON.stringify(sample), /private|rid:|nameTruncated/);
    assert.deepEqual(e.actions(),['ui_tree']);
    assert.equal(e.calls[0].subAction,'observe_controls');
    assert.equal(e.captures,0);
});

test('combined UIA preflight has one independent post-check and the completion clock follows it', async () => {
    for (const controls of [true,false]) {
        const e = fixture(), tree = e.tree, region = e.region;
        e.tree = () => ({ ...tree(),observedClient:e.area });
        e.region = () => { e.time = 127; return region(); };
        const frame = await e.observe(target,undefined,{controls});
        assert.deepEqual(e.actions(),['ui_tree','screen_target']);
        assert.equal(e.calls[0].subAction,controls?'observe':'observe_edit');
        assert.deepEqual(frame.controls,controls?['保存']:[]);
        assert.equal(frame.time,127);
        assert.equal(frame.visual,true);
        assert.equal(e.captures,1);
    }
});

test('failed combined preflight is final, and movement after preflight discards the capture', async () => {
    for (const observedClient of [null,{}, {x:0,y:0,w:50,h:50}]) {
        const e = fixture(), tree = e.tree;
        e.tree = () => ({...tree(),observedClient});
        assert.equal((await e.observe(target)).visual,false);
        assert.deepEqual(e.actions(),['ui_tree']);
        assert.equal(e.captures,0);
    }
    const e = fixture(), tree = e.tree, image = e.image;
    e.tree = () => ({...tree(),observedClient:e.area});
    e.image = () => { e.area.y++; return image(); };
    assert.equal((await e.observe(target)).visual,false);
    assert.deepEqual(e.actions(),['ui_tree','screen_target']);
    assert.deepEqual(e.crops,[]);
});

test('only the inward-rounded client on a negative-origin monitor reaches a small quantized bitmap', async () => {
    const e = fixture();
    const before = await e.observe(target);
    assert.deepEqual(e.actions(),['ui_tree','screen_target','screen_target']);
    assert.deepEqual(e.calls[1],{action:'screen_target',...target,title:'Editor'});
    assert.equal(before.visual,true);
    assert.equal(e.captures,1);
    assert.deepEqual(e.crops,[{x:250,y:51,width:499,height:399}]);
    assert.deepEqual(e.sizes,[{width:128,height:96,quality:'good'}]);
    assert.deepEqual(Object.keys(before).sort(),['controls','signature','time','visual','window']);
    e.pixels.fill(97);
    assert.equal((await e.observe(target)).signature,before.signature);
    e.pixels.fill(220,0,1024);
    assert.notEqual((await e.observe(target)).signature,before.signature);
});

test('same average intensity with different thin text strokes changes the signature and only then encodes a frame', async () => {
    const e = fixture();
    const before = await e.observe(target);
    const replay = () => e.observe(target,undefined,{frame:true,previousSignature:before.signature});
    const stable = await replay();
    assert.equal(stable.signature,before.signature);
    assert.equal(stable.frame,undefined);
    assert.equal(e.encodes.length,0);
    for (let i=0; i<3; i++) {
        e.pixels[i] = 80;
        e.pixels[4+i] = 112;
    }
    const changed = await replay();
    assert.notEqual(changed.signature,before.signature);
    assert.ok(changed.frame);
    assert.equal(e.encodes.length,1);
});

test('frame opt-in reuses one verified crop, keeps physical coordinates and never changes the signature', async () => {
    const e = fixture();
    const before = await e.observe(target);
    for (const frame of [undefined, false, 1, 'true']) {
        const result = await e.observe(target,undefined,{frame});
        assert.equal(Object.hasOwn(result,'frame'),false);
    }
    assert.equal(e.encodes.length,0);
    const captures = e.captures;
    const result = await e.observe(target,undefined,{frame:true});
    assert.equal(e.captures,captures+1);
    assert.equal(e.crops.length,e.captures);
    assert.equal(result.signature,before.signature);
    assert.equal(result.visual,true);
    assert.deepEqual(e.encodes,[{x:250,y:51,width:499,height:399}]);
    assert.deepEqual(result.frame,{
        mediaType:'image/jpeg', data:grayJpeg({width:499,height:399}).toString('base64'),
        rect:e.area,display:2,width:499,height:399,
    });
    assert.equal(e.desktopEncodes,0);
});

test('large and portrait frames keep aspect ratio with a maximum output edge of 1100',async()=>{
    for(const [w,width,height] of [[1000,1100,880],[400,550,1100]]){
        const e = fixture(), tree = e.tree;
        e.area.w = w;
        e.tree = () => ({...tree(),observedClient:{...e.area,unrelated:'discard'}});
        e.resolution = {width:4000,height:2400};
        const {frame} = await e.observe(target,undefined,{frame:true});
        assert.deepEqual(e.actions(),['ui_tree','screen_target']);
        assert.deepEqual(frame.rect,e.area);
        assert.deepEqual([frame.width,frame.height],[width,height]);
        assert.deepEqual(e.encodes,[{width,height,quality:'best'}]);
        assert.equal(frame.data,grayJpeg({width,height}).toString('base64'));
        assert.equal(e.desktopEncodes,0);
    }
});

test('invalid or oversized JPEGs are omitted without discarding the visual signature or widening the crop', async () => {
    for(const encode of [
        () => { throw Error('codec failed'); },
        () => Buffer.alloc(0),
        () => Buffer.from([255,216,255,217]),
        () => grayJpeg({width:1,height:1}),
        s => Buffer.concat([grayJpeg(s),Buffer.from('suffix')]),
        s => { const b=grayJpeg(s); return Buffer.concat([b.subarray(0,-2),Buffer.alloc(1572864),b.subarray(-2)]); },
    ]) {
        const e = fixture();
        e.encode = encode;
        const result = await e.observe(target,undefined,{frame:true});
        assert.equal(Object.hasOwn(result,'frame'),false);
        assert.equal(result.visual,true);
        assert.ok(result.signature);
        assert.equal(e.encodes.length,1);
        assert.equal(e.desktopEncodes,0);
        assert.equal(e.captures,1);
    }
});

test('frame permission does not override observation restrictions or survive a changed monitor or focus', async () => {
    for(const options of [{visual:false},{quick:true}]){
        const e = fixture();
        assert.equal((await e.observe(target,undefined,{...options,frame:true})).frame,undefined);
        assert.equal(e.captures,0);
    }
    for (const change of [e=>e.screen.index=-1, e=>e.screen.index++, e=>e.enabled=false,
        e=>e.area.x++, e=>e.pixels=Buffer.alloc(0), e=>e.region=()=>({ok:false})]) {
        const e = fixture(), image = e.image;
        e.image = () => { change(e); return image(); };
        const result = await e.observe(target,undefined,{frame:true});
        assert.equal(Object.hasOwn(result,'frame'),false);
        assert.equal(e.encodes.length,0);
        assert.equal(e.desktopEncodes,0);
    }
    const e = fixture();
    e.encode = s => { e.enabled=false; return grayJpeg(s); };
    assert.equal((await e.observe(target,undefined,{frame:true})).frame,undefined);
});

test('no capture for background, minimized, covered, unverified or multi-monitor clients', async () => {
    for (const change of [e=>e.win.fg=false, e=>e.win.minimized=true, e=>e.enabled=false,
        e=>e.region=()=>({ok:false}), e=>e.area.x=-1600, e=>e.area.h=1000,
        e=>e.region=()=>({ok:true,window:{...e.win,pid:72},client:e.area}),
        e=>e.region=()=>({ok:true,window:{...e.win,title:'Changed'},client:e.area}),
        e=>e.displays.push({...e.screen,id:'2'}), e=>e.screen.physW=1250]) {
        const e = fixture(); change(e);
        const result = await e.observe(target);
        assert.equal(e.captures,0,String(change));
        assert.equal(result.visual,false);
        assert.ok(result.signature);
    }
    const e = fixture();
    await e.observe(target, undefined, {visual:false});
    assert.deepEqual(e.actions(),['ui_tree']);
});

test('revalidate geometry, focus, display and permission after capture before touching pixels', async () => {
    for (const change of [e=>e.area.x++, e=>e.enabled=false, e=>e.screen.physX--,
        e=>e.region=()=>({ok:false}), e=>e.region=()=>({ok:true,window:{...e.win,fg:false},client:e.area})]) {
        const e = fixture(), original = e.image;
        e.image = () => { change(e); return original(); };
        const result = await e.observe(target);
        assert.equal(e.captures,1);
        assert.deepEqual(e.crops,[]);
        assert.equal(result.visual,false);
    }
});

test('unavailable controls and unsafe frame data leave no content signature, native errors stay private', async () => {
    const e = fixture();
    e.tree = () => { throw Error('untrusted content'); };
    e.image = () => ({getSize:()=>({width:1000,height:200})});
    const sample = await e.observe(target);
    assert.equal(sample.signature,null);
    assert.equal(sample.visual,false);
    assert.deepEqual(sample.controls,[]);
    e.list = () => {throw Error('untrusted content');};
    await assert.rejects(e.observe(target),/^Error: 目标窗口已变化或不可用。$/);
});

test('reject invalid inputs, PID replacement, missing geometry and lost foreground', async () => {
    const e = fixture();
    for (const t of [{}, {pid:0}, {hwnd:0}, {title:' '}, {hwnd:42,pid:-1}])
        await assert.rejects(e.observe(t),/hwnd/);
    assert.deepEqual(e.calls,[]);
    e.tree = () => ({ok:true,window:{...e.win,pid:72}});
    await assert.rejects(e.observe(target),/窗口/);
    e.tree = () => ({ok:true,window:{...e.win,w:NaN}});
    await assert.rejects(e.observe(target),/窗口/);
    e.tree = () => ({ok:true,window:{...e.win,fg:false}});
    await assert.rejects(e.observe(null),/窗口/);
    assert.equal(e.captures,0);
});

test('abort propagates before, during and after native work without reading pixels', async () => {
    for(const stage of ['before','uia','image']) {
        const e = fixture(), stop = new AbortController();
        if (stage==='before') stop.abort();
        if (stage==='uia') e.tree = () => stop.abort();
        if (stage==='image') e.image = () => stop.abort();
        await assert.rejects(e.observe(target,stop.signal),{name:'AbortError'});
        if (stage==='before') assert.deepEqual(e.calls,[]);
        assert.deepEqual(e.crops,[]);
    }
});

test('native edit, WinForms and Notepad fallback honor ownership, password and role checks', {
    skip:process.platform !== 'win32',
}, () => {
    // Extract the measurement functions only. All UIA and user32 calls use
    // in-memory substitutes, including the four permitted Edit queries.
    const script = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
$path=$env:MOCK_HELPER
$src=[IO.File]::ReadAllText($path)
$start=$src.IndexOf('    public static string EditMarker(')
$end=$src.IndexOf('    public static bool HitTest(',$start)
$method=$src.Substring($start,$end-$start)
if ($method -match 'DllImport') { throw 'unexpected native API' }
$fixture=@"
using System;
public static class SoloWin32 {
    public static uint Length=5, Selection=0, Modified=0;
    public static int EditStyle(IntPtr root,int pid,IntPtr child,string cls) {
        return child.ToInt64()==8 ? 0x40000020 : child.ToInt64()==9 ? 0 : 0x40000000;
    }
    public static bool EditFocused(IntPtr root,int pid,IntPtr child) {return child.ToInt64()!=7;}
    public static bool OnTop(IntPtr root,int pid) {return true;}
    static IntPtr EditQuery(IntPtr h,uint msg,IntPtr w,IntPtr l,uint flags,uint ms,out UIntPtr value) {
        value=UIntPtr.Zero;
        if(msg==0xD2) value=(UIntPtr)(h.ToInt64()==6 ? 42u : 0u);
        else if(msg==0x0E) value=(UIntPtr)Length;
        else if(msg==0xB0) value=(UIntPtr)Selection;
        else if(msg==0xB8) value=(UIntPtr)Modified;
        else throw new Exception("unexpected request");
        return new IntPtr(1);
    }
$method
}
"@
Add-Type -TypeDefinition $fixture -Language CSharp
$tokens=$null
$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'invalid script' }
# Only define the two pure test targets. No script entry point or native type.
foreach($name in 'Get-WinFormsKind','Add-ObservedText') {
    $def = $ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name},$true)
    . ([ScriptBlock]::Create($def.Extent.Text))
}
$element = [PSCustomObject]@{}
$element | Add-Member ScriptMethod GetCurrentPropertyValue {param($prop,$ignoreDefault) return $script:privateFlag}
$element | Add-Member ScriptMethod TryGetCurrentPattern {
    param($prop,$result)
    $script:reads++
    if($prop -eq [System.Windows.Automation.TextPattern]::Pattern){
        if(!$script:document){return $false}
        $range=[pscustomobject]@{}
        $range | Add-Member ScriptMethod GetText {param($limit) return $script:sampleText}
        $result.Value=[pscustomobject]@{DocumentRange=$range}
    }else{
        $result.Value=[pscustomobject]@{Current=@{Value=$script:sampleText}}
    }
    return $true
}
$fixture = @{fg=$true;pid=42;hwnd=1;process='notepad'}
$props = @{ClassName='WindowsForms10.EDIT.app.0.1234_r9_ad1'; IsPassword=$false; IsEnabled=$true; NativeWindowHandle=3}
function Measure-Fixture($role='Edit') {
    $observation=@{mac=[Security.Cryptography.HMACSHA256]::new([byte[]](1..32));edit=$false;labels=0}
    try {
        $script:reads=0
        $out = @(Add-ObservedText $element $props $fixture $role)
        if($out.Count){throw 'raw data output'}
        if(!$observation.edit -and !$observation.labels){
            if($script:reads){throw 'unexpected content access'}
            return ''
        }
        [void]$observation.mac.TransformFinalBlock([byte[]]@(),0,0)
        return [Convert]::ToBase64String($observation.mac.Hash)
    }finally{$observation.mac.Dispose()}
}
$script:document=$false
$script:privateFlag=$false
$script:sampleText='abc'
$first = Measure-Fixture
if(!$first -or (Measure-Fixture) -ne $first) {throw 'missing stable WinForms stamp'}
$script:sampleText='xyz'
if((Measure-Fixture) -eq $first) {throw 'same length replacement missed'}
foreach($child in 7,8,9) {
    $props.NativeWindowHandle=$child
    if(Measure-Fixture){throw 'unverified field'}
}
$props.NativeWindowHandle=3
$script:privateFlag='unknown'
$native=Measure-Fixture
if(!$native -or $script:reads){throw 'missing safe WinForms fallback'}
foreach($field in 'Length','Selection','Modified'){
    [SoloWin32]::$field += 1
    $new=Measure-Fixture
    if(!$new -or $new -eq $native -or $script:reads){throw 'metadata change missed'}
    $native=$new
}
$props.NativeWindowHandle=6
if(Measure-Fixture){throw 'password mask ignored'}
$props.NativeWindowHandle=3
$script:privateFlag=$true
if(Measure-Fixture){throw 'private field'}
$script:privateFlag=$false
$props.IsPassword=$true
if(Measure-Fixture){throw 'cached password'}
$props.IsPassword=$false
$props.ClassName='OtherProvider'
if(Measure-Fixture){throw 'undocumented class'}
$script:document=$true
$props.ClassName='RichEditD2DPT'
if(!(Measure-Fixture 'Document')){throw 'missing Notepad stamp'}
$fixture.process='browser'
if(Measure-Fixture 'Document'){throw 'unexpected document'}
$props.ClassName='Static'
$element | Add-Member NoteProperty Current @{Name='ready'}
if(!(Measure-Fixture 'Text')){throw 'missing static stamp'}
'PASS'`;
    const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const proc = spawnSync(ps,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
        windowsHide:true,timeout:20000,encoding:'utf8',
        env:{ ...process.env, MOCK_HELPER:fileURLToPath(new URL('../desktop/main/computer-uia.ps1',import.meta.url)) },
    });
    assert.equal(proc.status,0,proc.stderr?.slice(0,500));
    assert.equal(proc.stdout.trim(),'PASS');
});
