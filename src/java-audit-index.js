// 2.13.0：零编译 Java / Spring / MyBatis 白盒源码索引器、15 类漏洞预筛、增量快照比对与本机多 JDK 只读发现。
// 纯 Node 零依赖 ESM 干净室原创实现（架构灵感参考 Gary-yang1/Corvus 公开 README，未复制任何上游源码或技能文本）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SKIP_DIRS = new Set([
    '.git', '.svn', '.hg', '.idea', '.vscode', '.gradle', '.mvn',
    'node_modules', 'target', 'build', 'out', 'dist', 'bin',
    '.janus-java-audit', '.yasamcp', '__pycache__', 'vendor',
]);
const MAX_FILES = 6000;
const MAX_FILE_BYTES = 1_500_000;

/** 15 类标准 Java 白盒安全审计分类目录（对应 OWASP / CWE 常见弱点） */
export const JAVA_AUDIT_CATEGORIES = Object.freeze([
    { id: 'cmd-injection', label: 'OS 命令注入', mode: 'sink', cwe: 'CWE-78', severity: 'critical', highRisk: true },
    { id: 'deserialization', label: '不安全反序列化', mode: 'sink', cwe: 'CWE-502', severity: 'critical', highRisk: true },
    { id: 'sql-injection', label: 'SQL 注入 / MyBatis ${}', mode: 'sink', cwe: 'CWE-89', severity: 'critical', highRisk: true },
    { id: 'expression-injection', label: '表达式 / 模板注入 (SpEL/OGNL/SSTI)', mode: 'sink', cwe: 'CWE-917', severity: 'critical', highRisk: true },
    { id: 'jndi-jdbc-injection', label: 'JNDI / 动态 JDBC URL 注入', mode: 'sink', cwe: 'CWE-917', severity: 'critical', highRisk: true },
    { id: 'xxe', label: 'XXE 外部实体注入', mode: 'sink', cwe: 'CWE-611', severity: 'high', highRisk: true },
    { id: 'ssrf', label: '服务端请求伪造 (SSRF)', mode: 'sink', cwe: 'CWE-918', severity: 'high', highRisk: true },
    { id: 'path-traversal-file', label: '路径穿越 / 文件上传 / ZipSlip', mode: 'sink', cwe: 'CWE-22', severity: 'high', highRisk: true },
    { id: 'auth-bypass-bfla', label: '鉴权缺失 / 功能级越权 (BFLA)', mode: 'entry', cwe: 'CWE-862', severity: 'high', highRisk: false },
    { id: 'tenant-idor', label: '多租户越权 / IDOR', mode: 'entry', cwe: 'CWE-639', severity: 'high', highRisk: false },
    { id: 'spring-config-exposure', label: '框架敏感配置暴露', mode: 'config', cwe: 'CWE-200', severity: 'medium', highRisk: false },
    { id: 'xss-open-redirect', label: '反射型 XSS / 开放重定向 / CRLF', mode: 'sink', cwe: 'CWE-79', severity: 'medium', highRisk: false },
    { id: 'crypto-secrets', label: '弱加密 / 硬编码凭据 / TLS 绕过', mode: 'sink', cwe: 'CWE-327', severity: 'medium', highRisk: false },
    { id: 'ldap-xpath-nosql-injection', label: 'LDAP / XPath / NoSQL / Lua 注入', mode: 'sink', cwe: 'CWE-90', severity: 'high', highRisk: false },
    { id: 'dependency-cve-reachability', label: '高危依赖 CVE 与代码可达性', mode: 'config', cwe: 'CWE-1395', severity: 'high', highRisk: true },
]);

const CAT_BY_ID = new Map(JAVA_AUDIT_CATEGORIES.map(c => [c.id, c]));

