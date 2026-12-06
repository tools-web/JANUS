"""Prepare a narrow, reproducible UI backport. Never stage the complete desktop distribution.

Run with Python 3.10+, Git and a fresh --out outside the checkout. An optional
--actual VERSION=PATH accepts an independently extracted official resources/app;
only explicitly reviewed files are read. Without --actual results are Git
fixtures only. Exact preimage hashes, not version strings, select installer deltas.
"""
from __future__ import annotations
import argparse, hashlib, json, re, subprocess, sys, tempfile
from pathlib import Path

REFS = {
    "2.6.64":"c1cc6e3fd5e35d4924e6c50a2cf5c728625af3b9",
    "2.6.65":"6f78339033f9e3e1a42dc410f92fe606d53e383e",
    "2.6.66":"836515b0e573275caaa5bb1bc89f04f9923972ab",
    "2.6.67":"6ea14501c0716f21cd7c1a6b3c4f4acf0cfa769e",
}
START = REFS["2.6.67"]
PANEL, HOME = "desktop/renderer/src/panel.js", "desktop/renderer/src/main.js"
SETTINGS="desktop/renderer/src/settings.js"
EDIT = [PANEL, HOME, SETTINGS,"desktop/renderer/src/local-provider-settings.js",
        "desktop/renderer/src/audit-review.js","desktop/renderer/src/text-chat.js",
        "desktop/renderer/text-chat.html","src/text-chat/transport.js"]
ADD = ["desktop/renderer/src/"+f+".js" for f in ("board-handoff","home-brief","turn-acceptance",
        "defense-receipt","defense-review")] + ["scripts/model-probe/receipt-check.mjs",
        "scripts/defense-model-review.mjs", "docs/model-tool-check.md","docs/defense-model-review.md"]
META = ["package.json","desktop/main/main.js","src/main.js"]

# Exact exceptions observed in the authenticated official distribution (64-66)
# or the local packaged flavor (67; older local 66 settings). Never trust an
# arbitrary modified installation just because its reported version matches.
FLAVOR_DIGESTS = {
    "2.6.64": {"package.json":"8d02b0a06ad245386fd786072f068487eb0c0d294b03791e9fc4145b00afdfc5",
               "src/main.js":"d0b7832c209333acc346e038e051eed020beceee6f5d8ae5073aee6c7323415c"},
    "2.6.65": {"package.json":"425a7cd6a8fb9e6f46e743b4c2255abe2a6822acd380f5175774d09933c3c8d3",
               "src/main.js":"c6a5940c5ba5fff512cf7ee55d252d26c1431dea073b0dc112c3a1f8e22d7c79"},
    "2.6.66": {"package.json":"1c0ae13a6acc1ac8a8cfe5e2a2aa1b7808e09706fe503bb36b8e04c2c4dcb5b8",
               "src/main.js":"be5b49c5a576ae02d214a58a8c9076477ad33547efd28f894bb25c108600df3b",
               SETTINGS:"963246c16f4cb7d6d1da774b6d9b06565af0c6b895f8511ff85ea967acfc550b"},
    "2.6.67": {"package.json":"3b9d33dee50f25156d9596e1b468e18db360544d137e507f633547874bd4e39f",
               "src/main.js":"c394d0e4550dcdc9ee8ea58e3c18cdadd4fd1ce920fcd31d3c143640d008402f"},
}

def sha(b): return hashlib.sha256(b).hexdigest()
def lf(b): return b.replace(b"\r\n",b"\n")

def gitblob(repo,ref,rel):
    return subprocess.check_output(["git","-C",str(repo),"cat-file","blob",ref+":"+rel])

def eol(post, old):
    if b"\n" not in old: return post
    if len(re.findall(b"(?<!\r)\n",old))==0: return lf(post).replace(b"\n",b"\r\n")
    if b"\r\n" not in old: return lf(post)
    raise ValueError("Mixed EOL requires review")

def merge(old, original, new):
    if old==original: return new
    if lf(old)==lf(original): return eol(new,old)
    with tempfile.TemporaryDirectory() as work:
        paths=[Path(work)/str(i) for i in range(3)]
        for f,b in zip(paths,[old,original,new]): f.write_bytes(lf(b))
        child=subprocess.run(["git","merge-file","-p",*map(str,paths)],capture_output=True)
        if child.returncode: raise ValueError("ambiguous three-way merge (no conflict markers are shipped)")
        return eol(child.stdout,old)

