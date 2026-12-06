// Built-in pure-Node JAR / WAR / EAR / CLASS / APK decompiler & Java CTF security analyzer.
// Zero npm dependencies: reads ZIP archives directly, parses JVM .class bytecode/constant-pool/annotations
// natively in JS, and cascades to CFR / Vineflower / Procyon / javap when a local JDK is present.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const isWin = process.platform === 'win32';
const HOME = process.env.SOLO_HOME || path.join(os.homedir(), '.solo');
export const DECOMPILER_DIR = path.join(HOME, 'decompiler');
const CFR_VERSION = '0.152';
const CFR_FILENAME = `cfr-${CFR_VERSION}.jar`;
const CFR_URL = `https://repo1.maven.org/maven2/org/benf/cfr/${CFR_VERSION}/${CFR_FILENAME}`;
const CFR_SHA256 = '485118596331b63834a668a7b9154471b241d423438509f1f4040a6292a14c21';
const MAX_ARCHIVE_BYTES = 160 * 1024 * 1024;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;

const VENDOR_PREFIXES = [
    'java/', 'javax/', 'jakarta/', 'sun/', 'com/sun/', 'jdk/',
    'org/springframework/', 'org/apache/', 'org/slf4j/', 'org/yaml/', 'org/json/',
    'org/hibernate/', 'org/eclipse/', 'org/codehaus/', 'org/objectweb/', 'org/jboss/',
    'org/junit/', 'org/hamcrest/', 'org/mockito/', 'org/bouncycastle/', 'org/dom4j/',
    'org/mybatis/', 'org/thymeleaf/', 'org/freemarker/', 'freemarker/',
    'com/fasterxml/', 'com/google/', 'com/sun/', 'com/alibaba/fastjson', 'com/zaxxer/',
    'com/mysql/', 'com/h2database/', 'com/oracle/', 'com/github/', 'com/squareup/',
    'ch/qos/logback/', 'io/netty/', 'io/micrometer/', 'io/swagger/', 'io/undertow/',
    'net/sf/', 'net/bytebuddy/', 'kotlin/', 'kotlinx/', 'scala/', 'groovy/',
    'androidx/', 'android/support/', 'com/android/', 'META-INF/versions/',
];

const JAVA_MAJOR_VERSIONS = {
    45: 'Java 1.1', 46: 'Java 1.2', 47: 'Java 1.3', 48: 'Java 1.4',
    49: 'Java 5', 50: 'Java 6', 51: 'Java 7', 52: 'Java 8',
    53: 'Java 9', 54: 'Java 10', 55: 'Java 11', 56: 'Java 12',
    57: 'Java 13', 58: 'Java 14', 59: 'Java 15', 60: 'Java 16',
    61: 'Java 17', 62: 'Java 18', 63: 'Java 19', 64: 'Java 20',
    65: 'Java 21', 66: 'Java 22', 67: 'Java 23', 68: 'Java 24',
    69: 'Java 25',
};

const INTERESTING_LIBS = [
    ['fastjson', 'Alibaba Fastjson (check autoType / deserialization gadget)'],
    ['log4j-core', 'Log4j2 (check JNDI / Log4Shell)'],
    ['commons-collections', 'Apache CommonsCollections (check Java deserialization gadget)'],
    ['commons-beanutils', 'Apache CommonsBeanutils (check CB deserialization gadget)'],
    ['snakeyaml', 'SnakeYAML (check unsafe Yaml.load constructor RCE)'],
    ['shiro-core', 'Apache Shiro (check RememberMe AES key / auth bypass)'],
    ['jackson-databind', 'Jackson Databind (check enableDefaultTyping / PolymorphicType)'],
    ['spring-web', 'Spring Web / MVC'],
    ['spring-expression', 'Spring SpEL (check parseExpression injection)'],
    ['thymeleaf', 'Thymeleaf (check SSTI / __${...}__ preprocessing)'],
    ['freemarker', 'FreeMarker (check SSTI / Execute / ObjectConstructor)'],
    ['velocity', 'Velocity (check SSTI)'],
    ['h2-', 'H2 Database (check JDBC URL RCE / INIT=RUNSCRIPT)'],
    ['mysql-connector', 'MySQL Connector/J (check JDBC autoDeserialize / file read)'],
    ['postgresql', 'PostgreSQL JDBC (check socketFactory / loggerFile RCE)'],
    ['xstream', 'XStream (check XML deserialization RCE)'],
    ['hessian', 'Hessian (check deserialization)'],
    ['rome', 'ROME (check ObjectBean/ToStringBean gadget)'],
    ['c3p0', 'C3P0 (check JNDI/HexBase64 gadget)'],
    ['struts', 'Apache Struts (check OGNL injection)'],
    ['groovy', 'Groovy (check GroovyShell / MethodClosure gadget)'],
    ['ognl', 'OGNL (check expression injection)'],
    ['sqlite-jdbc', 'SQLite JDBC (check load_extension / URL injection)'],
    ['jjwt', 'JJWT (check weak signing key / alg none)'],
    ['java-jwt', 'Auth0 Java-JWT (check secret / verify bypass)'],
    ['xxl-job-core', 'XXL-JOB Executor (check default accessToken "default_token" / empty token on port 9999)'],
    ['spring-boot-starter-actuator', 'Spring Boot Actuator (check exposed /env /heapdump /jolokia /mappings /gateway)'],
    ['spring-boot-2.', 'Spring Boot 2.x (check /actuator/* prefix & Spring Cloud release train compatibility)'],
    ['spring-boot-1.', 'Spring Boot 1.x (Actuator uses root prefix /env /mappings /heapdump!)'],
    ['spring-cloud-gateway', 'Spring Cloud Gateway (check CVE-2022-22947 SpEL route injection if <3.1.1 / <3.0.7)'],
    ['spring-cloud-function', 'Spring Cloud Function (check CVE-2022-22963 routing-expression SpEL)'],
    ['spring-cloud-commons', 'Spring Cloud Commons (check /actuator/env + /actuator/refresh property injection)'],
    ['jolokia-core', 'Jolokia JMX-HTTP bridge (check MBean JNDI/Logback/reloadByURL if Actuator exposed)'],
    ['eureka-client', 'Spring Cloud Eureka Client (check eureka.client.serviceUrl XStream if /env writable)'],
    ['mybatis', 'MyBatis (audit *Mapper.xml for unparameterized ${...} SQL concatenation)'],
    ['dom4j', 'dom4j (check SAXReader XXE if DOCTYPE/external entities not disabled)'],
    ['jdom', 'JDOM (check SAXBuilder XXE if DOCTYPE not disabled)'],
    ['commons-fileupload', 'Apache Commons FileUpload (check disk file item deserialization / size limits)'],
    ['druid', 'Alibaba Druid (check exposed /druid/* monitor console & default credentials)'],
    ['nacos-client', 'Alibaba Nacos (check weak default JWT secret / Derby SQLi / Hessian on server)'],
    ['solrj', 'Apache SolrJ (check target Solr velocity/config/JMX exposure)'],
];

/** 2.6.76：根据 JAR 文件名做精确版本区间风险标注（Fastjson / Log4j2 / XXL-JOB / Spring Boot↔Cloud） */
export function classifyJavaDepRisk(jarName) {
    const low = path.basename(String(jarName || '')).toLowerCase();
    const fj = low.match(/^fastjson-(\d+)\.(\d+)\.(\d+)/);
    if (fj) {
        const [, maj, min, pat] = fj.map(Number);
        if (maj === 1 && min === 2) {
            if (pat <= 24) return { severity: 'critical', advisory: `Fastjson 1.2.${pat} (<=1.2.24): autoType unrestricted by default — check JNDI/TemplatesImpl gadgets (kb058)` };
            if (pat <= 47) return { severity: 'critical', advisory: `Fastjson 1.2.${pat} (1.2.25–1.2.47): cache/blacklist autoType bypass range (incl. 1.2.47 TypeUtils.mappings) (kb058)` };
            if (pat <= 68) return { severity: 'high', advisory: `Fastjson 1.2.${pat} (1.2.48–1.2.68): audit autoType & AutoCloseable/Throwable expectClass chains (kb058)` };
            if (pat <= 80) return { severity: 'high', advisory: `Fastjson 1.2.${pat} (1.2.69–1.2.80): audit Throwable deserialization chain; verify safeMode or upgrade >=1.2.83 (kb058)` };
            return { severity: 'info', advisory: `Fastjson 1.2.${pat}: confirm -Dfastjson.parser.safeMode=true (or migrate to Fastjson2)` };
        }
    }
    const l4j = low.match(/^log4j-core-2\.(\d+)\.(\d+)/);
    if (l4j) {
        const [, min, pat] = l4j.map(Number);
        if (min < 15 || (min === 15 && pat === 0) || min === 16 || (min === 17 && pat === 0)) {
            return { severity: 'critical', advisory: `Log4j2 2.${min}.${pat} (<2.17.1): vulnerable to Log4Shell / JNDI lookup (CVE-2021-44228 / 45046)` };
        }
    }
    const scg = low.match(/^spring-cloud-gateway-(?:server|core)-(\d+)\.(\d+)\.(\d+)/);
    if (scg) {
        const [, maj, min, pat] = scg.map(Number);
        if ((maj === 3 && min === 0 && pat < 7) || (maj === 3 && min === 1 && pat < 1) || maj < 3) {
            return { severity: 'critical', advisory: `Spring Cloud Gateway ${maj}.${min}.${pat}: check CVE-2022-22947 SpEL if /actuator/gateway exposed (kb057)` };
        }
    }
    const sb = low.match(/^spring-boot-(\d+)\.(\d+)\.(\d+)/);
    if (sb) {
        const key = `${sb[1]}.${sb[2]}`;
        const trainMap = {
            '1.5': 'Edgware/Dalston (Actuator at root /env)',
            '2.0': 'Finchley', '2.1': 'Greenwich', '2.2': 'Hoxton', '2.3': 'Hoxton',
            '2.4': '2020.0.x', '2.5': '2020.0.x', '2.6': '2021.0.x', '2.7': '2021.0.x',
            '3.0': '2022.0.x', '3.1': '2023.0.x', '3.2': '2023.0.x', '3.3': '2024.0.x', '3.4': '2024.0.x',
        };
        if (trainMap[key]) {
            return { severity: 'info', advisory: `Spring Boot ${sb[1]}.${sb[2]}.${sb[3]} ↔ Spring Cloud ${trainMap[key]} (kb057)` };
        }
    }
    if (/^xxl-job-core-/.test(low)) {
        return { severity: 'high', advisory: 'XXL-JOB Executor library: audit xxl.job.accessToken (reject empty or default_token) (kb059)' };
    }
    return null;
}

// ───────────────────────── ZIP / JAR Reader (Pure Node) ─────────────────────────

export function normalizeClassPath(entryName) {
    let s = String(entryName ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    s = s.replace(/^(?:BOOT-INF|WEB-INF)\/classes\//, '');
    if (s.endsWith('.class')) s = s.slice(0, -6);
    return s;
}

export function classEntryToDotName(entryName) {
    return normalizeClassPath(entryName).replace(/\//g, '.');
}

export function isVendorEntry(entryName) {
    const norm = normalizeClassPath(entryName);
    if (!norm) return true;
    return VENDOR_PREFIXES.some(p => norm.startsWith(p));
}

export function parseZipDirectory(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 22)
        throw new Error('Not a valid ZIP/JAR archive (file too small).');
    // Find EOCD signature 0x06054b50 from end (max comment 65535)
    const minPos = Math.max(0, buf.length - 65557);
    let eocd = -1;
    for (let i = buf.length - 22; i >= minPos; i--) {
        if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
            const commentLen = buf.readUInt16LE(i + 20);
            if (i + 22 + commentLen === buf.length) {
                eocd = i;
                break;
            }
        }
    }
    if (eocd < 0)
        throw new Error('Not a valid ZIP/JAR archive (End of Central Directory not found).');
    const totalEntries = buf.readUInt16LE(eocd + 10);
    const cdSize = buf.readUInt32LE(eocd + 12);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    if (cdOffset + cdSize > buf.length)
        throw new Error('Corrupted ZIP/JAR central directory offset.');

    const entries = [];
    let pos = cdOffset;
    const end = cdOffset + cdSize;
    let count = 0;
    while (pos + 46 <= end && count < Math.max(totalEntries, 200_000)) {
        if (buf.readUInt32LE(pos) !== 0x02014b50) break;
        const flags = buf.readUInt16LE(pos + 8);
        const method = buf.readUInt16LE(pos + 10);
        const crc32 = buf.readUInt32LE(pos + 16);
        const compSize = buf.readUInt32LE(pos + 20);
        const uncompSize = buf.readUInt32LE(pos + 24);
        const nameLen = buf.readUInt16LE(pos + 28);
        const extraLen = buf.readUInt16LE(pos + 30);
        const commentLen = buf.readUInt16LE(pos + 32);
        const localOffset = buf.readUInt32LE(pos + 42);
        const nameBuf = buf.subarray(pos + 46, pos + 46 + nameLen);
        const name = nameBuf.toString((flags & 0x0800) ? 'utf8' : 'latin1');
        entries.push({ name, method, crc32, compSize, uncompSize, localOffset, encrypted: Boolean(flags & 1) });
        pos += 46 + nameLen + extraLen + commentLen;
        count++;
    }
    return entries;
}

export function extractZipEntry(buf, entry, maxBytes = MAX_ENTRY_BYTES) {
    if (!entry) throw new Error('Archive entry not found.');
    if (entry.encrypted) throw new Error(`Entry "${entry.name}" is encrypted.`);
    if (entry.uncompSize > maxBytes)
        throw new Error(`Entry "${entry.name}" is too large (${entry.uncompSize} bytes > ${maxBytes} limit).`);
    const off = entry.localOffset;
    if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50)
        throw new Error(`Invalid local file header for "${entry.name}".`);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const dataStart = off + 30 + nameLen + extraLen;
    const dataEnd = dataStart + entry.compSize;
    if (dataEnd > buf.length)
        throw new Error(`Truncated compressed data for "${entry.name}".`);
    const slice = buf.subarray(dataStart, dataEnd);
    if (entry.method === 0) return Buffer.from(slice);
    if (entry.method === 8) return zlib.inflateRawSync(slice, { maxOutputLength: maxBytes });
    throw new Error(`Unsupported ZIP compression method ${entry.method} for "${entry.name}".`);
}

