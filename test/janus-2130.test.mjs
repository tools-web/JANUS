import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    JAVA_AUDIT_CATEGORIES,
    discoverJdks,
    indexJavaRepository,
    queryJavaCallTrace,
} from '../src/java-audit-index.js';
import {
    buildBlindChallengePrompt,
    buildUnitAuditPrompt,
    exportJavaAuditReport,
    loadJavaAuditState,
    mergeRootCauseFindings,
    recordBlindChallenge,
    recordJavaHypothesis,
    resetJavaAuditState,
    resolveJavaGap,
    scanAndSaveJavaAudit,
    setJavaHypothesisVerdict,
    verifyEvidenceAnchor,
} from '../src/java-audit-ledger.js';
import { Agent } from '../src/agent.js';
import { auditSkills, scanSkillEntries } from '../src/skill-doctor.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'janus-2130-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function writeTree(root, files) {
    for (const [rel, body] of Object.entries(files)) {
        const full = path.join(root, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, body, 'utf8');
    }
}

function makeFixtureRepo(name = 'demo-java') {
    const dir = path.join(scratch, name);
    fs.mkdirSync(dir, { recursive: true });
    writeTree(dir, {
        'pom.xml': `<?xml version="1.0"?>
<project>
  <dependencies>
    <dependency>
      <groupId>com.alibaba</groupId>
      <artifactId>fastjson</artifactId>
      <version>1.2.68</version>
    </dependency>
    <dependency>
      <groupId>org.apache.logging.log4j</groupId>
      <artifactId>log4j-core</artifactId>
      <version>2.14.1</version>
    </dependency>
  </dependencies>
</project>
`,
        'src/main/resources/application.yml': `management:
  endpoints:
    web:
      exposure:
        include: "*"
spring:
  h2:
    console:
      enabled: true
cors:
  allowedOrigins: "*"
  allowCredentials: true
`,
        'src/main/resources/mapper/OrderMapper.xml': `<?xml version="1.0" encoding="UTF-8" ?>
<!DOCTYPE mapper PUBLIC "-//mybatis.org//DTD Mapper 3.0//EN" "http://mybatis.org/dtd/mybatis-3-mapper.dtd">
<mapper namespace="com.acme.mapper.OrderMapper">
  <select id="findSafe" resultType="map">
    SELECT * FROM orders WHERE id = #{id}
  </select>
  <select id="searchSorted" resultType="map">
    SELECT * FROM orders WHERE owner = #{owner} ORDER BY \${orderBy}
  </select>
</mapper>
`,
        'src/main/java/com/acme/mapper/OrderMapper.java': `package com.acme.mapper;
import java.util.List;
public interface OrderMapper {
    List<Object> findSafe(Long id);
    List<Object> searchSorted(String owner, String orderBy);
}
`,
        'src/main/java/com/acme/service/ExecHelper.java': `package com.acme.service;
import com.alibaba.fastjson.JSON;
public class ExecHelper {
    public Object parseBody(String raw) {
        return JSON.parseObject(raw);
    }
    public Process runCmd(String arg) throws Exception {
        return Runtime.getRuntime().exec("ping -c 1 " + arg);
    }
}
`,
        'src/main/java/com/acme/controller/OrderController.java': `package com.acme.controller;
import com.acme.mapper.OrderMapper;
import com.acme.service.ExecHelper;
import org.springframework.web.bind.annotation.*;
@RestController
@RequestMapping("/api/orders")
public class OrderController {
    private OrderMapper orderMapper;
    private ExecHelper execHelper;
    @GetMapping("/list")
    public Object list(@RequestParam String orderBy) {
        return orderMapper.searchSorted("u1", orderBy);
    }
    @PostMapping("/ping")
    public Object ping(@RequestParam String host) throws Exception {
        return execHelper.runCmd(host);
    }
}
`,
        'src/main/java/com/acme/servlet/LegacyServlet.java': `package com.acme.servlet;
import javax.servlet.annotation.WebServlet;
import javax.servlet.http.*;
@WebServlet("/legacy/run")
public class LegacyServlet extends HttpServlet {
    @Override
    protected void doGet(HttpServletRequest req, HttpServletResponse resp) throws Exception {
        doPost(req, resp);
    }
    @Override
    protected void doPost(HttpServletRequest req, HttpServletResponse resp) throws Exception {
        String cmd = req.getParameter("cmd");
        Runtime.getRuntime().exec(cmd);
    }
}
`,
        'src/main/java/com/acme/service/SafeXmlService.java': `package com.acme.service;
import javax.xml.parsers.DocumentBuilderFactory;
public class SafeXmlService {
    public DocumentBuilderFactory safeFactory() throws Exception {
        DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();
        dbf.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        return dbf;
    }
}
`,
    });
    return dir;
}

