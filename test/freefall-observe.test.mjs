import test from 'node:test';
import assert from 'node:assert/strict';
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
        pixels:Buffer.alloc(64 * 48 * 4, 96), resolution:{width:1000,height:600},
        encodes:[], encode:grayJpeg, desktopEncodes:0,
        tree:() => ({ ok:true, window:{...win}, elements:e.elements }),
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
    assert.deepEqual(e.calls, [{action:'ui_tree',...target,maxDepth:5,maxElements:40,subAction:'edit'}]);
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
    assert.deepEqual(e.sizes,[{width:64,height:48,quality:'good'}]);
    assert.deepEqual(Object.keys(before).sort(),['controls','signature','time','visual','window']);
    e.pixels.fill(97);
    assert.equal((await e.observe(target)).signature,before.signature);
    e.pixels.fill(220,0,1024);
    assert.notEqual((await e.observe(target)).signature,before.signature);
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