function readArchiveBuffer(filePath) {
    const abs = path.resolve(String(filePath ?? ''));
    if (!fs.existsSync(abs)) throw new Error(`File not found: ${abs}`);
    const st = fs.statSync(abs);
    if (!st.isFile()) throw new Error(`Path is not a file: ${abs}`);
    if (st.size > MAX_ARCHIVE_BYTES)
        throw new Error(`Archive exceeds ${(MAX_ARCHIVE_BYTES / 1048576).toFixed(0)} MB limit (${(st.size / 1048576).toFixed(1)} MB).`);
    return { abs, size: st.size, buf: fs.readFileSync(abs) };
}

export function isDexBuffer(buf) {
    return Buffer.isBuffer(buf) && buf.length >= 112
        && buf[0] === 0x64 && buf[1] === 0x65 && buf[2] === 0x78 && buf[3] === 0x0a && buf[7] === 0x00;
}

function readUleb128(buf, posRef) {
    let result = 0;
    let shift = 0;
    while (posRef.i < buf.length && shift < 35) {
        const b = buf[posRef.i++];
        result |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
    }
    return result >>> 0;
}

function dexDescToDot(desc) {
    if (!desc) return '';
    const p = { i: 0 };
    return decodeJvmType(desc, p);
}

// Width in 16-bit units for Dalvik opcodes 0x00..0xff
function dexInsnUnits(op) {
    if (op <= 0x12) return 1;
    if (op === 0x13 || op === 0x15 || op === 0x16 || op === 0x19 || op === 0x1a || op === 0x1c || op === 0x1f || op === 0x20 || op === 0x22 || op === 0x23 || op === 0x29) return 2;
    if (op === 0x14 || op === 0x17 || op === 0x1b || op === 0x24 || op === 0x25 || op === 0x26 || op === 0x2a || op === 0x2b || op === 0x2c) return 3;
    if (op === 0x18) return 5;
    if (op === 0x1d || op === 0x1e || op === 0x21 || op === 0x27 || op === 0x28) return 1;
    if (op >= 0x2d && op <= 0x3d) return 2;
    if (op >= 0x44 && op <= 0x51) return 2;
    if (op >= 0x52 && op <= 0x6d) return 2;
    if ((op >= 0x6e && op <= 0x72) || (op >= 0x74 && op <= 0x78)) return 3;
    if (op >= 0x7b && op <= 0x8f) return 1;
    if (op >= 0x90 && op <= 0xaf) return 2;
    if (op >= 0xb0 && op <= 0xcf) return 1;
    if (op >= 0xd0 && op <= 0xe2) return 2;
    return 1;
}

const DEX_MNEM = {
    0x00: 'nop', 0x01: 'move', 0x04: 'move-wide', 0x07: 'move-object',
    0x0a: 'move-result', 0x0b: 'move-result-wide', 0x0c: 'move-result-object', 0x0d: 'move-exception',
    0x0e: 'return-void', 0x0f: 'return', 0x10: 'return-wide', 0x11: 'return-object',
    0x12: 'const/4', 0x13: 'const/16', 0x14: 'const', 0x15: 'const/high16',
    0x1a: 'const-string', 0x1b: 'const-string/jumbo', 0x1c: 'const-class',
    0x1f: 'check-cast', 0x20: 'instance-of', 0x21: 'array-length', 0x22: 'new-instance', 0x23: 'new-array',
    0x27: 'throw', 0x28: 'goto', 0x29: 'goto/16', 0x2a: 'goto/32',
    0x32: 'if-eq', 0x33: 'if-ne', 0x34: 'if-lt', 0x35: 'if-ge', 0x36: 'if-gt', 0x37: 'if-le',
    0x38: 'if-eqz', 0x39: 'if-nez', 0x3a: 'if-ltz', 0x3b: 'if-gez', 0x3c: 'if-gtz', 0x3d: 'if-lez',
    0x44: 'aget', 0x46: 'aget-object', 0x48: 'aget-byte', 0x49: 'aget-char',
    0x4b: 'aput', 0x4d: 'aput-object', 0x4f: 'aput-byte', 0x50: 'aput-char',
    0x52: 'iget', 0x54: 'iget-object', 0x55: 'iget-boolean', 0x59: 'iput', 0x5b: 'iput-object',
    0x60: 'sget', 0x62: 'sget-object', 0x63: 'sget-boolean', 0x67: 'sput', 0x69: 'sput-object',
    0x6e: 'invoke-virtual', 0x6f: 'invoke-super', 0x70: 'invoke-direct', 0x71: 'invoke-static', 0x72: 'invoke-interface',
    0x74: 'invoke-virtual/range', 0x75: 'invoke-super/range', 0x76: 'invoke-direct/range', 0x77: 'invoke-static/range', 0x78: 'invoke-interface/range',
    0x90: 'add-int', 0x91: 'sub-int', 0x92: 'mul-int', 0x93: 'div-int', 0x94: 'rem-int',
    0x95: 'and-int', 0x96: 'or-int', 0x97: 'xor-int', 0x98: 'shl-int', 0x99: 'shr-int', 0x9a: 'ushr-int',
    0xb0: 'add-int/2addr', 0xb1: 'sub-int/2addr', 0xb2: 'mul-int/2addr', 0xb5: 'and-int/2addr', 0xb6: 'or-int/2addr', 0xb7: 'xor-int/2addr',
    0xd0: 'add-int/lit16', 0xd2: 'mul-int/lit16', 0xd5: 'and-int/lit16', 0xd7: 'xor-int/lit16',
    0xd8: 'add-int/lit8', 0xda: 'mul-int/lit8', 0xdd: 'and-int/lit8', 0xdf: 'xor-int/lit8', 0xe0: 'shl-int/lit8', 0xe2: 'ushr-int/lit8',
};

function disassembleDexCode(buf, codeOff, helpers, maxInsns = 220) {
    if (!codeOff || codeOff + 16 > buf.length) return [];
    const insnsUnits = buf.readUInt32LE(codeOff + 12);
    const startByte = codeOff + 16;
    const endByte = Math.min(buf.length, startByte + insnsUnits * 2);
    const lines = [];
    let u = 0;
    while (startByte + u * 2 + 2 <= endByte && lines.length < maxInsns) {
        const off = startByte + u * 2;
        const w0 = buf.readUInt16LE(off);
        const op = w0 & 0xff;
        const hi = (w0 >> 8) & 0xff;
        if (op === 0x00 && hi !== 0) {
            // Pseudo-payloads
            if (w0 === 0x0100 && off + 4 <= endByte) {
                const sz = buf.readUInt16LE(off + 2);
                u += sz * 2 + 4;
                continue;
            }
            if (w0 === 0x0200 && off + 4 <= endByte) {
                const sz = buf.readUInt16LE(off + 2);
                u += sz * 4 + 2;
                continue;
            }
            if (w0 === 0x0300 && off + 8 <= endByte) {
                const ew = buf.readUInt16LE(off + 2);
                const sz = buf.readUInt32LE(off + 4);
                lines.push(`    ${String(u).padStart(4)}: fill-array-data-payload (${sz} × ${ew}B)`);
                u += Math.floor((ew * sz + 1) / 2) + 4;
                continue;
            }
        }
        const width = dexInsnUnits(op);
        const mnem = DEX_MNEM[op] || `dex_0x${op.toString(16).padStart(2, '0')}`;
        let detail = '';
        const w1 = off + 4 <= endByte ? buf.readUInt16LE(off + 2) : 0;
        const w2 = off + 6 <= endByte ? buf.readUInt16LE(off + 4) : 0;
        if (op === 0x12) {
            const vA = hi & 0x0f;
            const lit = (hi >> 4) >= 8 ? ((hi >> 4) - 16) : (hi >> 4);
            detail = ` v${vA}, ${lit}`;
        }
        else if (op === 0x13) detail = ` v${hi}, ${(w1 << 16) >> 16}`;
        else if (op === 0x14) detail = ` v${hi}, 0x${((w2 * 65536 + w1) >>> 0).toString(16)}`;
        else if (op === 0x1a) detail = ` v${hi}, ${JSON.stringify(helpers.strAt(w1))}`;
        else if (op === 0x1b) detail = ` v${hi}, ${JSON.stringify(helpers.strAt((w2 * 65536 + w1) >>> 0))}`;
        else if (op === 0x1c || op === 0x1f || op === 0x22) detail = ` v${hi}, ${helpers.typeAt(w1)}`;
        else if (op >= 0x52 && op <= 0x5f) detail = ` v${hi & 0x0f}, v${hi >> 4}, ${helpers.fieldAt(w1)}`;
        else if (op >= 0x60 && op <= 0x6d) detail = ` v${hi}, ${helpers.fieldAt(w1)}`;
        else if ((op >= 0x6e && op <= 0x72) || (op >= 0x74 && op <= 0x78)) detail = ` ${helpers.methodAt(w1)}`;
        else if (op >= 0xd8 && op <= 0xe2) {
            const vB = w1 & 0xff;
            const lit8 = (w1 >> 8) >= 128 ? ((w1 >> 8) - 256) : (w1 >> 8);
            detail = ` v${hi}, v${vB}, ${lit8}`;
        }
        else if (op === 0x0f || op === 0x10 || op === 0x11) detail = ` v${hi}`;
        lines.push(`    ${String(u).padStart(4)}: ${mnem}${detail}`);
        u += Math.max(1, width);
    }
    return lines;
}

