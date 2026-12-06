"""Build a Windows offline JANUS UI update from reviewed source and a pinned Git tree."""
import argparse
import base64
import difflib
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import tempfile
import xml.etree.ElementTree as ET


def sha(data):
    return hashlib.sha256(data).hexdigest()


SAFE = re.compile(r"(?:desktop/renderer/src/(?:main|panel|audit-review|settings|local-provider-settings|text-chat|board-handoff|turn-acceptance|defense-receipt|defense-review|home-brief)\.js|desktop/renderer/text-chat\.html|src/text-chat/transport\.js|scripts/(?:model-probe/receipt-check|defense-model-review)\.mjs|docs/(?:defense-model-review|model-tool-check)\.md|(?:desktop/main|src)/main\.js|package\.json)")

def safe_file(root, name):
    if not isinstance(name, str) or not SAFE.fullmatch(name):
        raise ValueError("not a supported UI/text-chat module: " + name)
    p = root.joinpath(*PurePosixPath(name).parts)
    for part in (p, *p.parents):
        if part.is_symlink() or (os.path.lexists(part) and getattr(os.lstat(part), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            raise ValueError("linked path: " + str(part))
    if p.exists() and (not p.is_file() or p.stat().st_size > 8 << 20 or p.stat().st_nlink != 1):
        raise ValueError("unsafe input: " + name)
    return p


def line_delta(old, new):
    # Match complete line bodies; preserve byte-exact EOL even for mixed Git checkouts.
    left, right = old.splitlines(keepends=True), new.splitlines(keepends=True)
    keys = lambda lines: [s.rstrip(b"\r\n") for s in lines]
    a, b = keys(left), keys(right)
    offsets = [0]
    for line in left:
        offsets.append(offsets[-1] + len(line))
    ops = []

    def add(data):
        if not data:
            return
        if ops and ops[-1][0] == "add":
            ops[-1][1].extend(data)
        else:
            ops.append(["add", bytearray(data)])

    def copy(pos, count):
        if not count:
            return
        if ops and ops[-1][0] == "copy" and ops[-1][1] + ops[-1][2] == pos:
            ops[-1][2] += count
        else:
            ops.append(["copy", pos, count])

    output = 0
    for i, j, count in difflib.SequenceMatcher(None, a, b, autojunk=True).get_matching_blocks():
        add(b"".join(right[output:j]))
        for off in range(count):
            n = len(left[i + off]) if left[i + off] == right[j + off] else len(a[i + off])
            copy(offsets[i + off], n)
            add(right[j + off][n:])
        output = j + count
    reopened = b"".join(bytes(o[1]) if o[0] == "add" else old[o[1]:o[1] + o[2]] for o in ops)
    if reopened != new:
        raise RuntimeError("delta self-check failed")
    return ops


def unit(repo, variant, release, online):
    base = variant["baseVersion"]
    ref = variant["baseRef"]
    names = list(variant["files"])
    installed = Path(variant["baseRoot"]).absolute()
    source = Path(variant["sourceRoot"]).absolute()
    overrides = variant.get("baseOverrides", {})
    if not re.fullmatch(r"[0-9a-f]{40}", ref) or not re.fullmatch(r"\d+\.\d+\.\d+", base):
        raise ValueError("invalid base reference/version")
    if not online and (installed.name.lower() != "app" or installed.parent.name.lower() != "resources" or not (installed.parents[1] / "JANUS.exe").is_file()):
        raise ValueError("invalid base app layout")
    meta = json.loads(safe_file(installed, "package.json").read_text("utf-8-sig"))
    if meta.get("version") != base or meta.get("name") != "solo":
        raise ValueError("unexpected base package")
    if online:
        for s in (["desktop/main/main.js", "package.json"] + (["src/main.js"] if (installed / "src/main.js").exists() else [])):
            if s not in names:
                names.append(s)
    if not 1 <= len(names) <= 64 or len(set(names)) != len(names) or set(overrides) - set(names):
        raise ValueError("expected unique nonempty reviewed paths")
    el = ET.Element("variant", base=base, commit=ref)
    receipt = []
    for name in sorted(names):
        target = safe_file(installed, name)
        tracked = subprocess.check_output(["git", "-C", str(repo), "ls-tree", ref, "--", name])
        if bool(tracked) != target.exists():
            raise ValueError("conflicting reference file: " + name)
        old = target.read_bytes() if tracked else b""
        if tracked:
            if not tracked.startswith((b"100644 blob ", b"100755 blob ")):
                raise ValueError("not a stored plain file: " + name)
            historic = subprocess.check_output(["git", "-C", str(repo), "show", ref + ":" + name])
            if name in overrides and sha(old) != overrides[name]:
                raise ValueError("explicit trusted baseline SHA mismatch: " + name)
            if name != "package.json" and name not in overrides and historic.replace(b"\r\n", b"\n") != old.replace(b"\r\n", b"\n"):
                raise ValueError("base content does not match pinned Git object: " + name)
        if online and name in ("package.json", "desktop/main/main.js", "src/main.js"):
            pattern = rb'("version"\s*:\s*")' + re.escape(base.encode()) + rb'(")' if name == "package.json" else rb"(?m)^(\s*const VERSION = ')" + re.escape(base.encode()) + rb"(';[ \t]*\r?$)"
            new, count = re.subn(pattern, lambda m: m[1] + release.encode("ascii") + m[2], old)
            if count != 1:
                raise ValueError("expected exactly one runtime version marker: " + name)
        else:
            new = safe_file(source, name).read_bytes()
        new.decode("utf-8-sig")
        if tracked and old == new:
            raise ValueError("unchanged allowlisted module: " + name)
        ops = line_delta(old, new)
        if online and name in ("package.json", "desktop/main/main.js", "src/main.js"):
            # A one-digit edit in a one-line JSON must never embed its other fields.
            same = len(os.path.commonprefix([old, new]))
            tail = len(os.path.commonprefix([old[same:][::-1], new[same:][::-1]]))
            ops = ([["copy", 0, same]] if same else []) + [["add", new[same:len(new)-tail]]] + ([["copy", len(old)-tail, tail]] if tail else [])
        literals = sum(len(o[1]) for o in ops if o[0] == "add")
        if tracked and len(new) > 512 and literals > len(new) * .80:
            raise ValueError("not a narrow update; refusing near-complete source replacement: " + name)
        f = ET.SubElement(el, "file", path=name, before=sha(old) if tracked else "-", after=sha(new), size=str(len(new)))
        for o in ops:
            if o[0] == "add":
                ET.SubElement(f, "add").text = base64.b64encode(o[1]).decode("ascii")
            else:
                ET.SubElement(f, "copy", start=str(o[1]), length=str(o[2]))
        receipt.append(dict(f.attrib, literalBytes=literals))
    return el, dict(baseVersion=base, baseCommit=ref, files=receipt)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for name in ("repo", "out"):
        p.add_argument("--" + name, required=True)
    for name in ("variants", "base-root", "base-ref", "allowlist"):
        p.add_argument("--" + name)
    p.add_argument("--base-version", default="2.6.67")
    p.add_argument("--label", default="2.6.68-rc.1")
    args = p.parse_args()
    if os.name != "nt":
        raise ValueError("requires Windows")
    repo = Path(args.repo).absolute()
    if args.variants:
        if not re.fullmatch(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", args.label):
            raise ValueError("a stable, Win32-readable three-component version is required")
        variants = json.loads(Path(args.variants).read_text("utf-8-sig"))
    else:
        if not re.fullmatch(r"[0-9A-Za-z.-]{1,48}", args.label):
            raise ValueError("invalid version label")
        names = json.loads(Path(args.allowlist).read_text("utf-8-sig"))
        variants = [dict(baseVersion=args.base_version, baseRef=args.base_ref, baseRoot=args.base_root, sourceRoot=str(repo), files=names)]
    if not isinstance(variants, list) or not 1 <= len(variants) <= 32:
        raise ValueError("invalid variants array")
    root = ET.Element("delta", version="2", label=args.label, online=str(bool(args.variants)).lower())
    receipts = []
    for variant in variants:
        el, receipt = unit(repo, variant, args.label, bool(args.variants))
        root.append(el)
        receipts.append(receipt)
    out = Path(args.out).absolute()
    if out.suffix.lower() != ".exe" or out.exists() or out.with_suffix(".json").exists():
        raise ValueError("use a new .exe output path")
    out.parent.mkdir(parents=True, exist_ok=True)
    tool = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as t:
        tmp = Path(t)
        (tmp / "delta.xml").write_bytes(data)
        stamp = ('using System.Reflection;\n[assembly:AssemblyProduct("JANUS Desktop Update")]\n'
                 '[assembly:AssemblyTitle("JANUS verified incremental installer")]\n'
                 '[assembly:AssemblyInformationalVersion("' + args.label + '")]\n'
                 '[assembly:AssemblyFileVersion("' + args.label.split("-")[0] + '.0")]\n')
        (tmp / "Stamp.cs").write_text(stamp, encoding="utf-8")
        subprocess.run([str(tool), "/nologo", "/noconfig", "/optimize+", "/target:winexe", "/platform:x64", "/codepage:65001",
                        "/out:" + str(tmp / out.name), "/r:System.dll", "/r:System.Core.dll", "/r:System.Xml.dll", "/r:System.Xml.Linq.dll",
                        "/r:System.Windows.Forms.dll", "/r:System.Web.Extensions.dll", "/resource:" + str(tmp / "delta.xml") + ",delta.xml",
                        str(tmp / "Stamp.cs"), str(Path(__file__).with_name("Installer.cs").absolute())], check=True)
        h = sha((tmp / out.name).read_bytes())
        (tmp / "receipt.json").write_text(json.dumps(dict(label=args.label, online=bool(args.variants),
                    installerSha256=h, deltaSha256=sha(data), variants=receipts), indent=2) + "\n", encoding="utf-8")
        os.rename(tmp / out.name, out)
        os.rename(tmp / "receipt.json", out.with_suffix(".json"))
    print(str(out), h)


if __name__ == "__main__":
    main()