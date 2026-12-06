"""Exact, reviewed UI-only ports from v67. Do not transplant main/panel whole."""
import difflib
import hashlib
import subprocess
from pathlib import Path

MAIN="desktop/renderer/src/main.js"
PANEL="desktop/renderer/src/panel.js"
PRE={
 "2.6.64": ("a499c8a3ea1f381b95186ab681fd0a37b072ce55","bd66b6847bd861e18cabbabe0fd6e9a75d9f59fd"),
 "2.6.65": ("4d176d876845ce0b441a4c1e8bd89b3561adec55","8bae2afdd61a743703e02f8729e06f54cb521c70"),
 "2.6.66": ("4d176d876845ce0b441a4c1e8bd89b3561adec55","720b2d103940c3942838acf79411e86a09f064c3"),
 "2.6.67": ("ad9ce22a1765009a39ae5c788f9615979b950281","83c0f9301471ad868b80ae7237eec03730e61ff7"),
}
POST=("86695fa2ce0006c722f30f8a885b9b395a722209","22814b47a079b074ee13f7990929360ff9cc5130")
def blob(data):
 return hashlib.sha1(b"blob "+str(len(data)).encode()+b"\0"+data).hexdigest()

def port(rel,version,old:bytes,original:bytes,new:bytes)->bytes:
 rel=str(rel).replace("\\","/")
 k=(MAIN,PANEL).index(rel)
 if blob(old)!=PRE[version][k] or blob(original)!=PRE["2.6.67"][k] or blob(new)!=POST[k]:
  raise ValueError(f"Unreviewed UI inputs: {version} {rel}: {blob(old)} {blob(original)} {blob(new)}")
 if version=="2.6.67": return new
 ref=original.splitlines(keepends=True); incoming=new.splitlines(keepends=True); out=old.splitlines(keepends=True)
 clean=lambda x:x.rstrip(b'\r\n')
 a=list(map(clean,ref)); b=list(map(clean,incoming))
 legacy=version in ("2.6.64","2.6.65") and rel==PANEL
 def oldform(line):
  if legacy and b'const rank = {' in line: return line.replace(b'approach: 1, ',b'')
  return line
 patches=difflib.SequenceMatcher(None,a,b,autojunk=False).get_opcodes()
 for tag,x,y,i,j in reversed(patches):
  if tag=="equal":continue
  src=list(map(oldform,a[x:y])); dst=incoming[i:j]
  if legacy:
   dst=[line.replace(b'hasApproach: Boolean(approach)',b'hasApproach: false').replace(
      b'page.handoff.update(rows, campaign);',
      b"page.handoff.update(rows.map(r => r.status === 'solved' ? { ...r, status: 'candidate' } : r), campaign);") for line in dst]
  current=list(map(clean,out))
  choices=[]
  for n in range(len(out)-len(src)+1):
   if src!=current[n:n+len(src)]:continue
   l=r=0
   while l<4 and x>l and n>l and oldform(a[x-l-1])==current[n-l-1]: l+=1
   while r<4 and y+r<len(a) and n+len(src)+r<len(out) and oldform(a[y+r])==current[n+len(src)+r]:r+=1
   if src or l+r: choices.append((l+r,n))
  if not choices: raise ValueError(f"no exact hunk {rel} L{x+1}")
  best=max(v[0] for v in choices); winners=[n for s,n in choices if s==best]
  if len(winners)!=1: raise ValueError(f"ambiguous hunk {rel} L{x+1} ({winners})")
  n=winners[0]; out[n:n+len(src)]=dst
 post=b''.join(out)
 if rel==PANEL:
  assert post.count(b'page.handoff.update(')==1 and post.count(b'renderTurnAcceptance(v, S.prefs')==1
  if legacy:
   assert b'hasApproach: Boolean(approach)' not in post
   assert b"page.handoff.update(rows.map(r => r.status === 'solved' ? { ...r, status: 'candidate' } : r), campaign);" in post
 if rel==MAIN: assert post.count(b'getInput: () => S.screen')==1
 # No backport or new occurrences of unrelated historical features.
 for name in (b'openChallengeHub',b'openChallengeWriteup',b'openChallengeWriteupModal',b'openTurnNavigator'):
  assert old.count(name)==post.count(name)
 return post

if __name__=="__main__":
 import sys
 repo=Path(sys.argv[1]).resolve()
 def content(ref,f): return subprocess.check_output(['git','-C',str(repo),'show',f'{ref}:{f}'])
 for v in PRE:
  ref={"2.6.64":"v2.6.64","2.6.65":"v2.6.65","2.6.66":"836515b","2.6.67":"6ea1450"}[v]
  for f in (MAIN,PANEL):
   current=(repo/f).read_bytes()
   post=port(f,v,content(ref,f),content('6ea1450',f),current)
   subprocess.run(['node','--input-type=module','--check'],input=post,check=True)
   print(v,f,hashlib.sha256(post).hexdigest(),len(post),flush=True)