/**
 * 2026 Active Directory & ADCS 域身份攻击路径图与防御咽喉点（Choke-Point）分析引擎
 *
 * 参考架构：SpecterOps BloodHound CE / BloodHound Hunter APM × Certipy ADCS (ESC1 / ESC4 / ESC8)
 * 无需部署重型 Neo4j / PostgreSQL 容器，直接只读解析 SharpHound / BloodHound v4–v6 JSON 导出目录：
 *   1. 构建有向身份权限图（MemberOf / AdminTo / HasSession / GenericAll / GenericWrite / WriteDacl / WriteOwner / ForceChangePassword / AddMember / AllExtendedRights / AllowedToDelegate / Enroll）；
 *   2. BFS 搜索从普通域用户 / 已控节点通往 Tier-0（Domain Admins / Enterprise Admins / Domain Controllers）的最短攻击路径；
 *   3. 自动检测 ADCS 证书模板与 CA 高危配置（ESC1 任意 SAN 客户端认证、ESC4 模板危险 ACL、ESC8 HTTP Web 注册中继）及 Kerberoasting / AS-REP Roasting / 非约束委派；
 *   4. 计算防御咽喉点（Choke Points）：识别修复单条 ACL / 模板即可切断最多 Tier-0 攻击路径的关键边。
 */
import fs from 'node:fs';
import path from 'node:path';

const DANGEROUS_ACES = new Set([
    'GenericAll',
    'GenericWrite',
    'WriteDacl',
    'WriteOwner',
    'ForceChangePassword',
    'AddMember',
    'AllExtendedRights',
    'AddSelf',
    'ReadLAPSPassword',
    'ReadGMSAPassword',
    'AddKeyCredentialLink',
    'Enroll',
    'ManageCA',
    'ManageCertificates',
]);

const CLIENT_AUTH_EKUS = new Set([
    '1.3.6.1.5.5.7.3.2',       // Client Authentication
    '1.3.6.1.5.2.3.4',         // PKINIT Client Authentication
    '1.3.6.1.4.1.311.20.2.2',  // Smart Card Logon
    '2.5.29.37.0',             // Any Purpose
]);

const LOW_PRIV_NAME_RE = /\b(?:DOMAIN USERS|AUTHENTICATED USERS|EVERYONE|DOMAIN COMPUTERS|USERS)\b/i;
const TIER0_NAME_RE = /^(?:DOMAIN ADMINS|ENTERPRISE ADMINS|ADMINISTRATORS|SCHEMA ADMINS|DOMAIN CONTROLLERS)@|^ADMINISTRATOR@/i;

function normId(v) {
    return String(v ?? '').trim().toUpperCase();
}

function readBloodHoundJsonFiles(targetPath) {
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) throw new Error(`路径不存在：${resolved}`);
    const st = fs.statSync(resolved);
    const files = st.isFile()
        ? [resolved]
        : fs.readdirSync(resolved)
            .filter(f => f.toLowerCase().endsWith('.json') && !/^(?:package|tsconfig)/.test(f))
            .slice(0, 40)
            .map(f => path.join(resolved, f));

    const objects = [];
    for (const f of files) {
        try {
            if (fs.statSync(f).size > 40 * 1024 * 1024) continue;
            const raw = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
            const kindHint = String(raw?.meta?.type ?? path.basename(f, '.json')).toLowerCase();
            const list = Array.isArray(raw?.data) ? raw.data : (Array.isArray(raw) ? raw : []);
            for (const item of list) {
                if (item && typeof item === 'object') {
                    objects.push({ item, kindHint, file: path.basename(f) });
                }
            }
        } catch { }
    }
    return objects;
}