export function parseDexBuffer(buf) {
    if (!isDexBuffer(buf))
        throw new Error('Not a valid Android Dalvik .dex buffer.');
    const ver = buf.subarray(4, 7).toString('ascii');
    const strCount = Math.min(buf.readUInt32LE(56), 500_000);
    const strOff = buf.readUInt32LE(60);
    const typeCount = Math.min(buf.readUInt32LE(64), 200_000);
    const typeOff = buf.readUInt32LE(68);
    const protoCount = Math.min(buf.readUInt32LE(72), 200_000);
    const protoOff = buf.readUInt32LE(76);
    const fieldCount = Math.min(buf.readUInt32LE(80), 300_000);
    const fieldOff = buf.readUInt32LE(84);
    const methodCount = Math.min(buf.readUInt32LE(88), 300_000);
    const methodOff = buf.readUInt32LE(92);
    const classCount = Math.min(buf.readUInt32LE(96), 100_000);
    const classOff = buf.readUInt32LE(100);

    const strAt = (idx) => {
        if (idx < 0 || idx >= strCount || strOff + idx * 4 + 4 > buf.length) return '';
        const dOff = buf.readUInt32LE(strOff + idx * 4);
        if (!dOff || dOff >= buf.length) return '';
        const p = { i: dOff };
        readUleb128(buf, p); // utf16_size
        let end = p.i;
        while (end < buf.length && buf[end] !== 0) end++;
        return buf.subarray(p.i, end).toString('utf8');
    };
    const rawTypeAt = (idx) => {
        if (idx < 0 || idx >= typeCount || typeOff + idx * 4 + 4 > buf.length) return '';
        return strAt(buf.readUInt32LE(typeOff + idx * 4));
    };
    const typeAt = (idx) => dexDescToDot(rawTypeAt(idx));
    const protoAt = (idx) => {
        if (idx < 0 || idx >= protoCount || protoOff + idx * 12 + 12 > buf.length) return { ret: 'void', params: [] };
        const base = protoOff + idx * 12;
        const ret = typeAt(buf.readUInt32LE(base + 4)) || 'void';
        const pOff = buf.readUInt32LE(base + 8);
        const params = [];
        if (pOff && pOff + 4 <= buf.length) {
            const cnt = Math.min(64, buf.readUInt32LE(pOff));
            for (let i = 0; i < cnt && pOff + 4 + i * 2 + 2 <= buf.length; i++)
                params.push(typeAt(buf.readUInt16LE(pOff + 4 + i * 2)));
        }
        return { ret, params };
    };
    const fieldObjAt = (idx) => {
        if (idx < 0 || idx >= fieldCount || fieldOff + idx * 8 + 8 > buf.length) return { cls: '', type: '', name: '' };
        const base = fieldOff + idx * 8;
        return {
            cls: typeAt(buf.readUInt16LE(base)),
            type: typeAt(buf.readUInt16LE(base + 2)),
            name: strAt(buf.readUInt32LE(base + 4)),
        };
    };
    const methodObjAt = (idx) => {
        if (idx < 0 || idx >= methodCount || methodOff + idx * 8 + 8 > buf.length) return { cls: '', name: '', proto: { ret: 'void', params: [] } };
        const base = methodOff + idx * 8;
        return {
            cls: typeAt(buf.readUInt16LE(base)),
            proto: protoAt(buf.readUInt16LE(base + 2)),
            name: strAt(buf.readUInt32LE(base + 4)),
        };
    };
    const helpers = {
        strAt,
        typeAt,
        fieldAt: (idx) => { const f = fieldObjAt(idx); return `${f.cls}.${f.name}:${f.type}`; },
        methodAt: (idx) => { const m = methodObjAt(idx); return `${m.cls}.${m.name}(${m.proto.params.join(', ')}):${m.proto.ret}`; },
    };

    const strings = [];
    for (let i = 0; i < Math.min(strCount, 60_000); i++) {
        const s = strAt(i);
        if (s) strings.push(s);
    }
    const methodRefs = [];
    for (let i = 0; i < Math.min(methodCount, 40_000); i++) {
        const m = methodObjAt(i);
        if (m.cls && m.name) methodRefs.push(`${m.cls}.${m.name}`);
    }

    const classes = [];
    for (let i = 0; i < classCount && classOff + i * 32 + 32 <= buf.length; i++) {
        const base = classOff + i * 32;
        const rawDesc = rawTypeAt(buf.readUInt32LE(base));
        const thisClass = dexDescToDot(rawDesc);
        const accessFlags = buf.readUInt32LE(base + 4);
        const superIdx = buf.readUInt32LE(base + 8);
        const superClass = superIdx === 0xffffffff ? '' : typeAt(superIdx);
        const srcIdx = buf.readUInt32LE(base + 16);
        const sourceFile = srcIdx === 0xffffffff ? '' : strAt(srcIdx);
        const dataOff = buf.readUInt32LE(base + 24);
        const fields = [];
        const methods = [];
        if (dataOff && dataOff < buf.length) {
            const p = { i: dataOff };
            const sfCount = Math.min(2000, readUleb128(buf, p));
            const ifCount = Math.min(2000, readUleb128(buf, p));
            const dmCount = Math.min(2000, readUleb128(buf, p));
            const vmCount = Math.min(2000, readUleb128(buf, p));
            let fIdx = 0;
            for (let k = 0; k < sfCount; k++) {
                fIdx += readUleb128(buf, p);
                const fl = readUleb128(buf, p);
                const fo = fieldObjAt(fIdx);
                fields.push({ flags: fl, name: fo.name, type: fo.type });
            }
            fIdx = 0;
            for (let k = 0; k < ifCount; k++) {
                fIdx += readUleb128(buf, p);
                const fl = readUleb128(buf, p);
                const fo = fieldObjAt(fIdx);
                fields.push({ flags: fl, name: fo.name, type: fo.type });
            }
            const readMethods = (cnt) => {
                let mIdx = 0;
                for (let k = 0; k < cnt; k++) {
                    mIdx += readUleb128(buf, p);
                    const fl = readUleb128(buf, p);
                    const cOff = readUleb128(buf, p);
                    const mo = methodObjAt(mIdx);
                    const simpleCls = thisClass.split('.').pop() || 'Class';
                    const sig = mo.name === '<init>'
                        ? `${simpleCls}(${mo.proto.params.join(', ')})`
                        : mo.name === '<clinit>'
                            ? 'static { /* clinit */ }'
                            : `${mo.proto.ret} ${mo.name}(${mo.proto.params.join(', ')})`;
                    methods.push({
                        flags: fl,
                        isNative: Boolean(fl & 0x0100),
                        name: mo.name,
                        signature: sig,
                        codeOff: cOff,
                    });
                }
            };
            readMethods(dmCount);
            readMethods(vmCount);
        }
        classes.push({
            rawDesc,
            thisClass,
            entryPath: rawDesc.replace(/^L|;$/g, ''),
            accessFlags,
            superClass,
            sourceFile,
            fields,
            methods,
            disassembleMethod: (m) => disassembleDexCode(buf, m.codeOff, helpers),
        });
    }
    return { dexVersion: `DEX ${ver}`, classes, strings, methodRefs };
}

export function renderDexClassSource(cls) {
    const lines = [];
    lines.push(`// Built-in Dalvik DEX view${cls.sourceFile ? ` (SourceFile: ${cls.sourceFile})` : ''}`);
    const lastDot = cls.thisClass.lastIndexOf('.');
    if (lastDot > 0) lines.push(`package ${cls.thisClass.slice(0, lastDot)};`, '');
    const simple = lastDot > 0 ? cls.thisClass.slice(lastDot + 1) : cls.thisClass;
    const mods = formatAccessFlags(cls.accessFlags, 'class');
    const ext = cls.superClass && cls.superClass !== 'Object' && cls.superClass !== 'java.lang.Object' ? ` extends ${cls.superClass}` : '';
    lines.push(`${mods ? `${mods} ` : ''}class ${simple}${ext} {`);
    if (cls.fields.length) {
        lines.push('');
        for (const f of cls.fields) {
            const fm = formatAccessFlags(f.flags, 'field');
            lines.push(`  ${fm ? `${fm} ` : ''}${f.type} ${f.name};`);
        }
    }
    for (const m of cls.methods) {
        lines.push('');
        const mm = formatAccessFlags(m.flags, 'method');
        const bc = m.codeOff ? cls.disassembleMethod(m) : [];
        if (m.name === '<clinit>') lines.push('  static {');
        else lines.push(`  ${mm ? `${mm} ` : ''}${m.signature}${bc.length ? ' {' : ';'}${m.isNative ? ' // <--- JNI NATIVE METHOD (inspect lib/*.so!)' : ''}`);
        if (bc.length) {
            lines.push(...bc);
            lines.push('  }');
        }
    }
    lines.push('}');
    return lines.join('\n');
}

// ───────────────────────── Pure-JS JVM .class Parser & Bytecode Decoder ─────────────────────────