test('2.13.0 indexJavaRepository exposes 15 categories, collapses Servlet delegation, links MyBatis ${}, checks config & dep reachability', () => {
    assert.equal(JAVA_AUDIT_CATEGORIES.length, 15);
    const repo = makeFixtureRepo('repo-index');
    const idx = indexJavaRepository(repo);

    assert.equal(idx.stats.javaFiles, 5);
    assert.ok(idx.stats.collapsedDelegations >= 1, 'thin doGet -> doPost should be collapsed');

    // LegacyServlet should produce exactly one Runtime.exec unit (no 2x doGet/doPost fan-out)
    const legacyCmdUnits = idx.units.filter(u => u.category === 'cmd-injection' && u.file.endsWith('LegacyServlet.java'));
    assert.equal(legacyCmdUnits.length, 1);

    // MyBatis ${orderBy} flagged, #{id} excluded
    assert.equal(idx.mybatisUnsafe.length, 1);
    assert.equal(idx.mybatisUnsafe[0].statementId, 'searchSorted');
    assert.ok(idx.units.some(u => u.category === 'sql-injection' && u.title.includes('searchSorted')));

    // Deserialization and command injection detected
    assert.ok(idx.units.some(u => u.category === 'cmd-injection' && u.file.endsWith('ExecHelper.java')));
    assert.ok(idx.units.some(u => u.category === 'deserialization' && u.file.endsWith('ExecHelper.java')));

    // Safe XXE factory with disallow-doctype-decl annotated/downgraded
    const xxeUnits = idx.units.filter(u => u.category === 'xxe' && u.file.endsWith('SafeXmlService.java'));
    if (xxeUnits.length) {
        assert.ok(xxeUnits[0].sink.note || xxeUnits[0].severity !== 'high', 'mitigated XXE should be annotated or downgraded');
    }

    // Spring config exposures (Actuator, H2, CORS)
    const cfgUnits = idx.units.filter(u => u.category === 'spring-config-exposure');
    assert.ok(cfgUnits.length >= 2, `expected config exposure units, got ${cfgUnits.length}`);

    // Risky dependencies distinguish imported (fastjson) vs unimported (log4j-core)
    const fastjson = idx.dependencies.find(d => d.coord.includes('fastjson'));
    const log4j = idx.dependencies.find(d => d.coord.includes('log4j-core'));
    assert.ok(fastjson && fastjson.reachable === true, 'fastjson imported in ExecHelper should be reachable');
    assert.ok(log4j && log4j.reachable === false, 'unimported log4j-core should not be marked reachable');

    // Call trace resolves caller chain from runCmd up to OrderController#ping and unsafe MyBatis query
    const tr = queryJavaCallTrace(idx, 'runCmd', { depth: 3, limit: 20 });
    assert.ok(tr.matched.some(m => m.name === 'runCmd'));
    assert.ok(tr.callers.some(c => c.caller.endsWith('#ping')));
    const sqlTr = queryJavaCallTrace(idx, 'searchSorted', { depth: 3, limit: 20 });
    assert.ok(sqlTr.mybatis.some(m => m.statementId === 'searchSorted'));
});

