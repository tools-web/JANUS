// Render a workflow checkpoint and session activity as distinct sources of progress.
// This projection is deliberately read-only: a chat turn cannot resume a workflow.
const words = {
    pending: '待办', starting: '启动中', resumed: '恢复中', resuming: '恢复中',
    running: '进行中', in_progress: '进行中', waiting: '等待确认', completed: '完成',
    done: '完成', succeeded: '完成', failed: '失败', error: '失败', skipped: '已跳过',
    paused: '已暂停', cancelled: '已取消', canceled: '已取消', stopped: '已停止',
    aborted: '已停止', interrupted: '已中断',
};
const norm = v => String(v ?? '').trim().toLowerCase();
const countDone = rows => rows.filter(r => r.word === '完成').length;
export function workflowProgress(w) {
    if (!w || !Array.isArray(w.steps) || !w.steps.length || w.isActivity) return null;
    const phase = norm(w.phase || w.status), res = norm(w.result);
    const index = Number.isSafeInteger(w.index) && w.index >= 0 && w.index < w.steps.length ? w.index : -1;
    const cur = w.steps[index], active = w.active === true;
    const label = active ? (['resuming','resumed'].includes(phase) ? '恢复中' :
        norm(cur?.status) === 'waiting' || phase === 'waiting' ? '等待确认' : phase === 'starting' ? '启动中' : '运行中') :
        (['interrupted','cancelled','canceled','paused'].includes(phase) ? words[phase] :
            words[res] || words[phase] || '未在运行');
    const finished = !active && label === '完成';
    const title = finished ? '已完成' : label;
    const rows = w.steps.map((s,i) => {
        let word = words[norm(s.status)] || '待办';
        if (i === index && active && ['恢复中','启动中','等待确认'].includes(label)) word = label;
        else if (i === index && active && word === '待办') word = '进行中';
        else if (i === index && !active && ['已取消','已停止','已暂停','已中断'].includes(label) &&
            ['待办','进行中','已停止','已取消','已暂停','已中断','等待确认'].includes(word)) word = label;
        return {text:s.title, word};
    });
    const done = countDone(rows), total = rows.length;
    const name = w.name || '工作流', pos = index >= 0 ? (index+1)+'/'+total : '';
    const line = name+' · '+title+(finished ? ' · '+done+'/'+total+' 步完成' : pos ? ' · 第 '+pos+' 步' : '');
    return {name, title, line, pos, rows, active, finished, done, total, step:cur?.title || ''};
}
export function sessionProgress(st = {}, items = []) {
    const wf = workflowProgress(st.workflow);
    const todos = (st.todos || []).map(t => ({text:(t.status === 'in_progress' && t.activeForm) || t.content, word:words[norm(t.status)] || '待办'}));
    // A stopped workflow is a checkpoint, not the status of detached work. A
    // foreground turn can finish while background agents or commands still run.
    // Use only current per-session counts; historical item badges are not liveness.
    if (wf && !wf.active && !st.running) {
        const liveCount = n => Number.isSafeInteger(n) && n > 0 ? n : 0;
        const agents = liveCount(st.bgAgents), commands = liveCount(st.bgCommands);
        if (agents || commands) {
            const work = [agents && `${agents} 个后台子 Agent`, commands && `${commands} 个后台命令`].filter(Boolean).join('、');
            const label = '后台运行中 · ' + work, note = '原工作流：' + wf.line;
            return {kind:'activity',label,short:'后台运行中',hint:label+'\n'+note,header:label,
                rows:wf.rows,note,done:0,total:0,wf};
        }
    }
    // An active run owns its own counter. A completed run remains visible on its final frame.
    if (wf && (wf.active || !st.running)) {
        return {kind:'workflow', label:wf.line, short:wf.title+' '+(wf.finished?wf.done+'/'+wf.total:wf.pos),
            hint:[wf.line,wf.step].filter(Boolean).join(' · '), rows:wf.rows,
            header:wf.name+' · '+wf.done+'/'+wf.total+' 已完成 · '+wf.title, done:wf.done,total:wf.total,wf};
    }
    const note = wf ? '原工作流：'+wf.line : '';
    if (todos.length) {
        const done = countDone(todos), total = todos.length, i = todos.findIndex(r => r.word==='进行中');
        const count = done+'/'+total;
        return {kind:'todos',label:'会话计划 · '+count+' 已完成'+(i>=0?' · '+todos[i].text:''),
            short:'会话计划 '+count, hint:[i>=0?todos[i].text:'会话计划',note].filter(Boolean).join('\n'),
            header:'会话计划 · '+count+' 已完成',rows:todos,note,done,total,wf};
    }
    if (wf && st.running) {
        let action = typeof st.status === 'string' ? st.status.trim() : '';
        for (let i = items.length-1; i >= 0; i--) {
            const it = items[i];
            if (it.kind === 'user') break;
            if (it.kind === 'tool' && !it.parentId && it.status === 'running') {
                action = it.label || it.name || action;
                break;
            }
        }
        const label = '会话运行中'+(action?' · '+action:'');
        return {kind:'activity', label, short:'会话运行中',hint:label+'\n'+note,header:label,
            rows:wf.rows,note,done:0,total:0,wf};
    }
    return null;
}

// An IPC open/peek/reset response can arrive after a newer pushed state. Use that
// live state and its matching card, never a guessed monotonic workflow step index.
export function mergeLiveProgress(snapshot, before, live) {
    if (!snapshot || !live || before === live.state || live.lastPushedState !== live.state) return snapshot;
    const wf = live.state.workflow;
    const sameRun = r => r?.id === wf?.id && r?.started === wf?.started;
    const items = snapshot.items.map(it => wf && it.kind === 'workflow' && sameRun(it.run) ? {...it,run:wf} : it);
    if (wf && !items.some(it => it.kind==='workflow' && sameRun(it.run))) {
        const card = live.items.findLast(it => it.kind==='workflow' && sameRun(it.run));
        if (card) items.push({...card,run:wf});
    }
    return {...snapshot,state:live.state,items};
}