function decodeJvmType(desc, posRef) {
    const ch = desc[posRef.i++];
    if (!ch) return 'void';
    if (ch === 'B') return 'byte';
    if (ch === 'C') return 'char';
    if (ch === 'D') return 'double';
    if (ch === 'F') return 'float';
    if (ch === 'I') return 'int';
    if (ch === 'J') return 'long';
    if (ch === 'S') return 'short';
    if (ch === 'Z') return 'boolean';
    if (ch === 'V') return 'void';
    if (ch === '[') return `${decodeJvmType(desc, posRef)}[]`;
    if (ch === 'L') {
        const semi = desc.indexOf(';', posRef.i);
        const cls = semi < 0 ? desc.slice(posRef.i) : desc.slice(posRef.i, semi);
        posRef.i = semi < 0 ? desc.length : semi + 1;
        return cls.replace(/\//g, '.').replace(/^java\.lang\./, '');
    }
    return ch;
}

export function formatMethodDescriptor(name, desc, className) {
    if (!desc || !desc.startsWith('(')) return `${name}()`;
    const pos = { i: 1 };
    const params = [];
    while (pos.i < desc.length && desc[pos.i] !== ')')
        params.push(decodeJvmType(desc, pos));
    if (desc[pos.i] === ')') pos.i++;
    const ret = decodeJvmType(desc, pos);
    const simpleCls = String(className ?? '').split('.').pop() || 'Class';
    if (name === '<init>') return `${simpleCls}(${params.join(', ')})`;
    if (name === '<clinit>') return 'static { /* class initializer */ }';
    return `${ret} ${name}(${params.join(', ')})`;
}

export function formatFieldDescriptor(desc) {
    return decodeJvmType(String(desc ?? ''), { i: 0 });
}

function formatAccessFlags(flags, kind = 'class') {
    const out = [];
    if (flags & 0x0001) out.push('public');
    if (flags & 0x0002) out.push('private');
    if (flags & 0x0004) out.push('protected');
    if (flags & 0x0008) out.push('static');
    if (flags & 0x0010) out.push('final');
    if (kind === 'method' && (flags & 0x0020)) out.push('synchronized');
    if (kind === 'field' && (flags & 0x0040)) out.push('volatile');
    if (kind === 'field' && (flags & 0x0080)) out.push('transient');
    if (kind === 'method' && (flags & 0x0100)) out.push('native');
    if (kind === 'class' && (flags & 0x0200)) out.push('interface');
    if ((flags & 0x0400) && !(kind === 'class' && (flags & 0x0200))) out.push('abstract');
    if (kind === 'class' && (flags & 0x4000)) out.push('enum');
    return out.join(' ');
}

// Essential JVM opcode table for clean readable bytecode output
const OPCODES = {
    0x00: ['nop', 0], 0x01: ['aconst_null', 0], 0x02: ['iconst_m1', 0], 0x03: ['iconst_0', 0],
    0x04: ['iconst_1', 0], 0x05: ['iconst_2', 0], 0x06: ['iconst_3', 0], 0x07: ['iconst_4', 0],
    0x08: ['iconst_5', 0], 0x09: ['lconst_0', 0], 0x0a: ['lconst_1', 0], 0x0b: ['fconst_0', 0],
    0x0c: ['fconst_1', 0], 0x0d: ['fconst_2', 0], 0x0e: ['dconst_0', 0], 0x0f: ['dconst_1', 0],
    0x10: ['bipush', 'i8'], 0x11: ['sipush', 'i16'], 0x12: ['ldc', 'cp8'], 0x13: ['ldc_w', 'cp16'],
    0x14: ['ldc2_w', 'cp16'], 0x15: ['iload', 'u8'], 0x16: ['lload', 'u8'], 0x17: ['fload', 'u8'],
    0x18: ['dload', 'u8'], 0x19: ['aload', 'u8'],
    0x1a: ['iload_0', 0], 0x1b: ['iload_1', 0], 0x1c: ['iload_2', 0], 0x1d: ['iload_3', 0],
    0x1e: ['lload_0', 0], 0x1f: ['lload_1', 0], 0x20: ['lload_2', 0], 0x21: ['lload_3', 0],
    0x22: ['fload_0', 0], 0x23: ['fload_1', 0], 0x24: ['fload_2', 0], 0x25: ['fload_3', 0],
    0x26: ['dload_0', 0], 0x27: ['dload_1', 0], 0x28: ['dload_2', 0], 0x29: ['dload_3', 0],
    0x2a: ['aload_0', 0], 0x2b: ['aload_1', 0], 0x2c: ['aload_2', 0], 0x2d: ['aload_3', 0],
    0x2e: ['iaload', 0], 0x2f: ['laload', 0], 0x30: ['faload', 0], 0x31: ['daload', 0],
    0x32: ['aaload', 0], 0x33: ['baload', 0], 0x34: ['caload', 0], 0x35: ['saload', 0],
    0x36: ['istore', 'u8'], 0x37: ['lstore', 'u8'], 0x38: ['fstore', 'u8'], 0x39: ['dstore', 'u8'],
    0x3a: ['astore', 'u8'],
    0x3b: ['istore_0', 0], 0x3c: ['istore_1', 0], 0x3d: ['istore_2', 0], 0x3e: ['istore_3', 0],
    0x3f: ['lstore_0', 0], 0x40: ['lstore_1', 0], 0x41: ['lstore_2', 0], 0x42: ['lstore_3', 0],
    0x43: ['fstore_0', 0], 0x44: ['fstore_1', 0], 0x45: ['fstore_2', 0], 0x46: ['fstore_3', 0],
    0x47: ['dstore_0', 0], 0x48: ['dstore_1', 0], 0x49: ['dstore_2', 0], 0x4a: ['dstore_3', 0],
    0x4b: ['astore_0', 0], 0x4c: ['astore_1', 0], 0x4d: ['astore_2', 0], 0x4e: ['astore_3', 0],
    0x4f: ['iastore', 0], 0x50: ['lastore', 0], 0x51: ['fastore', 0], 0x52: ['dastore', 0],
    0x53: ['aastore', 0], 0x54: ['bastore', 0], 0x55: ['castore', 0], 0x56: ['sastore', 0],
    0x57: ['pop', 0], 0x58: ['pop2', 0], 0x59: ['dup', 0], 0x5a: ['dup_x1', 0],
    0x5b: ['dup_x2', 0], 0x5c: ['dup2', 0], 0x5f: ['swap', 0],
    0x60: ['iadd', 0], 0x61: ['ladd', 0], 0x64: ['isub', 0], 0x65: ['lsub', 0],
    0x68: ['imul', 0], 0x69: ['lmul', 0], 0x6c: ['idiv', 0], 0x6d: ['ldiv', 0],
    0x70: ['irem', 0], 0x71: ['lrem', 0], 0x74: ['ineg', 0], 0x75: ['lneg', 0],
    0x78: ['ishl', 0], 0x79: ['lshl', 0], 0x7a: ['ishr', 0], 0x7b: ['lshr', 0],
    0x7c: ['iushr', 0], 0x7d: ['lushr', 0], 0x7e: ['iand', 0], 0x7f: ['land', 0],
    0x80: ['ior', 0], 0x81: ['lor', 0], 0x82: ['ixor', 0], 0x83: ['lxor', 0],
    0x84: ['iinc', 'iinc'],
    0x85: ['i2l', 0], 0x86: ['i2f', 0], 0x87: ['i2d', 0], 0x88: ['l2i', 0],
    0x91: ['i2b', 0], 0x92: ['i2c', 0], 0x93: ['i2s', 0],
    0x94: ['lcmp', 0],
    0x99: ['ifeq', 'br16'], 0x9a: ['ifne', 'br16'], 0x9b: ['iflt', 'br16'], 0x9c: ['ifge', 'br16'],
    0x9d: ['ifgt', 'br16'], 0x9e: ['ifle', 'br16'],
    0x9f: ['if_icmpeq', 'br16'], 0xa0: ['if_icmpne', 'br16'], 0xa1: ['if_icmplt', 'br16'],
    0xa2: ['if_icmpge', 'br16'], 0xa3: ['if_icmpgt', 'br16'], 0xa4: ['if_icmple', 'br16'],
    0xa5: ['if_acmpeq', 'br16'], 0xa6: ['if_acmpne', 'br16'],
    0xa7: ['goto', 'br16'], 0xa8: ['jsr', 'br16'], 0xa9: ['ret', 'u8'],
    0xac: ['ireturn', 0], 0xad: ['lreturn', 0], 0xae: ['freturn', 0], 0xaf: ['dreturn', 0],
    0xb0: ['areturn', 0], 0xb1: ['return', 0],
    0xb2: ['getstatic', 'cp16'], 0xb3: ['putstatic', 'cp16'],
    0xb4: ['getfield', 'cp16'], 0xb5: ['putfield', 'cp16'],
    0xb6: ['invokevirtual', 'cp16'], 0xb7: ['invokespecial', 'cp16'],
    0xb8: ['invokestatic', 'cp16'], 0xb9: ['invokeinterface', 'iface'],
    0xba: ['invokedynamic', 'indy'],
    0xbb: ['new', 'cp16'], 0xbc: ['newarray', 'u8'], 0xbd: ['anewarray', 'cp16'],
    0xbe: ['arraylength', 0], 0xbf: ['athrow', 0],
    0xc0: ['checkcast', 'cp16'], 0xc1: ['instanceof', 'cp16'],
    0xc2: ['monitorenter', 0], 0xc3: ['monitorexit', 0],
    0xc5: ['multianewarray', 'multi'], 0xc6: ['ifnull', 'br16'], 0xc7: ['ifnonnull', 'br16'],
    0xc8: ['goto_w', 'br32'],
};

function disassembleCode(codeBuf, resolveCp, maxInsns = 260) {
    const lines = [];
    let pc = 0;
    while (pc < codeBuf.length && lines.length < maxInsns) {
        const op = codeBuf[pc];
        const start = pc++;
        if (op === 0xaa) { // tableswitch
            while (pc % 4 !== 0) pc++;
            if (pc + 12 > codeBuf.length) break;
            const def = start + codeBuf.readInt32BE(pc);
            const low = codeBuf.readInt32BE(pc + 4);
            const high = codeBuf.readInt32BE(pc + 8);
            pc += 12 + Math.max(0, high - low + 1) * 4;
            lines.push(`    ${String(start).padStart(4)}: tableswitch ${low}..${high} default->${def}`);
            continue;
        }
        if (op === 0xab) { // lookupswitch
            while (pc % 4 !== 0) pc++;
            if (pc + 8 > codeBuf.length) break;
            const def = start + codeBuf.readInt32BE(pc);
            const npairs = codeBuf.readInt32BE(pc + 4);
            pc += 8 + Math.max(0, npairs) * 8;
            lines.push(`    ${String(start).padStart(4)}: lookupswitch (${npairs} cases) default->${def}`);
            continue;
        }
        if (op === 0xc4 && pc < codeBuf.length) { // wide
            const sub = codeBuf[pc++];
            pc += sub === 0x84 ? 4 : 2;
            lines.push(`    ${String(start).padStart(4)}: wide 0x${sub.toString(16)}`);
            continue;
        }
        const spec = OPCODES[op];
        if (!spec) {
            lines.push(`    ${String(start).padStart(4)}: op_0x${op.toString(16).padStart(2, '0')}`);
            continue;
        }
        const [mnem, kind] = spec;
        let arg = '';
        if (kind === 'i8' && pc < codeBuf.length) arg = ` ${codeBuf.readInt8(pc++)}`;
        else if (kind === 'u8' && pc < codeBuf.length) arg = ` ${codeBuf[pc++]}`;
        else if (kind === 'i16' && pc + 2 <= codeBuf.length) { arg = ` ${codeBuf.readInt16BE(pc)}`; pc += 2; }
        else if (kind === 'cp8' && pc < codeBuf.length) { const idx = codeBuf[pc++]; arg = ` #${idx} // ${resolveCp(idx)}`; }
        else if (kind === 'cp16' && pc + 2 <= codeBuf.length) { const idx = codeBuf.readUInt16BE(pc); pc += 2; arg = ` #${idx} // ${resolveCp(idx)}`; }
        else if (kind === 'br16' && pc + 2 <= codeBuf.length) { const off = codeBuf.readInt16BE(pc); pc += 2; arg = ` -> ${start + off}`; }
        else if (kind === 'br32' && pc + 4 <= codeBuf.length) { const off = codeBuf.readInt32BE(pc); pc += 4; arg = ` -> ${start + off}`; }
        else if (kind === 'iinc' && pc + 2 <= codeBuf.length) { arg = ` v${codeBuf[pc]} += ${codeBuf.readInt8(pc + 1)}`; pc += 2; }
        else if (kind === 'iface' && pc + 4 <= codeBuf.length) { const idx = codeBuf.readUInt16BE(pc); pc += 4; arg = ` #${idx} // ${resolveCp(idx)}`; }
        else if (kind === 'indy' && pc + 4 <= codeBuf.length) { const idx = codeBuf.readUInt16BE(pc); pc += 4; arg = ` #${idx} // ${resolveCp(idx)}`; }
        else if (kind === 'multi' && pc + 3 <= codeBuf.length) { const idx = codeBuf.readUInt16BE(pc); const dim = codeBuf[pc + 2]; pc += 3; arg = ` #${idx} dim=${dim} // ${resolveCp(idx)}`; }
        lines.push(`    ${String(start).padStart(4)}: ${mnem}${arg}`);
    }
    if (pc < codeBuf.length)
        lines.push(`    ... (${codeBuf.length - pc} more bytecode bytes omitted; install CFR/JDK for full Java source)`);
    return lines;
}

function parseAnnotationsAttr(buf, offset, end, utf8At) {
    const out = [];
    if (offset + 2 > end) return out;
    const num = buf.readUInt16BE(offset);
    let p = offset + 2;
    const skipElementValue = () => {
        if (p >= end) return '';
        const tag = String.fromCharCode(buf[p++]);
        if ('BCDFIJSZs'.includes(tag)) {
            if (p + 2 > end) return '';
            const idx = buf.readUInt16BE(p); p += 2;
            return tag === 's' ? JSON.stringify(utf8At(idx)) : `#${idx}`;
        }
        if (tag === 'e') { p += 4; return 'enum'; }
        if (tag === 'c') {
            if (p + 2 > end) return '';
            const idx = buf.readUInt16BE(p); p += 2;
            return utf8At(idx);
        }
        if (tag === '@') {
            if (p + 4 > end) { p = end; return ''; }
            const t = utf8At(buf.readUInt16BE(p)); p += 2;
            const np = buf.readUInt16BE(p); p += 2;
            for (let k = 0; k < np && p < end; k++) { p += 2; skipElementValue(); }
            return `@${t}`;
        }
        if (tag === '[') {
            if (p + 2 > end) return '';
            const n = buf.readUInt16BE(p); p += 2;
            const arr = [];
            for (let k = 0; k < n && p < end; k++) arr.push(skipElementValue());
            return `[${arr.filter(Boolean).join(', ')}]`;
        }
        p = end;
        return '';
    };
    for (let i = 0; i < num && p + 4 <= end; i++) {
        const typeDesc = utf8At(buf.readUInt16BE(p)); p += 2;
        const nPairs = buf.readUInt16BE(p); p += 2;
        const pairs = [];
        for (let k = 0; k < nPairs && p + 2 <= end; k++) {
            const kName = utf8At(buf.readUInt16BE(p)); p += 2;
            const v = skipElementValue();
            pairs.push(`${kName}=${v}`);
        }
        const simple = formatFieldDescriptor(typeDesc).split('.').pop();
        out.push(`@${simple}${pairs.length ? `(${pairs.join(', ')})` : ''}`);
    }
    return out;
}

export function parseClassBuffer(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 24 || buf.readUInt32BE(0) !== 0xcafebabe)
        throw new Error('Not a valid JVM .class file (missing 0xCAFEBABE magic).');
    const minor = buf.readUInt16BE(4);
    const major = buf.readUInt16BE(6);
    const cpCount = buf.readUInt16BE(8);
    const cp = new Array(cpCount);
    let pos = 10;
    for (let i = 1; i < cpCount && pos < buf.length; i++) {
        const tag = buf[pos++];
        if (tag === 1) { // Utf8
            const len = buf.readUInt16BE(pos); pos += 2;
            cp[i] = { tag, value: buf.subarray(pos, pos + len).toString('utf8') };
            pos += len;
        }
        else if (tag === 3) { cp[i] = { tag, value: buf.readInt32BE(pos) }; pos += 4; }
        else if (tag === 4) { cp[i] = { tag, value: buf.readFloatBE(pos) }; pos += 4; }
        else if (tag === 5) { cp[i] = { tag, value: buf.readBigInt64BE(pos).toString() + 'L' }; pos += 8; i++; }
        else if (tag === 6) { cp[i] = { tag, value: buf.readDoubleBE(pos) }; pos += 8; i++; }
        else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) {
            cp[i] = { tag, ref: buf.readUInt16BE(pos) }; pos += 2;
        }
        else if (tag === 9 || tag === 10 || tag === 11 || tag === 12 || tag === 17 || tag === 18) {
            cp[i] = { tag, a: buf.readUInt16BE(pos), b: buf.readUInt16BE(pos + 2) }; pos += 4;
        }
        else if (tag === 15) {
            cp[i] = { tag, kind: buf[pos], ref: buf.readUInt16BE(pos + 1) }; pos += 3;
        }
        else {
            break;
        }
    }
    const utf8At = idx => (cp[idx]?.tag === 1 ? cp[idx].value : '');
    const classAt = idx => {
        const e = cp[idx];
        return e?.tag === 7 ? utf8At(e.ref).replace(/\//g, '.') : '';
    };
    const natAt = idx => {
        const e = cp[idx];
        return e?.tag === 12 ? { name: utf8At(e.a), desc: utf8At(e.b) } : { name: '', desc: '' };
    };
    const resolveCp = idx => {
        const e = cp[idx];
        if (!e) return '?';
        if (e.tag === 1) return JSON.stringify(e.value);
        if (e.tag === 3 || e.tag === 4 || e.tag === 5 || e.tag === 6) return String(e.value);
        if (e.tag === 7) return `class ${utf8At(e.ref).replace(/\//g, '.')}`;
        if (e.tag === 8) return JSON.stringify(utf8At(e.ref));
        if (e.tag === 9 || e.tag === 10 || e.tag === 11) {
            const c = classAt(e.a);
            const nt = natAt(e.b);
            return `${c}.${nt.name}:${nt.desc}`;
        }
        if (e.tag === 12) return `${utf8At(e.a)}:${utf8At(e.b)}`;
        if (e.tag === 18 || e.tag === 17) {
            const nt = natAt(e.b);
            return `indy#${e.a} ${nt.name}:${nt.desc}`;
        }
        return `cp#${idx}(tag=${e.tag})`;
    };

    const accessFlags = pos + 6 <= buf.length ? buf.readUInt16BE(pos) : 0;
    const thisClass = pos + 6 <= buf.length ? classAt(buf.readUInt16BE(pos + 2)) : '';
    const superClass = pos + 6 <= buf.length ? classAt(buf.readUInt16BE(pos + 4)) : '';
    pos += 6;

    const interfaces = [];
    if (pos + 2 <= buf.length) {
        const ic = buf.readUInt16BE(pos); pos += 2;
        for (let i = 0; i < ic && pos + 2 <= buf.length; i++) {
            interfaces.push(classAt(buf.readUInt16BE(pos))); pos += 2;
        }
    }

    const fields = [];
    if (pos + 2 <= buf.length) {
        const fc = buf.readUInt16BE(pos); pos += 2;
        for (let i = 0; i < fc && pos + 8 <= buf.length; i++) {
            const fFlags = buf.readUInt16BE(pos);
            const fName = utf8At(buf.readUInt16BE(pos + 2));
            const fDesc = utf8At(buf.readUInt16BE(pos + 4));
            const ac = buf.readUInt16BE(pos + 6);
            pos += 8;
            let constVal = null;
            const annotations = [];
            for (let a = 0; a < ac && pos + 6 <= buf.length; a++) {
                const aName = utf8At(buf.readUInt16BE(pos));
                const aLen = buf.readUInt32BE(pos + 2);
                const aStart = pos + 6;
                const aEnd = Math.min(buf.length, aStart + aLen);
                if (aName === 'ConstantValue' && aStart + 2 <= aEnd)
                    constVal = resolveCp(buf.readUInt16BE(aStart));
                else if (aName === 'RuntimeVisibleAnnotations')
                    annotations.push(...parseAnnotationsAttr(buf, aStart, aEnd, utf8At));
                pos = aEnd;
            }
            fields.push({ flags: fFlags, name: fName, desc: fDesc, type: formatFieldDescriptor(fDesc), constVal, annotations });
        }
    }

    const methods = [];
    if (pos + 2 <= buf.length) {
        const mc = buf.readUInt16BE(pos); pos += 2;
        for (let i = 0; i < mc && pos + 8 <= buf.length; i++) {
            const mFlags = buf.readUInt16BE(pos);
            const mName = utf8At(buf.readUInt16BE(pos + 2));
            const mDesc = utf8At(buf.readUInt16BE(pos + 4));
            const ac = buf.readUInt16BE(pos + 6);
            pos += 8;
            const annotations = [];
            let code = null;
            for (let a = 0; a < ac && pos + 6 <= buf.length; a++) {
                const aName = utf8At(buf.readUInt16BE(pos));
                const aLen = buf.readUInt32BE(pos + 2);
                const aStart = pos + 6;
                const aEnd = Math.min(buf.length, aStart + aLen);
                if (aName === 'Code' && aStart + 8 <= aEnd) {
                    const codeLen = buf.readUInt32BE(aStart + 4);
                    const cStart = aStart + 8;
                    const cEnd = Math.min(aEnd, cStart + codeLen);
                    code = buf.subarray(cStart, cEnd);
                }
                else if (aName === 'RuntimeVisibleAnnotations') {
                    annotations.push(...parseAnnotationsAttr(buf, aStart, aEnd, utf8At));
                }
                pos = aEnd;
            }
            methods.push({
                flags: mFlags,
                name: mName,
                desc: mDesc,
                signature: formatMethodDescriptor(mName, mDesc, thisClass),
                annotations,
                bytecode: code ? disassembleCode(code, resolveCp) : [],
            });
        }
    }

    let sourceFile = '';
    const classAnnotations = [];
    if (pos + 2 <= buf.length) {
        const ac = buf.readUInt16BE(pos); pos += 2;
        for (let a = 0; a < ac && pos + 6 <= buf.length; a++) {
            const aName = utf8At(buf.readUInt16BE(pos));
            const aLen = buf.readUInt32BE(pos + 2);
            const aStart = pos + 6;
            const aEnd = Math.min(buf.length, aStart + aLen);
            if (aName === 'SourceFile' && aStart + 2 <= aEnd)
                sourceFile = utf8At(buf.readUInt16BE(aStart));
            else if (aName === 'RuntimeVisibleAnnotations')
                classAnnotations.push(...parseAnnotationsAttr(buf, aStart, aEnd, utf8At));
            pos = aEnd;
        }
    }

    const strings = [];
    const methodRefs = [];
    const seenStr = new Set();
    const seenRef = new Set();
    for (let i = 1; i < cpCount; i++) {
        const e = cp[i];
        if (!e) continue;
        if (e.tag === 8) {
            const s = utf8At(e.ref);
            if (s && !seenStr.has(s)) { seenStr.add(s); strings.push(s); }
        }
        else if (e.tag === 10 || e.tag === 11) {
            const c = classAt(e.a);
            const nt = natAt(e.b);
            const sig = `${c}.${nt.name}`;
            if (c && nt.name && !seenRef.has(sig)) { seenRef.add(sig); methodRefs.push(sig); }
        }
    }

    return {
        major, minor,
        javaVersion: JAVA_MAJOR_VERSIONS[major] || `class v${major}.${minor}`,
        accessFlags,
        thisClass,
        superClass,
        interfaces,
        sourceFile,
        annotations: classAnnotations,
        fields,
        methods,
        strings,
        methodRefs,
    };
}

