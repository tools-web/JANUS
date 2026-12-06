// 文件快照：用一个“影子” git 仓库（放在 ~/.solo/snapshots，不碰项目自己的 .git）在命令运行前记下项目文件，
// 这一轮结束后找出被命令改动过的文件，把改动前的内容放进检查点——撤销 / 回滚就能连命令的副作用一起还原。
// 参考 opencode 的 snapshot。需要装了 git；项目文件太多（记一次超过 20 秒）时这条会话自动关闭。
// 本机和 SSH 服务器都一样（服务器上的快照放在 ~/.solo/snapshots）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.js';
/** 默认不记录的目录 / 文件（依赖、构建产物、缓存）；项目自己的 .gitignore 也会生效 */
const EXCLUDES = [
    'node_modules/', 'bower_components/', '.venv/', 'venv/', '__pycache__/', '.mypy_cache/', '.pytest_cache/', '.ruff_cache/', '.tox/',
    'dist/', 'out/', 'target/', '.next/', '.nuxt/', '.svelte-kit/', '.turbo/', '.parcel-cache/', '.cache/', 'coverage/', '.gradle/', '.idea/',
    '*.log', '.DS_Store', 'Thumbs.db',
];
// 0.99.16：检材 / 镜像 / 抓包这类大块二进制也不进快照（反正超过 5 MB 的文件还原不了，记下来只白占几个 GB）
const EXCLUDES_ALL = () => [...EXCLUDES, ...BULKY];
const HOUR = 3600_000;
/** 一个项目的快照仓库超过这么大就整个删掉、下次用到时重建（它只在“一轮”里有用：改动前的内容早已复制进检查点） */
export const MAX_REPO_BYTES = 1024 ** 3;
/** 某个目录下所有文件的总大小；超过 stopAt 就提前返回（只为判断“是不是太大”） */
function dirBytes(dir, stopAt = Infinity) {
    let total = 0;
    const stack = [dir];
    while (stack.length) {
        const d = stack.pop();
        let entries;
        try {
            entries = fs.readdirSync(d, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const e of entries) {
            const p = path.join(d, e.name);
            if (e.isDirectory())
                stack.push(p);
            else {
                try {
                    total += fs.statSync(p).size;
                }
                catch { }
                if (total > stopAt)
                    return total;
            }
        }
    }
    return total;
}
/** 删目录：先普通删；失败（Windows 上被占用 / 只读）就去掉只读再试一次 */
export function forceRemove(dir) {
    try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        return true;
    }
    catch { }
    const stack = [dir];
    while (stack.length) {
        const d = stack.pop();
        let entries = [];
        try {
            entries = fs.readdirSync(d, { withFileTypes: true });
        }
        catch { }
        for (const e of entries) {
            const p = path.join(d, e.name);
            if (e.isDirectory())
                stack.push(p);
            else
                try {
                    fs.chmodSync(p, 0o666);
                }
                catch { }
        }
    }
    try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
        return true;
    }
    catch {
        return false;
    }
}
/**
 * 0.99.16：快照仓库的清理（solo 每次启动由主进程跑一次，不再只在“本机会话第一次发消息”时顺带跑）。
 * 用户机器上实测 ~/.solo/snapshots 攒到 15 GB：两个只剩 objects 的残缺仓库 8.7 GB（以前清理删到一半出错就停了，之后再也没删掉）、
 * 一次被 90 秒超时打断的 git 大文件打包留下的 tmp_pack 3 GB、其余是项目里大文件的整份副本。规则：
 *   - 残缺（没有 HEAD）且一小时没动过 → 删；30 天没用过 → 删
 *   - objects/pack/tmp_* 一小时前的（被打断的 git 留下的）→ 删
 *   - 10 分钟内没用过、但总大小超过 MAX_REPO_BYTES → 整个删掉，下次用到时按新规则（大文件不进快照）重建
 * 返回 { removed: [名字], freed: 字节, failed: [名字] }。
 */