export function buildAdAttackGraph(targetPath) {
    const rawEntries = readBloodHoundJsonFiles(targetPath);
    const nodes = new Map(); // id -> { id, name, type, props }
    const edges = [];        // { from, to, right, detail }
    const adj = new Map();   // from -> Array<{ to, right, detail }>

    const ensureNode = (id, name = '', type = 'Object', props = {}) => {
        const k = normId(id);
        if (!k) return null;
        const prev = nodes.get(k);
        if (prev) {
            if (name && (!prev.name || prev.name === prev.id)) prev.name = name;
            if (type && prev.type === 'Object') prev.type = type;
            Object.assign(prev.props, props);
            return prev;
        }
        const created = { id: k, name: name || k, type, props: { ...props } };
        nodes.set(k, created);
        return created;
    };

    const addEdge = (from, to, right, detail = '') => {
        const u = normId(from);
        const v = normId(to);
        if (!u || !v || u === v) return;
        ensureNode(u);
        ensureNode(v);
        let list = adj.get(u);
        if (!list) {
            list = [];
            adj.set(u, list);
        }
        if (list.some(e => e.to === v && e.right === right)) return;
        const edge = { from: u, to: v, right, detail };
        list.push(edge);
        edges.push(edge);
    };

    // Pass 1: Register all known nodes
    for (const { item, kindHint } of rawEntries) {
        const oid = item.ObjectIdentifier ?? item.objectid ?? item.id;
        const props = item.Properties ?? item.properties ?? {};
        const name = props.name ?? item.Name ?? oid ?? '';
        const type = kindHint.includes('user') ? 'User'
            : kindHint.includes('group') ? 'Group'
                : kindHint.includes('computer') ? 'Computer'
                    : kindHint.includes('certtemplate') || kindHint.includes('template') ? 'CertTemplate'
                        : kindHint.includes('enterpriseca') || kindHint.includes('ca') ? 'EnterpriseCA'
                            : kindHint.includes('domain') ? 'Domain'
                                : (item.ObjectType || 'Object');
        if (oid) ensureNode(oid, String(name), type, props);
    }

    const findings = {
        kerberoastable: [],
        asrepRoastable: [],
        unconstrainedDelegation: [],
        adcsVulnerabilities: [],
    };

    // Pass 2: Populate edges & AD/ADCS security findings
    for (const { item } of rawEntries) {
        const oid = normId(item.ObjectIdentifier ?? item.objectid ?? item.id);
        if (!oid) continue;
        const node = nodes.get(oid);
        const props = node?.props ?? {};

        // Group memberships: item.Members (on Group) or item.MemberOf (on User/Computer)
        if (Array.isArray(item.Members)) {
            for (const m of item.Members) {
                const mid = m?.ObjectIdentifier ?? m?.MemberId ?? m;
                if (mid) addEdge(mid, oid, 'MemberOf');
            }
        }
        if (Array.isArray(item.MemberOf)) {
            for (const g of item.MemberOf) {
                const gid = g?.ObjectIdentifier ?? g;
                if (gid) addEdge(oid, gid, 'MemberOf');
            }
        }

        // Local Admins & Sessions (on Computer)
        const admins = item.LocalAdmins?.Results ?? item.LocalAdmins ?? [];
        if (Array.isArray(admins)) {
            for (const a of admins) {
                const aid = a?.ObjectIdentifier ?? a;
                if (aid) addEdge(aid, oid, 'AdminTo');
            }
        }
        const sessions = item.Sessions?.Results ?? item.Sessions ?? [];
        if (Array.isArray(sessions)) {
            for (const s of sessions) {
                const compId = s?.ComputerSID ?? oid;
                const userId = s?.UserSID ?? s?.ObjectIdentifier;
                if (compId && userId) {
                    // Compromising computer exposes logged-in user's credentials in memory
                    addEdge(compId, userId, 'HasSession', 'Credential harvest from active session');
                }
            }
        }

        // AllowedToDelegate
        if (Array.isArray(item.AllowedToDelegate)) {
            for (const t of item.AllowedToDelegate) {
                const tid = t?.ObjectIdentifier ?? t;
                if (tid) addEdge(oid, tid, 'AllowedToDelegate');
            }
        }

        // ACEs (PrincipalSID -> this object)
        const aces = Array.isArray(item.Aces) ? item.Aces : [];
        const enrollPrincipals = [];
        const writePrincipals = [];
        for (const ace of aces) {
            const right = String(ace?.RightName ?? ace?.right ?? '').trim();
            const principal = ace?.PrincipalSID ?? ace?.principal;
            if (!principal || !DANGEROUS_ACES.has(right)) continue;
            addEdge(principal, oid, right);
            const pNode = nodes.get(normId(principal));
            const pLabel = pNode?.name || String(principal);
            if (right === 'Enroll' || right === 'AllExtendedRights' || right === 'GenericAll') {
                enrollPrincipals.push(pLabel);
            }
            if (['GenericAll', 'GenericWrite', 'WriteDacl', 'WriteOwner'].includes(right)) {
                writePrincipals.push(`${pLabel} (${right})`);
            }
        }

        // Roastable & Delegation checks
        if (node?.type === 'User' && props.enabled !== false) {
            if (props.hasspn === true) {
                findings.kerberoastable.push({ id: oid, name: node.name, admincount: Boolean(props.admincount) });
            }
            if (props.dontreqpreauth === true) {
                findings.asrepRoastable.push({ id: oid, name: node.name });
            }
        }
        if ((node?.type === 'Computer' || node?.type === 'User') && props.unconstraineddelegation === true && !/DOMAIN CONTROLLERS/i.test(String(props.distinguishedname ?? ''))) {
            findings.unconstrainedDelegation.push({ id: oid, name: node.name, type: node.type });
        }

        // ADCS ESC1 / ESC4 on Certificate Templates
        if (node?.type === 'CertTemplate') {
            const enrolleeSuppliesSubject = Boolean(props.enrolleesuppliessubject ?? props['msPKI-Certificate-Name-Flag'] === 1);
            const ekus = Array.isArray(props.ekus) ? props.ekus : [];
            const hasClientAuth = ekus.length === 0 || ekus.some(e => CLIENT_AUTH_EKUS.has(String(e)));
            const managerApproval = Boolean(props.requiresmanagerapproval);
            const authSignatures = Number(props.authorizedsignatures ?? 0);
            const lowPrivEnrollers = enrollPrincipals.filter(p => LOW_PRIV_NAME_RE.test(p));

            if (enrolleeSuppliesSubject && hasClientAuth && !managerApproval && authSignatures === 0 && lowPrivEnrollers.length > 0) {
                findings.adcsVulnerabilities.push({
                    code: 'ESC1',
                    severity: 'critical',
                    object: node.name,
                    detail: `证书模板允许申请者自填 SAN 主体（enrolleesuppliessubject=true）且支持客户端认证，低权限组 [${lowPrivEnrollers.join(', ')}] 可直接申请域管证书接管整域`,
                });
                // ESC1 creates a direct privilege escalation edge from low-priv enrollers to Domain Tier-0!
                for (const tNode of nodes.values()) {
                    if (TIER0_NAME_RE.test(tNode.name)) {
                        addEdge(oid, tNode.id, 'ADCS_ESC1_Impersonate', `Request SAN certificate via ${node.name}`);
                    }
                }
            }

            const lowPrivWriters = writePrincipals.filter(p => LOW_PRIV_NAME_RE.test(p));
            if (lowPrivWriters.length > 0) {
                findings.adcsVulnerabilities.push({
                    code: 'ESC4',
                    severity: 'high',
                    object: node.name,
                    detail: `低权限主体拥有证书模板写权限 [${lowPrivWriters.join(', ')}]，可篡改模板开启 ESC1 提权`,
                });
            }
        }

        // ADCS ESC8 on Enterprise CAs (HTTP Web Enrollment enabled without EPA/HTTPS)
        if (node?.type === 'EnterpriseCA') {
            const webEnroll = props.haswebenrollment === true || /http:\/\//i.test(String(props.webenrollmenturl ?? '')) || props.webenrollmenthttp === true;
            const epa = props.epaprotected === true;
            if (webEnroll && !epa) {
                findings.adcsVulnerabilities.push({
                    code: 'ESC8',
                    severity: 'critical',
                    object: node.name,
                    detail: `企业 CA 开启了未受 EPA 保护的 HTTP Web 注册端点，易受 NTLM Relay（结合机器账户强制认证）接管域控`,
                });
            }
        }
    }

    return { nodes, edges, adj, findings };
}