test('2.13.0 verifyEvidenceAnchor validates verbatim quote & SHA-256 and blocks tampering and traversal', () => {
    const repo = makeFixtureRepo('repo-anchor');
    fs.writeFileSync(path.join(scratch, 'outside-secret.txt'), 'TOP_SECRET_LINE\n', 'utf8');

    const ok = verifyEvidenceAnchor(repo, {
        file: 'src/main/java/com/acme/service/ExecHelper.java',
        startLine: 7,
        endLine: 9,
        quote: 'Runtime.getRuntime().exec',
    });
    assert.equal(ok.valid, true);
    assert.match(ok.sha256, /^[0-9a-f]{64}$/);

    const okPrefix = verifyEvidenceAnchor(repo, {
        file: 'src/main/java/com/acme/service/ExecHelper.java',
        startLine: 7,
        endLine: 9,
        sha256: ok.sha256.slice(0, 12),
    });
    assert.equal(okPrefix.valid, true);

    const badQuote = verifyEvidenceAnchor(repo, {
        file: 'src/main/java/com/acme/service/ExecHelper.java',
        startLine: 7,
        endLine: 9,
        quote: 'ProcessBuilder.fabricatedCall()',
    });
    assert.equal(badQuote.valid, false);

    const badHash = verifyEvidenceAnchor(repo, {
        file: 'src/main/java/com/acme/service/ExecHelper.java',
        startLine: 7,
        endLine: 9,
        sha256: 'deadbeef0000',
    });
    assert.equal(badHash.valid, false);

    const badRange = verifyEvidenceAnchor(repo, {
        file: 'src/main/java/com/acme/service/ExecHelper.java',
        startLine: 99,
        endLine: 105,
    });
    assert.equal(badRange.valid, false);

    const traversal = verifyEvidenceAnchor(repo, {
        file: '../outside-secret.txt',
        startLine: 1,
        endLine: 1,
    });
    assert.equal(traversal.valid, false);
});