export function cleanupSnapshots({ root = path.join(PATHS.home, 'snapshots'), now = Date.now(), maxBytes = MAX_REPO_BYTES } = {}) {
    const out = { removed: [], freed: 0, failed: [] };
    let names;
    try {
        names = fs.readdirSync(root);
    }
    catch {
        return out;
    }
    for (const name of names) {
        const dir = path.join(root, name);
        try {
            if (!fs.statSync(dir).isDirectory())
                continue;
            const mt = f => {
                try {
                    return fs.statSync(path.join(dir, f)).mtimeMs;
                }
                catch {
                    return 0;
                }
            };
            const hasHead = fs.existsSync(path.join(dir, 'HEAD'));
            const used = Math.max(mt('index'), mt('HEAD'));
            const touched = Math.max(used, fs.statSync(dir).mtimeMs);
            const drop = (!hasHead && now - touched > HOUR) || (hasHead && now - used > 30 * 24 * HOUR)
                || (now - touched > 10 * 60_000 && dirBytes(dir, maxBytes) > maxBytes);
            if (drop) {
                const size = dirBytes(dir);
                if (forceRemove(dir)) {
                    out.removed.push(name);
                    out.freed += size;
                }
                else
                    out.failed.push(name);
                continue;
            }
            const pack = path.join(dir, 'objects', 'pack');
            for (const f of fs.existsSync(pack) ? fs.readdirSync(pack) : []) {
                if (!/^tmp_/.test(f))
                    continue;
                const p = path.join(pack, f);
                try {
                    const st = fs.statSync(p);
                    if (now - st.mtimeMs > HOUR) {
                        fs.chmodSync(p, 0o666);
                        fs.rmSync(p, { force: true });
                        out.freed += st.size;
                    }
                }
                catch { }
            }
        }
        catch {
            out.failed.push(name);
        }
    }
    return out;
}
/** 判断一个相对路径是不是取证检材 / 镜像这类大块二进制（按扩展名；远程主机上没法逐个看大小时靠它） */
const BULKY = ['*.e01', '*.E01', '*.ex01', '*.Ex01', '*.dd', '*.img', '*.vmdk', '*.vhd', '*.vhdx', '*.qcow2', '*.vmem', '*.mem', '*.lime', '*.dmp', '*.raw', '*.pcap', '*.pcapng', '*.iso', '*.aff4', '*.ad1'];
/** 写进 gitignore 的一行：锚定到项目根、转义通配符 */
export function ignoreLine(rel) {
    let s = String(rel).replace(/\\/g, '/').replace(/[\\*?[\]]/g, m => `\\${m}`);
    if (/^[#!]/.test(s))
        s = `\\${s}`;
    s = s.replace(/ +$/, m => m.replace(/ /g, '\\ '));
    return `/${s}`;
}
/** 单个文件超过这么大就不存改动前的内容（还原不了，但不影响其他文件） */
const MAX_FILE = 5 * 1024 * 1024;
const SLOW_MS = 20_000;
export class Snapshots {
    host;
    cwd;
    /** 关闭的原因（没装 git、文件太多…）；关闭后不再尝试 */
    disabled;
    dir = '';
    ready;
    /** 会改快照索引的操作排队执行（git 的 index.lock 不能同时拿） */
    chain = Promise.resolve();
    serial(fn) {
        const p = this.chain.then(fn, fn);
        this.chain = p.catch(() => { });
        return p;
    }
    constructor(host, cwd) {
        this.host = host;
        this.cwd = cwd;
    }
    git(args, o = {}) {
        return this.host.exec('git', ['--git-dir', this.dir, '--work-tree', this.cwd, '-c', 'core.autocrlf=false', '-c', 'core.quotepath=false', '-c', 'core.longpaths=true', '-c', 'core.safecrlf=false', ...args], {
            cwd: this.cwd,
            timeout: o.timeout ?? 30_000,
            maxBuffer: o.maxBuffer ?? 8_000_000,
        });
    }
    async init() {
        const h = this.host;
        // 家目录、磁盘根目录：文件太多，不做
        const root = h.path.parse ? h.path.parse(this.cwd).root : '/';
        if (this.cwd === root || h.path.resolve(this.cwd) === h.path.resolve(h.home))
            return this.off('项目目录是家目录或根目录');
        const v = await h.exec('git', ['--version'], { cwd: this.cwd, timeout: 10_000 }).catch(() => null);
        if (!v || v.code !== 0)
            return this.off('没有安装 git');
        const key = `${path.basename(this.cwd).replace(/[^\w.-]+/g, '-').slice(0, 30)}-${crypto.createHash('sha1').update(`${h.id}:${this.cwd.toLowerCase()}`).digest('hex').slice(0, 10)}`;
        this.dir = h.kind === 'local' ? path.join(PATHS.home, 'snapshots', key) : h.path.join(h.home, '.solo', 'snapshots', key);
        // 默认排除 + 项目自己的 .git/info/exclude（先写这个文件：顺便把快照目录建出来，git init 不会建上级目录）
        let own = '';
        try {
            own = (await h.readFile(h.path.join(this.cwd, '.git', 'info', 'exclude'))).toString('utf8');
        }
        catch { }
        await h.writeFile(h.path.join(this.dir, 'info', 'exclude'), `${EXCLUDES_ALL().join('\n')}\n${own}`);
        if (!(await h.stat(h.path.join(this.dir, 'HEAD')))) {
            const r = await h.exec('git', ['init', '--quiet'], { cwd: this.cwd, timeout: 20_000, env: { GIT_DIR: this.dir, GIT_WORK_TREE: this.cwd } });
            if (r.code !== 0)
                return this.off(`无法创建快照仓库：${r.stderr.toString().trim().slice(0, 200)}`);
            for (const [k, v] of [['core.bare', 'false'], ['core.fsmonitor', 'false'], ['gc.auto', '0'], ['index.threads', 'true'], ['core.untrackedCache', 'true'], ['feature.manyFiles', 'true']]) {
                await this.git(['config', k, v]).catch(() => { });
            }
        }
        // 0.99.16：超过 MAX_FILE 的文件单独列在这个排除文件里（见 excludeLarge）
        this.largeFile = h.path.join(this.dir, 'solo-large-exclude');
        if (!(await h.stat(this.largeFile)))
            await h.writeFile(this.largeFile, '');
        await this.git(['config', 'core.excludesFile', this.largeFile.replace(/\\/g, '/')]).catch(() => { });
        return true;
    }
    /**
     * 0.99.16：把项目里超过 MAX_FILE（5 MB）的文件排除出快照、已经记进去的也移出索引（之后 prune 会回收）。
     * 以前 git add --all 连几个 GB 的镜像、数据包也整份复制进 ~/.solo/snapshots，可它们本来就还原不了（before() 超过 5 MB 不取）；
     * git 处理大文件会直接打包，被 90 秒超时打断还会留下几个 GB 的 tmp_pack。只看本机（远程主机靠扩展名规则）；10 分钟内不重复扫。
     */
    async excludeLarge() {
        if (this.host.kind !== 'local' || !this.largeFile || (this.largeAt && Date.now() - this.largeAt < 10 * 60_000))
            return;
        this.largeAt = Date.now();
        const r = await this.git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { maxBuffer: 64_000_000, timeout: 60_000 });
        if (r.code !== 0)
            return;
        const rels = r.stdout.toString('utf8').split('\0').filter(Boolean);
        const big = [];
        for (let i = 0; i < rels.length && big.length < 5000; i += 256) {
            const part = rels.slice(i, i + 256);
            const sizes = await Promise.all(part.map(rel => fs.promises.stat(path.join(this.cwd, rel)).then(s => s.size, () => 0)));
            part.forEach((rel, k) => { if (sizes[k] > MAX_FILE) big.push(rel); });
        }
        if (!big.length)
            return;
        let prev = '';
        try {
            prev = fs.readFileSync(this.largeFile, 'utf8');
        }
        catch { }
        const lines = new Set(prev.split('\n').filter(Boolean));
        for (const rel of big)
            lines.add(ignoreLine(rel));
        fs.writeFileSync(this.largeFile, `${[...lines].join('\n')}\n`);
        for (let i = 0; i < big.length; i += 200)
            await this.git(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...big.slice(i, i + 200).map(rel => `:(literal)${rel}`)], { timeout: 60_000 }).catch(() => { });
    }
    off(why) {
        this.disabled = why;
        return false;
    }
    /** 提前把项目文件记进快照仓库的索引（第一次最慢），之后真正记快照时就很快；顺便做清理 */
    warm() {
        // 0.99.16：跨项目的清理改由主进程每次启动跑 cleanupSnapshots（这里不再顺带）
        void this.track()
            .then(() => this.serial(() => this.prune()))
            .catch(() => { });
    }
    /**
     * 快照仓库里的对象只在这一轮有用（改动前的内容已经复制进检查点），每天最多清一次两天前的无用对象，
     * 不然每次 git add 留下的文件版本会越积越多。
     */
    async prune() {
        if (this.disabled || !this.dir)
            return;
        const stamp = this.host.path.join(this.dir, 'solo-pruned');
        const st = await this.host.stat(stamp);
        if (st && Date.now() - st.mtimeMs < 24 * 3600_000)
            return;
        await this.git(['prune', '--expire=2.days.ago'], { timeout: 120_000 });
        await this.host.writeFile(stamp, String(Date.now()));
    }
    /** 记下当前的项目文件，返回快照（tree hash）；关闭或失败返回 undefined */
    track() {
        return this.serial(() => this.doTrack());
    }
    async doTrack() {
        if (this.disabled)
            return undefined;
        if (!(await (this.ready ??= this.init().catch(() => this.off('初始化失败')))))
            return undefined;
        await this.excludeLarge().catch(() => { });
        const t0 = Date.now();
        const add = await this.git(['add', '--all', '--', '.'], { timeout: 90_000 });
        if (add.code !== 0) {
            this.off('记录快照失败');
            return undefined;
        }
        const w = await this.git(['write-tree']);
        if (Date.now() - t0 > SLOW_MS)
            this.off('项目文件太多，记录一次太慢');
        return w.code === 0 ? w.stdout.toString().trim() : undefined;
    }
    /** 和快照相比改动过的文件（相对项目目录、用 / 分隔） */
    changed(hash) {
        return this.serial(() => this.doChanged(hash));
    }
    async doChanged(hash) {
        const add = await this.git(['add', '--all', '--', '.'], { timeout: 90_000 });
        if (add.code !== 0)
            return [];
        const r = await this.git(['diff', '--cached', '--no-ext-diff', '--no-renames', '--name-only', '-z', hash, '--', '.']);
        return r.code === 0 ? r.stdout.toString('utf8').split('\0').filter(Boolean) : [];
    }
    /** 快照里这个文件的内容：Buffer；快照时还不存在（新文件）返回 null；太大或读不出返回 undefined */
    async before(hash, rel) {
        const size = await this.git(['cat-file', '-s', `${hash}:${rel}`]);
        if (size.code !== 0) {
            const ls = await this.git(['ls-tree', '--name-only', hash, '--', rel]);
            return ls.code === 0 && !ls.stdout.toString().trim() ? null : undefined;
        }
        if (Number(size.stdout.toString().trim()) > MAX_FILE)
            return undefined;
        const r = await this.git(['cat-file', 'blob', `${hash}:${rel}`], { maxBuffer: MAX_FILE + 1024 });
        return r.code === 0 ? r.stdout : undefined;
    }
}