function resolveMatchingNodes(nodes, query, defaultMatcher) {
    if (query && String(query).trim()) {
        const q = String(query).trim().toUpperCase();
        return [...nodes.values()].filter(n => n.id === q || n.name.toUpperCase() === q || n.name.toUpperCase().includes(q));
    }
    return [...nodes.values()].filter(defaultMatcher);
}

/**
 * BFS 搜索多条最短域攻击路径，并按边频次计算 SpecterOps APM 防御咽喉点（Choke Points）
 */
export function analyzeAdAttackPaths(targetPath, { startNode = '', targetNode = '', maxDepth = 8, maxPaths = 15 } = {}) {
    const graph = buildAdAttackGraph(targetPath);
    const starts = resolveMatchingNodes(graph.nodes, startNode, n =>
        LOW_PRIV_NAME_RE.test(n.name) || n.props?.owned === true || (n.type === 'User' && !TIER0_NAME_RE.test(n.name)),
    );
    const targets = new Set(
        resolveMatchingNodes(graph.nodes, targetNode, n => TIER0_NAME_RE.test(n.name) || n.props?.highvalue === true)
            .map(n => n.id),
    );

    const discoveredPaths = [];
    const seenPathSigs = new Set();

    for (const sNode of starts) {
        if (targets.has(sNode.id)) continue;
        if (discoveredPaths.length >= maxPaths) break;

        const queue = [{ cur: sNode.id, steps: [] }];
        const visitedDepth = new Map([[sNode.id, 0]]);

        while (queue.length && discoveredPaths.length < maxPaths) {
            const { cur, steps } = queue.shift();
            if (steps.length >= maxDepth) continue;
            const nextEdges = graph.adj.get(cur) ?? [];
            for (const edge of nextEdges) {
                const nextSteps = [...steps, edge];
                if (targets.has(edge.to)) {
                    const sig = nextSteps.map(x => `${x.from}-[1:${x.right}]->${x.to}`).join('|');
                    if (!seenPathSigs.has(sig)) {
                        seenPathSigs.add(sig);
                        discoveredPaths.push({
                            from: graph.nodes.get(sNode.id)?.name ?? sNode.id,
                            to: graph.nodes.get(edge.to)?.name ?? edge.to,
                            hops: nextSteps.length,
                            edges: nextSteps.map(x => ({
                                fromName: graph.nodes.get(x.from)?.name ?? x.from,
                                right: x.right,
                                toName: graph.nodes.get(x.to)?.name ?? x.to,
                            })),
                        });
                        if (discoveredPaths.length >= maxPaths) break;
                    }
                    continue;
                }
                const prevDepth = visitedDepth.get(edge.to);
                if (prevDepth === undefined || nextSteps.length < prevDepth) {
                    visitedDepth.set(edge.to, nextSteps.length);
                    queue.push({ cur: edge.to, steps: nextSteps });
                }
            }
        }
    }

    discoveredPaths.sort((a, b) => a.hops - b.hops);

    // Choke-Point 统计：优先挑出非基础内置组关系的危险 ACL / 会话 / ADCS 边，看切断哪一条能阻断最多路径
    const edgeHitCounts = new Map();
    for (const p of discoveredPaths) {
        for (const e of p.edges) {
            const key = `${e.fromName} --[${e.right}]--> ${e.toName}`;
            const cur = edgeHitCounts.get(key) ?? { edge: key, right: e.right, pathsSevered: 0 };
            cur.pathsSevered++;
            edgeHitCounts.set(key, cur);
        }
    }
    const chokePoints = [...edgeHitCounts.values()]
        .sort((a, b) => {
            // 可直接收敛修复的 ACL/ADCS/Session 边优先于静态组包含边
            const aActionable = a.right !== 'MemberOf' ? 1 : 0;
            const bActionable = b.right !== 'MemberOf' ? 1 : 0;
            if (b.pathsSevered !== a.pathsSevered) return b.pathsSevered - a.pathsSevered;
            return bActionable - aActionable;
        })
        .slice(0, 10);

    return {
        nodeCount: graph.nodes.size,
        edgeCount: graph.edges.length,
        attackPaths: discoveredPaths,
        chokePoints,
        findings: graph.findings,
    };
}

