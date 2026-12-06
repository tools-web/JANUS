import {fencedCodeRanges} from './fenced-code.js';
// Only complete text exchanges from the same service configuration may be sent again.
const byId = id => document.getElementById(id);
const provider = byId('provider'), endpoint = byId('endpoint'), model = byId('model'), key = byId('key');
let prompt = byId('prompt');
const form = byId('form'), send = byId('send'), stop = byId('stop');
// Chromium's undo/redo stack can restore text even after assigning value=''.
// Use a fresh editor at a connection/reset boundary, not a global ban on Undo.
function onPrompt(type,listener) {
    form.addEventListener(type,event=>{if(event.target===prompt) listener(event);},true);
}
function renewPrompt(keepFocus=true) {
    const old=prompt, focused=document.activeElement===old;
    const next=old.cloneNode(false);
    next.value=old.value;
    next.setSelectionRange(old.selectionStart,old.selectionEnd,old.selectionDirection);
    const top=old.scrollTop;
    composingPrompt=false;
    prompt=next;
    old.replaceWith(next);
    old.value='';
    if(keepFocus && focused && !disposed) next.focus({preventScroll:true});
    next.scrollTop=top;
}
// A native maxlength silently clips drops, IME edits and some bulk inserts.
// Keep oversize edits intact and validate at send time as well as on input.
const MAX_PROMPT_CHARS=Number(prompt.dataset.maxChars);
const previewButton=byId('preview-send'), previewPanel=byId('send-preview');
const previewFields=['preview-service','preview-model','preview-turns','preview-message','preview-scope'].map(byId);
let previewWatch=0;
function closePreview(){
    if(previewPanel.hidden) return;
    clearInterval(previewWatch); previewPanel.hidden=true;
    previewButton.setAttribute('aria-expanded','false');
    for(const node of previewFields) node.textContent='';
}
previewButton.addEventListener('click',()=>{
    if(!previewPanel.hidden){closePreview();return;}
    if(run || disposed || pendingModelSwitch || provider.value!==selected || promptBlocked() || !prompt.value.trim()) return;
    // A silent autofill can change the destination before the next input event.
    if(changedIdentity()){
        if(draft().recovered) { save(); controls(); }
        status.textContent='连接设置已变化，无法预览；请先在连接设置中确认当前配置。';
        return;
    }
    const scope=sendScope(), turns=draft().history.length;
    const summary='本条完整带入 '+scope.text.length+' 码元。'+(scope.singleTurn
        ? '仅发送本条：保留的 '+turns+' 轮历史均不发送。'
        : '完整带入 '+turns+' 轮历史，共 '+historyChars(scope.pairs)+' 码元。')+
        (draft().omitted?'暂存的超长问答不随历史发送。':'')+
        (draft().removed?'此前因额度已移除 '+draft().removed+' 轮，不随历史发送。':'');
    const values=[provider.selectedOptions[0].textContent,model.value.trim(),String(scope.pairs.length),scope.text,summary];
    previewFields.forEach((node,i)=>{node.textContent=values[i];});
    previewPanel.hidden=false; previewButton.setAttribute('aria-expanded','true');
    previewWatch=setInterval(()=>{
        if(changedIdentity() || selected!==provider.value || singleTurn.checked!==scope.singleTurn ||
            (!singleTurn.checked && longHistory.checked!==scope.longHistory) ||
            draft().history.length!==turns || prompt.value!==previewFields[3].textContent) closePreview();
    },250);
});
byId('preview-close').addEventListener('click',()=>{closePreview();previewButton.focus();});
const promptCount=byId('prompt-count'), promptLimitStatus=byId('prompt-limit-status');
const promptPasteStatus=byId('prompt-paste-status');
const keepOriginal=byId('keep-original');
function promptBlocked() { return !keepOriginal.hidden || prompt.value.length>MAX_PROMPT_CHARS || !prompt.value.isWellFormed(); }
function showPasteNotice(message=''){
    draft().pasteNotice=message;
    keepOriginal.hidden=!message;
    if(promptPasteStatus.textContent!==message) promptPasteStatus.textContent=message;
}
function clearPasteNotice(){showPasteNotice();}
keepOriginal.addEventListener('click',()=>{clearPasteNotice();controls();prompt.focus();});
onPrompt('paste',event=>{
    const data=event.clipboardData;
    if(!data || !Array.from(data.types).includes('text/plain')) return;
    const pasted=data.getData('text/plain').replace(/\r\n?/g,'\n');
    const room=MAX_PROMPT_CHARS-prompt.value.length+prompt.selectionEnd-prompt.selectionStart;
    if(pasted.length<=room) return; // Only an actual input event clears a previous refusal.
    event.preventDefault();
    if(run) run.promptEdited=true;
    closePreview();
    showPasteNotice('未粘贴：所选位置最多可放入 '+Math.max(room,0)+' 个 UTF-16 码元，本次有 '+pasted.length+' 个。请缩短后再粘贴，原草稿未更改。');
    controls();
});
function syncPromptCount() {
    const used=prompt.value.length, limit=MAX_PROMPT_CHARS;
    const count=used+' / '+limit+'（UTF-16 码元，不是 token）';
    if(promptCount.textContent!==count) promptCount.textContent=count;
    // The counter is deliberately not live. Only transitions across thresholds are announced.
    const over=used>limit?'超出 '+(used-limit)+' 个码元。原文仍在输入框，请删减后再发送。':
        !prompt.value.isWellFormed()?'消息含不完整的 Unicode 字符，请修复或重新粘贴原文后再发送。':'';
    prompt.setCustomValidity(over || promptPasteStatus.textContent);
    prompt.setAttribute('aria-invalid',String(promptBlocked()));
    const notice=over || (used===limit?'已达到输入上限；如需继续输入，请先删减消息。':
        used>=limit*0.9?'已用至少 90% 的输入额度。':'');
    if(promptLimitStatus.textContent!==notice) promptLimitStatus.textContent=notice;
    const warning=byId('history-warning');
    const retention=run || promptBlocked() || singleTurn.checked || used<historyLimit() ? '' :
        (!longHistory.checked && used<LONG_HISTORY_CHARS
            ? '普通额度无法保留这轮问答。如需追问，请先在上方开启「长文追问」，并给回复留出空间。'
            : '已没有空间保留回复，这轮问答不会自动用于追问。');
    if(warning.textContent!==retention) warning.textContent=retention;
}
const connection=byId('connection-settings'), connectionState=byId('connection-state');
form.addEventListener('invalid',event=>{
    if(connection.contains(event.target)) connection.open=true;
},true);
const newChat=byId('new-chat'), resetBox=byId('new-chat-confirm'), keepChat=byId('keep-chat');
let pendingReset=null;
const output = byId('output'), status = byId('status'), bridge = window.textChat;
const jumpLatest=byId('jump-latest'), BOTTOM_TOLERANCE=2;
const readingToggle=byId('reading-toggle'), readingStop=byId('reading-stop'), readingHandoff=byId('reading-handoff');
let reading=false, beforeReadingY=0;
function syncReading() {
    readingToggle.disabled=!reading && !run && !output.firstChild?.length;
    if(document.activeElement===readingStop && !run) readingToggle.focus({preventScroll:true});
    readingStop.hidden=!reading || !run;
    readingHandoff.hidden=!reading || !pendingSelection;
}
function setReading(next) {
    if(disposed || next===reading || (next && readingToggle.disabled)) return;
    syncReplyScroll();
    const pinned=following, top=output.scrollTop;
    if(next) beforeReadingY=window.scrollY;
    reading=next; document.body.classList.toggle('reading-mode',next);
    readingToggle.textContent=next?'返回对话':'专注阅读';
    syncReading();
    output.scrollTop=pinned?output.scrollHeight:top;
    syncReplyScroll(pinned);
    window.scrollTo(0,next?0:beforeReadingY);
    (next?output:readingToggle.disabled?prompt:readingToggle).focus({preventScroll:true});
}
readingToggle.addEventListener('click',()=>setReading(!reading));
readingStop.addEventListener('click',()=>{if(reading) cancel();});
let following=true, knownWidth=0, knownHeight=0, knownTop=0;
function syncReplyScroll(force=false) {
    if(disposed || !output.clientHeight) return;
    const w=output.clientWidth,h=output.clientHeight,top=output.scrollTop;
    const resized=w!==knownWidth || h!==knownHeight;
    if(force || (resized && following && top>=knownTop-BOTTOM_TOLERANCE)) output.scrollTop=output.scrollHeight;
    knownWidth=w; knownHeight=h; knownTop=output.scrollTop;
    following=output.scrollHeight-h-knownTop<=BOTTOM_TOLERANCE;
    if(following && document.activeElement===jumpLatest) output.focus({preventScroll:true});
    if(jumpLatest.hidden!==following) jumpLatest.hidden=following;
}
// Per-provider reading position, kept only in this window's in-memory draft.
function rememberReplyPosition() {
    const d=draft();
    if (!d.reply) { d.replyScrollTop=null; return; }
    if (!output.clientHeight) return;
    const top=output.scrollTop;
    d.replyScrollTop=output.scrollHeight-output.clientHeight-top<=BOTTOM_TOLERANCE ? null : top;
}
function restoreReplyPosition(d) {
    if (!d.reply || !Number.isFinite(d.replyScrollTop)) { syncReplyScroll(true); return; }
    // Ignore the *previous* provider's resize/follow state, including when restoring 0.
    following=false;
    output.scrollTop=d.replyScrollTop;
    syncReplyScroll();
}
const refreshScroll=()=>syncReplyScroll();
const resizeReply=new ResizeObserver(refreshScroll);
resizeReply.observe(output);
output.addEventListener('scroll',refreshScroll,{passive:true});
jumpLatest.addEventListener('click',()=>syncReplyScroll(true));
window.addEventListener('focus',refreshScroll);
document.addEventListener('visibilitychange',refreshScroll);
const waitNotice=byId('wait-notice'), WAIT_MS=10000;
const copyBtn=byId('copy-reply'), selectReply=byId('select-reply'), copyStatus=byId('copy-status');
let copyEpoch=0, manualSnapshot=null;
function clearCopyStatus() { ++copyEpoch; manualSnapshot=null; copyStatus.textContent=''; selectReply.hidden=true; }
function updateCopyControl() {
    const previous=!disposed && draft().previousReply && !!output.firstChild?.length;
    const title=previous?'上一条回复':'回复';
    const heading=byId('reply-title');
    const note=byId('previous-reply-note');
    note.hidden=!previous;
    if(heading.textContent!==title) heading.textContent=title;
    const label=previous?'复制上一条回复':run?'复制当前快照':'复制当前回复';
    if (copyBtn.textContent!==label) copyBtn.textContent=label;
    // Between the first new chunk and its paint, don't accidentally copy the old answer.
    const disabled=!output.firstChild?.length || !!(run && !run.first && !run.presented && run.buffer.isWellFormed());
    if (copyBtn.disabled!==disabled) copyBtn.disabled=disabled;
}
const codeTools=byId('code-tools'), codeBlock=byId('code-block'), codeStatus=byId('code-copy-status'), selectCode=byId('select-code');
const findOpen=byId('reply-find-open'), findPanel=byId('reply-find-panel'), findInput=byId('reply-find-input'),
    findStatus=byId('reply-find-status'), findPrev=byId('reply-find-prev'), findNext=byId('reply-find-next');