test('2.13.0 ledger enforces toolCallId/anchors, Gap confirmation gate, blind challenge, incremental reuse, root-cause merge & reports', () => {
    const repo = makeFixtureRepo('repo-ledger');
    const state1 = scanAndSaveJavaAudit(repo);
    assert.ok(state1.units.length > 0);
    const unitPrompt = buildUnitAuditPrompt(state1.units[0]);
    assert.match(unitPrompt, /SHA-256|锚点|anchor/i);

    const execRel = 'src/main/java/com/acme/service/ExecHelper.java';
    const legacyRel = 'src/main/java/com/acme/servlet/LegacyServlet.java';

    // Strict mode rejects missing toolCallId and missing anchors
    assert.throws(() => recordJavaHypothesis(repo, {
        category: 'cmd-injection',
        title: 'Missing provenance',
        anchors: [{ file: execRel, startLine: 8, endLine: 8, quote: 'Runtime.getRuntime().exec' }],
    }, { strict: true }), /toolCallId/i);
    assert.throws(() => recordJavaHypothesis(repo, {
        category: 'cmd-injection',
        title: 'Missing anchor',
        toolCallId: 'tc-0',
        anchors: [],
    }, { strict: true }));

    // Hypothesis with open gap starts as partial and CANNOT be confirmed until gap is closed
    const h1 = recordJavaHypothesis(repo, {
        category: 'cmd-injection',
        cwe: 'CWE-78',
        severity: 'critical',
        title: 'Command injection in ExecHelper <script>x</script>',
        summary: 'SUPER_BIASED_SUMMARY_100_PERCENT_CONFIDENT',
        entryRoute: 'POST /api/orders/ping',
        sinkFile: execRel,
        sinkLine: 8,
        toolCallId: 'tc-1',
        anchors: [{ file: execRel, startLine: 7, endLine: 9, quote: 'Runtime.getRuntime().exec' }],
        gaps: ['Check global auth filter for /api/orders/ping'],
    });
    assert.equal(h1.status, 'partial');
    assert.throws(() => setJavaHypothesisVerdict(repo, h1.id, 'confirmed', { reason: 'premature' }), /Gap/i);
    assert.throws(() => resolveJavaGap(repo, h1.id, 'G-1', { status: 'resolved', reason: '' }));

    // Blind challenge prompt omits subjective prose summary and cites anchor digest
    const blindPrompt = buildBlindChallengePrompt(h1);
    assert.doesNotMatch(blindPrompt, /SUPER_BIASED_SUMMARY_100_PERCENT_CONFIDENT/);
    assert.ok(blindPrompt.includes(execRel));
    assert.ok(blindPrompt.includes(h1.anchors[0].sha256.slice(0, 12)));

    // Resolve gap -> confirmation succeeds
    resolveJavaGap(repo, h1.id, 'G-1', { status: 'resolved', reason: 'Verified route is exposed without auth in demo config' });
    const confirmed = setJavaHypothesisVerdict(repo, h1.id, 'confirmed', { reason: 'Source-to-sink verified' });
    assert.equal(confirmed.status, 'confirmed');

    // Second hypothesis hitting exact same root cause merges entryRoutes
    const h2 = recordJavaHypothesis(repo, {
        category: 'cmd-injection',
        cwe: 'CWE-78',
        severity: 'high',
        title: 'Duplicate path to ExecHelper.runCmd',
        entryRoute: 'POST /api/orders/retry',
        sinkFile: execRel,
        sinkLine: 8,
        toolCallId: 'tc-2',
        anchors: [{ file: execRel, startLine: 8, endLine: 8, quote: 'Runtime.getRuntime().exec' }],
    });
    const h2Challenged = recordBlindChallenge(repo, h2.id, { verdict: 'corroborated', model: 'alt-model', notes: 'independent pass', autoConfirm: true });
    assert.equal(h2Challenged.status, 'confirmed');

    // Third hypothesis on LegacyServlet gets auto-dismissed on refuted challenge
    const h3 = recordJavaHypothesis(repo, {
        category: 'cmd-injection',
        cwe: 'CWE-78',
        severity: 'high',
        title: 'Legacy servlet exec',
        entryRoute: '/legacy/run',
        sinkFile: legacyRel,
        sinkLine: 13,
        toolCallId: 'tc-3',
        anchors: [{ file: legacyRel, startLine: 12, endLine: 14, quote: 'Runtime.getRuntime().exec(cmd)' }],
    });
    const h3Challenged = recordBlindChallenge(repo, h3.id, { verdict: 'refuted', model: 'alt-model', notes: 'unreachable route', autoDismiss: true });
    assert.equal(h3Challenged.status, 'dismissed');

    // Root-cause merge combines h1 + h2 (same category/sinkFile/sinkLine) and keeps h3 separate
    const loaded = loadJavaAuditState(repo);
    const merged = mergeRootCauseFindings(loaded.hypotheses);
    assert.equal(merged.length, 2);
    const execGroup = merged.find(g => g.sinkFile === execRel);
    assert.deepEqual(execGroup.entryRoutes.sort(), ['POST /api/orders/ping', 'POST /api/orders/retry']);
    assert.equal(execGroup.hypothesisIds.length, 2);

    // Export markdown, json, and escaped standalone html to disk
    const md = exportJavaAuditReport(loaded, 'markdown', { writeToDisk: true });
    const js = exportJavaAuditReport(loaded, 'json', { writeToDisk: true });
    const html = exportJavaAuditReport(loaded, 'html', { writeToDisk: true });
    assert.ok(fs.existsSync(md.filePath) && md.content.includes(execRel));
    assert.equal(JSON.parse(js.content).mergedFindings.length, 2);
    assert.ok(fs.existsSync(html.filePath));
    assert.doesNotMatch(html.content, /<script>x<\/script>/);
    assert.match(html.content, /&lt;script&gt;x&lt;\/script&gt;/);

    // Incremental re-scan reuses ExecHelper hypotheses and invalidates modified LegacyServlet hypothesis
    const legacyFull = path.join(repo, legacyRel);
    fs.appendFileSync(legacyFull, '\n// modified\n', 'utf8');
    const state2 = scanAndSaveJavaAudit(repo, { incremental: true });
    assert.equal(state2.incremental.reusedHypotheses, 2);
    assert.equal(state2.incremental.invalidatedHypotheses, 1);
    assert.equal(state2.incremental.changed, 1);

    assert.deepEqual(resetJavaAuditState(repo), { ok: true });
    assert.equal(loadJavaAuditState(repo), null);
});

