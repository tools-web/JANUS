// Presentation only: join explicit fields already delivered for the CURRENT view.
// Never inspect messages, tools, files, network responses, or other sessions.
const EXACT = /^([\p{L}\p{N}_][\p{L}\p{N}_.-]{0,63})\{([^{}\r\n\u2028\u2029]+)\}$/u;
const EXAMPLE = /^(?:内容|示例|示例内容|示例值|样例|占位|占位符|此处填写(?:内容|flag)|在此填写(?:内容|flag)|填入(?:内容|flag)|答案示例|flag|flag[_ -]?here|your[_ -]?(?:flag|answer|value)(?:[_ -]?here)?|flag[_ -]?value|placeholder|example(?:[_ -]?(?:value|flag|content))?|sample[_ -]?(?:value|flag|content)|insert[_ -]?(?:flag|value)(?:[_ -]?here)?|content)$/iu;
function literal(s) {
    if (typeof s !== 'string' || s.length>8192 || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(s)) return '';
    const value=s.trim(), m=EXACT.exec(value);
    if (!m) return '';
    const body=m[2].trim();
    if (!body || /(?:\.\.\.|…|⋯)\s*$/u.test(body) || /^[.?？*＊…⋯_×\s]+$/u.test(body)) return '';
    // Recognize only whole placeholder expressions, not words inside real results.
    // Leave ordinary punctuation, original case, non-ASCII letters and spacing untouched.
    const wrapped=body.match(/^(?:<([^<>]+)>|\[([^\[\]]+)\]|【([^【】]+)】)$/u);
    const label=wrapped?(wrapped[1]??wrapped[2]??wrapped[3]).trim():body;
    return EXAMPLE.test(label) ? '' : value;
}
const rank={candidate:0,verified:1,wrong:2};
const combine=(a,b)=>rank[b]>rank[a]?b:a;
export function projectResultRows(state, resolveTopic = s => s) {
    const byValue=new Map();
    const owners=new Map();
    for(const o of Array.isArray(state?.resultOwners)?state.resultOwners:[]) {
        const value=literal(o?.value), title=recordTopic(o?.topic), ref=typeof o?.ref==='string'?o.ref:null;
        if(!value||!title||ref===null)continue;
        const k=JSON.stringify([ref,value]);owners.set(k,!owners.has(k)||owners.get(k)===title?title:'');
    }
    const byGoal=new Map(),byRef=new Map();
    const addGoal=(m,k,title)=>{if(k&&title)m.set(k,!m.has(k)||m.get(k)===title?title:'');};
    for(const g of Array.isArray(state?.notes?.items)?state.notes.items:[]){
        if(g?.arch||g?.kind!=='goal')continue;
        const title=resolveTopic(recordTopic(g.topic))||recordTopic(g.challengeName);
        addGoal(byGoal,textId(g.id),title);
        // An unqualified ID is insufficient across multiple grounds; goalId is
        // always an exact, session-local note reference.
        if(textId(g.groundId)||state?.competition?.scope?.length===1)addGoal(byRef,referenceOf(g),title);
    }
    function put(raw,source,status) {
        const value=literal(raw);
        if(!value) return;
        const ref=referenceOf(source),goal=textId(source?.goalId);
        const explicit=resolveTopic(recordTopic(source?.topic));
        const possible=new Set([recordTopic(source?.challengeName), ref && owners.get(JSON.stringify([ref,value])),
            goal && byGoal.get(goal),ref && byRef.get(ref)].filter(Boolean));
        const topic=explicit || (possible.size===1?[...possible][0]:'');
        const key=topic || ((ref||goal) ? '\u0000'+JSON.stringify([textId(source?.groundId),textId(source?.challengeId),goal]) : '');
        let topics=byValue.get(value);
        if(!topics)byValue.set(value,topics=new Map());
        topics.set(key,combine(topics.get(key)??'candidate',status));
    }
    if(Array.isArray(state?.flags))for(const f of state.flags){
        if(!f)continue;
        put(f.value,f,f.status==='verified'?'verified':f.status==='wrong'?'wrong':'candidate');
    }
    if(Array.isArray(state?.notes?.items))for(const n of state.notes.items){
        if(!n || n.arch || (n.kind!=='flag'&&n.kind!=='answer'))continue;
        put(n.text,n,n.status==='confirmed'?'verified':n.status==='ruled_out'?'wrong':'candidate');
    }
    const result=[];
    for(const [value,topics] of byValue){
        if(topics.has('')) {
            const owner=owners.get(JSON.stringify(['',value]));
            const onlyOther=topics.size===2?[...topics.keys()].find(k=>k!==''):null;
            // An unscoped receipt relates only to the unscoped copy, never to a
            // record with an unresolved explicit reference (even with the same literal).
            const target=owner || onlyOther;
            if(target){topics.set(target,combine(topics.get(target)??'candidate',topics.get('')));topics.delete('');}
        }
        for(const [key,status] of topics){
            const unresolved=key.startsWith('\u0000');
            result.push(unresolved?{value,topic:'',status,ownershipRef:key.slice(1)}:{value,topic:key,status});
        }
    }
    return result;
}
export { literal as displayFlagLiteral };