const FIND_MARK='reply-find-current', FIND_STRIDE=1024;
let findNode=null, findTotal=0, findIndex=0, findAnchors=[];
const FIND_LARGE=65536, FIND_SLICE=32768, FIND_MAX_HITS=8192, FIND_INPUT_DELAY=65;
let findJob=null, findTimer=null, findComposing=false;
function stopFindWork(){
    if(findTimer!==null){clearTimeout(findTimer);findTimer=null;}
    findJob=null;
}
function closeFind(focus=false){
    stopFindWork();findComposing=false;
    if(findPanel.hidden) return;
    findPanel.hidden=true; findOpen.setAttribute('aria-expanded','false'); findInput.value='';findStatus.textContent='';
    findNode=null;findTotal=findIndex=0;findAnchors=[];CSS.highlights?.delete(FIND_MARK);
    if(focus && !findOpen.disabled) findOpen.focus();
}
function findReady(){
    return !disposed && !run?.presented && draft().findReady && output.firstChild?.length && provider.value===selected && !changedIdentity();
}
function paintFind(){
    if(!findReady() || findNode!==output.firstChild){closeFind();return;}
    findPrev.disabled=findNext.disabled=!findTotal;
    findStatus.textContent=(findTotal?findIndex+1:0)+' / '+findTotal;
    CSS.highlights?.delete(FIND_MARK);
    if(!findTotal) return;
    const query=findInput.value, data=findNode.data;
    const block=Math.floor(findIndex/FIND_STRIDE);
    let at=findAnchors[block];
    for(let i=block*FIND_STRIDE;i<findIndex;i++) at=data.indexOf(query,at+query.length);
    const range=new Range();range.setStart(findNode,at);range.setEnd(findNode,at+query.length);
    if(CSS.highlights) CSS.highlights.set(FIND_MARK,new Highlight(range));
    const hit=range.getBoundingClientRect(), box=output.getBoundingClientRect();
    if(hit.top<box.top || hit.bottom>box.bottom) output.scrollTop+=hit.top-box.top-output.clientHeight/3;
    syncReplyScroll();
}
// Search off the input handler for long replies. A slice bounds both the number of
// hit checks and the amount of text examined when there are no matches.
function scanFindSlice(j){
    if(findJob!==j) return;
    findTimer=null;
    if(!findReady() || j.node!==output.firstChild || findInput.value!==j.query){closeFind();return;}
    const start=j.cursor, end=Math.min(j.data.length,start+FIND_SLICE);
    // Overlap only the search window. Ownership of a hit is by its absolute start;
    // after a match the next cursor advances by the whole query (no overlapping hits).
    const windowText=j.data.slice(start,end+j.query.length-1);
    let hits=0;
    while(j.cursor<end && hits<FIND_MAX_HITS){
        const offset=windowText.indexOf(j.query,j.cursor-start);
        if(offset<0 || start+offset>=end){j.cursor=end;break;}
        const at=start+offset;
        if(j.count%FIND_STRIDE===0) j.anchors.push(at);
        j.count++;hits++;j.cursor=at+j.query.length;
    }
    if(j.cursor<j.data.length){findTimer=setTimeout(()=>scanFindSlice(j),0);return;}
    findJob=null;findAnchors=j.anchors;findTotal=j.count;
    findIndex=findTotal?((j.move%findTotal)+findTotal)%findTotal:0;
    paintFind();
}
function indexFind(){
    stopFindWork();
    if(!findReady() || findNode!==output.firstChild){closeFind();return;}
    findTotal=findIndex=0;findAnchors=[];
    const query=findInput.value;
    if(findComposing){
        CSS.highlights?.delete(FIND_MARK);findPrev.disabled=findNext.disabled=true;
        if(findStatus.textContent!=='等待输入完成…') findStatus.textContent='等待输入完成…';
        return;
    }
    if(!query){paintFind();return;}
    const data=findNode.data;
    if(data.length>=FIND_LARGE){
        CSS.highlights?.delete(FIND_MARK);findPrev.disabled=findNext.disabled=false;
        if(findStatus.textContent!=='正在查找…') findStatus.textContent='正在查找…';
        const j={node:findNode,data,query,cursor:0,count:0,anchors:[],move:0};
        findJob=j;findTimer=setTimeout(()=>scanFindSlice(j),FIND_INPUT_DELAY);return;
    }
    for(let at=data.indexOf(query);at!==-1;at=data.indexOf(query,at+query.length)){
        if(findTotal%FIND_STRIDE===0) findAnchors.push(at);
        findTotal++;
    }
    paintFind();
}
function moveFind(step){
    if(findJob){findJob.move+=step;return;}
    if(findTotal){findIndex=(findIndex+step+findTotal)%findTotal;paintFind();}
}
findOpen.addEventListener('click',()=>{
    if(!findPanel.hidden){closeFind(true);return;}
    if(!findReady()) return;
    findNode=output.firstChild;findPanel.hidden=false;findOpen.setAttribute('aria-expanded','true');
    indexFind();findInput.focus();
});
findInput.addEventListener('compositionstart',()=>{findComposing=true;indexFind();});
findInput.addEventListener('compositionend',()=>{findComposing=false;indexFind();});
findInput.addEventListener('input',indexFind);
findInput.addEventListener('keydown',e=>{
    if(e.key==='Enter' && !e.isComposing && e.keyCode!==229){e.preventDefault();moveFind(e.shiftKey?-1:1);}
});
findPrev.addEventListener('click',()=>moveFind(-1));
findNext.addEventListener('click',()=>moveFind(1));
byId('reply-find-close').addEventListener('click',()=>closeFind(true));
let codeEpoch=0, codeNode=null;
function resetCodeFeedback() {++codeEpoch; selectCode.hidden=true; codeStatus.textContent='';}
function showCodeTools(ranges) {
    resetCodeFeedback(); codeTools.open=false; codeTools.hidden=!ranges?.length;
    codeNode=ranges?.length?output.firstChild:null;
    codeBlock.replaceChildren(...(ranges || []).map(({language},i)=>new Option('代码块 '+(i+1)+(language?' · '+language:''),String(i))));
    byId('code-summary').textContent='复制代码块'+(ranges?.length?'（'+ranges.length+'）':'');
}
function currentCode() {
    if(disposed || run?.presented || changedIdentity() || selected!==provider.value || codeTools.hidden ||
        !codeNode || codeNode!==output.firstChild) return null;
    const range=draft().codeRanges?.[codeBlock.selectedIndex];
    return range && range.end<=codeNode.length ? range : null;
}
codeBlock.addEventListener('change',resetCodeFeedback);
byId('copy-code').addEventListener('click',async()=>{
    const range=currentCode(); if(!range) return;
    resetCodeFeedback(); const epoch=codeEpoch;
    try {
        if(!navigator.clipboard?.writeText) throw new Error();
        await navigator.clipboard.writeText(codeNode.substringData(range.start,range.end-range.start));
        if(epoch===codeEpoch && currentCode()===range) codeStatus.textContent='已复制所选代码（不含围栏）。';
    } catch {
        if(epoch===codeEpoch && currentCode()===range) {
            selectCode.hidden=false; codeStatus.textContent='剪贴板不可用。可在回复中选中代码，再按 Ctrl / ⌘ + C。';
        }
    }
});
selectCode.addEventListener('click',()=>{
    const r=currentCode(), s=window.getSelection(); if(selectCode.hidden || !r || !s) return;
    const range=document.createRange(); range.setStart(codeNode,r.start); range.setEnd(codeNode,r.end);
    output.focus({preventScroll:true}); s.removeAllRanges(); s.addRange(range);
    codeStatus.textContent='已选中所选代码，请按 Ctrl / ⌘ + C。';
});
const catalogBtn=byId('list-models'), catalogSelect=byId('catalog-model'), catalogStatus=byId('catalog-status');
const catalogFilter=byId('catalog-filter'), catalogCount=byId('catalog-count');
const catalogPages=byId('catalog-pages'), catalogPrev=byId('catalog-prev-page'), catalogNext=byId('catalog-next-page');
const switchBox=byId('catalog-switch-confirm'), switchTarget=byId('catalog-switch-target'), keepModel=byId('keep-current-model');
const editor=byId('manual-model-switch'), editModel=byId('edit-model'), candidate=byId('candidate-model'), applyManual=byId('apply-manual-model');
const hfRouteRow=byId('hf-route-row'), hfRoute=byId('hf-route-select');
const hfRouteGroup=byId('hf-live-providers');
const hfModelPattern=/^([\w.-]+\/[\w.-]+)(?::[\w.-]+)?$/u;
const validHFSlug=s=>typeof s==='string' && s.length<=64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) &&
    !['auto','fastest','cheapest','preferred','default'].includes(s);