export function formatAdAttackReport(res) {
    const lines = [
        `Active Directory & ADCS 身份攻击路径分析报告（节点 ${res.nodeCount} · 权限边 ${res.edgeCount} · 最短提权路径 ${res.attackPaths.length} 条）`,
    ];

    if (res.findings.adcsVulnerabilities.length) {
        lines.push('', `🚨 ADCS 证书服务高危风险（${res.findings.adcsVulnerabilities.length} 项）：`);
        for (const v of res.findings.adcsVulnerabilities) {
            lines.push(`- [${v.code} · ${v.severity.toUpperCase()}] ${v.object} — ${v.detail}`);
        }
    }

    const roastSummary = [];
    if (res.findings.kerberoastable.length) roastSummary.push(`Kerberoastable 账户 ${res.findings.kerberoastable.length} 个（${res.findings.kerberoastable.slice(0, 5).map(u => u.name).join(', ')}）`);
    if (res.findings.asrepRoastable.length) roastSummary.push(`AS-REP Roastable 账户 ${res.findings.asrepRoastable.length} 个（${res.findings.asrepRoastable.slice(0, 5).map(u => u.name).join(', ')}）`);
    if (res.findings.unconstrainedDelegation.length) roastSummary.push(`非约束委派主机/账户 ${res.findings.unconstrainedDelegation.length} 个（${res.findings.unconstrainedDelegation.slice(0, 5).map(u => u.name).join(', ')}）`);
    if (roastSummary.length) {
        lines.push('', `🔑 凭据与委派暴露面：\n- ${roastSummary.join('\n- ')}`);
    }

    if (res.attackPaths.length) {
        lines.push('', `⚡ 通往 Tier-0 / 目标的最短攻击路径（前 ${res.attackPaths.length} 条）：`);
        res.attackPaths.forEach((p, i) => {
            const chain = p.edges.map((e, idx) => (idx === 0 ? `${e.fromName} --[${e.right}]--> ${e.toName}` : `--[${e.right}]--> ${e.toName}`)).join(' ');
            lines.push(`${i + 1}. (${p.hops} 跳) ${chain}`);
        });
    } else {
        lines.push('', '⚡ 最短攻击路径：未发现从所选起点直达 Tier-0 的已知高危权限链。');
    }

    if (res.chokePoints.length) {
        lines.push('', `🛡️ 防御咽喉点优先级（SpecterOps APM Choke Points — 修复单点切断最多路径）：`);
        res.chokePoints.forEach((cp, i) => {
            lines.push(`${i + 1}. 切断 ${cp.pathsSevered} 条攻击路径：${cp.edge}`);
        });
    }

    return lines.join('\n');
}