// 2.6.66：「已解」只认真拿到的结果。答案写的是「未解出 / 没拿到 flag」，或在要交 flag 的场景里答案里根本没有 flag，
// 都只算「思路」（做到哪一步了），不计入已解。普通问答（取证题的 IP、路径等）不受影响。
const UNSOLVED = /未(?:能)?解出|没(?:能)?解出|未解开|没解开|未做出|没做出|(?:未|没)(?:能)?(?:拿到|找到|得到|获取到?|获得)\s*flag|(?:拿不到|找不到|得不到|无法(?:拿到|找到|得到|获取|获得))\s*flag|(?:无|没有)\s*flag(?![\w{])|\bunsolved\b|\bnot\s+(?:yet\s+)?solved\b|\bno\s+flag\b/iu;
const FLAG_IN_TEXT = /(?<![\p{L}\p{N}_])[A-Za-z][A-Za-z0-9_-]{1,31}\{[^{}\s]{4,}\}/u;
const hasRealFlag = (text) => Boolean(literal(text)) || (typeof text === 'string' && text.length <= 8192 && FLAG_IN_TEXT.test(text) && [...text.matchAll(new RegExp(FLAG_IN_TEXT, 'gu'))].some(m => literal(m[0])));
/** 这条会话是不是「要交 flag」的场景：比赛 / CTF、AWDP 工作流，或已经出现过真 flag（占位示例不算） */
export function isFlagContext(state, ctfWorkflow = false) {
    if (ctfWorkflow || state?.competition) return true;
    if (Array.isArray(state?.flags) && state.flags.some(f => f && literal(f.value))) return true;
    return (Array.isArray(state?.notes?.items) ? state.notes.items : []).some(n => n && !n.arch && (n.kind === 'flag' || n.kind === 'answer') && n.status !== 'ruled_out' && hasRealFlag(n.text));
}
/** 一条答案 / flag 记录算什么：solved（已解）· candidate（候选，待确认）· approach（只是思路）· wrong（已排除） */
export function answerOutcome(note, flagContext = false) {
    if (!note || note.status === 'ruled_out') return 'wrong';
    const text = typeof note.text === 'string' ? note.text : '';
    if (!literal(text) && UNSOLVED.test(text)) return 'approach';
    if ((note.kind === 'flag' || flagContext) && !hasRealFlag(text)) return 'approach';
    return note.status === 'confirmed' ? 'solved' : 'candidate';
}

const NO_TOPIC = /^(?:未归档|未关联|未归类|未分类|未指定题目|题目未关联|未命名题目|待认领|待归类)$/u;
const recordTopic = s => { const t=clean(s);return NO_TOPIC.test(t) ? '' : t; };
function referenceOf(r) {
    const cid=textId(r?.challengeId), gid=textId(r?.groundId);
    return cid ? JSON.stringify([gid,cid]) : '';
}
// For the UI projection only. A recorded explicit title/ID belongs to that result,
// not to the session's latest task. No prompts, labels, transcripts or receipt bodies.
export function knownResultOwners(campaign,flags,notes,digest) {
    const directory=campaign?.challenges;
    if (!directory || typeof directory!=='object' || Array.isArray(directory)) return [];
    const todo=new Map(), refs=new Map();
    function add(raw,r) {
        const value=literal(raw),ref=referenceOf(r);
        if(!value || recordTopic(r?.topic) || recordTopic(r?.challengeName)) return;
        let values=todo.get(ref);
        if(!values)todo.set(ref,values=new Set());
        values.add(value);if(ref)refs.set(ref,JSON.parse(ref));
    }
    if(Array.isArray(flags))for(const r of flags)add(r?.value,r);
    if(Array.isArray(notes?.items))for(const n of notes.items)
        if(n && !n.arch && (n.kind==='flag'||n.kind==='answer'))add(n.text,n);
    const scope=new Set((Array.isArray(campaign.groundIds)?campaign.groundIds:[]).map(textId).filter(Boolean));
    const match=(table,key,row)=>{
        if(!table.has(key)) table.set(key,row);
        else {const p=table.get(key);if(!p||p.gid!==row.gid||p.id!==row.id||p.title!==row.title)table.set(key,null);}
    };
    const account=textId(campaign.accountId);
    const receipts=account&&campaign.submissions&&typeof campaign.submissions==='object'&&typeof digest==='function'&&todo.has('');
    const priorTargets=[];
    if(receipts){
        const values=new Map();
        const claims=Object.entries(campaign.submissions);
        if(claims.length)for(const v of todo.get('')){
            const h=digest(v);if(/^[a-f0-9]{64}$/.test(h))values.set(h,v);
        }
        for(const [key,s] of claims){
            if(!s || !['unknown','accepted'].includes(s.status))continue;
            const gid=textId(s.groundId),cid=textId(s.challengeId);
            if(!gid||!cid||(scope.size&&!scope.has(gid))||!key.startsWith(account+'/'+gid+'/'+cid+'/'))continue;
            const value=values.get(key.slice(key.lastIndexOf('/')+1));
            if(value) priorTargets.push({gid,cid,value});
        }
    }
    if(!refs.size&&!priorTargets.length)return [];
    const byId=new Map(),primary=new Map(),result=[];
    for(const c of Object.values(directory)) {
        const gid=textId(c?.groundId),id=textId(c?.id),alt=textId(c?.friendlyId),title=recordTopic(c?.name);
        if(!gid||!id||!title||(scope.size&&!scope.has(gid)))continue;
        const row={gid,id,title};
        match(primary,JSON.stringify([gid,id]),row);
        for(const term of new Set([id,alt].filter(Boolean))) {
            match(byId,JSON.stringify([gid,term]),row);
            if(scope.size===1 && scope.has(gid)) match(byId,JSON.stringify(['',term]),row);
        }
    }
    for(const [ref] of refs){
        const row=byId.get(ref);if(row)for(const value of todo.get(ref))result.push({value,ref,topic:row.title});
    }
    const byValue=new Map();
    for(const {gid,cid,value} of priorTargets){
        const row=primary.get(JSON.stringify([gid,cid]));if(row)match(byValue,value,row);
    }
    for(const [value,row] of byValue)if(row)result.push({value,ref:'',topic:row.title});
    return result;
}

/**
 * Display metadata only. Resolve topics already attached to complete local records
 * against this session's in-memory directory, including solved/non-pending rows.
 * Never read messages, tools, files, instances, or submissions. Never return the catalog.
 * undefined = no directory available (older/partial snapshots may use their local index).
 */
export function knownResultTopics(campaign,flags,notes) {
    const directory=campaign?.challenges;
    if (!directory || typeof directory!=='object' || Array.isArray(directory)) return undefined;
    const safe=t=>typeof t==='string' && t.length<=512 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(t)?t.trim():'';
    const id=v=>typeof v==='number' && Number.isSafeInteger(v)?String(v):safe(v);
    const wanted=new Set();
    const add=(topic,value)=>{const t=safe(topic); if(t && literal(value))wanted.add(t);};
    if(Array.isArray(flags))for(const r of flags)add(r?.topic,r?.value);
    if(Array.isArray(notes?.items))for(const n of notes.items)
        if(n && !n.arch && (n.kind==='flag'||n.kind==='answer'))add(n.topic,n.text);
    if(!wanted.size)return [];
    const scope=new Set((Array.isArray(campaign.groundIds)?campaign.groundIds:[]).map(id).filter(Boolean));
    const matches=new Map(), titles=new Set();
    for(const r of Object.values(directory)){
        const groundId=id(r?.groundId),primary=id(r?.id),friendly=id(r?.friendlyId),name=safe(r?.name);
        if(!groundId || !primary || !name || (scope.size && !scope.has(groundId)))continue;
        if(wanted.has(name))titles.add(name);
        for(const key of new Set([primary,friendly].filter(Boolean))){
            const aliases=[groundId+'/'+key];
            if(scope.size===1 && scope.has(groundId))aliases.push(key);
            for(const topic of aliases){
                if(!wanted.has(topic))continue;
                const previous=matches.get(topic);
                if(previous===null)continue;
                if(previous && (previous.groundId!==groundId || previous.id!==primary || previous.name!==name)){
                    matches.set(topic,null);continue;
                }
                matches.set(topic,{topic,groundId,id:primary,name});
            }
        }
    }
    // An exact existing title takes precedence over an ID; duplicates are not guessed.
    return [...wanted].map(topic=>!titles.has(topic) && matches.get(topic)).filter(Boolean);
}

// UI-only title lookup. The session envelope already contains a *partial* public
// catalog (competition.next); do not look inside prose, use fuzzy matching or fetch.
// WeakMap lifetime is the current renderer's existing per-session view object.
const catalogByView = new WeakMap();
const clean = s => typeof s === 'string' && s.length <= 512 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s) ? s.trim() : '';
const textId = x => (typeof x === 'number' && Number.isSafeInteger(x)) ? String(x) : clean(x);
const identity = s => s;
export function displayTopicResolver(view) {
    if (!view || !view.sid) return identity;
    // With a full-directory projection, only this exact topic-to-title reply is authoritative.
    // A missing key may be ambiguous across both solved and pending topics: do not guess from next.
    if (Array.isArray(view.state?.resultTopics)) {
        const titles = new Map(view.state.resultTopics.map(r=>[clean(r?.topic),clean(r?.name)]).filter(([k,v])=>k&&v));
        return raw=>{ const topic=clean(raw);return titles.get(topic)||topic; };
    }
    const campaign = view.state?.competition;
    const scopes = [...new Set((Array.isArray(campaign?.scope) ? campaign.scope : []).map(textId).filter(Boolean))].sort();
    const sig = JSON.stringify(scopes);
    let cache = catalogByView.get(view);
    if (!cache || cache.sid !== view.sid || (scopes.length && cache.scope !== sig)) {
        cache = {sid:view.sid, scope:sig, rows:new Map(), keys:new Map(), names:new Set(), one:scopes.length === 1 ? scopes[0] : ''};
        catalogByView.set(view, cache);
    }
    let changed = false;
    for (const row of Array.isArray(campaign?.next) ? campaign.next : []) {
        const ground=textId(row?.groundId), id=textId(row?.id), alias=textId(row?.friendlyId), name=clean(row?.name);
        if (!ground || !id || !name || (scopes.length && !scopes.includes(ground))) continue;
        const k=JSON.stringify([ground,id]), old=cache.rows.get(k);
        if (!old || old.alias !== alias || old.name !== name) {
            cache.rows.set(k,{ground,id,alias,name}); changed=true;
        }
    }
    if (changed) {
        cache.keys.clear(); cache.names.clear();
        for (const row of cache.rows.values()) {
            cache.names.add(row.name);
            for (const alias of [row.id, row.alias].filter(Boolean)) {
                for (const k of (cache.one === row.ground ? [alias, row.ground+'/'+alias] : [row.ground+'/'+alias])) {
                    if (cache.keys.has(k) && cache.keys.get(k) !== row) cache.keys.set(k,null);
                    else cache.keys.set(k,row);
                }
            }
        }
    }
    return raw => {
        const s=clean(raw);
        if (!s || cache.names.has(s)) return s;
        return cache.keys.get(s)?.name || s;
    };
}