function catalogProviders(base) {
    return selected==='huggingface' && catalog?.preset===selected && provider.value===selected && !changedIdentity() &&
        catalog?.routes?.get(base) || [];
}
function syncHFRoute() {
    hfRouteRow.hidden=selected!=='huggingface' || !pendingModelSwitch?.manual;
    const base=hfModelPattern.exec(candidate.value.trim())?.[1];
    hfRoute.disabled=hfRouteRow.hidden || !base;
    const slugs=hfRoute.disabled ? [] : catalogProviders(base), signature=slugs.join(',');
    if(hfRouteGroup.dataset.slugs!==signature) {
        hfRouteGroup.dataset.slugs=signature;
        hfRouteGroup.replaceChildren(...slugs.map(slug=>new Option(slug,'provider:'+slug)));
        hfRouteGroup.hidden=!slugs.length;
    }
    hfRoute.value='';
}
let pendingModelSwitch=null;
const capabilityBox=byId('model-capability-check'), capabilityBtn=byId('check-capabilities'), capabilityStatus=byId('capability-status');
let capability=null;
const psBox=byId('model-residency-check'), psBtn=byId('check-residency'), psStatus=byId('residency-status');
const psIdle=psStatus.textContent;
let psTicket=null;
function resetResidency() {
    const old=psTicket; if (!old) return;
    psTicket=null; clearInterval(old.watch);
    if(old.loading && bridge?.cancelResidency) Promise.resolve(bridge.cancelResidency(old.id)).catch(()=>{});
    psStatus.textContent=psIdle;
}
function resetCapability() {
    const old=capability; if (!old) return;
    capability=null; clearInterval(old.watch);
    if(old.loading && bridge?.cancelCapabilities) Promise.resolve(bridge.cancelCapabilities(old.id)).catch(()=>{});
    capabilityStatus.textContent='按需读取 Ollama 的模型能力声明，不发送对话。';
}
const isLoopbackHost=host=>host==='localhost' || host==='[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host);
function validCapabilityTarget() {
    if(!model.value.trim() || model.value.trim().length>512 || /[\u0000-\u001f\u007f]/u.test(model.value)) return false;
    try {
        const u=new URL(endpoint.value);
        const local=isLoopbackHost(u.hostname);
        return !u.username && !u.password && !u.search && !u.hash && (u.protocol==='https:' || (local && u.protocol==='http:'));
    } catch { return false; }
}
function capabilityScoped() {
    return !disposed && selected==='ollama' && provider.value===selected && !pendingModelSwitch && !changedIdentity();
}
const CATALOG_LIMIT=1024, CATALOG_VIEW=80;
const residencyOption=byId('ollama-residency-option'), unloadAfter=byId('ollama-unload-after');
const bufferedOption=byId('buffered-option'), bufferedReply=byId('buffered-reply');
const usageOption=byId('usage-option'), requestUsage=byId('request-usage');
const budget=byId('output-token-limit'), limitChoice=byId('chat-limit-choice'), limitField=byId('chat-limit-field');
const advanced=byId('advanced-settings'), advancedState=byId('advanced-state'), limitError=byId('limit-error');
const modernLimit='max_completion_tokens', legacyLimit='max_tokens';
function outputBudget() {
    if (!budget.value) return null;
    const n=Number(budget.value);
    return /^[1-9]\d{0,4}$/.test(budget.value) && n<=65536 ? n : NaN;
}
let catalog=null, catalogWatch;
const presets = {
    openai: ['openai', 'https://api.openai.com/v1'],
    responses: ['responses', 'https://api.openai.com/v1'],
    deepseek: ['openai', 'https://api.deepseek.com/v1'],
    'dashscope-beijing': ['openai', 'https://dashscope.aliyuncs.com/compatible-mode/v1'],
    'dashscope-singapore': ['openai', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'],
    openrouter: ['openrouter', 'https://openrouter.ai/api/v1'],
    anthropic: ['anthropic', 'https://api.anthropic.com/v1'],
    gemini: ['gemini', 'https://generativelanguage.googleapis.com/v1beta'],
    cohere: ['cohere', 'https://api.cohere.com'],
    mistral: ['mistral', 'https://api.mistral.ai/v1'],
    xai: ['xai', 'https://api.x.ai/v1'],
    huggingface: ['huggingface', 'https://router.huggingface.co/v1'],
    nvidia: ['nvidia', 'https://integrate.api.nvidia.com/v1'],
    groq: ['groq', 'https://api.groq.com/openai/v1'],
    ollama: ['ollama', 'http://127.0.0.1:11434'],
    lmstudio: ['lmstudio', 'http://localhost:1234/v1'],
};
const drafts = new Map();
const MAX_PAIRS=12, DEFAULT_HISTORY_CHARS=65536, LONG_HISTORY_CHARS=262144;
let selected = provider.value, run = null, frame = 0;
let interacted=false, disposed=false, pendingSelection=null, selectionRevision=0, offSelection;
for (const type of ['input','change','submit','pointerdown','keydown']) {
    form.addEventListener(type,()=>{interacted=true;},{capture:true});
}
function draft() {
    if (!drafts.has(selected)) drafts.set(selected, { baseURL: presets[selected][1], model:'', key:'', prompt:'', recovered:false, held:[], reply:'', status:'就绪', history:[] });
    return drafts.get(selected);
}
const excludeLast=byId('exclude-last-turn'), restoreLast=byId('restore-last-turn'), contextEditStatus=byId('context-edit-status');
const singleTurn=byId('single-turn');
const longHistory=byId('long-history');
function historyLimit() { return longHistory.checked ? LONG_HISTORY_CHARS : DEFAULT_HISTORY_CHARS; }
function historyChars(pairs) { return pairs.reduce((n,[u,a])=>n+u.content.length+a.content.length,0); }
// Both preview and dispatch use this exact selection. Omitted questions are never included implicitly.
function sendScope() {
    const isolated=singleTurn.checked;
    return {text:prompt.value, singleTurn:isolated, longHistory:!isolated && longHistory.checked,
        pairs:isolated ? [] : draft().history};
}
const omittedBox=byId('omitted-turn'), omittedNote=byId('omitted-note'), omittedSource=byId('omitted-source');
const recoverQuestion=byId('recover-question'), dismissOmitted=byId('dismiss-omitted');
// Only a temporary editing aid. Never include the omitted question in history or a request automatically.
function hideOmittedSource() {
    omittedSource.value=''; omittedSource.hidden=true;
}
function syncOmitted() {
    const d=draft(), omitted=d.omitted, blocked=!!(run || pendingModelSwitch || pendingReset);
    omittedBox.hidden=!omitted;
    recoverQuestion.hidden=!omitted?.question;
    recoverQuestion.disabled=blocked || !omitted?.question;
    dismissOmitted.disabled=blocked;
    if(!omitted?.question) hideOmittedSource();
    const isolated=singleTurn.checked || run?.singleTurn;
    const count=isolated?0:d.history.length;
    const help=omitted?.question
        ? '原文副本在切换连接时清除。已取回到输入框的草稿会单独隔离，不随新连接发送。关窗清空。'
        : '切换连接后，暂存的原问题已清除。';
    const message=omitted ? '有超长问答未加入历史。'+(run?'本次带入':'下一条将带入')+count+' 轮历史'
        +(isolated?'（仅发送本条）':'（不含这轮超长问答）')+'。'+help : '';
    if(omittedNote.textContent!==message) omittedNote.textContent=message;
    recoverQuestion.textContent=prompt.value?'查看原问题（不替换草稿）':'取回原问题到输入框';
}
recoverQuestion.addEventListener('click',()=>{
    if(!canEditContext() || composingPrompt || !draft().omitted?.question) return;
    const original=draft().omitted.question;
    if(prompt.value){
        omittedSource.value=original; omittedSource.hidden=false;
        omittedSource.focus(); omittedSource.select();
        return;
    }
    hideOmittedSource();
    draft().recovered=true;
    prompt.value=original; prompt.dispatchEvent(new Event('input',{bubbles:true}));
    prompt.focus();
});
dismissOmitted.addEventListener('click',()=>{
    if(!canEditContext()) return;
    draft().omitted=null; syncOmitted(); prompt.focus();
});
// A recovered editor is connection-bound, even after edits or dismissing the
// omission notice. Never infer provenance from text equality. Keep parked
// drafts in this window only, without attaching credentials or request history.
const heldBox=byId('held-drafts'), heldNote=byId('held-note'), heldIndex=byId('held-index');
const heldReview=byId('held-review'), heldSource=byId('held-source');
const reviewHeld=byId('review-held'), restoreHeld=byId('restore-held'), discardHeld=byId('discard-held');
function closeHeldReview() {
    heldSource.value='';
    heldReview.hidden=true;
    reviewHeld.setAttribute('aria-expanded','false');
    reviewHeld.textContent='查看隔离草稿';
}
function syncHeldActions() {
    const blocked=!canEditContext() || !draft().held.length;
    reviewHeld.disabled=heldIndex.disabled=blocked;
    discardHeld.disabled=blocked || heldReview.hidden;
    restoreHeld.disabled=discardHeld.disabled || !!prompt.value;
}
function renderHeld() {
    closeHeldReview();
    const items=draft().held;
    heldBox.hidden=!items.length;
    heldNote.textContent=items.length ? '已隔离 '+items.length+' 份旧连接草稿。不会自动发送，仅在本窗口保留，关窗清空。' : '';
    heldIndex.hidden=items.length<2;
    heldIndex.replaceChildren(...items.map((item,i)=>new Option('第 '+(items.length-i)+' 份 · '+item.text.length+' 码元',String(i))));
    syncHeldActions();
}
function parkRecovered() {
    closeHeldReview();
    const d=draft();
    if(!d.recovered) return;
    d.recovered=false;
    if(!prompt.value) return;
    d.held.unshift({text:prompt.value,pasteNotice:d.pasteNotice});
    d.prompt=prompt.value='';
    clearPasteNotice();
    renderHeld();
}
heldIndex.addEventListener('change',()=>{closeHeldReview();syncHeldActions();});
reviewHeld.addEventListener('click',()=>{
    if(!canEditContext()) return;
    const item=draft().held[heldIndex.selectedIndex];
    if(!item || !heldReview.hidden) closeHeldReview();
    else {
        heldSource.value=item.text;
        heldReview.hidden=false;
        reviewHeld.setAttribute('aria-expanded','true');
        reviewHeld.textContent='收起隔离草稿';
    }
    syncHeldActions();
});
function takeReviewed() {
    if(!canEditContext() || heldReview.hidden || composingPrompt) return;
    const d=draft(), i=heldIndex.selectedIndex, item=d.held[i];
    if(!item || item.text!==heldSource.value) return;
    d.held.splice(i,1);
    renderHeld();
    return item;
}
restoreHeld.addEventListener('click',()=>{
    if(prompt.value) return;
    const item=takeReviewed();
    if(!item) return;
    draft().recovered=true;
    prompt.value=item.text;
    prompt.dispatchEvent(new Event('input',{bubbles:true}));
    showPasteNotice(item.pasteNotice);
    setStatus('已放回输入框，尚未发送。请核对当前连接和发送预览。');
    controls(); prompt.focus();
});
discardHeld.addEventListener('click',()=>{
    if(!takeReviewed()) return;
    (heldBox.hidden ? prompt : reviewHeld).focus();
});
let excludedPair=null;
function clearContextEdit() {
    excludedPair=null;
    contextEditStatus.textContent='';
}
function syncContextEdit() {
    syncOmitted();
    syncHeldActions();
    const blocked=!!(run || pendingModelSwitch || pendingReset);
    longHistory.disabled=blocked;
    excludeLast.hidden=!draft().history.length;
    excludeLast.disabled=blocked || excludeLast.hidden;
    restoreLast.hidden=!excludedPair;
    restoreLast.disabled=blocked || !excludedPair;
}
function canEditContext() {
    return !disposed && !run && !pendingReset && !pendingModelSwitch && provider.value===selected && !changedIdentity();
}
excludeLast.addEventListener('click',()=>{
    const pairs=draft().history;
    if(!canEditContext() || !pairs.length) return;
    excludedPair=pairs.pop();
    showHistory(); syncContextEdit();
    contextEditStatus.textContent='已从常规对话上下文排除这一轮。已发给服务商的内容不会删除；可在发送或切换连接前撤销最近一次排除。';
    restoreLast.focus({preventScroll:true});
});
restoreLast.addEventListener('click',()=>{
    if(!canEditContext() || !excludedPair) return;
    draft().history.push(excludedPair); clearContextEdit();
    showHistory(); syncContextEdit();
    contextEditStatus.textContent='已将这一轮恢复到常规对话上下文。';
    excludeLast.focus({preventScroll:true});
});
function showHistoryCount() {
    const count=byId('history-count'), d=draft(), pairs=d.history.length;
    const msg=(singleTurn.checked || run?.singleTurn ? pairs+' 轮已保留 · 本次不发送这些问答，也不保存本轮到上下文'
        : pairs+' 轮将随下一条消息发送 · 最多 12 轮，问答合计 '+historyChars(d.history).toLocaleString('en-US')+
          ' / '+historyLimit().toLocaleString('en-US')+' 个 UTF-16 码元（不是 token）')+
        (d.removed?' · 已按额度移除 '+d.removed+' 轮':'');
    if(count.textContent!==msg) count.textContent=msg;
}
singleTurn.addEventListener('change',()=>{closePreview();showHistoryCount();syncOmitted();syncPromptCount();});
longHistory.addEventListener('change',()=>{
    clearContextEdit(); // Do not let Undo restore a pair outside the smaller budget.
    if(!longHistory.checked) trimHistory(true);
    showHistory(); controls();
});
// Only keep the current list's rows. Appending another answer must not
// rebuild an expanded document or take the reader back to its first line.
let historyRows=new Map();
function historyRow(pair) {
    const li=document.createElement('li');
    for (const [index,label] of ['你','模型'].entries()) {
        const text=pair[index].content, name=document.createElement('b'), content=document.createElement('p');
        name.textContent=label;
        if (text.length<=DEFAULT_HISTORY_CHARS) {
            content.textContent=text;
            li.append(name,content);
            continue;
        }
        const details=document.createElement('details'), summary=document.createElement('summary');
        summary.append(name,' · 长文 '+text.length+' 码元（展开或收起全文）');
        details.append(summary,content);
        // Keep the full value in history, not a second permanently mounted text node.
        details.addEventListener('toggle',()=>{content.textContent=details.open?text:'';});
        li.append(details);
    }
    return li;
}
function showHistory() {
    closePreview();
    const list=byId('history'), pairs=draft().history;
    showHistoryCount();
    const follow=list.scrollHeight-list.scrollTop-list.clientHeight<32;
    const next=new Map(pairs.map(pair=>[pair,historyRows.get(pair) || historyRow(pair)]));
    // Surviving turns keep their relative order; the only insertions are at the end.
    for (const [pair,row] of historyRows) if (!next.has(pair)) row.remove();
    for (const row of next.values()) if (row.parentNode!==list) list.append(row);
    historyRows=next;
    if(follow) list.scrollTop=list.scrollHeight;
}
function resetContext(msg) {
    singleTurn.checked=longHistory.checked=false;
    draft().removed=0;
    draft().omitted=null;
    clearContextEdit();
    draft().codeRanges=null; showCodeTools(null);
    clearCopyStatus();
    draft().previousReply=false; draft().metrics=null; paintMetrics();
    draft().history=[]; draft().reply=''; draft().replyScrollTop=null; output.replaceChildren(); syncReplyScroll(true); showHistory(); setStatus(msg);
}
// Always keep a contiguous suffix of whole exchanges. Never split a message or a surrogate pair.
function trimHistory(recover=false) {
    const d=draft(), pairs=d.history, limit=historyLimit();
    let chars=historyChars(pairs), removed=0, lastQuestion;
    while (pairs.length>MAX_PAIRS || chars>limit) {
        const [u,a]=pairs.shift(); chars-=u.content.length+a.content.length; removed++;
        if(u.content.length+a.content.length>limit) lastQuestion=u.content;
    }
    if(recover && lastQuestion && !d.omitted?.question) {
        hideOmittedSource();
        d.omitted={question:lastQuestion};
    }
    d.removed=(d.removed || 0)+removed;
    return removed;
}
function leaveConnection() {
    parkRecovered();
    renewPrompt();
    longHistory.checked=false;
    trimHistory();
    if(draft().omitted) draft().omitted.question='';
    hideOmittedSource();
}
function remember(question,answer) {
    const pairs=draft().history;
    if (question.length+answer.length>historyLimit()) {
        hideOmittedSource();
        draft().omitted={question};
        return '本轮问答超出单轮可保留的大小，不计入上下文；已保留 '+pairs.length+' 轮，当前回复仍可阅读或复制。';
    }
    pairs.push([{role:'user',content:question},{role:'assistant',content:answer}]);
    const removed=trimHistory();
    showHistory();
    return removed ? '已移除较早的上下文。' : '';
}
function protectedModel() {
    const d=draft();
    return Boolean(d.history.length || d.reply || d.metrics);
}
function canApplyManual() {
    const id=candidate.value.trim();
    return !!id && id!==model.value.trim() && id.length<=512 && !/[\u0000-\u001f\u007f]/u.test(id);
}
function controls() {
    findOpen.disabled=!findReady();
    if(findOpen.disabled || findNode!==output.firstChild) closeFind();
    syncPromptCount();
    const busy = Boolean(run);
    singleTurn.disabled=busy; showHistoryCount();
    syncReading();
    syncContextEdit();
    if(capability && !capabilityScoped()) resetCapability();
    capabilityBox.hidden=selected!=='ollama' || typeof bridge?.modelCapabilities!=='function';
    capabilityBtn.disabled=capabilityBox.hidden || !!capability?.loading || !capabilityScoped() || !validCapabilityTarget();
    if(psTicket && !capabilityScoped()) resetResidency();
    psBox.hidden=selected!=='ollama' || typeof bridge?.modelResidency!=='function';
    psBtn.disabled=psBox.hidden || !!psTicket?.loading || !capabilityScoped() || !validCapabilityTarget();
    model.readOnly=protectedModel() || !!pendingModelSwitch?.manual;
    editModel.hidden=busy || !(model.readOnly || selected==='huggingface' && model.value.trim());
    applyManual.disabled=!pendingModelSwitch?.manual || !canApplyManual();
    syncHFRoute();
    const connectionLabel=provider.selectedOptions[0].textContent+' · '+(model.value.trim() || '未填写模型 ID');
    if(connectionState.textContent!==connectionLabel) connectionState.textContent=connectionLabel;
    model.setCustomValidity(model.value && !model.value.trim() ? '请填写模型 ID。' : '');
    const n=outputBudget(), invalid=Number.isNaN(n);
    budget.disabled=busy; budget.setCustomValidity(invalid?'请填写 1 到 65536 之间的整数，或清空此项。':'');
    budget.setAttribute('aria-invalid', String(invalid));
    limitChoice.hidden=selected!=='openai' || n===null || invalid;
    limitField.disabled=busy || limitChoice.hidden;
    bufferedOption.hidden=!['openai','openrouter','lmstudio','ollama'].includes(presets[selected][0]);
    bufferedReply.disabled=busy || bufferedOption.hidden;
    usageOption.hidden=presets[selected][0]!=='openai' || bufferedReply.checked; requestUsage.disabled=busy || usageOption.hidden;
    residencyOption.hidden=selected!=='ollama';
    unloadAfter.disabled=busy || residencyOption.hidden;
    const activeOptions=[];
    if (!bufferedOption.hidden && bufferedReply.checked) activeOptions.push('整包 JSON');
    if(!residencyOption.hidden && unloadAfter.checked) activeOptions.push('回答后释放内存');
    if(invalid) activeOptions.push('上限无效');
    else if(n!==null) {
        activeOptions.push('上限 '+n+' token');
        if(selected==='openai' && limitField.value===legacyLimit) activeOptions.push(legacyLimit);
    }
    if(!usageOption.hidden && requestUsage.checked) activeOptions.push('请求用量');
    if (showRouterLimit(n)) activeOptions.push('超过目录参考值');
    const summary=activeOptions.join(' · ') || '默认';
    if(advancedState.textContent!==summary) advancedState.textContent=summary;
    limitError.hidden=!invalid;
    if(invalid && !advanced.open) advanced.open=true;
    updateCopyControl();
    endpoint.disabled = model.disabled = key.disabled = busy;
    stop.disabled = !busy;
    send.disabled = busy || !!pendingModelSwitch || invalid || !bridge || promptBlocked() || !prompt.value.trim();
    previewButton.disabled=busy || !!pendingModelSwitch || promptBlocked() || !model.value.trim() || !prompt.value.trim();
    if(busy || pendingModelSwitch) closePreview();
    output.setAttribute('aria-busy', String(busy));
    const catalogAction=catalog?.loading?'取消查询':'查询模型';
    if (catalogBtn.textContent!==catalogAction) catalogBtn.textContent=catalogAction;
    catalogBtn.disabled = !bridge?.listModels || (!catalog?.loading && !endpoint.value.trim());
    catalogFilter.disabled=!catalog?.ids.length || !!catalog.loading;
    catalogSelect.disabled = busy || !catalog?.visible?.length;
    catalogPages.hidden=!(catalog?.pages>1);
    const pageBlocked=catalogPages.hidden || busy || !!catalog?.loading || !!pendingModelSwitch?.manual;
    catalogPrev.disabled=pageBlocked || catalog.page===0;
    catalogNext.disabled=pageBlocked || catalog.page>=catalog.pages-1;
    showToolTraining();
}
// The selected route can use a different provider. This metadata is advice only;
// it is never passed to budget validation or request construction.
function showRouterLimit(budgetValue) {
    const hint=byId('router-limit-hint');
    if (catalog?.limits) catalog.hintModel=model.value;
    const limit=selected==='openrouter' && provider.value===selected && catalog?.preset===selected && !changedIdentity()
        ? catalog.limits?.get(model.value.trim()) : undefined;
    const exceeds=!!limit && Number.isInteger(budgetValue) && budgetValue>limit;
    const text=limit ? 'OpenRouter 目录：'+model.value.trim()+' 的首选服务商报告最多输出 '+limit+' token。'+
        (exceeds?'当前填写的上限超过该参考值。':'')+'实际路由可能不同，不会自动调整设置。' : '';
    if (hint.textContent!==text) hint.textContent=text;
    hint.hidden=!text;
    return exceeds;
}
function showToolTraining() {
    const note=byId('catalog-tool-training'), id=catalogSelect.value;
    const scoped=selected==='lmstudio' && provider.value===selected && catalog?.toolTraining &&
        !changedIdentity() && catalog.visible?.includes(id) && (id===model.value || pendingModelSwitch?.id===id);
    const text=scoped ? id+' · 工具调用训练：'+(catalog.toolTraining.get(id) || '未知')+
        '（目录声明）。不代表已配置工具、已授权或已验证调用；本窗口仅文本对话。' : '';
    if(note.textContent!==text) note.textContent=text;
    note.hidden=!text;
}
function changedIdentity() {
    const d=draft();
    return endpoint.value!==d.baseURL || model.value!==d.model || key.value!==d.key;
}
function save() {
    if(changedIdentity()) { closeFind(); parkRecovered(); renewPrompt(); }
    closePreview();
    // Autofill may silently replace the address before dispatching input for another field.
    const d=draft();
    if(capability && changedIdentity()) resetCapability();
    if(psTicket && changedIdentity()) resetResidency();
    if (pendingModelSwitch && changedIdentity()) dismissModelSwitch();
    if (pendingReset && (changedIdentity() || d.prompt!==prompt.value)) hideReset();
    if (endpoint.value!==d.baseURL) requestUsage.checked=false;
    if (catalog && (endpoint.value!==d.baseURL || key.value!==d.key)) resetCatalog();
    if (endpoint.value !== d.baseURL) key.value = '';
    if (changedIdentity()) { bufferedReply.checked=false; singleTurn.checked=longHistory.checked=false; d.removed=0; unloadAfter.checked=false; budget.value=''; limitField.value=modernLimit; }
    if (changedIdentity() && (run || d.history.length || d.reply || d.metrics || d.omitted)) {
        cancel(); resetContext('连接设置已变化，之前的上下文已清空。');
    }
    if(changedIdentity()) clearContextEdit();
    Object.assign(draft(), { baseURL:endpoint.value, model:model.value, key:key.value, prompt:prompt.value,
        limitText:budget.value, limitParam:limitField.value });
}
let statusRevision=0;
function restore() {
    statusRevision++;
    closeFind();
    singleTurn.checked=longHistory.checked=false;
    clearContextEdit();
    resetCapability(); resetResidency();
    hideReset();
    clearCopyStatus();
    bufferedReply.checked=false; unloadAfter.checked=false; requestUsage.checked=false; paintMetrics();
    const d = draft();
    endpoint.value=d.baseURL; model.value=d.model; key.value=d.key; prompt.value=d.prompt;
    showPasteNotice(d.pasteNotice);
    renderHeld();
    budget.value=d.limitText ?? ''; limitField.value=d.limitParam ?? modernLimit;
    model.placeholder = selected === 'ollama' ? '已安装或可用的模型 ID' : selected === 'huggingface' ? '组织/模型名（可选路由后缀）' : selected === 'nvidia' ? '例如 google/gemma-3-4b-it' : selected === 'cohere' ? 'Cohere 支持 Chat 的模型 ID' : '服务商提供的完整模型 ID';
    const region=selected==='dashscope-beijing'?'北京':selected==='dashscope-singapore'?'新加坡':'';
    const hint=byId('region-hint'); hint.hidden=!region;
    byId('huggingface-hint').hidden=selected!=='huggingface';
    byId('nvidia-hint').hidden=selected!=='nvidia';
    byId('lmstudio-hint').hidden=selected!=='lmstudio';
    hint.textContent=region?'百炼 · '+region+'：请使用同地域、同计费方案的 Key 和模型 ID。可从百炼控制台复制该地域的工作空间专属兼容接口，替换上方基址。':'';
    output.textContent=d.reply; restoreReplyPosition(d); status.textContent=bridge ? d.status : '模型直聊连接不可用，请重新打开窗口。';
    showCodeTools(d.codeRanges);
    showHistory(); controls();
}
function setStatus(msg) { statusRevision++; draft().status = msg; status.textContent = msg; }
function paintMetrics() {
    const m=draft().metrics;
    const perf=m?.serverPerformance;
    const speed=perf?.outputTokensPerSecond, load=perf?.loadMs;
    function paintNumber(id,n,unit) {
        const el=byId(id);
        // Do not turn a positive sub-resolution value into a reported zero.
        const str=n==null?'':(n>0 && n<0.01?'< 0.01':String(Number(n.toFixed(2))))+' '+unit;
        if(el.textContent!==str) el.textContent=str;
        el.parentElement.hidden=n==null;
    }
    paintNumber('server-rate',speed,'token/s'); paintNumber('server-load',load,'ms');
    byId('server-performance').hidden=speed==null && load==null;
    const values={
        'delivery':m?.delivery==='json' ? '完整 JSON（非流式）' : m?.delivery==='stream' ? 'SSE / NDJSON 流' : '未确认',
        'first-text-ms':m?.firstMs!=null ? m.firstMs+' ms' : m ? (m.elapsedMs==null?'等待中':'无文本') : '—',
        'elapsed-ms':m?.elapsedMs!=null ? m.elapsedMs+' ms' : m ? '进行中' : '—',
        'input-tokens':String(m?.inputTokens ?? '未报告'), 'output-tokens':String(m?.outputTokens ?? '未报告'),
    };
    const note=byId('usage-note');
    const stage=!m ? '' : m.elapsedMs==null ? '用量随服务商报告更新。' : m.interrupted
        ? '仅显示中断前收到的用量，可能不完整。' : '用量仅取自服务商最后报告的数值。';
    const description=stage && stage+'未报告不等于 0；费用以账单为准。';
    if (note.firstElementChild.textContent!==description) note.firstElementChild.textContent=description;
    note.hidden=!m;
    for (const [id,v] of Object.entries(values)) if (byId(id).textContent!==v) byId(id).textContent=v;
}
function acceptUsage(data) {
    if (!data || !run) return;
    const m=draft().metrics, first=m.inputTokens==null && m.outputTokens==null;
    let changed=false;
    for (const k of ['inputTokens','outputTokens']) {
        if (Number.isSafeInteger(data[k]) && data[k]>=0 && m[k]!==data[k]) { m[k]=data[k]; changed=true; }
    }
    if (!changed) return;
    if (first) { paintMetrics(); return; }
    if (!run.usageTimer) {
        const id=run.id;
        run.usageTimer=setTimeout(()=>{ if(run?.id===id) { run.usageTimer=0; paintMetrics(); } },750);
    }
}
function finishMetrics(interrupted=true) {
    draft().metrics.interrupted=interrupted;
    clearTimeout(run.waitTimer); waitNotice.textContent='';
    clearTimeout(run.usageTimer); draft().metrics.elapsedMs=Math.max(0,Math.round(performance.now()-run.startedAt)); paintMetrics();
}
// At most one timer per active request. Bursts of text only advance the deadline;
// they never start new requests or announce every chunk to assistive technology.
function armWait(r, delay=WAIT_MS) {
    r.waitTimer=setTimeout(()=>{
        r.waitTimer=0;
        if (disposed || run!==r) return;
        const left=WAIT_MS-(performance.now()-r.lastVisibleAt);
        if (left>0) { armWait(r,Math.ceil(left)); return; }
        waitNotice.textContent=(draft().metrics.firstMs==null ? '仍在等待首段回复。' : '暂未收到新的回复文字。')+
            '可以继续等待或停止请求；不会自动重试。';
    },delay);
}
// Rewrapping a long plain-text reply and measuring its scroll region on every
// display frame competes with scrolling/typing, particularly on high-Hz screens.
// Keep the first fragment on the next frame. Coalesce only an already-long
// visible reply; terminal events and explicit stop still call flush directly.
const LONG_REPLY_CHARS=8192, LONG_REPLY_PAINT_MS=50;
function queuePaint(owner) {
    if (frame) return;
    function onFrame() {
        if (run!==owner) return;
        frame=0;
        if (owner.presented && draft().reply.length>=LONG_REPLY_CHARS && performance.now()-owner.lastVisibleAt<LONG_REPLY_PAINT_MS) {
            frame=requestAnimationFrame(onFrame); return;
        }
        flush();
    }
    frame=requestAnimationFrame(onFrame);
}
// The existing node owns the selection, find highlights, code ranges and scroll
// position. Keep it until actual replacement text is painted. Never copy that
// reply into the pending request, especially after a one-turn private exchange.
function beginReply() {
    run.presented=true;
    const d=draft();
    d.previousReply=false; d.findReady=false; d.replyScrollTop=null; d.codeRanges=null;
    closeFind(); findOpen.disabled=true;
    clearCopyStatus(); showCodeTools(null);
    d.reply='';
    output.replaceChildren();
    syncReplyScroll(true);
}
function flush() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (!run || !run.buffer || run.first) return;
    if (!run.presented) {
        // A surrogate pair can span chunks. Don't replace a usable answer with
        // an incomplete first fragment; a terminal malformed reply is handled below.
        if (!run.buffer.isWellFormed()) return;
        beginReply();
    }
    // Read the real position before writing: a wheel/key scroll can precede its scroll event.
    syncReplyScroll(); const follow=following;
    const text = run.buffer; run.buffer = ''; draft().reply += text;
    if (!output.firstChild) output.append(document.createTextNode(text));
    else output.firstChild.appendData(text);
    run.lastVisibleAt=performance.now();
    if (waitNotice.textContent) waitNotice.textContent='';
    if (!run.waitTimer) armWait(run);
    if (draft().metrics.firstMs==null) {
        updateCopyControl(); // first visible chunk only; later appends need no button update
        draft().metrics.firstMs=Math.max(0,Math.round(performance.now()-run.startedAt)); paintMetrics();
    }
    syncReplyScroll(follow);
}
function cancel(msg='本窗口已停止接收；已显示的文字保留。') {
    if (!run) return;
    const {id,singleTurn:isolated}=run; flush(); finishMetrics();
    if(run.presented) draft().findReady=true;
    run = null; singleTurn.checked=isolated;
    // Invalidate locally before IPC; chunks already in transit no longer own the view.
    setStatus(msg); controls();
    const owner=draft(), revision=statusRevision;
    const notConfirmed=()=>{
        if (!disposed && !run && statusRevision===revision && draft()===owner)
            setStatus(msg+' 无法确认停止通知已送达；服务端可能仍在生成。');
    };
    // Dispatch immediately; neither a successful local abort nor an IPC acknowledgement
    // certifies that the provider has stopped processing or billing.
    try { Promise.resolve(bridge.stop(id)).then(result=>{
        if (disposed || run || statusRevision!==revision || draft()!==owner) return;
        if(result==='aborted') setStatus(msg+' 已中止本地连接；服务端是否继续处理由服务方决定。');
        else if(result==='inactive') setStatus(msg+' 本地已无此活动连接。');
        else notConfirmed();
    },notConfirmed); }
    catch { notConfirmed(); }
}
endpoint.addEventListener('input', () => { if (endpoint.value !== draft().baseURL) key.value=''; save(); controls(); });
// Editing the next draft takes ownership even if undo/IME restores the original text.
onPrompt('input', () => { clearPasteNotice(); if (run) run.promptEdited = true; save(); controls(); });
for (const field of [model,key]) field.addEventListener('input', () => { save(); controls(); });
budget.addEventListener('input',()=>{ save(); controls(); });
requestUsage.addEventListener('change', controls);
bufferedReply.addEventListener('change',()=>{ closePreview(); controls(); });
unloadAfter.addEventListener('change', controls);
advanced.addEventListener('toggle',()=>{ if(!advanced.open && Number.isNaN(outputBudget())) advanced.open=true; });
limitField.addEventListener('change',()=>{ save(); controls(); });
provider.addEventListener('change', () => {
    if (!Object.hasOwn(presets, provider.value)) { provider.value=selected; return; }
    resetCatalog(); save(); cancel('因切换服务已停止。'); rememberReplyPosition(); leaveConnection(); selected=provider.value; restore();
});
stop.addEventListener('click', () => cancel());
copyBtn.addEventListener('click', async () => {
    const node=output.firstChild;
    if (disposed || copyBtn.disabled || !node?.length) return;
    clearCopyStatus();
    // Snapshot the rendered text on the click only, never the unpainted delta buffer.
    const ticket=copyEpoch, visible=node.data, size=visible.length, streaming=Boolean(run);
    try {
        if (!navigator.clipboard?.writeText) throw new Error();
        await navigator.clipboard.writeText(visible);
        if (ticket===copyEpoch) copyStatus.textContent=streaming?'已复制点击时显示的回复快照。':'已复制当前回复。';
    } catch {
        // Don't steal focus or select other fields; the reply is selectable plain text.
        if (ticket===copyEpoch) {
            manualSnapshot={node,size,streaming};
            selectReply.textContent=streaming?'选中当时快照':'选中回复文字';
            selectReply.hidden=false;
            copyStatus.textContent=streaming?'剪贴板不可用。可选中当时快照，再按 Ctrl / ⌘ + C 手动复制。':'剪贴板不可用。可选中回复文字，再按 Ctrl / ⌘ + C 手动复制。';
        }
    }
});
selectReply.addEventListener('click', () => {
    const snapshot=manualSnapshot;
    if (selectReply.hidden || !snapshot || output.firstChild!==snapshot.node || snapshot.node.length<snapshot.size) return;
    const selection=window.getSelection(); if (!selection) return;
    const range=document.createRange(); range.setStart(snapshot.node,0); range.setEnd(snapshot.node,snapshot.size);
    output.focus({preventScroll:true}); selection.removeAllRanges(); selection.addRange(range);
    copyStatus.textContent=(snapshot.streaming?'已选中当时的回复快照。':'已选中当前回复。')+'按 Ctrl / ⌘ + C 手动复制。';
});
function hideReset(returnFocus=false) {
    pendingReset=null; resetBox.hidden=true; newChat.setAttribute('aria-expanded','false');
    syncContextEdit();
    if (returnFocus) newChat.focus({preventScroll:true});
}
function newConversation() {
    hideReset(); cancel(); resetContext('已开始新对话。');
    draft().recovered=false; draft().held=[]; renderHeld();
    draft().prompt=prompt.value=''; renewPrompt(); clearPasteNotice(); controls(); prompt.focus();
}
newChat.addEventListener('click', () => {
    if(disposed) return;
    dismissModelSwitch();
    if(!run && !prompt.value && !output.textContent && !draft().history.length && !draft().omitted && !draft().held.length) { newConversation(); return; }
    pendingReset={preset:selected};
    syncContextEdit();
    resetBox.hidden=false; newChat.setAttribute('aria-expanded','true'); keepChat.focus();
});
keepChat.addEventListener('click',()=>{ if(pendingReset) hideReset(true); });
byId('confirm-new-chat').addEventListener('click',()=>{
    if(disposed || !pendingReset) return;
    if(pendingReset.preset!==selected || provider.value!==selected || changedIdentity() || prompt.value!==draft().prompt) {
        hideReset(true); return; // stale confirmation, including silent autofill
    }
    newConversation();
});
document.addEventListener('keydown',e=>{
    if(!findPanel.hidden && e.key==='Escape' && !e.isComposing && e.keyCode!==229){e.preventDefault();closeFind(true);return;}
    if(reading && e.key==='Escape' && !e.isComposing) {
        e.preventDefault(); setReading(false); return;
    }
    if(pendingModelSwitch && e.key==='Escape' && !e.isComposing) {
        e.preventDefault(); dismissModelSwitch(switchBox.contains(document.activeElement) || editor.contains(document.activeElement)); return;
    }
    if(pendingReset && e.key==='Escape' && !e.isComposing) {
        e.preventDefault(); hideReset(resetBox.contains(document.activeElement));
    }
});
// Native form validation still runs, but an implicit submit from a settings
// field (or an IME committing a candidate) never authorizes a model request.
let sendIntent=false, composingPrompt=false;
function requestSend() {
    if (disposed || reading || send.disabled || sendIntent) return;
    sendIntent=true;
    try { form.requestSubmit(); } finally { sendIntent=false; }
}
send.addEventListener('click',requestSend);
const composingKey=e=>e.isComposing || e.keyCode===229;
send.addEventListener('keydown',e=>{
    if ((e.key==='Enter' || e.key===' ') && (e.repeat || composingKey(e))) e.preventDefault();
});
onPrompt('compositionstart',()=>{composingPrompt=true; if (run) run.promptEdited=true;});
for (const type of ['compositionend','blur']) onPrompt(type,()=>{composingPrompt=false;syncPromptCount();});
onPrompt('keydown', e => {
    if (e.defaultPrevented || e.key!=='Enter' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey ||
        composingPrompt || composingKey(e)) return;
    e.preventDefault();
    if (!e.repeat) requestSend();
});
form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!sendIntent) return;
    sendIntent=false; // consume before any asynchronous work
    if(pendingModelSwitch) { (pendingModelSwitch.manual ? candidate : keepModel).focus(); return; }
    if (!bridge || run || provider.value!==selected || !prompt.value.trim() || !model.value.trim() || !endpoint.value.trim()) return;
    if (promptBlocked()) { controls(); prompt.reportValidity(); return; }
    const staleSingle=singleTurn.checked && changedIdentity();
    const staleLong=(longHistory.checked || prompt.value.length>=DEFAULT_HISTORY_CHARS) && changedIdentity();
    if (endpoint.value !== draft().baseURL) key.value = ''; // Covers non-input autofill as well.
    save();
    // save() can quarantine the editor after silent autofill. Recheck at
    // dispatch, not just when enabling the button (also covers Ctrl+Enter).
    if(!prompt.value.trim()) { controls(); return; }
    if(staleSingle) { setStatus('连接设置已变化，尚未发送。请重新确认是否仅发送本条。'); controls(); return; }
    if(staleLong) { setStatus('连接设置已变化，尚未发送。请核对接收地址、模型和长文追问选项。'); controls(); return; }
    const n=outputBudget();
    if (Number.isNaN(n)) { controls(); budget.reportValidity(); return; }
    dismissModelSwitch();
    hideReset();
    const budgetOptions=n===null ? {} : { outputTokenLimit:n,
        ...(selected==='openai' ? {chatLimitField:limitField.value===legacyLimit?legacyLimit:modernLimit} :
            ['deepseek','dashscope-beijing','dashscope-singapore'].includes(selected) ? {chatLimitField:legacyLimit} : {}) };
    const id = crypto.randomUUID();
    // Ignore late clipboard promises from the preceding request. Completed
    // selection fallbacks still point at the visible node and remain useful.
    ++copyEpoch; ++codeEpoch;
    draft().previousReply=!!draft().reply;
    clearContextEdit(); // Only a submitted request consumes the undo; typing a draft does not.
    const startedAt=performance.now();
    const scope=sendScope();
    run = { id, singleTurn:scope.singleTurn, buffer:'', size:0, first:true, presented:false, question:scope.text, startedAt, lastVisibleAt:startedAt, usageTimer:0, waitTimer:0 };
    singleTurn.checked=false;
    waitNotice.textContent=''; armWait(run);
    draft().metrics={}; paintMetrics();
    setStatus(bufferedReply.checked ? '等待完整回复（非流式）…' : '等待首段回复…'); controls();
    try {
        await bridge.start({ id, provider:presets[selected][0], baseURL:endpoint.value.trim(),
            apiKey:key.value.trim(), model:model.value.trim(), text:run.question,
            ...budgetOptions,
            ...(selected==='ollama' && unloadAfter.checked ? {ollamaUnloadAfter:true} : {}),
            ...(!bufferedOption.hidden && bufferedReply.checked ? {bufferedReply:true} : {}),
            ...(presets[selected][0]==='openai' && !bufferedReply.checked && requestUsage.checked ? {requestUsage:true} : {}),
            ...(scope.longHistory ? {longHistory:true} : {}),
            history:scope.pairs.flat().map(({role,content})=>({role,content})) });
    } catch {
        if (run?.id === id) {
            flush(); finishMetrics();
            const partial=run.presented;
            if(partial) draft().findReady=true;
            run=null; singleTurn.checked=scope.singleTurn;
            setStatus(partial ? '请求中断，已收到的文字保留；本轮不计入上下文。' : '无法开始或继续请求。请检查连接设置后重新发送。');
            controls();
        }
    }
});
const off = bridge?.onEvent(event => {
    if (!run || event?.id !== run.id) return;
    // A password manager can update a disabled field without an input event.
    if (changedIdentity()) { save(); controls(); return; }
    if (event.type === 'delivery') {
        if (!draft().metrics.delivery && (event.mode==='json' || event.mode==='stream')) {
            draft().metrics.delivery=event.mode; paintMetrics();
        }
        return;
    }
    if (event.type === 'usage') { acceptUsage(event.usage); return; }
    if (event.type === 'performance') {
        if (selected!=='ollama' && selected!=='groq') {
            if(selected!=='openai' && selected!=='lmstudio') return;
            try { if(!isLoopbackHost(new URL(endpoint.value).hostname)) return; } catch { return; }
        }
        const {outputTokensPerSecond:speed,loadMs:load}=event.performance || {};
        const snapshot={};
        if (Number.isFinite(speed) && speed>0 && speed<=Number.MAX_SAFE_INTEGER) snapshot.outputTokensPerSecond=speed;
        if (selected==='ollama' && Number.isFinite(load) && load>=0 && load<=Number.MAX_SAFE_INTEGER) snapshot.loadMs=load;
        run.performance=snapshot; // Publish only on a successfully finished text reply.
        return;
    }
    if (event.type === 'delta' && typeof event.text === 'string' && event.text) {
        if ((run.size += event.text.length) > 1024 * 1024) { cancel('回复达到本窗口显示上限，已停止接收。'); return; }
        run.buffer += event.text;
        // Leading whitespace is part of the answer, but alone is not an answer.
        if (run.first) {
            if (!event.text.trim()) return;
            run.first=false; updateCopyControl(); setStatus('正在接收…');
        }
        queuePaint(run);
    } else if (event.type === 'done' || event.type === 'error' || event.type === 'accepted') {
        flush();
        // A transport error freezes the visible partial reply; finding text does not commit it to history.
        const received=run.presented;
        const malformed=event.type==='done' && !(received ? draft().reply : run.buffer).isWellFormed();
        if(received) draft().findReady=event.type!=='accepted';
        if(event.type==='done' && received && !malformed && run.performance) draft().metrics.serverPerformance=run.performance;
        finishMetrics(event.type!=='done'); const {question,promptEdited,singleTurn:standalone}=run; run=null;
        // A failed or stopped isolated turn must not expose earlier messages on retry.
        // Consume isolation only when a usable answer arrives.
        singleTurn.checked=standalone;
        // A malformed provider reply is not a completed exchange. Keep the
        // current editor (possibly already changed) and the isolation choice for retry.
        if (malformed) {
            showHistoryCount();
            setStatus('回复含不完整的 Unicode 字符，本轮未加入历史。输入框已保留，请检查后重试。');
        } else if (event.type === 'done' && received) {
            singleTurn.checked=false;
            const note=standalone ? '本轮未带入或加入对话上下文；原问答保留。' : remember(question,draft().reply);
            draft().codeRanges=fencedCodeRanges(draft().reply); showCodeTools(draft().codeRanges);
            if (!promptEdited && !composingPrompt && prompt.value===question) {
                draft().prompt=prompt.value='';
                if(draft().recovered || draft().omitted || standalone) renewPrompt();
                draft().recovered=false; clearPasteNotice();
            }
            setStatus('回复完成。'+note);
        } else if (event.type === 'accepted') {
            setStatus('NVIDIA 已接受请求，但尚未返回回答。本窗口不会自动查询或重试；本轮不计入上下文。');
        } else {
            setStatus(event.type==='done' ? '服务没有返回文本；本轮不计入上下文。' :
                ((received ? '请求失败，回复未完成；已收到的文字保留，本轮不计入上下文。' : '请求失败，未收到回复，可重新发送。') +
                    (typeof event.text === 'string' ? ' ' + event.text.slice(0,200) : '')));
        }
        controls();
    }
});
window.addEventListener('pagehide', () => {
    draft().held=[]; renderHeld();
    draft().recovered=false; draft().prompt=prompt.value=''; renewPrompt(false);
    draft().omitted=null; syncOmitted();
    closeFind();
    closePreview();
    showCodeTools(null);
    resetCapability(); resetResidency();
    hideReset(); clearCopyStatus();
    resizeReply.disconnect(); window.removeEventListener('focus',refreshScroll); document.removeEventListener('visibilitychange',refreshScroll);
    disposed=true; clearSelection(); if(typeof offSelection==='function') offSelection();
    resetCatalog(); cancel(); if (typeof off === 'function') off(); drafts.clear(); key.value='';
    // cancel() can flush the last buffered reply, including an echo of the question.
    output.replaceChildren(); updateCopyControl();
    historyRows.clear(); byId('history').replaceChildren(); clearContextEdit();
}, {once:true});
restore();
function clearSelection() {
    pendingSelection=null; byId('selection-info').textContent=''; byId('selection-banner').hidden=true;
}
function metadata(value) {
    if (!value || typeof value.preset!=='string' || !Object.hasOwn(presets,value.preset)) return null;
    const {name,preset,baseURL,model:modelID}=value;
    if (typeof name!=='string' || !name.trim() || name.length>512 ||
        typeof modelID!=='string' || modelID.length>512 || typeof baseURL!=='string' || baseURL.length>2048 ||
        [name,baseURL,modelID].some(s=>/[\u0000-\u001f\u007f]/u.test(s))) return null;
    try {
        const url=new URL(baseURL);
        if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    } catch { return null; }
    // Do not retain extra metadata or import credentials supplied by integrations.
    return {name,preset,baseURL,model:modelID};
}
function applyMetadata(p) {
    clearSelection(); resetCatalog(); save(); cancel('因切换配置已停止。'); rememberReplyPosition(); leaveConnection(); selected=provider.value=p.preset;
    // Import explicitly starts an empty conversation. Preserve any existing
    // target editor (including a different provider's hand-written draft).
    const destination=draft();
    if(destination.prompt) destination.held.unshift({text:destination.prompt,pasteNotice:destination.pasteNotice});
    Object.assign(destination, {recovered:false,baseURL:p.baseURL, model:p.model, key:'', prompt:'', pasteNotice:'', reply:'', previousReply:false, replyScrollTop:null, codeRanges:null, history:[], removed:0, omitted:null, metrics:null, limitText:'', limitParam:modernLimit, status:'配置已载入；未读取密钥。'});
    restore();
}
function stageSelection(p) {
    resetCapability(); resetResidency(); controls();
    dismissModelSwitch(switchBox.contains(document.activeElement) || editor.contains(document.activeElement));
    pendingSelection=p;
    byId('selection-info').textContent='收到模型：'+p.name+' · '+p.model+' · '+p.baseURL+
        '。采用后将停止当前回复、打开空白对话，不导入密钥。';
    byId('selection-banner').hidden=false;
    syncReading();
}
byId('apply-selection').addEventListener('click',()=>{
    if (disposed || !pendingSelection) return; applyMetadata(pendingSelection);
    (connection.open?model:connection.querySelector('summary')).focus();
});
byId('dismiss-selection').addEventListener('click',()=>{
    clearSelection(); (connection.open?provider:connection.querySelector('summary')).focus();
});
async function receiveSelections() {
    const initialRevision=selectionRevision;
    if(typeof bridge?.onSelection==='function') {
        offSelection=bridge.onSelection(value=>{
            if(disposed) return;
            const p=metadata(value); if(!p || !p.model.trim()) return;
            ++selectionRevision; stageSelection(p);
        });
    }
    if(typeof bridge?.initialSelection!=='function') return;
    let value; try { value=await bridge.initialSelection(); } catch { return; }
    if(disposed || initialRevision!==selectionRevision) return;
    const p=metadata(value); if(!p || !p.model.trim()) return;
    const pristine=!interacted && !run && !catalog && !draft().metrics && !draft().history.length && !draft().reply &&
        selected==='openai' && provider.value===selected && endpoint.value===presets.openai[1] &&
        !model.value && !key.value && !prompt.value && !budget.value && !requestUsage.checked;
    if(pristine) applyMetadata(p); else stageSelection(p);
}
void receiveSelections();
// Import metadata only after an explicit click. Never look up, copy or request stored credentials.
async function enableSavedProfiles() {
    if (!bridge?.listProfiles) return;
    let entries;
    try { entries = await bridge.listProfiles(); } catch { return; }
    if (disposed || !Array.isArray(entries)) return;
    const profiles=entries.slice(0,200).map(metadata).filter(Boolean);
    if (!profiles.length) return;
    const list=byId('saved-profile');
    list.replaceChildren(...profiles.map((p,i) => new Option(p.name + (p.model ? ' · ' + p.model : ''),String(i))));
    byId('saved-settings').hidden=false;
    byId('import-profile').addEventListener('click', () => {
        const p = profiles[list.selectedIndex]; if (!p) return;
        applyMetadata(p);
    });
}
void enableSavedProfiles();