const SINK_RULES = [
    // 1. OS Command Injection
    { cat: 'cmd-injection', label: 'Runtime.exec', re: /\b(?:Runtime\.getRuntime\s*\(\s*\)|runtime)\s*\.\s*exec\s*\(/i },
    { cat: 'cmd-injection', label: 'ProcessBuilder', re: /\bnew\s+ProcessBuilder\s*\(|\.\s*command\s*\(/ },
    { cat: 'cmd-injection', label: 'Commons Exec', re: /\b(?:CommandLine\.parse|DefaultExecutor)\s*\(/ },
    // 2. Deserialization
    { cat: 'deserialization', label: 'ObjectInputStream.readObject', re: /\bread(?:Unshared|Object)\s*\(\s*\)/ },
    { cat: 'deserialization', label: 'XMLDecoder', re: /\bnew\s+XMLDecoder\s*\(/ },
    { cat: 'deserialization', label: 'Fastjson parse/autoType', re: /\bJSON\.parse(?:Object|Array)?\s*\(|setAutoTypeSupport\s*\(\s*true\s*\)|SupportAutoType/ },
    { cat: 'deserialization', label: 'Jackson polymorphic typing', re: /\b(?:enableDefaultTyping|activateDefaultTyping)\s*\(/ },
    { cat: 'deserialization', label: 'SnakeYAML load', re: /\bnew\s+Yaml\s*\(\s*\)\s*\.\s*load(?:All|As)?\s*\(/ },
    { cat: 'deserialization', label: 'Hessian/XStream/Kryo', re: /\b(?:Hessian2?Input|XStream\s*\([^)]*\)\s*\.\s*fromXML|fromXML\s*\(|kryo\.read(?:ClassAnd)?Object|SerializationUtils\.deserialize)\b/ },
    // 3. SQL Injection (Java inline; XML ${} handled by indexMyBatisXml)
    { cat: 'sql-injection', label: 'MyBatis annotation ${}', re: /@(?:Select|Update|Delete|Insert)(?:Provider)?\s*\([^)]*\$\{[^}]+\}/ },
    { cat: 'sql-injection', label: 'JDBC Statement query', re: /\bcreateStatement\s*\(|\.\s*execute(?:Query|Update)?\s*\([^)]*\+/ },
    { cat: 'sql-injection', label: 'JdbcTemplate concat', re: /\bjdbcTemplate\.\s*(?:query(?:For\w+)?|update|execute)\s*\([^)]*\+/i },
    { cat: 'sql-injection', label: 'MyBatis-Plus dynamic SQL', re: /\.\s*(?:apply|last|inSql|notInSql|exists|notExists|orderBy)\s*\(/ },
    { cat: 'sql-injection', label: 'JPA dynamic query', re: /\bcreate(?:Native)?Query\s*\([^)]*\+/ },
    // 4. Expression / SSTI Injection
    { cat: 'expression-injection', label: 'SpEL parseExpression', re: /\b(?:SpelExpressionParser|parseExpression)\s*\(/ },
    { cat: 'expression-injection', label: 'OGNL / MVEL', re: /\b(?:Ognl\.(?:getValue|setValue|parseExpression)|MVEL\.(?:eval|executeExpression))\s*\(/ },
    { cat: 'expression-injection', label: 'Groovy / ScriptEngine', re: /\b(?:GroovyShell|GroovyClassLoader|ScriptEngineManager)\b|\bengine\.eval\s*\(/ },
    { cat: 'expression-injection', label: 'Velocity / FreeMarker / JEXL', re: /\b(?:Velocity\.evaluate|new\s+Template\s*\(|JexlEngine|StringSubstitutor\.createInterpolator)\b/ },
    // 5. JNDI / JDBC URL Injection
    { cat: 'jndi-jdbc-injection', label: 'JNDI lookup', re: /\b(?:InitialContext|Context|JndiTemplate|NamingManager|DirContext)[\w.<>]*\s*(?:\(\s*\))?\s*\.\s*lookup\s*\(|\bctx\.lookup\s*\(|\bJdbcRowSetImpl\b/ },
    { cat: 'jndi-jdbc-injection', label: 'DriverManager.getConnection', re: /\bDriverManager\.getConnection\s*\(/ },
    // 6. XXE
    { cat: 'xxe', label: 'Java XML parser factory', re: /\b(?:DocumentBuilderFactory|SAXParserFactory|XMLInputFactory|TransformerFactory|SchemaFactory)\.newInstance\s*\(|\bnew\s+(?:SAXReader|SAXBuilder)\s*\(|\bXMLReaderFactory\.createXMLReader\s*\(/ },
    // 7. SSRF
    { cat: 'ssrf', label: 'URL.openConnection / openStream', re: /\bnew\s+URL\s*\([^)]*\)\s*(?:\.\s*open(?:Connection|Stream)\s*\()?/ },
    { cat: 'ssrf', label: 'HTTP client call', re: /\b(?:restTemplate\.(?:getFor|postFor|exchange|execute)|webClient\.(?:get|post|method)|Jsoup\.connect|HttpUtil\.(?:get|post|download)|new\s+Http(?:Get|Post|UriRequest)|Request\.Builder\s*\(\s*\)\.url)\s*\(/i },
    // 8. Path traversal / Upload / ZipSlip
    { cat: 'path-traversal-file', label: 'File / Path construction', re: /\b(?:new\s+File(?:InputStream|OutputStream|Reader|Writer)?|Paths\.get|Path\.of)\s*\([^"')]*(?:\+|[a-z]\w*\s*[,)])/ },
    { cat: 'path-traversal-file', label: 'MultipartFile.transferTo', re: /\.\s*transferTo\s*\(/ },
    { cat: 'path-traversal-file', label: 'ZipSlip entry traversal', re: /\bgetNext(?:Jar)?Entry\s*\(/ },
    // 12. XSS / Open Redirect / CRLF
    { cat: 'xss-open-redirect', label: 'Servlet direct write', re: /\bgetWriter\s*\(\s*\)\s*\.\s*(?:print(?:ln)?|write|append)\s*\(/ },
    { cat: 'xss-open-redirect', label: 'HTTP redirect', re: /\b(?:sendRedirect|new\s+RedirectView)\s*\(|return\s+"redirect:"\s*\+/ },
    { cat: 'xss-open-redirect', label: 'Header value injection', re: /\b(?:setHeader|addHeader)\s*\([^,]+,[^"')]*(?:\+|[a-z]\w*)/ },
    // 13. Crypto / Hardcoded secrets / TLS bypass
    { cat: 'crypto-secrets', label: 'Weak cipher/hash', re: /\bCipher\.getInstance\s*\(\s*"(?:AES(?:\/ECB)?|DES(?:ede)?|RC4|Blowfish)[^"]*"|\bMessageDigest\.getInstance\s*\(\s*"(?:MD5|SHA-?1)"/i },
    { cat: 'crypto-secrets', label: 'TLS cert verification stub', re: /checkServerTrusted\s*\([^)]*\)\s*\{\s*\}|verify\s*\(\s*String\s+\w+\s*,\s*SSLSession\s+\w+\s*\)\s*\{\s*return\s+true\s*;/ },
    { cat: 'crypto-secrets', label: 'Hardcoded secret literal', re: /\b(?:SECRET_KEY|JWT_SECRET|API_SECRET|PRIVATE_KEY|DB_PASSWORD|ACCESS_KEY)\s*=\s*"[^"${}]{6,}"/i },
    // 14. LDAP / XPath / NoSQL / Redis Lua
    { cat: 'ldap-xpath-nosql-injection', label: 'LDAP search filter', re: /\b(?:dirContext|ldapContext|ctx|ldapTemplate)\.search\s*\(/i },
    { cat: 'ldap-xpath-nosql-injection', label: 'XPath evaluate/compile', re: /\bxpath\.(?:evaluate|compile)\s*\(/i },
    { cat: 'ldap-xpath-nosql-injection', label: 'Mongo / Redis Lua eval', re: /\b(?:Document|BasicDBObject)\.parse\s*\(|\bnew\s+DefaultRedisScript\s*[<(]|\bredisTemplate\.execute\s*\(/i },
];

/** 常见 Java 高危依赖坐标族及其常见 import 前缀（用于代码可达性关联） */
const RISKY_DEPS = [
    { match: /com\.alibaba:fastjson$/, name: 'Fastjson 1.x', cveHint: 'autoType 反序列化风险（< 1.2.83 高危）', imports: ['com.alibaba.fastjson'] },
    { match: /com\.alibaba\.fastjson2:fastjson2$/, name: 'Fastjson 2.x', cveHint: '核查是否显式开启 SupportAutoType 与具体补丁版', imports: ['com.alibaba.fastjson2'] },
    { match: /org\.apache\.logging\.log4j:log4j-core$/, name: 'Log4j2 Core', cveHint: 'JNDI Lookup 注入风险（CVE-2021-44228 / 2.0-beta9~2.14.1）', imports: ['org.apache.logging.log4j'] },
    { match: /commons-collections:commons-collections4?$/, name: 'Commons Collections', cveHint: '经典 JDK 反序列化利用链 gadget 依赖', imports: ['org.apache.commons.collections'] },
    { match: /org\.apache\.commons:commons-text$/, name: 'Commons Text', cveHint: 'StringSubstitutor 插值 RCE（CVE-2022-42889 / 1.5~1.9）', imports: ['org.apache.commons.text'] },
    { match: /org\.yaml:snakeyaml$/, name: 'SnakeYAML', cveHint: '非 SafeConstructor 反序列化 RCE（CVE-2022-1471 / < 2.0）', imports: ['org.yaml.snakeyaml'] },
    { match: /com\.thoughtworks\.xstream:xstream$/, name: 'XStream', cveHint: 'XML 反序列化白名单绕过（< 1.4.20 核查安全框架）', imports: ['com.thoughtworks.xstream'] },
    { match: /org\.apache\.shiro:shiro-(?:core|web|spring)/, name: 'Apache Shiro', cveHint: 'RememberMe AES 硬编码密钥 / 路径解析绕过', imports: ['org.apache.shiro'] },
    { match: /com\.fasterxml\.jackson\.core:jackson-databind$/, name: 'Jackson Databind', cveHint: '核查是否启用 polymorphic typing / enableDefaultTyping', imports: ['com.fasterxml.jackson'] },
    { match: /com\.h2database:h2$/, name: 'H2 Database', cveHint: '动态 JDBC URL（INIT=RUNSCRIPT）与控制台暴露风险', imports: ['org.h2'] },
    { match: /mysql:mysql-connector-java|com\.mysql:mysql-connector-j/, name: 'MySQL Connector/J', cveHint: '动态 JDBC URL autoDeserialize 反序列化风险', imports: ['com.mysql'] },
    { match: /org\.postgresql:postgresql$/, name: 'PostgreSQL JDBC', cveHint: '动态 JDBC URL socketFactory / loggerFile 注入风险', imports: ['org.postgresql'] },
    { match: /org\.springframework\.cloud:spring-cloud-gateway/, name: 'Spring Cloud Gateway', cveHint: 'Actuator gateway 路由 SpEL 注入风险', imports: ['org.springframework.cloud.gateway'] },
];

const ENTRY_ANN_RE = /@(RequestMapping|GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|MessageMapping|KafkaListener|RabbitListener|JmsListener|Scheduled)\s*(?:\(([^)]*)\))?/g;
const AUTH_ANN_RE = /@(?:PreAuthorize|PostAuthorize|Secured|RolesAllowed|RequiresPermissions|RequiresRoles|RequiresAuthentication)\b/;
const SERVLET_METHODS = new Set(['doGet', 'doPost', 'doPut', 'doDelete', 'doHead', 'doOptions', 'service', 'doFilter']);
const CONTROL_WORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'return', 'throw', 'new', 'super', 'this', 'else', 'try', 'assert', 'sizeof']);

function sha256Short(text) {
    return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function normRel(root, abs) {
    return path.relative(root, abs).replace(/\\/g, '/');
}

function walkRepo(root) {
    const files = [];
    const stack = [root];
    while (stack.length && files.length < MAX_FILES) {
        const cur = stack.pop();
        let ents = [];
        try {
            ents = fs.readdirSync(cur, { withFileTypes: true });
        }
        catch {
            continue;
        }
        ents.sort((a, b) => a.name.localeCompare(b.name));
        for (const ent of ents) {
            if (ent.name.startsWith('.') && ent.name !== '.env')
                continue;
            const abs = path.join(cur, ent.name);
            if (ent.isDirectory()) {
                if (!SKIP_DIRS.has(ent.name))
                    stack.push(abs);
            }
            else if (ent.isFile()) {
                const lower = ent.name.toLowerCase();
                if (lower.endsWith('.java') || lower.endsWith('.xml') || lower.endsWith('.yml') || lower.endsWith('.yaml')
                    || lower.endsWith('.properties') || lower === 'build.gradle' || lower === 'build.gradle.kts') {
                    try {
                        const st = fs.statSync(abs);
                        if (st.size <= MAX_FILE_BYTES)
                            files.push({ abs, rel: normRel(root, abs), lower, size: st.size });
                    }
                    catch { }
                }
            }
        }
    }
    return files;
}

function extractMappingPath(rawArgs = '') {
    const s = String(rawArgs ?? '').trim();
    if (!s)
        return '';
    const named = /(?:value|path)\s*=\s*\{?\s*"([^"]*)"/.exec(s);
    if (named)
        return named[1];
    const bare = /^\s*\{?\s*"([^"]*)"/.exec(s);
    return bare ? bare[1] : '';
}

function joinHttpPath(prefix, sub) {
    const a = String(prefix ?? '').trim().replace(/\/+$/, '');
    const b = String(sub ?? '').trim().replace(/^\/+/, '');
    if (!a && !b)
        return '/';
    if (!a)
        return `/${b}`;
    if (!b)
        return a.startsWith('/') ? a : `/${a}`;
    return `${a.startsWith('/') ? a : `/${a}`}/${b}`;
}

function stripLineComment(line) {
    let inStr = false;
    let esc = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') { inStr = !inStr; continue; }
        if (!inStr && ch === '/' && line[i + 1] === '/')
            return line.slice(0, i);
    }
    return line;
}

/** 轻量无编译解析单个 .java 文件：包名、imports、类/接口、注解路由、方法起止行与调用名 */
function parseJavaFile(rel, content) {
    const lines = content.split(/\r?\n/);
    const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(content)?.[1] || '';
    const imports = [];
    for (const m of content.matchAll(/^\s*import\s+(?:static\s+)?([\w.*]+)\s*;/gm))
        imports.push(m[1]);

    const classMatch = /\b(?:public\s+|protected\s+|private\s+)?(?:abstract\s+|final\s+)?(class|interface|enum|record)\s+([A-Za-z_]\w*)/.exec(content);
    const classKind = classMatch?.[1] || 'class';
    const className = classMatch?.[2] || path.basename(rel, '.java');
    const fqn = pkg ? `${pkg}.${className}` : className;
    const headerSlice = classMatch ? content.slice(Math.max(0, classMatch.index - 800), classMatch.index) : '';
    const isController = /@(?:RestController|Controller|WebServlet|ServerEndpoint|DubboService|Path)\b/.test(headerSlice)
        || /\bextends\s+(?:Http|Generic)Servlet\b|\bimplements\s+[\w,\s]*\bFilter\b/.test(classMatch ? content.slice(classMatch.index, classMatch.index + 240) : '');
    const classHasAuth = AUTH_ANN_RE.test(headerSlice);
    const classMapMatch = /@(?:RequestMapping|WebServlet|ServerEndpoint|Path)\s*\(([^)]*)\)/.exec(headerSlice);
    const classPath = classMapMatch ? extractMappingPath(classMapMatch[1]) : '';
    const isMapper = /@Mapper\b/.test(headerSlice) || (classKind === 'interface' && /Mapper|Dao$/.test(className));
    const hasTenantInterceptor = /\bTenantLineInnerInterceptor\b/.test(content);

    // 跟踪大括号深度定位顶层类内方法（depth 1 -> 2）
    const methods = [];
    let depth = 0;
    let inBlockComment = false;
    let pendingAnns = [];
    let activeMethod = null;
    const methodSigRe = /^(?:(?:public|protected|private|static|final|synchronized|abstract|native|default)\s+)*(?:<[^>]+>\s+)?(?:[\w.$<>[\], ?]+?)\s+([a-zA-Z_]\w*)\s*\(([^)]*)\)\s*(?:throws\s+[\w.,\s]+)?(\{|;)\s*$/;

    for (let i = 0; i < lines.length; i++) {
        let raw = lines[i];
        if (inBlockComment) {
            const end = raw.indexOf('*/');
            if (end < 0) continue;
            raw = raw.slice(end + 2);
            inBlockComment = false;
        }
        while (raw.includes('/*')) {
            const s = raw.indexOf('/*');
            const e = raw.indexOf('*/', s + 2);
            if (e < 0) {
                raw = raw.slice(0, s);
                inBlockComment = true;
                break;
            }
            raw = raw.slice(0, s) + ' ' + raw.slice(e + 2);
        }
        const code = stripLineComment(raw);
        const trimmed = code.trim();

        if (depth === 1 && !activeMethod) {
            if (trimmed.startsWith('@')) {
                pendingAnns.push({ line: i + 1, text: trimmed });
            }
            else if (trimmed && !trimmed.startsWith('//')) {
                const m = methodSigRe.exec(trimmed);
                if (m && !CONTROL_WORDS.has(m[1]) && m[1] !== className) {
                    const methodObj = {
                        id: `${fqn}#${m[1]}:${i + 1}`,
                        fqn,
                        className,
                        name: m[1],
                        params: m[2].trim(),
                        file: rel,
                        startLine: i + 1,
                        endLine: i + 1,
                        annotations: pendingAnns.map(a => a.text),
                        calls: new Set(),
                        directCalls: [],
                    };
                    pendingAnns = [];
                    if (m[3] === '{')
                        activeMethod = methodObj;
                    else
                        methods.push(methodObj);
                }
                else if (trimmed.endsWith(';') || trimmed.endsWith('{')) {
                    pendingAnns = [];
                }
            }
        }
        else if (activeMethod && trimmed) {
            for (const cm of code.matchAll(/(?:([A-Za-z_]\w*)\s*\.\s*)?([a-zA-Z_]\w*)\s*\(/g)) {
                const callee = cm[2];
                if (!CONTROL_WORDS.has(callee) && callee.length >= 2) {
                    activeMethod.calls.add(callee);
                    if (activeMethod.directCalls.length < 24)
                        activeMethod.directCalls.push({ qualifier: cm[1] || '', name: callee, line: i + 1 });
                }
            }
        }

        // 更新大括号深度（忽略双引号内大括号）
        let inStr = false;
        let esc = false;
        for (let c = 0; c < code.length; c++) {
            const ch = code[c];
            if (esc) { esc = false; continue; }
            if (ch === '\\') { esc = true; continue; }
            if (ch === '"') { inStr = !inStr; continue; }
            if (inStr) continue;
            if (ch === '{') depth++;
            else if (ch === '}') {
                depth = Math.max(0, depth - 1);
                if (activeMethod && depth === 1) {
                    activeMethod.endLine = i + 1;
                    methods.push(activeMethod);
                    activeMethod = null;
                }
            }
        }
    }
    if (activeMethod) {
        activeMethod.endLine = lines.length;
        methods.push(activeMethod);
    }

    // 提取入口点
    const entries = [];
    for (const m of methods) {
        const annBlob = m.annotations.join('\n');
        let matchedAnn = false;
        ENTRY_ANN_RE.lastIndex = 0;
        let am;
        while ((am = ENTRY_ANN_RE.exec(annBlob)) !== null) {
            matchedAnn = true;
            const kind = am[1];
            const route = joinHttpPath(classPath, extractMappingPath(am[2]));
            entries.push({
                id: `entry:${fqn}#${m.name}:${m.startLine}`,
                kind,
                route,
                methodId: m.id,
                fqn,
                method: m.name,
                params: m.params,
                file: rel,
                line: m.startLine,
                endLine: m.endLine,
                hasAuthAnnotation: classHasAuth || AUTH_ANN_RE.test(annBlob),
                hasIdParam: /\b(?:id|\w+Id|uuid|orderNo|invoiceId|userId|tenantId)\b/i.test(m.params),
                ignoreTenantLine: /@InterceptorIgnore\s*\([^)]*tenantLine\s*=\s*"true"/i.test(annBlob + '\n' + headerSlice),
            });
        }
        if (!matchedAnn && isController && SERVLET_METHODS.has(m.name)) {
            entries.push({
                id: `entry:${fqn}#${m.name}:${m.startLine}`,
                kind: m.name === 'doFilter' ? 'Filter' : 'Servlet',
                route: classPath || `/${className}`,
                methodId: m.id,
                fqn,
                method: m.name,
                params: m.params,
                file: rel,
                line: m.startLine,
                endLine: m.endLine,
                hasAuthAnnotation: classHasAuth || AUTH_ANN_RE.test(annBlob),
                hasIdParam: false,
                ignoreTenantLine: false,
            });
        }
    }

    // 扫描方法内 / 类内 Sink 命中
    const sinks = [];
    const findEnclosing = lineNo => methods.find(m => lineNo >= m.startLine && lineNo <= m.endLine) || null;
    for (let i = 0; i < lines.length; i++) {
        const line = stripLineComment(lines[i]);
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('import ') || trimmed.startsWith('package ') || trimmed.startsWith('*'))
            continue;
        for (const rule of SINK_RULES) {
            if (!rule.re.test(line))
                continue;
            // XXE 快速降噪：若附近 12 行已显式开启 disallow-doctype-decl 且为 true，则标记 hardened
            let note = '';
            if (rule.cat === 'xxe') {
                const win = lines.slice(i, Math.min(lines.length, i + 12)).join('\n');
                if (/disallow-doctype-decl["']\s*,\s*true/i.test(win))
                    note = 'nearby disallow-doctype-decl=true detected';
            }
            const enc = findEnclosing(i + 1);
            sinks.push({
                id: `sink:${rule.cat}:${rel}:${i + 1}`,
                category: rule.cat,
                rule: rule.label,
                file: rel,
                line: i + 1,
                snippet: trimmed.slice(0, 180),
                fqn,
                method: enc?.name || '<class>',
                methodId: enc?.id || `${fqn}#<class>:${i + 1}`,
                ...(note ? { note } : {}),
            });
        }
    }

    return { rel, fqn, className, classKind, pkg, imports, isController, isMapper, hasTenantInterceptor, methods, entries, sinks, linesCount: lines.length };
}

/** 扫描 MyBatis XML mapper 中的 ${} 与 #{} 语句并关联 namespace.id */
function parseMyBatisXml(rel, content) {
    const nsMatch = /<mapper\b[^>]*\bnamespace\s*=\s*["']([^"']+)["']/i.exec(content);
    if (!nsMatch)
        return null;
    const namespace = nsMatch[1].trim();
    const statements = [];
    const tagRe = /<(select|insert|update|delete|sql)\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/\1>/gi;
    let m;
    while ((m = tagRe.exec(content)) !== null) {
        const before = content.slice(0, m.index);
        const startLine = before.split(/\r?\n/).length;
        const body = m[3];
        const interpolations = [...body.matchAll(/\$\{([^}]+)\}/g)].map(x => x[1].trim());
        const boundParams = [...body.matchAll(/#\{([^},]+)/g)].map(x => x[1].trim());
        statements.push({
            namespace,
            statementId: m[2].trim(),
            fqMethod: `${namespace}#${m[2].trim()}`,
            tag: m[1].toLowerCase(),
            file: rel,
            line: startLine,
            interpolations,
            boundCount: boundParams.length,
            unsafe: interpolations.length > 0,
            snippet: interpolations.length ? body.replace(/\s+/g, ' ').trim().slice(0, 180) : '',
        });
    }
    return { rel, namespace, statements };
}

/** 解析 pom.xml / build.gradle 依赖坐标 */
function parseDependencies(rel, lower, content) {
    const deps = [];
    if (lower === 'pom.xml') {
        const props = new Map();
        const propBlock = /<properties>([\s\S]*?)<\/properties>/i.exec(content)?.[1] || '';
        for (const pm of propBlock.matchAll(/<([A-Za-z0-9._-]+)>([^<]+)<\/\1>/g))
            props.set(pm[1].trim(), pm[2].trim());
        const resolveProp = v => String(v ?? '').trim().replace(/\$\{([^}]+)\}/g, (all, k) => props.get(k.trim()) ?? all);
        for (const dm of content.matchAll(/<dependency>([\s\S]*?)<\/dependency>/gi)) {
            const blk = dm[1];
            const g = /<groupId>([^<]+)<\/groupId>/i.exec(blk)?.[1]?.trim();
            const a = /<artifactId>([^<]+)<\/artifactId>/i.exec(blk)?.[1]?.trim();
            const v = resolveProp(/<version>([^<]+)<\/version>/i.exec(blk)?.[1] || '');
            if (g && a) {
                const line = content.slice(0, dm.index).split(/\r?\n/).length;
                deps.push({ groupId: g, artifactId: a, coord: `${g}:${a}`, version: v || 'managed', file: rel, line });
            }
        }
    }
    else if (lower === 'build.gradle' || lower === 'build.gradle.kts') {
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            const gm = /['"]([A-Za-z0-9._-]+):([A-Za-z0-9._-]+)(?::([^'"]+))?['"]/.exec(lines[i]);
            if (gm && /(?:implementation|api|compileOnly|runtimeOnly|compile)\b/.test(lines[i])) {
                deps.push({ groupId: gm[1], artifactId: gm[2], coord: `${gm[1]}:${gm[2]}`, version: gm[3] || 'managed', file: rel, line: i + 1 });
            }
        }
    }
    return deps;
}

/** 扫描 application*.yml / .properties / web.xml 中的常见安全暴露配置 */
function parseConfigFindings(rel, lower, content) {
    const findings = [];
    const lines = content.split(/\r?\n/);
    const push = (rule, line, severity, snippet) => {
        findings.push({ id: `cfg:${rel}:${line}:${rule}`, category: 'spring-config-exposure', rule, file: rel, line, severity, snippet: snippet.trim().slice(0, 180) });
    };
    if (lower.endsWith('.yml') || lower.endsWith('.yaml') || lower.endsWith('.properties')) {
        for (let i = 0; i < lines.length; i++) {
            const ln = lines[i];
            if (/^\s*#/.test(ln)) continue;
            if (/include\s*[:=]\s*['"]?\*['"]?|include\s*[:=].*\b(?:heapdump|env|jolokia|gateway|shutdown|restart)\b/i.test(ln))
                push('Spring Actuator sensitive endpoints exposed', i + 1, 'high', ln);
            if (/h2\.console\.enabled\s*[:=]\s*true|web-allow-others\s*[:=]\s*true/i.test(ln))
                push('H2 Console enabled', i + 1, 'high', ln);
            if (/stat-view-servlet[\s\S]{0,40}enabled\s*[:=]\s*true|druid\.stat-view-servlet\.enabled\s*[:=]\s*true/i.test(ln))
                push('Druid StatViewServlet enabled', i + 1, 'medium', ln);
            if (/allowed-?origins?\s*[:=]\s*['"]?\*['"]?/i.test(ln) && /allow-?credentials?\s*[:=]\s*true/i.test(lines.slice(Math.max(0, i - 4), i + 5).join('\n')))
                push('Wildcard CORS with allowCredentials=true', i + 1, 'high', ln);
            if (/(?:swagger|api-docs)\.enabled\s*[:=]\s*true/i.test(ln))
                push('Swagger / API docs explicitly enabled', i + 1, 'low', ln);
            const sm = /(?:^|[._-])(?:password|passwd|secret|jwt[-_]?secret|access[-_]?key[-_]?secret|private[-_]?key)\s*[:=]\s*['"]?([^\s'"${}#]{6,})/i.exec(ln);
            if (sm) {
                const val = sm[1];
                if (!/^(?:changeme|example|placeholder|your[_-]|none|null|false|true)$/i.test(val)) {
                    findings.push({ id: `cfg-sec:${rel}:${i + 1}`, category: 'crypto-secrets', rule: 'Hardcoded secret in config file', file: rel, line: i + 1, severity: 'medium', snippet: ln.replace(val, `${val.slice(0, 2)}***`).trim().slice(0, 160) });
                }
            }
        }
    }
    else if (lower === 'web.xml') {
        for (let i = 0; i < lines.length; i++) {
            if (/StatViewServlet|InvokerServlet|DefaultServlet/i.test(lines[i]))
                push(`Sensitive servlet mapping in web.xml`, i + 1, 'medium', lines[i]);
        }
    }
    return findings;
}

/** 识别薄 Servlet doGet -> doPost（或 doPost -> doGet / service）委派，用于 1:1 单元折叠去重 */
function findThinDelegationTarget(method, sameFileMethods) {
    if (!SERVLET_METHODS.has(method.name))
        return null;
    if (method.endLine - method.startLine > 10)
        return null;
    const siblingNames = new Set(sameFileMethods.filter(x => x.id !== method.id).map(x => x.name));
    const hits = method.directCalls.filter(c => (!c.qualifier || c.qualifier === 'this') && siblingNames.has(c.name) && SERVLET_METHODS.has(c.name));
    if (hits.length === 1)
        return sameFileMethods.find(x => x.name === hits[0].name) || null;
    return null;
}

/** 对目标 Java 源码仓库执行零编译索引与预筛，返回结构化索引、调用图、去重审计单元与估算工作量 */
export function indexJavaRepository(rootDir, { skills = [] } = {}) {
    const root = path.resolve(String(rootDir || ''));
    if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory())
        throw new Error(`Java 源码目录不存在：${rootDir}`);

    const selected = new Set(
        Array.isArray(skills) && skills.length
            ? skills.map(s => String(s).trim()).filter(s => CAT_BY_ID.has(s))
            : JAVA_AUDIT_CATEGORIES.map(c => c.id),
    );
    const repoFiles = walkRepo(root);
    const fileHashes = {};
    const parsedJava = [];
    const mybatisMappers = [];
    const dependencies = [];
    const configFindings = [];
    let hasTenantInterceptor = false;

    for (const f of repoFiles) {
        let content = '';
        try {
            content = fs.readFileSync(f.abs, 'utf8');
        }
        catch {
            continue;
        }
        fileHashes[f.rel] = sha256Short(content);
        if (f.lower.endsWith('.java')) {
            const pj = parseJavaFile(f.rel, content);
            parsedJava.push(pj);
            if (pj.hasTenantInterceptor)
                hasTenantInterceptor = true;
        }
        else if (f.lower.endsWith('.xml')) {
            const mb = parseMyBatisXml(f.rel, content);
            if (mb)
                mybatisMappers.push(mb);
            if (f.lower === 'pom.xml')
                dependencies.push(...parseDependencies(f.rel, f.lower, content));
            else if (f.lower === 'web.xml')
                configFindings.push(...parseConfigFindings(f.rel, f.lower, content));
        }
        else if (f.lower === 'build.gradle' || f.lower === 'build.gradle.kts') {
            dependencies.push(...parseDependencies(f.rel, f.lower, content));
        }
        else {
            configFindings.push(...parseConfigFindings(f.rel, f.lower, content));
        }
    }

    // 构建轻量方法索引与反向调用图（calleeName -> caller method records）
    const methodsById = new Map();
    const methodsByName = new Map();
    const callersByName = new Map();
    const collapsedDelegations = [];
    const delegatedEntryIds = new Set();

    for (const pj of parsedJava) {
        for (const m of pj.methods) {
            methodsById.set(m.id, m);
            if (!methodsByName.has(m.name))
                methodsByName.set(m.name, []);
            methodsByName.get(m.name).push(m);
            const target = findThinDelegationTarget(m, pj.methods);
            if (target) {
                delegatedEntryIds.add(m.id);
                collapsedDelegations.push({ from: `${pj.fqn}#${m.name}`, to: `${pj.fqn}#${target.name}`, file: pj.rel });
            }
        }
    }
    for (const pj of parsedJava) {
        for (const m of pj.methods) {
            if (delegatedEntryIds.has(m.id))
                continue; // 折叠 Servlet doGet -> doPost 委派，避免 2× 扇出重复单元
            for (const callee of m.calls) {
                if (!callersByName.has(callee))
                    callersByName.set(callee, []);
                callersByName.get(callee).push(m);
            }
        }
    }

    const entries = parsedJava.flatMap(p => p.entries).filter(e => !delegatedEntryIds.has(e.methodId));
    const entryByMethodId = new Map(entries.map(e => [e.methodId, e]));

    // 反向追踪到 Web/Servlet/MQ 入口（最多 depth=4，防环）
    const traceToEntries = (startMethodId, startMethodName, maxDepth = 4) => {
        const chain = [];
        const reachedEntries = [];
        const seen = new Set([startMethodId]);
        let frontier = [{ id: startMethodId, name: startMethodName, depth: 0, path: [startMethodId] }];
        while (frontier.length && reachedEntries.length < 4) {
            const cur = frontier.shift();
            const hitEntry = entryByMethodId.get(cur.id);
            if (hitEntry) {
                reachedEntries.push(hitEntry);
                chain.push(cur.path);
                continue;
            }
            if (cur.depth >= maxDepth)
                continue;
            const callers = (callersByName.get(cur.name) || []).slice(0, 12);
            for (const caller of callers) {
                if (seen.has(caller.id))
                    continue;
                seen.add(caller.id);
                frontier.push({ id: caller.id, name: caller.name, depth: cur.depth + 1, path: [caller.id, ...cur.path] });
            }
        }
        return { reachedEntries, callPaths: chain };
    };

    // 关联 MyBatis XML 不安全 ${} 语句为 sql-injection sink
    const mybatisUnsafe = [];
    for (const mb of mybatisMappers) {
        for (const st of mb.statements) {
            if (!st.unsafe)
                continue;
            mybatisUnsafe.push(st);
        }
    }

    // 关联高危依赖与仓库内实际 import 可达性
    const depFindings = [];
    const seenCoords = new Set();
    for (const d of dependencies) {
        const hit = RISKY_DEPS.find(r => r.match.test(d.coord));
        if (!hit)
            continue;
        const ck = `${d.coord}@${d.version}`;
        if (seenCoords.has(ck))
            continue;
        seenCoords.add(ck);
        const importers = parsedJava
            .filter(p => p.imports.some(imp => hit.imports.some(pre => imp === pre || imp.startsWith(`${pre}.`))))
            .map(p => p.rel)
            .slice(0, 12);
        depFindings.push({
            id: `dep:${d.coord}:${d.line}`,
            category: 'dependency-cve-reachability',
            name: hit.name,
            coord: d.coord,
            version: d.version,
            cveHint: hit.cveHint,
            file: d.file,
            line: d.line,
            reachable: importers.length > 0,
            importers,
        });
    }

    // 构造去重审计单元（sink / entry / config）
    const units = [];
    const unitKeys = new Set();
    const addUnit = (u) => {
        if (!selected.has(u.category) || unitKeys.has(u.id))
            return;
        unitKeys.add(u.id);
        units.push(u);
    };

    for (const pj of parsedJava) {
        for (const s of pj.sinks) {
            if (!selected.has(s.category))
                continue;
            const cat = CAT_BY_ID.get(s.category);
            const trace = traceToEntries(s.methodId, s.method);
            const entry = trace.reachedEntries[0] || null;
            const priority = (cat.severity === 'critical' ? 90 : cat.severity === 'high' ? 70 : 45)
                + (entry ? 10 : 0)
                - (s.note ? 25 : 0);
            addUnit({
                id: s.id,
                category: s.category,
                cwe: cat.cwe,
                mode: 'sink',
                severity: s.note ? 'low' : cat.severity,
                priority: Math.max(10, Math.min(100, priority)),
                title: `${s.rule} @ ${pj.className}#${s.method}:${s.line}`,
                file: s.file,
                line: s.line,
                fileHash: fileHashes[s.file],
                entry: entry ? { route: entry.route, kind: entry.kind, file: entry.file, line: entry.line, method: `${entry.fqn}#${entry.method}` } : null,
                callChain: trace.callPaths[0] || [s.methodId],
                sink: { rule: s.rule, method: `${pj.fqn}#${s.method}`, file: s.file, line: s.line, snippet: s.snippet, ...(s.note ? { note: s.note } : {}) },
            });
        }
    }

    for (const st of mybatisUnsafe) {
        if (!selected.has('sql-injection'))
            continue;
        const trace = traceToEntries(st.fqMethod, st.statementId);
        const entry = trace.reachedEntries[0] || null;
        addUnit({
            id: `sink:sql-injection:${st.file}:${st.line}:${st.statementId}`,
            category: 'sql-injection',
            cwe: 'CWE-89',
            mode: 'sink',
            severity: 'critical',
            priority: entry ? 100 : 88,
            title: `MyBatis \${${st.interpolations.join(', ')}} @ ${st.statementId}`,
            file: st.file,
            line: st.line,
            fileHash: fileHashes[st.file],
            entry: entry ? { route: entry.route, kind: entry.kind, file: entry.file, line: entry.line, method: `${entry.fqn}#${entry.method}` } : null,
            callChain: [...(trace.callPaths[0] || [st.fqMethod]), `${st.file}:${st.line}`],
            sink: { rule: `MyBatis XML \${${st.interpolations.join(', ')}}`, method: st.fqMethod, file: st.file, line: st.line, snippet: st.snippet },
        });
    }

    for (const e of entries) {
        if (selected.has('auth-bypass-bfla') && !e.hasAuthAnnotation && e.kind !== 'Scheduled') {
            addUnit({
                id: `entry:auth-bypass-bfla:${e.file}:${e.line}`,
                category: 'auth-bypass-bfla',
                cwe: 'CWE-862',
                mode: 'entry',
                severity: 'medium',
                priority: 52,
                title: `无方法级鉴权注解 ${e.route} (${e.className || e.fqn.split('.').at(-1)}#${e.method})`,
                file: e.file,
                line: e.line,
                fileHash: fileHashes[e.file],
                entry: { route: e.route, kind: e.kind, file: e.file, line: e.line, method: `${e.fqn}#${e.method}` },
                callChain: [e.methodId],
                sink: { rule: 'Missing method-level auth annotation (check global interceptor/SecurityFilterChain)', method: `${e.fqn}#${e.method}`, file: e.file, line: e.line, snippet: e.params.slice(0, 140) },
            });
        }
        if (selected.has('tenant-idor') && (e.hasIdParam || e.ignoreTenantLine)) {
            addUnit({
                id: `entry:tenant-idor:${e.file}:${e.line}`,
                category: 'tenant-idor',
                cwe: 'CWE-639',
                mode: 'entry',
                severity: e.ignoreTenantLine ? 'high' : 'medium',
                priority: e.ignoreTenantLine ? 78 : (hasTenantInterceptor ? 45 : 62),
                title: `${e.ignoreTenantLine ? '@InterceptorIgnore(tenantLine) ' : 'ID 参数越权核查 '}${e.route}`,
                file: e.file,
                line: e.line,
                fileHash: fileHashes[e.file],
                entry: { route: e.route, kind: e.kind, file: e.file, line: e.line, method: `${e.fqn}#${e.method}` },
                callChain: [e.methodId],
                sink: { rule: e.ignoreTenantLine ? 'Tenant interceptor bypassed' : `ID param without confirmed ownership check (global TenantLineInterceptor=${hasTenantInterceptor})`, method: `${e.fqn}#${e.method}`, file: e.file, line: e.line, snippet: e.params.slice(0, 140) },
            });
        }
    }

    for (const cf of configFindings) {
        if (!selected.has(cf.category))
            continue;
        const cat = CAT_BY_ID.get(cf.category);
        addUnit({
            id: cf.id,
            category: cf.category,
            cwe: cat.cwe,
            mode: 'config',
            severity: cf.severity,
            priority: cf.severity === 'high' ? 76 : cf.severity === 'medium' ? 55 : 35,
            title: `${cf.rule} (${cf.file}:${cf.line})`,
            file: cf.file,
            line: cf.line,
            fileHash: fileHashes[cf.file],
            entry: null,
            callChain: [`${cf.file}:${cf.line}`],
            sink: { rule: cf.rule, method: cf.file, file: cf.file, line: cf.line, snippet: cf.snippet },
        });
    }

    for (const df of depFindings) {
        if (!selected.has('dependency-cve-reachability'))
            continue;
        addUnit({
            id: df.id,
            category: 'dependency-cve-reachability',
            cwe: 'CWE-1395',
            mode: 'config',
            severity: df.reachable ? 'high' : 'low',
            priority: df.reachable ? 82 : 30,
            title: `${df.name} ${df.version}${df.reachable ? `（${df.importers.length} 处 import 可达）` : '（未见直接 import）'}`,
            file: df.file,
            line: df.line,
            fileHash: fileHashes[df.file],
            entry: null,
            callChain: [df.coord, ...df.importers.slice(0, 4)],
            sink: { rule: `${df.coord}:${df.version} — ${df.cveHint}`, method: df.coord, file: df.file, line: df.line, snippet: df.importers.length ? `Imported by: ${df.importers.slice(0, 4).join(', ')}` : 'No direct Java import found (check transitive/gadget classpath usage)' },
        });
    }

    units.sort((a, b) => b.priority - a.priority || a.file.localeCompare(b.file) || a.line - b.line);

    const byCategory = {};
    for (const u of units)
        byCategory[u.category] = (byCategory[u.category] || 0) + 1;

    // 热门共享方法（被多处调用且有助于摘要缓存复用）
    const hotMethods = [...callersByName.entries()]
        .filter(([name, list]) => list.length >= 3 && methodsByName.has(name))
        .map(([name, list]) => ({ name, callerCount: list.length, definitions: methodsByName.get(name).map(m => `${m.fqn}#${m.name}:${m.startLine}`).slice(0, 3) }))
        .sort((a, b) => b.callerCount - a.callerCount)
        .slice(0, 12);

    return {
        rootDir: root,
        indexedAt: new Date().toISOString(),
        selectedSkills: [...selected],
        stats: {
            scannedFiles: repoFiles.length,
            javaFiles: parsedJava.length,
            mybatisMappers: mybatisMappers.length,
            mybatisUnsafeCount: mybatisUnsafe.length,
            entries: entries.length,
            collapsedDelegations: collapsedDelegations.length,
            dependencies: dependencies.length,
            riskyDependencies: depFindings.length,
            reachableRiskyDeps: depFindings.filter(d => d.reachable).length,
            hasTenantInterceptor,
            totalUnits: units.length,
            byCategory,
            // 启发式冷启动 Token 估算区间（仅作规划参考，非精确账单）
            estTokensLow: units.length * 4_500,
            estTokensHigh: units.length * 14_000,
        },
        collapsedDelegations: collapsedDelegations.slice(0, 40),
        hotMethods,
        fileHashes,
        mybatisUnsafe,
        dependencies: depFindings,
        units,
        // 内部轻量图摘要，供 queryJavaCallTrace 复用
        methods: parsedJava.flatMap(p => p.methods.map(m => ({
            id: m.id,
            fqn: m.fqn,
            name: m.name,
            file: m.file,
            startLine: m.startLine,
            endLine: m.endLine,
            calls: [...m.calls].slice(0, 40),
        }))),
    };
}

/** 查询指定方法名/全限定名的上游调用者（callers）、下游被调者（callees）及关联 MyBatis XML 语句 */
export function queryJavaCallTrace(index, target, { depth = 3, limit = 40 } = {}) {
    const q = String(target ?? '').trim();
    if (!q)
        return { query: '', matched: [], callers: [], callees: [], mybatis: [] };
    const maxDepth = Math.max(1, Math.min(6, Number(depth) || 3));
    const maxItems = Math.max(1, Math.min(100, Number(limit) || 40));
    const low = q.toLowerCase();
    const methods = Array.isArray(index?.methods) ? index.methods : [];
    const matched = methods.filter(m => m.name.toLowerCase() === low || m.fqn.toLowerCase().endsWith(low) || `${m.fqn}#${m.name}`.toLowerCase().includes(low) || `${m.fqn}.${m.name}`.toLowerCase().includes(low)).slice(0, 12);

    const callers = [];
    const seenUp = new Set(matched.map(m => m.id));
    let upQueue = matched.map(m => ({ m, d: 0 }));
    while (upQueue.length && callers.length < maxItems) {
        const { m, d } = upQueue.shift();
        if (d >= maxDepth) continue;
        for (const cand of methods) {
            if (seenUp.has(cand.id)) continue;
            if (cand.calls.includes(m.name)) {
                seenUp.add(cand.id);
                callers.push({ depth: d + 1, caller: `${cand.fqn}#${cand.name}`, calls: m.name, file: cand.file, line: cand.startLine });
                upQueue.push({ m: cand, d: d + 1 });
                if (callers.length >= maxItems) break;
            }
        }
    }

    const callees = [];
    const byName = new Map();
    for (const m of methods) {
        if (!byName.has(m.name)) byName.set(m.name, []);
        byName.get(m.name).push(m);
    }
    const seenDown = new Set(matched.map(m => m.id));
    let downQueue = matched.map(m => ({ m, d: 0 }));
    while (downQueue.length && callees.length < maxItems) {
        const { m, d } = downQueue.shift();
        if (d >= maxDepth) continue;
        for (const cname of m.calls) {
            for (const targetM of byName.get(cname) || []) {
                if (seenDown.has(targetM.id)) continue;
                seenDown.add(targetM.id);
                callees.push({ depth: d + 1, from: `${m.fqn}#${m.name}`, callee: `${targetM.fqn}#${targetM.name}`, file: targetM.file, line: targetM.startLine });
                downQueue.push({ m: targetM, d: d + 1 });
                if (callees.length >= maxItems) break;
            }
            if (callees.length >= maxItems) break;
        }
    }

    const mybatis = (index?.mybatisUnsafe || []).filter(s => s.statementId.toLowerCase().includes(low) || s.namespace.toLowerCase().includes(low) || s.fqMethod.toLowerCase().includes(low)).slice(0, 20);
    return {
        query: q,
        matched: matched.map(m => ({ id: m.id, fqn: m.fqn, name: m.name, file: m.file, startLine: m.startLine, endLine: m.endLine })),
        callers,
        callees,
        mybatis,
    };
}

/** 增量复审比对：按文件 SHA-256 区分新增、变更、删除与可复用未变文件 */
export function diffJavaFileHashes(prevHashes = {}, nextHashes = {}) {
    const added = [];
    const changed = [];
    const unchanged = [];
    const removed = [];
    for (const [rel, h] of Object.entries(nextHashes || {})) {
        if (!(rel in (prevHashes || {})))
            added.push(rel);
        else if (prevHashes[rel] !== h)
            changed.push(rel);
        else
            unchanged.push(rel);
    }
    for (const rel of Object.keys(prevHashes || {})) {
        if (!(rel in (nextHashes || {})))
            removed.push(rel);
    }
    return { added, changed, unchanged, removed };
}

/** 只读扫描本机常见 JDK 安装目录并读取 release 文件版本号（不修改环境变量、不执行子进程） */
export function discoverJdks({ extraDirs = [] } = {}) {
    const candidates = new Set();
    for (const envKey of ['JAVA_HOME', 'JDK_HOME', 'JAVA8_HOME', 'JAVA11_HOME', 'JAVA17_HOME', 'JAVA21_HOME']) {
        if (process.env[envKey])
            candidates.add(process.env[envKey]);
    }
    const scanRoots = [
        ...extraDirs,
        ...(process.platform === 'win32'
            ? ['C:\\Program Files\\Java', 'C:\\Program Files\\Eclipse Adoptium', 'C:\\Program Files\\Microsoft', 'C:\\Program Files\\BellSoft', 'C:\\Program Files\\Zulu', 'C:\\Program Files\\Amazon Corretto']
            : process.platform === 'darwin'
                ? ['/Library/Java/JavaVirtualMachines', path.join(os.homedir(), 'Library/Java/JavaVirtualMachines')]
                : ['/usr/lib/jvm', '/opt/java']),
    ];
    for (const root of scanRoots) {
        if (!root || !fs.existsSync(root))
            continue;
        try {
            for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
                if (!ent.isDirectory()) continue;
                const full = path.join(root, ent.name);
                if (process.platform === 'darwin' && ent.name.endsWith('.jdk'))
                    candidates.add(path.join(full, 'Contents', 'Home'));
                else if (/jdk|jre|temurin|corretto|zulu|graal|semeru|liberica|openjdk/i.test(ent.name))
                    candidates.add(full);
            }
        }
        catch { }
    }
    const javaBin = process.platform === 'win32' ? 'java.exe' : 'java';
    const javapBin = process.platform === 'win32' ? 'javap.exe' : 'javap';
    const found = [];
    const seen = new Set();
    for (const dir of candidates) {
        const home = path.resolve(dir);
        const key = home.toLowerCase();
        if (seen.has(key))
            continue;
        const bin = path.join(home, 'bin', javaBin);
        if (!fs.existsSync(bin))
            continue;
        seen.add(key);
        let version = 'unknown';
        let vendor = '';
        const relFile = path.join(home, 'release');
        if (fs.existsSync(relFile)) {
            try {
                const raw = fs.readFileSync(relFile, 'utf8');
                version = /^JAVA_VERSION="([^"]+)"/m.exec(raw)?.[1] || version;
                vendor = /^IMPLEMENTOR="([^"]+)"/m.exec(raw)?.[1] || '';
            }
            catch { }
        }
        const majorMatch = /^(?:1\.)?(\d+)/.exec(version);
        found.push({
            home,
            version,
            major: majorMatch ? Number(majorMatch[1]) : null,
            vendor,
            hasJavap: fs.existsSync(path.join(home, 'bin', javapBin)),
            isEnvJavaHome: Boolean(process.env.JAVA_HOME && path.resolve(process.env.JAVA_HOME).toLowerCase() === key),
        });
    }
    found.sort((a, b) => (b.major ?? 0) - (a.major ?? 0) || a.home.localeCompare(b.home));
    return found;
}