export function renderBuiltinClassSource(parsed) {
    const lines = [];
    lines.push(`// Built-in JVM bytecode view (${parsed.javaVersion}${parsed.sourceFile ? `, SourceFile: ${parsed.sourceFile}` : ''})`);
    const lastDot = parsed.thisClass.lastIndexOf('.');
    if (lastDot > 0) lines.push(`package ${parsed.thisClass.slice(0, lastDot)};`, '');
    for (const ann of parsed.annotations) lines.push(ann);
    const simpleName = lastDot > 0 ? parsed.thisClass.slice(lastDot + 1) : parsed.thisClass;
    const mods = formatAccessFlags(parsed.accessFlags, 'class');
    const isIface = Boolean(parsed.accessFlags & 0x0200);
    const kindWord = isIface ? '' : (parsed.accessFlags & 0x4000) ? '' : 'class ';
    const ext = parsed.superClass && parsed.superClass !== 'java.lang.Object' && !isIface ? ` extends ${parsed.superClass}` : '';
    const impl = parsed.interfaces.length ? ` ${isIface ? 'extends' : 'implements'} ${parsed.interfaces.join(', ')}` : '';
    lines.push(`${mods ? `${mods} ` : ''}${kindWord}${simpleName}${ext}${impl} {`);

    if (parsed.fields.length) {
        lines.push('');
        for (const f of parsed.fields) {
            for (const ann of f.annotations) lines.push(`  ${ann}`);
            const fm = formatAccessFlags(f.flags, 'field');
            lines.push(`  ${fm ? `${fm} ` : ''}${f.type} ${f.name}${f.constVal != null ? ` = ${f.constVal}` : ''};`);
        }
    }

    if (parsed.strings.length) {
        const preview = parsed.strings.slice(0, 40).map(s => JSON.stringify(s.length > 160 ? s.slice(0, 160) + '…' : s));
        lines.push('', `  // String literals (${parsed.strings.length}): ${preview.join(', ')}`);
    }

    for (const m of parsed.methods) {
        lines.push('');
        for (const ann of m.annotations) lines.push(`  ${ann}`);
        const mm = formatAccessFlags(m.flags, 'method');
        if (m.name === '<clinit>') {
            lines.push('  static {');
        }
        else {
            lines.push(`  ${mm ? `${mm} ` : ''}${m.signature}${m.bytecode.length ? ' {' : ';'}`);
        }
        if (m.bytecode.length) {
            lines.push(...m.bytecode);
            lines.push('  }');
        }
    }
    lines.push('}');
    return lines.join('\n');
}

// ───────────────────────── Local JDK & Decompiler JAR Discovery ─────────────────────────

function findExeInDirs(dirs, names) {
    for (const d of dirs) {
        if (!d || !fs.existsSync(d)) continue;
        for (const n of names) {
            const full = path.join(d, n);
            if (fs.existsSync(full)) return full;
        }
    }
    return null;
}

function scanJdkBinDirs() {
    const out = [];
    if (process.env.JAVA_HOME) out.push(path.join(process.env.JAVA_HOME, 'bin'));
    const roots = isWin
        ? [
            'D:\\ForensicsTools',
            'C:\\Program Files\\Java',
            'C:\\Program Files\\Eclipse Adoptium',
            'C:\\Program Files\\Microsoft',
            'C:\\Program Files\\Zulu',
            'C:\\Program Files\\Amazon Corretto',
            path.join(HOME, 'decompiler'),
        ]
        : ['/usr/lib/jvm', '/opt/java', '/Library/Java/JavaVirtualMachines', path.join(HOME, 'decompiler')];
    for (const root of roots) {
        if (!fs.existsSync(root)) continue;
        try {
            for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
                if (!ent.isDirectory()) continue;
                if (/jdk|jre|java|temurin|zulu|corretto|graal/i.test(ent.name)) {
                    out.push(path.join(root, ent.name, 'bin'));
                    out.push(path.join(root, ent.name, 'Contents', 'Home', 'bin'));
                }
            }
        }
        catch { }
    }
    return out;
}

function whichExe(name) {
    const r = spawnSync(isWin ? 'where' : 'which', [name], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (r.status === 0 && r.stdout.trim()) {
        const first = r.stdout.trim().split(/\r?\n/)[0].trim();
        if (first && fs.existsSync(first)) return first;
    }
    return null;
}

function findDecompilerJars() {
    const found = { cfr: null, vineflower: null, fernflower: null, procyon: null };
    const envJar = process.env.SOLO_DECOMPILER_JAR || process.env.SOLO_CFR_JAR;
    const dirs = [
        DECOMPILER_DIR,
        ...(isWin ? ['D:\\ForensicsTools', 'D:\\SecTools'] : ['/usr/local/share/java', '/usr/share/java']),
    ];
    const checkFile = (p) => {
        if (!p || !fs.existsSync(p)) return;
        const b = path.basename(p).toLowerCase();
        if (!found.cfr && /^cfr.*\.jar$/.test(b)) found.cfr = p;
        else if (!found.vineflower && /^vineflower.*\.jar$/.test(b)) found.vineflower = p;
        else if (!found.fernflower && /^fernflower.*\.jar$/.test(b)) found.fernflower = p;
        else if (!found.procyon && /^procyon.*\.jar$/.test(b)) found.procyon = p;
    };
    if (envJar) checkFile(envJar);
    for (const d of dirs) {
        if (!fs.existsSync(d)) continue;
        try {
            for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
                if (ent.isFile() && ent.name.endsWith('.jar')) checkFile(path.join(d, ent.name));
                else if (ent.isDirectory() && /^(?:cfr|vineflower|fernflower|procyon|decompiler)/i.test(ent.name)) {
                    for (const sub of fs.readdirSync(path.join(d, ent.name))) {
                        if (sub.endsWith('.jar')) checkFile(path.join(d, ent.name, sub));
                    }
                }
            }
        }
        catch { }
    }
    return found;
}