// Format only byte counts supplied by the server; zero is valid telemetry.
function residencyBytes(n) {
    if(!Number.isSafeInteger(n) || n<0) return null;
    if(n<1024) return n+' B';
    const power=Math.min(4,Math.floor(Math.log2(n)/10));
    return Number((n/1024**power).toFixed(2))+' '+['B','KiB','MiB','GiB','TiB'][power]+'（'+n+' B）';
}
psBtn.addEventListener('click',async()=>{
    if(psBtn.disabled || !capabilityScoped() || !validCapabilityTarget()) return;
    resetResidency();
    const ticket=psTicket={id:crypto.randomUUID(),loading:true};
    // Local identity check only. Never poll Ollama or retain the credential here.
    ticket.watch=setInterval(()=>{ if(psTicket===ticket && !capabilityScoped()){ resetResidency(); controls(); } },300);
    psStatus.textContent='正在读取当前服务的模型加载快照…'; controls();
    try {
        const info=await bridge.modelResidency({id:ticket.id,provider:'ollama',baseURL:endpoint.value.trim(),model:model.value.trim(),apiKey:key.value.trim()});
        if(psTicket!==ticket || !capabilityScoped()) return;
        if(!info || info.error) throw new Error();
        const at=new Date().toLocaleTimeString();
        let detail='状态未知：服务未提供能判断当前模型的快照。';
        if(info.state==='loaded') {
            const total=residencyBytes(info.sizeBytes), vram=residencyBytes(info.vramBytes);
            detail='当前实例已加载。'+(total===null?'':'服务报告大小：'+total+'。')+(vram===null?'':'显存：'+vram+'。');
        } else if(info.state==='not-listed') detail='快照未列出当前模型；这不证明内存已释放。';
        psStatus.textContent=at+' 快照 · '+detail+' 不会自动刷新。';
    } catch {
        if(psTicket===ticket && capabilityScoped()) psStatus.textContent='状态未知：无法读取运行快照，请检查 Ollama 地址、版本及权限。';
    } finally {
        if(psTicket===ticket){ ticket.loading=false; if(!capabilityScoped()) resetResidency(); controls(); }
    }
});
capabilityBtn.addEventListener('click',async()=>{
    if(capabilityBtn.disabled || !capabilityScoped() || !validCapabilityTarget()) return;
    resetCapability();
    const ticket=capability={id:crypto.randomUUID(),loading:true};
    // No secondary copy of the credential is retained in the UI ticket. Silent
    // autofill is checked both when IPC settles and while its result is displayed.
    ticket.watch=setInterval(()=>{if(capability===ticket && !capabilityScoped()){resetCapability(); controls();}},300);
    capabilityStatus.textContent='正在读取模型能力声明…'; controls();
    try {
        const result=await bridge.modelCapabilities({id:ticket.id,provider:'ollama',baseURL:endpoint.value.trim(),model:model.value.trim(),apiKey:key.value.trim()});
        if(capability!==ticket || !capabilityScoped()) return;
        if(!result || result.error) throw new Error();
        const label=v=>v===true?'已报告':v===false?'未列出':'未报告或不确定';
        const unknown=typeof result.completion!=='boolean' && typeof result.embedding!=='boolean';
        capabilityStatus.textContent=(unknown?'服务未报告有效能力清单。':'服务自报：')+'completion（文本生成）'+label(result.completion)+'；embedding（向量嵌入）'+label(result.embedding)+'。这不是实际生成验证。';
    } catch {
        if(capability===ticket && capabilityScoped()) capabilityStatus.textContent='未能读取模型能力声明，请检查模型 ID、接口与访问权限；未验证生成能力。';
    } finally {
        if(capability===ticket) {ticket.loading=false; if(!capabilityScoped()) resetCapability(); controls();}
    }
});

