// Windows offline updater for a reviewed, hash-pinned set of UI/text-only modules.
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Xml.Linq;
using System.Reflection;
using System.Diagnostics;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

static class Installer {
    sealed class Change {
        public string Path, Old, New, Backup;
        public XElement Delta;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ByHandleInfo {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime, AccessTime, WriteTime;
        public uint Volume, SizeHi, SizeLo, Links, FileHi, FileLo;
    }
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out ByHandleInfo info);
    const int MaxFile = 8 * 1024 * 1024;
    static void Require(bool ok, string why) { if (!ok) throw new InvalidDataException(why); }
    static string Hash(byte[] b) { using(var h=SHA256.Create()) return BitConverter.ToString(h.ComputeHash(b)).Replace("-","").ToLowerInvariant(); }

    // Check every existing component, including the selected directory's ancestors.
    // Do not let Directory.Exists/File.Exists silently turn broken symlinks into absence.
    static bool Guard(string path) {
        path=System.IO.Path.GetFullPath(path);
        var parent=Directory.GetParent(path);
        if (parent!=null && !Guard(parent.FullName)) return false;
        try {
            var a=File.GetAttributes(path);
            Require((a & FileAttributes.ReparsePoint) == 0, "不支持链接或联接路径：" + path);
            return true;
        } catch(FileNotFoundException) { return false; }
          catch(DirectoryNotFoundException) { return false; }
    }
    static byte[] Read(string path) {
        Require(Guard(path), "找不到文件：" + path);
        using(var s=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read)) {
            ByHandleInfo info;
            Require(GetFileInformationByHandle(s.SafeFileHandle,out info) && info.Links==1, "不支持硬链接：" + path);
            Require(s.Length<=MaxFile, "文件过大：" + path);
            var bytes=new byte[(int)s.Length];
            for(int n=0;n<bytes.Length;) {
                int k=s.Read(bytes,n,bytes.Length-n);
                Require(k>0,"文件在读取期间改变"); n+=k;
            }
            return bytes;
        }
    }
    static string Digest(string path) { return Guard(path) ? Hash(Read(path)) : "-"; }
    static string Inside(string root,string rel) {
        string p=Path.GetFullPath(Path.Combine(root,rel.Replace('/','\\')));
        Require(p.StartsWith(root.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase),"拒绝越界路径");
        Guard(p); return p;
    }
    static byte[] Expand(Change c,byte[] old) {
        int size=(int)c.Delta.Attribute("size");
        Require(size>=0 && size<=MaxFile,"无效文件大小");
        using(var m=new MemoryStream(size)) {
            foreach(var op in c.Delta.Elements()) {
                if(op.Name=="copy") {
                    int a=(int)op.Attribute("start"), n=(int)op.Attribute("length");
                    Require(a>=0 && n>=0 && n<=old.Length && a<=old.Length-n && n<=size-m.Length, "拷贝区段无效");
                    m.Write(old,a,n);
                } else {
                    Require(op.Name=="add","不识别差量操作");
                    var b=Convert.FromBase64String(op.Value); Require(b.Length<=size-m.Length,"差量超出边界");
                    m.Write(b,0,b.Length);
                }
            }
            byte[] result=m.ToArray();
            Require(result.Length==size && Hash(result)==c.New,"重建后 SHA-256 不匹配");
            return result;
        }
    }
    static ByHandleInfo Identity(string executable) {
        using(var f=new FileStream(executable,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete)) {
            ByHandleInfo i;
            Require(GetFileInformationByHandle(f.SafeFileHandle,out i),"无法确认程序文件身份");
            return i;
        }
    }
    static void EnsureIdle(string executable) {
        var selected=Identity(executable);
        var instances=Process.GetProcessesByName("JANUS");
        try {
            foreach(var p in instances) {
                ByHandleInfo running;
                try { running=Identity(p.MainModule.FileName); }
                catch(Exception) {
                    if(p.HasExited) continue;
                    throw new IOException("无法确认运行中 JANUS 的位置；请关闭后再试。");
                }
                Require(selected.Volume!=running.Volume || selected.FileHi!=running.FileHi || selected.FileLo!=running.FileLo,
                    "请先退出选定 JANUS 的窗口与后台进程，再重试。");
            }
        } finally { foreach(var p in instances) p.Dispose(); }
    }
    static void Replace(string path, string expected, byte[] wanted) {
        Require(Digest(path)==expected,"文件在更新期间被修改：" + path);
        if(wanted==null) { File.Delete(path); return; }
        Require(Guard(Path.GetDirectoryName(path)), "目标目录不存在");
        var temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try {
            using(var s=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                s.Write(wanted,0,wanted.Length); s.Flush(true);
            }
            Require(Hash(Read(temp))==Hash(wanted) && Digest(path)==expected,"文件替换前校验失败：" + path);
            if(expected=="-") File.Move(temp,path); else File.Replace(temp,path,null);
        } finally { if(Guard(temp)) File.Delete(temp); }
    }
    static void Restore(Change[] set) {
        // Validate the entire set before changing anything: never overwrite unrelated edits.
        var saved=new Dictionary<Change,byte[]>();
        foreach(var c in set) {
            var now=Digest(c.Path);
            Require(now==c.Old || now==c.New,"检测到后续编辑；不覆盖：" + c.Path);
            if(now!=c.Old) {
                var old=c.Old=="-" ? null : Read(c.Backup);
                Require(old==null || Hash(old)==c.Old,"备份校验失败：" + c.Backup);
                saved.Add(c,old);
            }
        }
        foreach(var c in set.Reverse()) if(saved.ContainsKey(c)) {
            Replace(c.Path,c.New,saved[c]);
            Require(Digest(c.Path)==c.Old,"还原后校验失败：" + c.Path);
        }
    }
    const string Allowed=@"\A(?:desktop/renderer/src/(?:main|panel|audit-review|settings|local-provider-settings|text-chat|board-handoff|turn-acceptance|defense-receipt|defense-review|home-brief)\.js|desktop/renderer/text-chat\.html|src/text-chat/transport\.js|scripts/(?:model-probe/receipt-check|defense-model-review)\.mjs|docs/(?:defense-model-review|model-tool-check)\.md|(?:desktop/main|src)/main\.js|package\.json)\z";
    sealed class Variant {
        public Change[] Set;
        public string Tx;
        public bool Old, Updated;
    }
    static bool WaitForParent(string executable,int pid) {
        Require(pid>0 && pid!=Process.GetCurrentProcess().Id,"无效父进程 PID");
        Process proc;
        try { proc=Process.GetProcessById(pid); } catch(ArgumentException) { return false; } // Already gone: may install a verified base but never relaunch an unverified caller.
        using(proc) {
            if(proc.HasExited) return false;
            ByHandleInfo running;
            try { running=Identity(proc.MainModule.FileName); } catch { if(proc.HasExited) return false; throw; }
            var selected=Identity(executable);
            Require(selected.Volume==running.Volume && selected.FileHi==running.FileHi && selected.FileLo==running.FileLo,
                "PID 不属于所选 JANUS 安装，拒绝操作。");
            Require(proc.WaitForExit(60000),"等待 JANUS 自然退出超时，不会终止进程。"); return true;
        }
    }
    static void Parents(string root,string directory,string tx) {
        if(Guard(directory)) { Require(Directory.Exists(directory),"目标父目录不是目录"); return; }
        Require(directory.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase),"越界父目录");
        Parents(root,Path.GetDirectoryName(directory),tx);
        var rel=directory.Substring(root.Length+1).Replace('\\','/');
        var marker=Inside(tx,"dir-"+Hash(Encoding.UTF8.GetBytes(rel)).Substring(0,32));
        if(!Guard(marker)) Replace(marker,"-",Encoding.UTF8.GetBytes(rel));
        Directory.CreateDirectory(directory); Require(Guard(directory),"目标目录异常");
    }
    static void CleanDirs(string root,string tx,Change[] set) {
        var dirs=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var c in set) for(string d=Path.GetDirectoryName(c.Path); d!=root; d=Path.GetDirectoryName(d)) dirs.Add(d);
        foreach(var d in dirs.OrderByDescending(s=>s.Length)) {
            string rel=d.Substring(root.Length+1).Replace('\\','/');
            var marker=Inside(tx,"dir-"+Hash(Encoding.UTF8.GetBytes(rel)).Substring(0,32));
            if(Guard(marker) && Encoding.UTF8.GetString(Read(marker))==rel) {
                if(Guard(d) && !Directory.EnumerateFileSystemEntries(d).Any()) Directory.Delete(d,false);
                File.Delete(marker);
            }
        }
    }
    static string Cleanup(string tx,Change[] set,string locker) {
        try {
            using(var m=new FileStream(locker,FileMode.Open,FileAccess.ReadWrite,FileShare.None)) {
                Require(m.Length==0 && set.All(c=>Digest(c.Path)==c.Old),"目标或锁已改变");
                var backups=set.Where(c=>c.Old!="-").ToDictionary(c=>c.Backup,c=>c.Old,StringComparer.OrdinalIgnoreCase);
                var files=Directory.EnumerateFileSystemEntries(tx).Where(f=>!String.Equals(f,locker,StringComparison.OrdinalIgnoreCase)).ToArray();
                Require(files.All(f=>backups.ContainsKey(f) && Digest(f)==backups[f]),"事务目录里存在其他文件或哈希不匹配");
                foreach(var f in files) File.Delete(f);
            }
            if(Guard(locker) && Read(locker).Length==0) File.Delete(locker);
            Directory.Delete(tx,false);
            return "全部原件已还原并核对；本次事务备份已清理。";
        } catch(Exception e) {
            return "原件已还原；备份目录保留，请核对："+tx+"（"+e.Message+"）";
        }
    }
    static string Run(string folder, string action, int pid, byte[] payload, XElement manifest) {
        Require(Path.IsPathRooted(folder) && !folder.StartsWith(@"\\",StringComparison.Ordinal), "请选择本机 JANUS 程序目录");
        string dir=Path.GetFullPath(folder).TrimEnd('\\');
        Require(Guard(dir) && Guard(Inside(dir,"JANUS.exe")) && File.Exists(Inside(dir,"JANUS.exe")), "请选择含 JANUS.exe 的程序目录");
        string root=Inside(dir,"resources/app"), exe=Inside(dir,"JANUS.exe");
        var appIdentity=Identity(exe);
        // Capture the original caller before hashing variants: old clients exit after 250 ms.
        bool confirmed = pid!=0 && WaitForParent(exe,pid);
        string metadata=Encoding.UTF8.GetString(Read(Inside(root,"package.json"))).TrimStart('\uFEFF');
        var pkg=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(metadata);
        Require(pkg!=null && pkg.ContainsKey("name") && (string)pkg["name"]=="solo" && pkg.ContainsKey("version"),"无法识别 JANUS 程序目录");
        string version=(string)pkg["version"];
        var matches=new List<Variant>();
        int k=0;
        foreach(var v in manifest.Elements("variant")) {
            var txPath=Inside(root,".janus-ui-update-"+Hash(payload).Substring(0,20)+"-"+(k++));
            if(version!=(string)v.Attribute("base") && version!=(string)manifest.Attribute("label")) continue;
            var changes=v.Elements("file").Select((x,i)=>{
                string rel=(string)x.Attribute("path");
                Require(Regex.IsMatch(rel,Allowed),"不支持的模块路径");
                return new Change {Path=Inside(root,rel), Old=(string)x.Attribute("before"),New=(string)x.Attribute("after"),Delta=x,Backup=Inside(txPath,"original-"+i+".bin")};
            }).ToArray();
            Require(changes.Length>0 && changes.Length<=64 && changes.Select(x=>x.Path).Distinct(StringComparer.OrdinalIgnoreCase).Count()==changes.Length,"无效的允许列表");
            var have=changes.Select(c=>Digest(c.Path)).ToArray();
            bool pre=have.SequenceEqual(changes.Select(c=>c.Old)), post=have.SequenceEqual(changes.Select(c=>c.New));
            if(pre || post || (action=="--rollback" && Guard(txPath) && have.Select((t,i)=>t==changes[i].Old || t==changes[i].New).All(t=>t)))
                matches.Add(new Variant {Set=changes,Tx=txPath,Old=pre,Updated=post});
        }
        if(matches.Count>1 && matches.Any(m=>Guard(m.Tx))) matches=matches.Where(m=>Guard(m.Tx)).ToList();
        Require(matches.Count==1,"版本/文件哈希不匹配或来源不唯一；不覆盖未知修改。");
        var match=matches[0]; var set=match.Set; string tx=match.Tx; bool old=match.Old, updated=match.Updated;
        if(pid!=0) {

            for(int i=0;i<16;i++) {
                try { EnsureIdle(exe); break; }
                catch(InvalidDataException) { if(i==15) throw; System.Threading.Thread.Sleep(250); }
            }
        }
        if(action=="--verify") {
            Require(old || updated, "文件基线不一致或更新未完成；未写入文件。");
            if(old) foreach(var c in set) Expand(c,c.Old=="-"?new byte[0]:Read(c.Path));
            return updated ? "已核对：全部更新文件匹配。" : "已核对：原版文件匹配，所有差量均可重建。";
        }
        EnsureIdle(Inside(dir,"JANUS.exe"));
        if(action=="--apply" && updated) return "已安装，全部目标文件与更新包一致。";
        if(action=="--rollback" && old && !Guard(tx)) return "已是原始版本。";
        Require(action=="--rollback" || old,"不匹配原版哈希；请先还原未完成的更新，不覆盖未知修改。");
        if(!Guard(tx)) {
            Require(action=="--apply","找不到此版本备份");
            Directory.CreateDirectory(tx);
        }
        Require(Guard(tx) && Directory.Exists(tx),"事务目录无效");
        var locker=Inside(tx,"in-progress.lock");
        // OpenOrCreate permits recovery of an orphaned lock file after a hard crash.
        if(Guard(locker)) Require(Read(locker).Length==0,"事务锁异常");
        using(var mutex=new FileStream(locker,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None)) {
            if(action=="--rollback") { Restore(set); CleanDirs(root,tx,set); } else {
            var bytes=new Dictionary<Change,byte[]>();
            foreach(var c in set) {
                Require(Digest(c.Path)==c.Old,"基线发生变化，停止写入");
                var before=c.Old=="-" ? new byte[0] : Read(c.Path);
                bytes[c]=Expand(c,before);
                if(c.Old!="-") {
                    if(!Guard(c.Backup)) Replace(c.Backup,"-",before);
                    Require(Digest(c.Backup)==c.Old,"备份校验失败：" + c.Backup);
                }
            }
            try {
                foreach(var c in set) {
                    EnsureIdle(exe); Parents(root,Path.GetDirectoryName(c.Path),tx); Replace(c.Path,c.Old,bytes[c]);
                    Require(Digest(c.Path)==c.New,"写入后校验失败：" + c.Path);
                }
            } catch(Exception first) {
                try { Restore(set); CleanDirs(root,tx,set); }
                catch(Exception secondary) { throw new IOException("安装中断并且还原未完成；保留备份，请退出 JANUS 后使用还原。"+secondary.Message,first); }
                throw new IOException("安装失败；已还原到原始版本。"+first.Message,first);
            }
        }
        }
        if(action=="--rollback") return Cleanup(tx,set,locker);
        Require(set.All(c=>Digest(c.Path)==c.New),"最终校验未通过；不启动 JANUS。");
        if(confirmed) {
            var now=Identity(exe);
            Require(Guard(exe) && now.Volume==appIdentity.Volume && now.FileHi==appIdentity.FileHi && now.FileLo==appIdentity.FileLo,"程序身份有变，不重启。");
            EnsureIdle(exe);
            using(var relaunched=Process.Start(new ProcessStartInfo {FileName=exe, WorkingDirectory=dir, Arguments="", UseShellExecute=false}))
                Require(relaunched!=null,"更新成功，无法自动启动 JANUS。请手动打开程序。");
            return "更新成功，已启动原位置的 JANUS。";
        }
        return "增量更新成功；原件备份保留在程序目录。再次运行此工具可还原。";
    }
    [STAThread] static int Main(string[] args) {
        bool gui=args.Length==0; string title="JANUS 增量更新";
        try {
            byte[] payload;
            using(var s=Assembly.GetExecutingAssembly().GetManifestResourceStream("delta.xml"))
            using(var m=new MemoryStream()) { s.CopyTo(m); payload=m.ToArray(); }
            XElement xml=XElement.Parse(Encoding.UTF8.GetString(payload));
            title+=" "+(string)xml.Attribute("label");
            string folder=null, action=null; int pid=0;
            if(gui) {
                Application.EnableVisualStyles();
                using(var picker=new FolderBrowserDialog()) {
                    picker.Description="选择含 JANUS.exe 的现有程序目录（不是用户配置目录）。";
                    picker.ShowNewFolderButton=false;
                    if(picker.ShowDialog()!=DialogResult.OK) return 0; folder=picker.SelectedPath;
                }
                var choice=MessageBox.Show("仅更新界面与无工具文本聊天模块，不会重新安装程序或修改账户资料。\n\n是：安装差量更新\n否：还原本更新包\n取消：退出",title,MessageBoxButtons.YesNoCancel,MessageBoxIcon.Question);
                if(choice==DialogResult.Cancel) return 0;
                action=choice==DialogResult.Yes?"--apply":"--rollback";
            } else {
                if(args[0]=="/S") {
                    Require((string)xml.Attribute("online")=="true" && args.Length==3,"不支持此在线安装协议");
                    Require(args[1].StartsWith("/waitpid=",StringComparison.OrdinalIgnoreCase) &&
                        int.TryParse(args[1].Substring(9),System.Globalization.NumberStyles.None,System.Globalization.CultureInfo.InvariantCulture,out pid) && pid>0 &&
                        args[2].StartsWith("/D=",StringComparison.OrdinalIgnoreCase),"无效更新参数");
                    folder=args[2].Substring(3); action="--apply";
                } else
                for(int i=0;i<args.Length;++i) {
                    if(args[i]=="--dir" && folder==null && i+1<args.Length) folder=args[++i];
                    else if(action==null && (args[i]=="--verify" || args[i]=="--apply" || args[i]=="--rollback")) action=args[i];
                    else throw new ArgumentException("usage: --dir <JANUS folder> --verify|--apply|--rollback");
                }
                Require(folder!=null && action!=null,"Missing --dir or action.");
            }
            string msg=Run(folder,action,pid,payload,xml);
            if(gui) MessageBox.Show(msg,title,MessageBoxButtons.OK,MessageBoxIcon.Information); else Console.WriteLine(msg);
            return 0;
        } catch(Exception ex) {
            if(gui) MessageBox.Show(ex.Message,title,MessageBoxButtons.OK,MessageBoxIcon.Error); else Console.Error.WriteLine(ex.Message);
            return 1;
        }
    }
}