export function discoverJavaToolchain() {
    const jdkBins = scanJdkBinDirs();
    const uniq = (arr) => [...new Set(arr.filter(p => p && fs.existsSync(p)))];
    const javaBin = isWin ? 'java.exe' : 'java';
    const javapBin = isWin ? 'javap.exe' : 'javap';
    const allJava = uniq([whichExe('java'), ...jdkBins.map(d => path.join(d, javaBin))]);
    const allJavap = uniq([whichExe('javap'), ...jdkBins.map(d => path.join(d, javapBin))]);
    const javaExe = allJava[0] || null;
    const javapExe = allJavap[0] || null;
    const jars = findDecompilerJars();
    return {
        java: javaExe,
        javap: javapExe,
        allJava,
        allJavap,
        ...jars,
        bestEngine: javaExe && jars.cfr ? 'cfr'
            : javaExe && jars.vineflower ? 'vineflower'
                : javaExe && jars.procyon ? 'procyon'
                    : javaExe && jars.fernflower ? 'fernflower'
                        : javapExe ? 'javap'
                            : 'builtin',
    };
}

// ───────────────────────── High-Level MCP Operations ─────────────────────────

export function inspectJar(filePath, { filter = '', includeVendor = false, limit = 120 } = {}) {
    const { abs, size, buf } = readArchiveBuffer(filePath);
    const q = String(filter ?? '').trim().toLowerCase();
    const cap = Math.max(1, Math.min(500, Number(limit) || 120));
    if (isDexBuffer(buf)) {
        const dex = parseDexBuffer(buf);
        const appClasses = [];
        let vendorHidden = 0;
        let nativeMethodCount = 0;
        for (const c of dex.classes) {
            if (!includeVendor && isVendorEntry(c.entryPath)) { vendorHidden++; continue; }
            const natCnt = c.methods.filter(m => m.isNative).length;
            nativeMethodCount += natCnt;
            if (!q || c.thisClass.toLowerCase().includes(q))
                appClasses.push({ className: c.thisClass, methods: c.methods.length, ...(natCnt ? { nativeMethods: natCnt } : {}) });
        }
        return {
            kind: 'dex',
            path: abs,
            size,
            dexVersion: dex.dexVersion,
            appClassCount: appClasses.length,
            vendorClassesHidden: vendorHidden,
            nativeMethodCount,
            classes: appClasses.slice(0, cap),
            stringsCount: dex.strings.length,
            decompilerEngine: 'builtin-dex',
        };
    }
    if (buf.length >= 4 && buf.readUInt32BE(0) === 0xcafebabe) {
        const parsed = parseClassBuffer(buf);
        return {
            kind: 'class',
            path: abs,
            size,
            className: parsed.thisClass,
            javaVersion: parsed.javaVersion,
            superClass: parsed.superClass,
            interfaces: parsed.interfaces,
            annotations: parsed.annotations,
            fields: parsed.fields.map(f => `${f.type} ${f.name}${f.constVal != null ? ` = ${f.constVal}` : ''}`),
            methods: parsed.methods.map(m => m.signature),
            stringsCount: parsed.strings.length,
        };
    }
    const entries = parseZipDirectory(buf);
    const manifestEntry = entries.find(e => /^META-INF\/MANIFEST\.MF$/i.test(e.name));
    let manifest = {};
    if (manifestEntry) {
        try {
            const raw = extractZipEntry(buf, manifestEntry, 256 * 1024).toString('utf8');
            const unfolded = raw.replace(/\r?\n /g, '');
            for (const line of unfolded.split(/\r?\n/)) {
                const idx = line.indexOf(':');
                if (idx > 0) manifest[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
            }
        }
        catch { }
    }

    const classes = [];
    const vendorClassCount = { n: 0 };
    const resources = [];
    const nestedJars = [];
    const nativeLibs = [];
    const notableDeps = [];
    let nativeMethodCount = 0;
    const isSpringBoot = entries.some(e => e.name.startsWith('BOOT-INF/'));
    const isWar = entries.some(e => e.name.startsWith('WEB-INF/'));
    const isApk = entries.some(e => e.name === 'AndroidManifest.xml' || /^classes\d*\.dex$/.test(e.name));

    for (const e of entries) {
        if (e.name.endsWith('/')) continue;
        if (/^lib\/.+\.so$/i.test(e.name)) {
            nativeLibs.push({ entry: e.name, size: e.uncompSize });
            continue;
        }
        if (/^classes\d*\.dex$/i.test(path.basename(e.name)) && !e.encrypted && e.uncompSize <= MAX_ENTRY_BYTES) {
            try {
                const dex = parseDexBuffer(extractZipEntry(buf, e, MAX_ENTRY_BYTES));
                for (const c of dex.classes) {
                    if (!includeVendor && isVendorEntry(c.entryPath)) { vendorClassCount.n++; continue; }
                    const natCnt = c.methods.filter(m => m.isNative).length;
                    nativeMethodCount += natCnt;
                    if (!q || c.thisClass.toLowerCase().includes(q))
                        classes.push({ className: c.thisClass, entry: `${e.name}!${c.entryPath}`, methods: c.methods.length, ...(natCnt ? { nativeMethods: natCnt } : {}) });
                }
            }
            catch { }
            continue;
        }
        if (e.name.endsWith('.jar')) {
            nestedJars.push(e.name);
            const low = path.basename(e.name).toLowerCase();
            for (const [needle, note] of INTERESTING_LIBS) {
                if (low.includes(needle)) notableDeps.push({ jar: path.basename(e.name), note });
            }
            continue;
        }
        if (e.name.endsWith('.class')) {
            const vendor = isVendorEntry(e.name);
            if (vendor && !includeVendor) {
                vendorClassCount.n++;
                continue;
            }
            const dot = classEntryToDotName(e.name);
            if (!q || dot.toLowerCase().includes(q) || e.name.toLowerCase().includes(q)) {
                classes.push({ className: dot, entry: e.name, size: e.uncompSize });
            }
        }
        else if (/\.(?:yml|yaml|properties|xml|json|jsp|jspx|ftl|vm|html|htm|sql|txt|conf|cfg|pem|key|sh|py|js)$/i.test(e.name) || /MANIFEST\.MF$/i.test(e.name)) {
            if (!q || e.name.toLowerCase().includes(q))
                resources.push({ entry: e.name, size: e.uncompSize });
        }
    }

    const tc = discoverJavaToolchain();
    return {
        kind: isApk ? 'apk' : isSpringBoot ? 'spring-boot-jar' : isWar ? 'war' : 'jar',
        path: abs,
        size,
        totalEntries: entries.length,
        manifest,
        appClassCount: classes.length,
        vendorClassesHidden: vendorClassCount.n,
        ...(nativeMethodCount ? { nativeMethodCount } : {}),
        ...(nativeLibs.length ? { nativeLibs: nativeLibs.slice(0, 40) } : {}),
        classes: classes.slice(0, cap),
        resources: resources.slice(0, 80),
        nestedJarCount: nestedJars.length,
        notableDeps: notableDeps.slice(0, 40),
        decompilerEngine: isApk ? 'builtin-dex' : tc.bestEngine,
    };
}

export function readJarResource(filePath, entryName, maxChars = 40_000) {
    const { buf } = readArchiveBuffer(filePath);
    const entries = parseZipDirectory(buf);
    const want = String(entryName ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    const hit = entries.find(e => e.name === want)
        || entries.find(e => e.name.toLowerCase() === want.toLowerCase())
        || entries.find(e => e.name.endsWith('/' + want));
    if (!hit) throw new Error(`Resource "${want}" not found in archive.`);
    const data = extractZipEntry(buf, hit, Math.max(256 * 1024, maxChars * 4));
    const text = data.toString('utf8');
    const clipped = text.length > maxChars ? `${text.slice(0, maxChars)}\n\n... [truncated ${text.length - maxChars} chars]` : text;
    return { entry: hit.name, size: hit.uncompSize, text: clipped };
}

export function searchJar(filePath, query, { scope = 'all', includeVendor = false, limit = 60 } = {}) {
    const q = String(query ?? '').trim();
    if (!q) throw new Error('Search query cannot be empty.');
    let re;
    try { re = new RegExp(q, 'i'); }
    catch { re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }

    const { buf } = readArchiveBuffer(filePath);
    const maxHits = Math.max(1, Math.min(200, Number(limit) || 60));
    const hits = [];

    if (isDexBuffer(buf)) {
        scanParsedDex(parseDexBuffer(buf), path.basename(filePath), re, includeVendor, hits, maxHits);
        return { query: q, hitCount: hits.length, truncated: hits.length >= maxHits, hits };
    }
    if (buf.length >= 4 && buf.readUInt32BE(0) === 0xcafebabe) {
        const parsed = parseClassBuffer(buf);
        scanParsedClass(parsed, path.basename(filePath), re, hits, maxHits);
        return { query: q, hitCount: hits.length, hits };
    }

    const entries = parseZipDirectory(buf);
    for (const e of entries) {
        if (hits.length >= maxHits) break;
        if (e.name.endsWith('/') || e.encrypted || e.uncompSize > MAX_ENTRY_BYTES) continue;
        if (/^classes\d*\.dex$/i.test(path.basename(e.name)) && scope !== 'resources') {
            try {
                const dex = parseDexBuffer(extractZipEntry(buf, e, MAX_ENTRY_BYTES));
                scanParsedDex(dex, e.name, re, includeVendor, hits, maxHits);
            }
            catch { }
            continue;
        }
        if (e.uncompSize > 4 * 1024 * 1024) continue;
        if (e.name.endsWith('.class') && scope !== 'resources') {
            if (!includeVendor && isVendorEntry(e.name)) continue;
            const dot = classEntryToDotName(e.name);
            if (re.test(dot)) {
                hits.push({ kind: 'class-name', className: dot, entry: e.name, match: dot });
                if (hits.length >= maxHits) break;
            }
            try {
                const raw = extractZipEntry(buf, e, 4 * 1024 * 1024);
                const parsed = parseClassBuffer(raw);
                scanParsedClass(parsed, e.name, re, hits, maxHits);
            }
            catch { }
        }
        else if (scope !== 'classes' && /\.(?:yml|yaml|properties|xml|json|jsp|jspx|ftl|vm|html|htm|sql|txt|conf|cfg|mf|sh|py|js)$/i.test(e.name)) {
            try {
                const text = extractZipEntry(buf, e, 2 * 1024 * 1024).toString('utf8');
                if (!re.test(text)) continue;
                const lines = text.split(/\r?\n/);
                for (let i = 0; i < lines.length && hits.length < maxHits; i++) {
                    if (re.test(lines[i])) {
                        hits.push({ kind: 'resource', entry: e.name, line: i + 1, match: lines[i].trim().slice(0, 220) });
                    }
                }
            }
            catch { }
        }
    }
    return { query: q, hitCount: hits.length, truncated: hits.length >= maxHits, hits };
}

function scanParsedClass(parsed, entryName, re, hits, maxHits) {
    for (const m of parsed.methods) {
        if (hits.length >= maxHits) return;
        if (re.test(m.name) || re.test(m.signature))
            hits.push({ kind: 'method', className: parsed.thisClass, entry: entryName, match: m.signature });
    }
    for (const f of parsed.fields) {
        if (hits.length >= maxHits) return;
        const txt = `${f.type} ${f.name}${f.constVal != null ? ` = ${f.constVal}` : ''}`;
        if (re.test(txt))
            hits.push({ kind: 'field', className: parsed.thisClass, entry: entryName, match: txt });
    }
    for (const s of parsed.strings) {
        if (hits.length >= maxHits) return;
        if (re.test(s))
            hits.push({ kind: 'string', className: parsed.thisClass, entry: entryName, match: s.slice(0, 220) });
    }
    for (const r of parsed.methodRefs) {
        if (hits.length >= maxHits) return;
        if (re.test(r))
            hits.push({ kind: 'call-ref', className: parsed.thisClass, entry: entryName, match: r });
    }
}

function scanParsedDex(dex, dexName, re, includeVendor, hits, maxHits) {
    for (const c of dex.classes) {
        if (hits.length >= maxHits) return;
        if (!includeVendor && isVendorEntry(c.entryPath)) continue;
        if (re.test(c.thisClass))
            hits.push({ kind: 'class-name', className: c.thisClass, entry: dexName, match: c.thisClass });
        for (const m of c.methods) {
            if (hits.length >= maxHits) return;
            if (re.test(m.name) || re.test(m.signature))
                hits.push({ kind: m.isNative ? 'native-method' : 'method', className: c.thisClass, entry: dexName, match: m.signature });
        }
        for (const f of c.fields) {
            if (hits.length >= maxHits) return;
            const txt = `${f.type} ${f.name}`;
            if (re.test(txt))
                hits.push({ kind: 'field', className: c.thisClass, entry: dexName, match: txt });
        }
    }
    for (const s of dex.strings) {
        if (hits.length >= maxHits) return;
        if (re.test(s))
            hits.push({ kind: 'dex-string', entry: dexName, match: s.slice(0, 220) });
    }
    for (const r of dex.methodRefs) {
        if (hits.length >= maxHits) return;
        if (re.test(r))
            hits.push({ kind: 'call-ref', entry: dexName, match: r });
    }
}

const SINK_RULES = [
    { cat: 'RCE / Command Execution', re: /(?:^|\.)(?:Runtime\.exec|ProcessBuilder\.(?:start|<init>)|ScriptEngine\.eval)\b/ },
    { cat: 'JNI / Dynamic Native Load', re: /(?:^|\.)(?:System\.load(?:Library)?|DexClassLoader|InMemoryDexClassLoader)\b/ },
    { cat: 'Android WebView / Component Risk', re: /(?:^|\.)(?:WebView\.addJavascriptInterface|WebSettings\.setAllowUniversalAccessFromFileURLs|SharedPreferences)\b/ },
    { cat: 'Deserialization', re: /ObjectInputStream\.readObject|XMLDecoder\.readObject|Yaml\.load|XStream\.fromXML|Hessian.*Input\.readObject|JSON\.parse(?:Object)?|setAutoTypeSupport|enableDefaultTyping|activateDefaultTyping/ },
    { cat: 'JNDI / Reflection / ClassLoad', re: /InitialContext\.lookup|JdbcRowSetImpl|Method\.invoke|(?:^|\.)Class\.forName\b|ClassLoader\.defineClass|TemplatesImpl|URLClassLoader/ },
    { cat: 'Expression / SSTI Injection', re: /SpelExpressionParser|parseExpression|Ognl\.getValue|MVEL\.eval|ELProcessor\.eval|JexlEngine|Velocity\.evaluate|Freemarker|Template\.process|GroovyShell\.evaluate/i },
    { cat: 'SQL Injection', re: /java\.sql\.Statement\.execute|DriverManager\.getConnection|JdbcTemplate\.(?:query|execute|update)|createNativeQuery|createQuery/ },
    { cat: 'XXE / XML Parser', re: /DocumentBuilderFactory|SAXParserFactory|SAXReader\.read|SAXBuilder\.build|XMLReader\.parse|XMLInputFactory|TransformerFactory|SchemaFactory|Unmarshaller\.unmarshal/ },
    { cat: 'LDAP / XPath Injection', re: /DirContext\.search|InitialDirContext\.search|XPath\.evaluate|XPath\.compile/ },
    { cat: 'SSRF / Network', re: /java\.net\.URL\.open(?:Connection|Stream)|HttpURLConnection|HttpClient|RestTemplate|WebClient|OkHttpClient|ImageIO\.read/ },
    { cat: 'Open Redirect / CORS', re: /HttpServletResponse\.sendRedirect|setAllowedOrigins|Access-Control-Allow-Origin/ },
    { cat: 'File Read / Write / ZipSlip', re: /Files\.read|FileInputStream|FileOutputStream|ZipInputStream\.getNextEntry|JarInputStream\.getNextJarEntry|TarArchiveInputStream|FileUtils\.|File\.<init>/ },
    { cat: 'Crypto / Secrets / JWT', re: /javax\.crypto\.Cipher\.getInstance|SecretKeySpec|IvParameterSpec|MessageDigest\.getInstance|io\.jsonwebtoken\.Jwts/ },
];

const ROUTE_ANN_RE = /@(?:RequestMapping|GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|RestController|Controller|WebServlet|WebFilter|Path)\b/;
const FLAG_LITERAL_RE = /\b(?:flag|ctf|dasctf|nssctf|ciscn|qwb|hgame|actf|bjd|sctf)\{[!-~]{4,120}\}/i;

export function auditJarSinks(filePath, { includeVendor = false, limit = 80 } = {}) {
    const { abs, buf } = readArchiveBuffer(filePath);
    const routes = [];
    const sinks = [];
    const flagsAndSecrets = [];
    const notableDeps = [];

    const inspectOne = (parsed, entryName) => {
        const clsAnns = parsed.annotations.filter(a => ROUTE_ANN_RE.test(a));
        if (clsAnns.length || /HttpServlet|Filter$/.test(parsed.superClass) || parsed.interfaces.some(x => /Filter|Servlet/.test(x))) {
            const methodRoutes = parsed.methods
                .filter(m => m.annotations.some(a => ROUTE_ANN_RE.test(a)) || /^do(?:Get|Post|Put|Delete|Filter)$/.test(m.name))
                .map(m => `${m.annotations.filter(a => ROUTE_ANN_RE.test(a)).join(' ')} ${m.signature}`.trim());
            routes.push({ className: parsed.thisClass, entry: entryName, annotations: clsAnns, endpoints: methodRoutes.slice(0, 20) });
        }
        for (const ref of parsed.methodRefs) {
            for (const rule of SINK_RULES) {
                if (rule.re.test(ref)) {
                    sinks.push({ category: rule.cat, className: parsed.thisClass, entry: entryName, symbol: ref });
                    break;
                }
            }
        }
        for (const s of parsed.strings) {
            if (FLAG_LITERAL_RE.test(s)) {
                flagsAndSecrets.push({ kind: 'flag-pattern', className: parsed.thisClass, value: s.slice(0, 180) });
            }
            else if (/(?:secret|jwt|aes|des|hmac|passwd|password|apikey|private_key)/i.test(s) && s.length >= 6 && s.length <= 120) {
                flagsAndSecrets.push({ kind: 'secret-hint', className: parsed.thisClass, value: s });
            }
        }
    };

    const nativeLibs = [];
    const inspectDex = (dex, dexName) => {
        for (const c of dex.classes) {
            if (!includeVendor && isVendorEntry(c.entryPath)) continue;
            for (const m of c.methods) {
                if (m.isNative) {
                    sinks.push({ category: 'JNI / Native Method', className: c.thisClass, entry: dexName, symbol: `${c.thisClass}.${m.signature}` });
                }
            }
        }
        for (const ref of dex.methodRefs) {
            for (const rule of SINK_RULES) {
                if (rule.re.test(ref)) {
                    sinks.push({ category: rule.cat, className: dexName, entry: dexName, symbol: ref });
                    break;
                }
            }
        }
        for (const s of dex.strings) {
            if (FLAG_LITERAL_RE.test(s))
                flagsAndSecrets.push({ kind: 'flag-pattern', entry: dexName, value: s.slice(0, 180) });
            else if (/(?:secret|jwt|aes|des|hmac|passwd|password|apikey|private_key)/i.test(s) && s.length >= 6 && s.length <= 120)
                flagsAndSecrets.push({ kind: 'secret-hint', entry: dexName, value: s });
        }
    };

    if (isDexBuffer(buf)) {
        inspectDex(parseDexBuffer(buf), path.basename(abs));
        return { path: abs, routeCount: 0, routes, sinkCount: sinks.length, sinks: sinks.slice(0, limit), flagsAndSecrets: flagsAndSecrets.slice(0, 40), notableDeps };
    }
    if (buf.length >= 4 && buf.readUInt32BE(0) === 0xcafebabe) {
        inspectOne(parseClassBuffer(buf), path.basename(abs));
        return { path: abs, routes, sinks: sinks.slice(0, limit), flagsAndSecrets: flagsAndSecrets.slice(0, 40), notableDeps };
    }

    const entries = parseZipDirectory(buf);
    for (const e of entries) {
        if (/^lib\/.+\.so$/i.test(e.name)) {
            nativeLibs.push(e.name);
            continue;
        }
        if (/^classes\d*\.dex$/i.test(path.basename(e.name)) && !e.encrypted && e.uncompSize <= MAX_ENTRY_BYTES) {
            try { inspectDex(parseDexBuffer(extractZipEntry(buf, e, MAX_ENTRY_BYTES)), e.name); }
            catch { }
            continue;
        }
        if (e.name.endsWith('.jar')) {
            const jarBase = path.basename(e.name);
            const low = jarBase.toLowerCase();
            const risk = classifyJavaDepRisk(jarBase);
            let matched = false;
            for (const [needle, note] of INTERESTING_LIBS) {
                if (low.includes(needle)) {
                    notableDeps.push({ jar: jarBase, note: risk ? risk.advisory : note, ...(risk ? { severity: risk.severity } : {}) });
                    matched = true;
                    break;
                }
            }
            if (!matched && risk) {
                notableDeps.push({ jar: jarBase, note: risk.advisory, severity: risk.severity });
            }
            continue;
        }
        if (e.name.endsWith('.class')) {
            if (!includeVendor && isVendorEntry(e.name)) continue;
            if (e.encrypted || e.uncompSize > 4 * 1024 * 1024) continue;
            try {
                const parsed = parseClassBuffer(extractZipEntry(buf, e, 4 * 1024 * 1024));
                inspectOne(parsed, e.name);
            }
            catch { }
        }
        else if (/(?:application|bootstrap|xxl-job)[^/]*\.(?:ya?ml|properties)$|web\.xml$/i.test(e.name) && e.uncompSize <= 512 * 1024) {
            try {
                const text = extractZipEntry(buf, e, 512 * 1024).toString('utf8');
                for (const line of text.split(/\r?\n/)) {
                    const trimmed = line.trim();
                    if (!trimmed || trimmed.startsWith('#')) continue;
                    if (/xxl\.job\.accessToken\s*[:=]\s*(?:default_token|['"]?default_token['"]?|\s*$)/i.test(trimmed)) {
                        flagsAndSecrets.push({ kind: 'high-risk-config', entry: e.name, value: `[XXL-JOB default/empty accessToken] ${trimmed.slice(0, 160)}` });
                    }
                    else if (/exposure\.include\s*[:=]\s*['"]?\*['"]?|h2\.console\.enabled\s*[:=]\s*true/i.test(trimmed)) {
                        flagsAndSecrets.push({ kind: 'high-risk-config', entry: e.name, value: `[Spring exposure] ${trimmed.slice(0, 160)}` });
                    }
                    else if (/(?:secret|password|passwd|token|jwt|datasource|flag|key\s*[:=]|debug|actuator|management)/i.test(trimmed)) {
                        flagsAndSecrets.push({ kind: 'config', entry: e.name, value: trimmed.slice(0, 200) });
                    }
                }
            }
            catch { }
        }
        else if (/mapper\.xml$/i.test(e.name) && e.uncompSize <= 512 * 1024) {
            try {
                const text = extractZipEntry(buf, e, 512 * 1024).toString('utf8');
                const hits = [...text.matchAll(/\$\{([A-Za-z0-9_.-]{1,60})\}/g)].map(m => m[0]);
                if (hits.length) {
                    sinks.push({
                        category: 'SQL Injection (MyBatis ${})',
                        className: path.basename(e.name),
                        entry: e.name,
                        symbol: [...new Set(hits)].slice(0, 6).join(', '),
                    });
                }
            }
            catch { }
        }
    }

    // Deduplicate sinks by class+symbol
    const seen = new Set();
    const uniqSinks = sinks.filter(s => {
        const k = `${s.className}|${s.symbol}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });

    return {
        path: abs,
        routeCount: routes.length,
        routes: routes.slice(0, 40),
        sinkCount: uniqSinks.length,
        sinks: uniqSinks.slice(0, limit),
        flagsAndSecrets: flagsAndSecrets.slice(0, 40),
        notableDeps: notableDeps.slice(0, 30),
        ...(nativeLibs.length ? { nativeLibs: nativeLibs.slice(0, 30) } : {}),
    };
}

function resolveTargetClassEntry(entries, className) {
    const raw = String(className ?? '').trim().replace(/\\/g, '/');
    if (!raw) return null;
    const asPath = raw.endsWith('.class') ? raw : `${raw.replace(/\./g, '/')}.class`;
    const candidates = [
        asPath,
        `BOOT-INF/classes/${asPath}`,
        `WEB-INF/classes/${asPath}`,
    ];
    for (const c of candidates) {
        const hit = entries.find(e => e.name === c);
        if (hit) return hit;
    }
    const low = asPath.toLowerCase();
    const exactSuffix = entries.find(e => e.name.toLowerCase().endsWith('/' + low) || e.name.toLowerCase() === low);
    if (exactSuffix) return exactSuffix;
    const simple = raw.replace(/\.class$/i, '').split(/[./]/).pop().toLowerCase();
    return entries.find(e => e.name.endsWith('.class') && !isVendorEntry(e.name) && path.basename(e.name, '.class').toLowerCase() === simple)
        || entries.find(e => e.name.endsWith('.class') && path.basename(e.name, '.class').toLowerCase() === simple)
        || null;
}

function runExternalDecompiler(classFile, engine, tc) {
    if (engine === 'cfr' && tc.java && tc.cfr) {
        const r = spawnSync(tc.java, ['-jar', tc.cfr, classFile, '--silent', 'true', '--comments', 'false'], {
            encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
        });
        if (r.status === 0 && r.stdout.trim()) return { engine: 'cfr', source: r.stdout.trim() };
    }
    if ((engine === 'vineflower' || engine === 'fernflower') && tc.java && (tc.vineflower || tc.fernflower)) {
        const jar = engine === 'vineflower' ? tc.vineflower : tc.fernflower;
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-vf-'));
        try {
            const r = spawnSync(tc.java, ['-jar', jar, classFile, outDir], {
                encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
            });
            const javaFiles = fs.readdirSync(outDir).filter(f => f.endsWith('.java'));
            if (r.status === 0 && javaFiles.length) {
                return { engine, source: fs.readFileSync(path.join(outDir, javaFiles[0]), 'utf8').trim() };
            }
        }
        finally { fs.rmSync(outDir, { recursive: true, force: true }); }
    }
    if (engine === 'procyon' && tc.java && tc.procyon) {
        const r = spawnSync(tc.java, ['-jar', tc.procyon, classFile], {
            encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
        });
        if (r.status === 0 && r.stdout.trim()) return { engine: 'procyon', source: r.stdout.trim() };
    }
    if (engine === 'javap' && tc.javap) {
        const candidates = tc.allJavap?.length ? tc.allJavap : [tc.javap];
        for (const jp of candidates) {
            const r = spawnSync(jp, ['-p', '-c', '-constants', '-l', classFile], {
                encoding: 'utf8', timeout: 20_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
            });
            if (r.status === 0 && r.stdout.trim()) return { engine: 'javap', source: r.stdout.trim() };
        }
    }
    return null;
}

export function decompileClass(filePath, { className = '', engine = 'auto', saveDir = '', maxChars = 48_000 } = {}) {
    const { abs, buf } = readArchiveBuffer(filePath);
    const tc = discoverJavaToolchain();
    const order = engine && engine !== 'auto'
        ? [engine, 'builtin']
        : ['cfr', 'vineflower', 'procyon', 'fernflower', 'javap', 'builtin'];

    // Standalone Dalvik .dex file
    if (isDexBuffer(buf)) {
        const dex = parseDexBuffer(buf);
        const cls = selectDexClass(dex.classes, className);
        if (!cls) throw new Error(`Class "${className || '(app class)'}" not found in ${path.basename(abs)}.`);
        const src = clipSource(renderDexClassSource(cls), maxChars);
        const savedPath = saveDir ? writeDecompiledFile(saveDir, cls.thisClass, src) : undefined;
        return { className: cls.thisClass, engine: 'builtin-dex', javaVersion: dex.dexVersion, savedPath, source: src };
    }

    // Standalone .class file
    if (buf.length >= 4 && buf.readUInt32BE(0) === 0xcafebabe) {
        const parsed = parseClassBuffer(buf);
        for (const eng of order) {
            if (eng === 'builtin') break;
            const res = runExternalDecompiler(abs, eng, tc);
            if (res) {
                const src = clipSource(res.source, maxChars);
                const savedPath = saveDir ? writeDecompiledFile(saveDir, parsed.thisClass, src) : undefined;
                return { className: parsed.thisClass, engine: res.engine, javaVersion: parsed.javaVersion, savedPath, source: src };
            }
        }
        const src = clipSource(renderBuiltinClassSource(parsed), maxChars);
        const savedPath = saveDir ? writeDecompiledFile(saveDir, parsed.thisClass, src) : undefined;
        return {
            className: parsed.thisClass,
            engine: 'builtin',
            javaVersion: parsed.javaVersion,
            savedPath,
            note: tc.java && !tc.cfr ? 'Tip: call jar_setup_decompiler(download=true) once to install CFR (~2MB) for full Java syntax decompilation.' : undefined,
            source: src,
        };
    }

    // Archive (.jar / .war / .ear / .apk / .zip)
    const entries = parseZipDirectory(buf);
    const dexEntries = entries.filter(e => /^classes\d*\.dex$/i.test(path.basename(e.name)) && !e.encrypted && e.uncompSize <= MAX_ENTRY_BYTES);
    if (dexEntries.length && !entries.some(e => e.name.endsWith('.class'))) {
        const allDexClasses = [];
        let dexVer = 'DEX';
        for (const de of dexEntries) {
            try {
                const parsedDex = parseDexBuffer(extractZipEntry(buf, de, MAX_ENTRY_BYTES));
                dexVer = parsedDex.dexVersion;
                for (const c of parsedDex.classes) allDexClasses.push({ ...c, dexEntry: de.name });
            }
            catch { }
        }
        const cls = selectDexClass(allDexClasses, className);
        if (!cls) {
            const sample = allDexClasses.filter(c => !isVendorEntry(c.entryPath)).slice(0, 12).map(c => c.thisClass);
            throw new Error(`Class "${className || '(app class)'}" not found in APK DEX. Available app classes: ${sample.join(', ') || '(none)'}`);
        }
        const src = clipSource(renderDexClassSource(cls), maxChars);
        const savedPath = saveDir ? writeDecompiledFile(saveDir, cls.thisClass, src) : undefined;
        return { className: cls.thisClass, entry: `${cls.dexEntry}!${cls.entryPath}`, engine: 'builtin-dex', javaVersion: dexVer, savedPath, source: src };
    }
    if (!className) {
        // Pick first non-vendor class or Main-Class from manifest
        const info = inspectJar(abs, { limit: 20 });
        const mainCls = info.manifest?.['Start-Class'] || info.manifest?.['Main-Class'] || info.classes?.[0]?.className;
        if (!mainCls) throw new Error('No .class files found in archive. Specify class_name or inspect resources with jar_inspect.');
        className = mainCls;
    }
    const target = resolveTargetClassEntry(entries, className);
    if (!target) {
        const sample = entries.filter(e => e.name.endsWith('.class') && !isVendorEntry(e.name)).slice(0, 12).map(e => classEntryToDotName(e.name));
        throw new Error(`Class "${className}" not found in archive. Available app classes: ${sample.join(', ') || '(none)'}`);
    }

    const classBuf = extractZipEntry(buf, target, 8 * 1024 * 1024);
    const parsed = parseClassBuffer(classBuf);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-cls-'));
    try {
        const relNorm = normalizeClassPath(target.name) + '.class';
        const outClass = path.join(tmpDir, relNorm);
        fs.mkdirSync(path.dirname(outClass), { recursive: true });
        fs.writeFileSync(outClass, classBuf);
        // Also extract sibling inner classes (Foo$1.class, Foo$Inner.class) so CFR decompiles lambdas/inner classes cleanly
        const stem = target.name.slice(0, -6) + '$';
        for (const sib of entries) {
            if (sib.name.startsWith(stem) && sib.name.endsWith('.class') && !sib.encrypted && sib.uncompSize <= 2 * 1024 * 1024) {
                try {
                    const sibOut = path.join(tmpDir, normalizeClassPath(sib.name) + '.class');
                    fs.mkdirSync(path.dirname(sibOut), { recursive: true });
                    fs.writeFileSync(sibOut, extractZipEntry(buf, sib, 2 * 1024 * 1024));
                }
                catch { }
            }
        }
        for (const eng of order) {
            if (eng === 'builtin') break;
            const res = runExternalDecompiler(outClass, eng, tc);
            if (res) {
                const src = clipSource(res.source, maxChars);
                const savedPath = saveDir ? writeDecompiledFile(saveDir, parsed.thisClass, src) : undefined;
                return {
                    className: parsed.thisClass,
                    entry: target.name,
                    engine: res.engine,
                    javaVersion: parsed.javaVersion,
                    savedPath,
                    source: src,
                };
            }
        }
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const src = clipSource(renderBuiltinClassSource(parsed), maxChars);
    const savedPath = saveDir ? writeDecompiledFile(saveDir, parsed.thisClass, src) : undefined;
    return {
        className: parsed.thisClass,
        entry: target.name,
        engine: 'builtin',
        javaVersion: parsed.javaVersion,
        savedPath,
        note: tc.java && !tc.cfr ? 'Tip: call jar_setup_decompiler(download=true) once to install CFR (~2MB) for full Java syntax decompilation.' : undefined,
        source: src,
    };
}

function selectDexClass(classes, wanted) {
    const raw = String(wanted ?? '').trim().replace(/^L|;$/g, '').replace(/\.class$/i, '');
    if (!raw) {
        const app = classes.filter(c => !isVendorEntry(c.entryPath));
        return app.find(c => c.methods.some(m => m.isNative))
            || app.find(c => /MainActivity$/i.test(c.thisClass))
            || app[0]
            || classes[0]
            || null;
    }
    const dot = raw.replace(/\//g, '.');
    const low = dot.toLowerCase();
    const simple = dot.split('.').pop().toLowerCase();
    return classes.find(c => c.thisClass === dot)
        || classes.find(c => c.thisClass.toLowerCase() === low)
        || classes.find(c => !isVendorEntry(c.entryPath) && c.thisClass.split('.').pop().toLowerCase() === simple)
        || classes.find(c => c.thisClass.split('.').pop().toLowerCase() === simple)
        || null;
}

function clipSource(text, maxChars) {
    if (text.length <= maxChars) return text;
    return `${text.slice(0, maxChars)}\n\n// ... [truncated ${text.length - maxChars} chars]`;
}

function writeDecompiledFile(saveDir, className, source) {
    const base = path.resolve(String(saveDir));
    const safeRel = String(className || 'Decompiled').replace(/[^A-Za-z0-9_.$]/g, '_').replace(/\./g, path.sep) + '.java';
    const full = path.resolve(base, safeRel);
    if (!full.startsWith(base + path.sep) && full !== base)
        throw new Error('Refused to write outside save_dir.');
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, source, 'utf8');
    return full;
}

export async function setupDecompiler({ download = false } = {}) {
    const tc = discoverJavaToolchain();
    if (!download) {
        return {
            status: 'ready',
            ...tc,
            decompilerDir: DECOMPILER_DIR,
            hint: tc.cfr || tc.vineflower
                ? `Full Java source decompiler is ready (${tc.bestEngine}).`
                : tc.java
                    ? `JDK found (${tc.java}). Pass download=true to download standalone CFR (${CFR_VERSION}, ~2MB, MIT) into ${DECOMPILER_DIR} for full Java syntax decompilation (javap & built-in bytecode decompiler already work offline).`
                    : 'No local JDK found; built-in pure-JS JVM .class structural/bytecode decompiler, search, and sink scanner work offline immediately.',
        };
    }
    fs.mkdirSync(DECOMPILER_DIR, { recursive: true });
    const dest = path.join(DECOMPILER_DIR, CFR_FILENAME);
    if (fs.existsSync(dest)) {
        return { status: 'already-installed', path: dest, ...discoverJavaToolchain() };
    }
    const tmp = `${dest}.${process.pid}.tmp`;
    await new Promise((resolve, reject) => {
        const fetchUrl = (url, redirects = 0) => {
            if (redirects > 5) return reject(new Error('Too many redirects downloading CFR.'));
            const req = https.get(url, { timeout: 60_000 }, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    res.resume();
                    return fetchUrl(res.headers.location, redirects + 1);
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(new Error(`HTTP ${res.statusCode} downloading ${url}`));
                }
                const out = fs.createWriteStream(tmp);
                const hash = createHash('sha256');
                let bytes = 0;
                res.on('data', chunk => {
                    bytes += chunk.length;
                    if (bytes > 10 * 1024 * 1024) {
                        req.destroy(new Error('Downloaded JAR exceeds 10MB safety cap.'));
                        return;
                    }
                    hash.update(chunk);
                });
                res.pipe(out);
                out.on('finish', () => {
                    out.close(() => {
                        const digest = hash.digest('hex');
                        if (digest !== CFR_SHA256) {
                            fs.rmSync(tmp, { force: true });
                            return reject(new Error(`CFR SHA-256 mismatch: expected ${CFR_SHA256}, got ${digest}`));
                        }
                        fs.renameSync(tmp, dest);
                        resolve();
                    });
                });
                out.on('error', err => { fs.rmSync(tmp, { force: true }); reject(err); });
            });
            req.on('error', err => { fs.rmSync(tmp, { force: true }); reject(err); });
            req.on('timeout', () => req.destroy(new Error('Timed out downloading CFR.')));
        };
        fetchUrl(CFR_URL);
    });
    return { status: 'installed', path: dest, ...discoverJavaToolchain() };
}