function dismissModelSwitch(returnFocus=false) {
    if (!pendingModelSwitch) return;
    const manual=pendingModelSwitch.manual;
    pendingModelSwitch=null; switchBox.hidden=true; switchTarget.textContent='';
    editor.hidden=true; candidate.value=''; editModel.setAttribute('aria-expanded','false');
    catalogSelect.value=''; controls();
    if(returnFocus && manual && !editModel.hidden) editModel.focus({preventScroll:true});
    else if(returnFocus && !catalogSelect.disabled) catalogSelect.focus({preventScroll:true});
}
editModel.addEventListener('click',()=>{
    if(disposed || run || !(protectedModel() || selected==='huggingface' && model.value.trim()) || changedIdentity() || provider.value!==selected) return;
    dismissModelSwitch(); hideReset();
    pendingModelSwitch={manual:true,preset:selected}; editor.hidden=false;
    editModel.setAttribute('aria-expanded','true'); candidate.value=model.value; controls(); candidate.focus(); candidate.select();
});
candidate.addEventListener('input',()=>{ applyManual.disabled=!pendingModelSwitch?.manual || !canApplyManual(); syncHFRoute(); });
hfRoute.addEventListener('change',()=>{
    const action=hfRoute.value; hfRoute.value='';
    if(disposed || run || !connection.open || !pendingModelSwitch?.manual || pendingModelSwitch.preset!=='huggingface' ||
        selected!=='huggingface' || provider.value!==selected || changedIdentity() || hfRoute.disabled) return;
    const m=hfModelPattern.exec(candidate.value.trim());
    if(!m) return;
    const pinned=action.startsWith('provider:') ? action.slice(9) : null;
    if(pinned!==null ? !catalogProviders(m[1]).includes(pinned) : !['default','fastest','cheapest'].includes(action)) return;
    const next=m[1]+(action==='default'?'':':'+(pinned??action));
    if(next.length>candidate.maxLength) return;
    candidate.value=next; applyManual.disabled=!canApplyManual(); candidate.focus({preventScroll:true});
});
candidate.addEventListener('keydown',e=>{if(e.key==='Enter' && !e.isComposing) e.preventDefault();});
byId('keep-manual-model').addEventListener('click',()=>{if(pendingModelSwitch?.manual) dismissModelSwitch(true);});
applyManual.addEventListener('click',()=>{
    const p=pendingModelSwitch;
    if(!p?.manual || disposed || run) return;
    if(!connection.open || p.preset!==selected || provider.value!==selected || changedIdentity()) {dismissModelSwitch(true); return;}
    if(!canApplyManual()) return;
    const id=candidate.value.trim();
    dismissModelSwitch(); model.value=id; save(); controls(); model.focus({preventScroll:true});
});
connection.addEventListener('toggle',()=>{
    if(!connection.open) dismissModelSwitch();
});
function resetCatalog() {
    dismissModelSwitch();
    const previous=catalog;
    clearInterval(catalogWatch); catalogWatch=undefined; catalog=null;
    if (previous?.loading && typeof bridge?.cancelModels==='function') {
        Promise.resolve(bridge.cancelModels(previous.id)).catch(()=>{});
    }
    catalogSelect.replaceChildren(new Option('手动填写或查询后选择',''));
    catalogFilter.value=''; catalogCount.textContent='';
    catalogStatus.textContent='点击查询才会联系当前接口，不会自动更改模型。'; controls();
}
function currentCatalog(ticket) {
    if (!ticket || ticket!==catalog) return false;
    if (provider.value!==selected || ticket.preset!==selected || draft().baseURL!==endpoint.value || draft().key!==key.value) {
        resetCatalog(); return false;
    }
    if(pendingModelSwitch && !pendingModelSwitch.manual && (changedIdentity() || pendingModelSwitch.filter!==catalogFilter.value ||
        pendingModelSwitch.id!==catalogSelect.value)) dismissModelSwitch();
    return true;
}
function filterCatalog(ticket, page) {
    const terms=catalogFilter.value.slice(0,160).trim().toLowerCase().split(/\s+/u).filter(Boolean);
    const key=terms.join(' ');
    // This index belongs to this directory response, never to another service.
    let view=ticket.catalogView, changed=!view || view.ids!==ticket.ids;
    if(changed) view=ticket.catalogView={ids:ticket.ids, lower:null, key:null};
    changed ||= view.key!==key;
    if(changed){
        view.key=key;
        if(terms.length){
            view.lower ??= ticket.ids.map(id=>id.toLowerCase());
            view.found=ticket.ids.filter((_,i)=>terms.every(term=>view.lower[i].includes(term)));
        } else view.found=ticket.ids;
    }
    const found=view.found, matches=found.length, pages=Math.ceil(matches/CATALOG_VIEW);
    const target=Math.max(0,Math.min(pages-1, page ?? (changed ? 0 : ticket.page)));
    // An equivalent edit or the input following compositionend must not destroy
    // the native selection, page or its option nodes.
    if(!changed && ticket.page===target) return;
    if(!pendingModelSwitch?.manual) dismissModelSwitch();
    ticket.pages=pages; ticket.page=target;
    const start=target*CATALOG_VIEW, visible=found.slice(start,start+CATALOG_VIEW);
    ticket.visible=visible;
    catalogSelect.replaceChildren(new Option(matches ? '选择一个模型（可继续手动填写）' : '没有匹配项',''),
        ...visible.map(id=>new Option(ticket.loadState ? id+' · '+(ticket.loadState.get(id) || '加载状态未知') : id,id)));
    catalogCount.textContent='匹配 '+matches+' / '+ticket.ids.length+' 个模型'+
        (pages>1?' · 第 '+(ticket.page+1)+' / '+pages+' 页，显示 '+(start+1)+'–'+(start+visible.length)+'。':'。');
    controls();
}
function catalogFailure(error) {
    // Never render free-form errors or provider response bodies. Only these status
    // codes and a bounded, validated delay are safe to show alongside local text.
    const messages=new Map([
        [401,'认证失败，请核对该服务的 API Key。'],
        [403,'没有模型列表读取权限，请检查密钥权限和项目访问设置。'],
        [404,'未找到模型列表，请核对接口基址和选择的协议。'],
        [413,'服务拒绝了请求大小。请核对接口基址和代理限制。'],
        [429,'服务限制了请求，请检查配额或稍后再查。'],
        [503,'服务暂不可用，请稍后再查。'],
        [529,'服务当前过载，请稍后手动查询。'],
    ]);
    const code=error?.status;
    if (code===undefined) {
        const diagnostic=new Map([
            ['CATALOG_CONNECTION','未能连接到服务或连接已中断，请检查网络和接口基址。'],
            ['CATALOG_TIMEOUT','等待模型目录超时，可稍后手动重试。'],
            ['CATALOG_FORMAT','返回内容不是有效的模型目录，请使用 API 基址，不要填写网页地址。'],
            ['CATALOG_TOO_LARGE','模型目录响应过大，已停止读取。'],
        ]).get(error?.code);
        if (diagnostic) return '查询失败：'+diagnostic+' 仍可手动填写模型 ID。';
    }
    const message=messages.get(code) || (Number.isInteger(code) && code>=500 && code<=599 ? '服务端出错，请稍后手动查询或联系服务商。' : '');
    if (!message) return '查询失败。请核对接口、凭证及模型列表权限；仍可手动填写。';
    const delay=error.retryAfterSeconds;
    const wait=[429,503,529].includes(code) && Number.isSafeInteger(delay) && delay>=0 && delay<=86400
        ? ' 服务建议等待 '+delay+' 秒再手动查询。' : '';
    return '查询失败（HTTP '+code+'）：'+message+wait+' 仍可手动填写模型 ID。';
}
if (typeof bridge?.listModels==='function') {
    byId('catalog').hidden=false;
    let composingCatalog=null;
    catalogFilter.addEventListener('compositionstart',()=>{ composingCatalog=catalog; });
    catalogFilter.addEventListener('compositionend',()=>{
        const ticket=composingCatalog; composingCatalog=null;
        if(currentCatalog(ticket)) filterCatalog(ticket);
    });
    catalogFilter.addEventListener('input',e=>{
        if(!e.isComposing && composingCatalog!==catalog && currentCatalog(catalog)) filterCatalog(catalog);
    });
    for (const [button,step,other] of [[catalogPrev,-1,catalogNext],[catalogNext,1,catalogPrev]]) {
        button.addEventListener('click',()=>{
            const ticket=catalog;
            if (disposed || run || !currentCatalog(ticket) || ticket.loading || pendingModelSwitch?.manual || button.disabled) return;
            const page=ticket.page+step;
            if (page<0 || page>=ticket.pages) return;
            const focused=document.activeElement===button;
            filterCatalog(ticket,page);
            if (focused && button.disabled && !other.disabled) other.focus({preventScroll:true});
        });
    }
    catalogFilter.addEventListener('keydown',e=>{ if(e.key==='Enter'&&!e.isComposing) e.preventDefault(); });
    catalogBtn.addEventListener('click', async () => {
        if (catalog?.loading) {
            // Retire this lookup before IPC settles; the chat stream has a separate ID.
            resetCatalog(); catalogStatus.textContent='已取消查询。可重新查询，也可手动填写模型 ID。';
            return;
        }
        if (provider.value!==selected || !endpoint.value.trim() || !endpoint.checkValidity()) return;
        save(); resetCatalog();
        // Only metadata is retained here. The key is used solely for this explicit IPC request.
        const ticket=catalog={id:crypto.randomUUID(),preset:selected,ids:[],loading:true};
        catalogStatus.textContent='正在查询当前服务…'; controls();
        // Password managers do not always send input/change events. Poll only while an actual catalog exists.
        catalogWatch=setInterval(()=>{
            if(currentCatalog(ticket) && ticket.limits && model.value!==ticket.hintModel) controls();
        },300);
        try {
            const result=await bridge.listModels({id:ticket.id,provider:presets[selected][0],baseURL:endpoint.value.trim(),apiKey:key.value.trim()});
            if (!currentCatalog(ticket)) return;
            if (result?.error) { catalogStatus.textContent=catalogFailure(result.error); return; }
            if (!Array.isArray(result?.models)) throw new Error();
            const ids=new Set(); let clipped=Boolean(result.truncated);
            for (const id of result.models) {
                if (typeof id!=='string' || !id.trim() || id.length>512 || ids.has(id)) continue;
                if (ids.size===CATALOG_LIMIT) { clipped=true; break; } ids.add(id);
            }
            if(ticket.preset==='huggingface' && Array.isArray(result.providerRoutes)) {
                ticket.routes=new Map();
                let left=2048;
                for(const row of result.providerRoutes.slice(0,CATALOG_LIMIT)) {
                    if(!left) break;
                    if(!ids.has(row?.id) || ticket.routes.has(row.id) || !Array.isArray(row.providers)) continue;
                    const slugs=[...new Set(row.providers.slice(0,64).filter(validHFSlug))].slice(0,left);
                    if(slugs.length) {ticket.routes.set(row.id,slugs); left-=slugs.length;}
                }
            }
            if(ticket.preset==='openrouter' && Array.isArray(result.outputLimits)) {
                ticket.limits=new Map();
                for(const row of result.outputLimits.slice(0,CATALOG_LIMIT)) {
                    if(!ids.has(row?.id) || !Number.isSafeInteger(row.maxTokens) || row.maxTokens<1) continue;
                    const previous=ticket.limits.get(row.id);
                    ticket.limits.set(row.id,previous!==undefined && previous!==row.maxTokens ? null : row.maxTokens);
                }
            }
            if (ticket.preset==='lmstudio') {
                ticket.loadState=new Map();
                ticket.toolTraining=new Map();
                for(const [list,label] of [[result.toolTrainedIds,'是'],[result.notToolTrainedIds,'否']]){
                    if(Array.isArray(list)) for(const id of list.slice(0,CATALOG_LIMIT)){
                        if(!ids.has(id)) continue;
                        const prev=ticket.toolTraining.get(id);
                        ticket.toolTraining.set(id,prev && prev!==label ? '未知' : label);
                    }
                }
                // Annotate only IDs in this snapshot; never use labels as request IDs.
                for (const [list,label] of [[result.unloadedIds,'未加载'],[result.loadedIds,'已加载']]) {
                    if (Array.isArray(list)) for (const id of list.slice(0,CATALOG_LIMIT)) {
                        if (ids.has(id)) ticket.loadState.set(id,label);
                    }
                }
            }
            ticket.ids=[...ids]; filterCatalog(ticket);
            catalogStatus.textContent=ticket.ids.length ? '服务返回 '+ticket.ids.length+' 个模型，未验证对话能力。'+(clipped?'列表已截断，可手动填写其他 ID。':'请选择要使用的模型。') :
                '服务没有返回模型 ID，仍可手动填写。';
            if(ticket.loadState && ticket.ids.length) catalogStatus.textContent+=' 加载状态以上次查询为准。查询和选择不会加载模型；发送给未加载的模型时，LM Studio 可能会按需加载。';
        } catch {
            if (!currentCatalog(ticket)) return;
            catalogStatus.textContent=catalogFailure();
        } finally {
            if (currentCatalog(ticket)) {
                ticket.loading=false; if (!ticket.ids.length) clearInterval(catalogWatch); controls();
            }
        }
    });
    catalogSelect.addEventListener('change', () => {
        const ticket=catalog, id=catalogSelect.value;
        dismissModelSwitch();
        showToolTraining();
        if (!currentCatalog(ticket) || disposed || run || changedIdentity() || !ticket.visible?.includes(id) || id===model.value) return;
        if(draft().history.length || draft().reply || draft().metrics) {
            catalogSelect.value=id;
            hideReset(); pendingModelSwitch={ticket,id,filter:catalogFilter.value};
            switchTarget.textContent='切换到 '+id+'？将清空当前上下文、回复和请求指标；普通草稿保留，取回的草稿单独隔离。';
            switchBox.hidden=false; controls(); keepModel.focus(); return;
        }
        model.value=id; save(); controls();
    });
    keepModel.addEventListener('click',()=>dismissModelSwitch(true));
    byId('apply-model-switch').addEventListener('click',()=>{
        const p=pendingModelSwitch;
        if(!p || disposed || run || !currentCatalog(p.ticket) || pendingModelSwitch!==p || !p.ticket.visible?.includes(p.id)) return;
        dismissModelSwitch(true); model.value=p.id; save(); controls();
    });
}