test('2.13.0 Agent emits one-shot 80% soft budget wind-down system-reminder without repeating', async () => {
    const warnings = [];
    const seenMessages = [];
    const makeUi = (warnBucket) => new Proxy({ warn(m) { warnBucket.push(String(m)); } }, {
        get(target, prop) {
            return prop in target ? target[prop] : () => {};
        },
    });
    const noopUi = makeUi(warnings);
    let turn = 0;
    const echoTool = {
        name: 'noop_probe',
        description: 'noop',
        input: { type: 'object', properties: {} },
        run: async () => 'ok',
    };
    const agent = new Agent({
        provider: {
            r: { name: 'p', type: 'openai', model: 'm-test', contextWindow: 128_000 },
            call: async ({ messages }) => {
                turn++;
                seenMessages.push(JSON.parse(JSON.stringify(messages)));
                if (turn <= 2) {
                    return {
                        content: [{ type: 'tool_use', id: `c-${turn}`, name: 'noop_probe', input: {} }],
                        usage: { input: 420, output: 10, cacheRead: 0, cacheWrite: 0 }, // turn 1 -> 430 (43%), turn 2 -> 860 (86%)
                        stop: 'tool_use',
                    };
                }
                return {
                    content: [{ type: 'text', text: 'wrapped up findings' }],
                    usage: { input: 40, output: 10, cacheRead: 0, cacheWrite: 0 },
                    stop: 'end_turn',
                };
            },
        },
        tools: [echoTool],
        system: 'S',
        cwd: scratch,
        ui: noopUi,
        mode: 'yolo',
        budget: () => ({ tokens: 1000 }),
    });
    await agent.send('audit');
    assert.equal(turn, 3);
    assert.equal(warnings.filter(w => w.includes('80%')).length, 1, '80% wind-down warning should trigger exactly once');
    const windDownMsgs = agent.messages.filter(m =>
        Array.isArray(m.content) && m.content.some(b => typeof b.text === 'string' && b.text.includes('[Budget Wind-Down')),
    );
    assert.equal(windDownMsgs.length, 1);

    // Subsequent call staying between 80% and 100% must not emit a duplicate reminder
    await agent.send('one more quick summary');
    assert.equal(warnings.filter(w => w.includes('80%')).length, 1);

    // Session without budget never triggers wind-down
    const noBudgetWarnings = [];
    const plain = new Agent({
        provider: {
            r: { name: 'p', type: 'openai', model: 'm-test', contextWindow: 128_000 },
            call: async () => ({ content: [{ type: 'text', text: 'done' }], usage: { input: 950, output: 20, cacheRead: 0, cacheWrite: 0 }, stop: 'end_turn' }),
        },
        tools: [],
        system: 'S',
        cwd: scratch,
        ui: makeUi(noBudgetWarnings),
        mode: 'yolo',
    });
    await plain.send('hello');
    assert.equal(noBudgetWarnings.filter(w => w.includes('80%')).length, 0);
});

test('2.13.0 discoverJdks parses fake JDK release file and bundled java-whitebox-audit skill passes skill-doctor cleanly', () => {
    const fakeRoot = path.join(scratch, 'jdks');
    const fakeJdk = path.join(fakeRoot, 'temurin-21-jdk');
    fs.mkdirSync(path.join(fakeJdk, 'bin'), { recursive: true });
    const javaBin = process.platform === 'win32' ? 'java.exe' : 'java';
    const javapBin = process.platform === 'win32' ? 'javap.exe' : 'javap';
    fs.writeFileSync(path.join(fakeJdk, 'bin', javaBin), '', 'utf8');
    fs.writeFileSync(path.join(fakeJdk, 'bin', javapBin), '', 'utf8');
    fs.writeFileSync(path.join(fakeJdk, 'release'), 'IMPLEMENTOR="Eclipse Adoptium"\nJAVA_VERSION="21.0.5"\n', 'utf8');

    const jdks = discoverJdks({ extraDirs: [fakeRoot] });
    const hit = jdks.find(j => path.resolve(j.home) === path.resolve(fakeJdk));
    assert.ok(hit, 'expected fake JDK to be discovered');
    assert.equal(hit.version, '21.0.5');
    assert.equal(hit.major, 21);
    assert.equal(hit.vendor, 'Eclipse Adoptium');
    assert.equal(hit.hasJavap, true);

    const skillPath = path.join(APP_ROOT, 'skills', 'java-whitebox-audit', 'SKILL.md');
    assert.ok(fs.existsSync(skillPath));
    const report = auditSkills([{ name: 'java-whitebox-audit', source: 'builtin', path: skillPath }]);
    assert.equal(report.counts.errors, 0, JSON.stringify(report.issues));
    assert.equal(report.counts.warnings, 0, JSON.stringify(report.issues));

    // Also ensure full repo scan stays at 0 errors
    const full = auditSkills(scanSkillEntries(APP_ROOT));
    assert.equal(full.counts.errors, 0, JSON.stringify(full.issues.filter(i => i.level === 'error')));
});