def portsettings(old,original,new):
    # Keep every historical release note from the user's own build.
    anchor=b"        draftExportControls(),\n"
    a,b=lf(original),lf(new)
    if a==b: return old
    if a.count(anchor)!=1 or b.count(anchor)!=1: raise ValueError("unexpected settings layout")
    pre, oldtail=a.split(anchor); pre2,newtail=b.split(anchor)
    # A single new block inserted before the former release heading.
    first,rest=oldtail.split(b"\n",1)
    oldlabel="本版更新 · ".encode()
    prior=first.replace(oldlabel,b"")
    pivot=prior+b"\n"+rest
    if pre!=pre2 or not newtail.endswith(pivot) or first.count(oldlabel)!=1:
        return merge(old,original,new)
    block = newtail[:-len(pivot)]
    t=lf(old)
    if t.count(anchor)!=1: raise ValueError("legacy settings anchor")
    head,tail=t.split(anchor); h,notes=tail.split(b"\n",1)
    if h.count(oldlabel)!=1: raise ValueError("legacy edition heading")
    return eol(head+anchor+block+h.replace(oldlabel,b"")+b"\n"+notes,old)

def put(root,rel,data):
    path=root/rel; path.parent.mkdir(parents=True,exist_ok=True)
    with path.open("xb") as fp: fp.write(data)

def run():
    p=argparse.ArgumentParser(description=__doc__); p.add_argument("--repo",type=Path,required=True)
    p.add_argument("--out",type=Path,required=True); p.add_argument("--actual",action="append",default=[])
    p.add_argument("--version",choices=tuple(REFS),action="append")
    args=p.parse_args(); repo=args.repo.resolve(); out=args.out.resolve()
    if out==repo or repo in out.parents or out.exists(): raise ValueError("use a fresh output outside the checkout")
    actual={}
    for item in args.actual:
        version,root=item.split("=",1)
        if version not in REFS or version in actual: raise ValueError("duplicate or unknown version")
        actual[version]=Path(root).resolve(strict=True)
    out.mkdir(parents=True); inventory=[]; variants=[]
    sys.path.insert(0,str(Path(__file__).parent.resolve()))
    from port_legacy_ui import port as legacy_port
    for ver in args.version or REFS:
        ref=REFS[ver]; source=actual.get(ver)
        if source:
            if json.loads((source/"package.json").read_text("utf-8-sig"))["version"]!=ver: raise ValueError("wrong official base")
        before=out/ver/"before"; after=out/ver/"after"; names=[]; overrides={}
        for rel in META+EDIT+ADD:
            old=None if rel in ADD else gitblob(repo,ref,rel)
            if source:
                local=source/rel
                if any(p.is_symlink() for p in (local,*local.parents)):raise ValueError("link under actual base")
                b=local.read_bytes() if local.exists() else None
                if (old is None)!=(b is None):raise ValueError("unexpected existence for "+rel)
                # Known flavor differences must be approved explicitly, one file at a time.
                if old is not None and b!=old and FLAVOR_DIGESTS[ver].get(rel)!=sha(b):
                    raise ValueError("unexpected official base content: "+rel)
                if b is not None and b!=old:overrides[rel]=sha(b)
                old=b
            if old is not None: put(before,rel,old)
            if rel in META:continue  # builder performs the version-only edit, preserving the rest
            new=(repo/rel).read_bytes()
            if rel in ADD: post=new
            else:
                original=gitblob(repo,START,rel)
                if rel==SETTINGS: post=portsettings(old,original,new)
                elif rel in (PANEL,HOME):post=legacy_port(rel,ver,old,original,new)
                else:post=merge(old,original,new)
            if old==post: continue
            if b"<<<<<<< " in post or b">>>>>>> " in post:raise ValueError("unresolved conflict: "+rel)
            names.append(rel); put(after,rel,post)
            inventory.append(dict(version=ver,path=rel,before=sha(old) if old is not None else None,after=sha(post)))
        variants.append(dict(baseVersion=ver,baseRef=ref,baseRoot=str(before),sourceRoot=str(after),files=names,baseOverrides=overrides))
    for name,value in [("variants.json",variants),("inventory.json",inventory)]:
        put(out,name,json.dumps(value,ensure_ascii=False,indent=2).encode("utf8"))
    print("Prepared:",[(v["baseVersion"],len(v["files"])) for v in variants])

if __name__=="__main__":
    run()