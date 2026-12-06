// Local, user-initiated export of one already visible structured result.
// No session lookup, network/storage API, submission, background action or verification.
const CONTROL=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/u;
function literal(s,limit){
    if(typeof s!=='string'||s.length>limit||CONTROL.test(s)) throw new TypeError('笔记字段不是可显示的文本或超出长度限制');
    return s.replace(/\r\n?|\u2028|\u2029/g,'\n');
}
function stem(s){
    // Fixed "WP-" prefix prevents Windows device names (CON, NUL, etc.) and dotfiles.
    return Array.from(s.normalize('NFC').replace(/[\\/:"*?<>|\u0000-\u001f]/gu,' ')
        .replace(/[\s.]+/gu,' ').trim()).slice(0,50).join('').trim()||'未命名题目';
}
const state=s=>s==='wrong'||s==='ruled_out'?'已排除':s==='verified'||s==='confirmed'?'本地记录已确认（非平台回执）':'待确认（非平台回执）';
// Indent EVERY line, including blank lines; untrusted markup is literal Markdown code.
const block=s=>s.split('\n').map(line=>'    '+line).join('\n');
export function buildWriteup(record, summary=''){
    const topic=literal(record?.topic??'',4096)||'未归类', value=literal(record?.value,65536), note=literal(summary,65536);
    if(!value.trim()) throw new TypeError('没有可导出的结果');
    return {filename:'WP-'+stem(topic)+'.md',markdown:[
        '# 解题记录（草稿）','', '## 题目','',block(topic),'','## 结果记录','',block(value),'',
        '记录状态：'+state(record.status)+'。','','## 解题过程','',
        note.trim()?block(note):'（待填写：写下自己得到上述结果的依据和步骤。）','',
    ].join('\n')};
}
export function downloadWriteup(record, summary=''){
    const {filename,markdown}=buildWriteup(record,summary);
    const url=URL.createObjectURL(new Blob([markdown],{type:'text/markdown;charset=utf-8'}));
    let a;
    try{
        a=document.createElement('a');a.href=url;a.download=filename;
        document.body.appendChild(a);a.click();
    } finally {
        a?.remove();
        // Leave enough time for Chromium to resolve the local download.
        setTimeout(()=>URL.revokeObjectURL(url),1500);
    }
    return filename; // download requested, not a promise that the OS saved a file
}
