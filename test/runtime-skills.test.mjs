import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdtempDisposableSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const fixture = mkdtempDisposableSync(join(tmpdir(), 'janus-skill-index-'));
const home = process.env.SOLO_HOME = fixture.path;
process.env.SOLO_NO_AUDIT = '1';
test.after(() => fixture.remove());
const { createSkillImporter } = await import('../src/skillinstall.js');
const { expandSkillInvocation } = await import('../src/prompt.js');
const { createRuntime } = await import('../src/runtime.js');
const input = 'https://github.com/demo/workshop/tree/main/skills';
const sha = 'a'.repeat(40);
const manifest = (name, manual = true) =>
    `---\nname: ${name}\ndescription: workshop ${name}\ndisable-model-invocation: ${manual}\n---\nVerify the example locally.`;

function workshop(t, sameName = false) {
    const dest = mkdtempSync(join(home, 'target-')), requests = [];
    const blob = (path, mode = '100644') => ({ type: 'blob', path, mode, size: 120 });
    const tree = [
        ...Array.from({ length: 59 }, (_, i) => blob(`skills/lesson-${i}/SKILL.md`)),
        blob('skills/lesson-1/run', '100755'), blob('skills/lesson-2/nested/SKILL.md'),
        blob('skills/heavy/SKILL.md'), ...Array.from({ length: 300 }, (_, i) => blob('skills/heavy/' + i)),
        blob('examples/ignore/SKILL.md'),
    ];
    t.mock.method(globalThis, 'fetch', async url => {
        if (url.endsWith('/commits/main')) return Response.json({ sha });
        if (url.endsWith('/git/trees/' + sha + '?recursive=1')) return Response.json({ tree });
        const prefix = 'https://raw.githubusercontent.com/demo/workshop/' + sha + '/skills/';
        assert.ok(url.startsWith(prefix));
        const name = url.slice(prefix.length);
        requests.push(name);
        return new Response(name.endsWith('/run') ? 'inert text' : manifest(sameName ? 'duplicate' : name.split('/')[0]));
    });
    return { dest, requests };
}

test('browse 60 skills and install one without downloading siblings or rereading the preview', async t => {
    const { dest, requests } = workshop(t);
    const importer = createSkillImporter(dest);
    const catalog = await importer.browse(input);
    assert.equal(catalog.entries.length, 60);
    assert.equal(catalog.commitSha, sha);
    assert.ok(catalog.entries.find(s => s.dir === 'skills/heavy').blocked);
    assert.deepEqual(requests, []);
    const review = await importer.preview(catalog.id, ['skills/lesson-1']);
    assert.equal(review.skills[0].manualOnly, true);
    assert.deepEqual(review.skills[0].scriptPaths, ['run']);
    assert.deepEqual(requests, ['lesson-1/SKILL.md']);
    assert.deepEqual(readdirSync(dest), []);
    const [result] = await importer.install(review.id);
    assert.equal(result.commit, sha);
    assert.equal(readFileSync(join(dest, 'lesson-1', 'run'), 'utf8'), 'inert text');
    assert.deepEqual(readdirSync(dest), ['lesson-1']);
    assert.deepEqual(requests, ['lesson-1/SKILL.md', 'lesson-1/run']);
    await assert.rejects(importer.install(review.id));
});

test('invalid, oversized, repeated and outside choices cannot start a download', async t => {
    const { dest, requests } = workshop(t);
    const importer = createSkillImporter(dest);
    const { id, entries } = await importer.browse(input);
    for (const dirs of [[], ['skills/heavy'], ['skills/lesson-1', 'skills/lesson-1'], ['examples/ignore'],
        entries.slice(0, 51).map(x => x.dir)])
        await assert.rejects(importer.preview(id, dirs));
    assert.deepEqual(requests, []);
    assert.deepEqual(readdirSync(dest), []);
});

test('rejects duplicate install names and superseded reviews before writing files', async t => {
    const { dest } = workshop(t, true);
    const importer = createSkillImporter(dest);
    const { id } = await importer.browse(input);
    await assert.rejects(importer.preview(id, ['skills/lesson-3', 'skills/lesson-4']));
    const review = await importer.preview(id, ['skills/lesson-3']);
    await importer.browse(input);
    await assert.rejects(importer.install(review.id));
    assert.deepEqual(readdirSync(dest), []);
});

test('a new local skill appearing after review is preserved', async t => {
    const { dest } = workshop(t);
    const importer = createSkillImporter(dest);
    const { id } = await importer.browse(input);
    const review = await importer.preview(id, ['skills/lesson-7']);
    const local = join(dest, 'lesson-7');
    mkdirSync(local);
    writeFileSync(join(local, 'notes'), 'still here');
    await assert.rejects(importer.install(review.id));
    assert.equal(readFileSync(join(local, 'notes'), 'utf8'), 'still here');
    assert.equal(existsSync(join(local, 'SKILL.md')), false);
});

test('manual skills stay available by user command but out of model prompts and tools on load and refresh', async () => {
    const cwd = mkdtempSync(join(home, 'project-')), name = 'only-when-invoked';
    const dir = join(cwd, '.solo', 'skills', name);
    mkdirSync(dir, { recursive: true });
    const write = manual => writeFileSync(join(dir, 'SKILL.md'), manifest(name, manual));
    write(true);
    const cfg = { provider: 'offline', workDomain: 'coding', providers: {
        offline: { type: 'openai', model: 'demo', baseURL: 'http://127.0.0.1:1/v1' },
    } };
    const rt = await createRuntime({ cwd, cfg, providerName: cfg.provider, mode: 'ask', mcpClients: [], ui: new Proxy({}, { get: () => () => {} }) });
    for (const [i, manual] of [true, false, true].entries()) {
        if (i) { write(manual); rt.reloadSkills(); }
        assert.match(expandSkillInvocation('/' + name, rt.skills).text, /Verify the example locally/);
        assert.equal(rt.agent.system.includes(name), !manual);
        const tool = rt.tools.find(x => x.name === 'Skill');
        assert.equal(tool.schema.properties.skill.enum.includes(name), !manual);
        if (manual) await assert.rejects(tool.run({ skill: name }));
        else assert.match((await tool.run({ skill: name })).content, /Verify the example locally/);
    }
});
