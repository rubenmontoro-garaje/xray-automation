import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseArgs, slug, scenariosOf, buildImport, tagFeatureText, adfToText,
  scenarioResults, suggest, buildResults, buildReport,
} from '../lib/xray.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'lib/xray.mjs');

const FEATURE = `# language: en
@REQ_IWA-12 @login
Feature: Acceso

  Background:
    Given que estoy en la página de acceso

  @id:IWA-12-ok @smoke
  Scenario: Acceso correcto
    When entro con "ana"
    Then veo "Hola"

  Scenario Outline: Campos vacíos
    When entro con "<usuario>"
    Then veo "<mensaje>"

    @datos
    Examples:
      | usuario | mensaje |
      |         | Falta   |

  @id:IWA-12-ya @TEST_IWA-99
  Scenario: Ya importado
    Then veo "algo"
`;

test('parseArgs admite valores, flags e iguales', () => {
  assert.deepEqual(parseArgs(['cmd', '--a', '1', '--b', '--c=x', '--set', 'p=1', '--set', 'q=2']),
    { _: ['cmd'], a: '1', b: true, c: 'x', set: ['p=1', 'q=2'] });
});

test('slug quita acentos y símbolos', () => {
  assert.equal(slug('Campos vacíos / ¿Sí?'), 'campos-vacios-si');
});

test('scenariosOf extrae ids, claves, etiquetas y pasos con Background', () => {
  const [ok, outline, done] = scenariosOf(FEATURE, 'features/IWA-12-acceso.feature');
  assert.equal(ok.id, 'IWA-12-ok');
  assert.equal(ok.label, 'xa-iwa-12-ok');
  assert.deepEqual(ok.reqKeys, ['IWA-12']);
  assert.deepEqual(ok.labels, ['login', 'smoke']);
  assert.equal(ok.gherkin, 'Given que estoy en la página de acceso\nWhen entro con "ana"\nThen veo "Hola"');
  assert.equal(outline.id, 'iwa-12-acceso-campos-vacios');
  assert.equal(outline.outline, true);
  assert.match(outline.gherkin, /Then veo "<mensaje>"\n\n@datos\nExamples:\n  \| usuario \| mensaje \|\n  \|         \| Falta   \|$/);
  assert.equal(done.testKey, 'IWA-99');
});

test('buildImport genera el formato del Test Case Importer', () => {
  const [ok] = scenariosOf(FEATURE, 'f.feature');
  assert.deepEqual(buildImport([ok], { project: 'IWA', folder: 'Web/Acceso' }), [{
    testtype: 'Cucumber',
    fields: { summary: 'Acceso correcto', project: { key: 'IWA' }, labels: ['xa-iwa-12-ok', 'login', 'smoke'] },
    gherkin_def: ok.gherkin,
    update: { issuelinks: [{ add: { type: { name: 'Test' }, outwardIssue: { key: 'IWA-12' } } }] },
    xray_test_repository_folder: 'Web/Acceso',
  }]);
});

test('tagFeatureText añade @TEST_ una sola vez, con o sin línea de tags', () => {
  const mapping = { 'IWA-12-ok': 'IWA-100', 'f-campos-vacios': 'IWA-101', 'IWA-12-ya': 'IWA-102' };
  const res = tagFeatureText(FEATURE, 'f.feature', mapping);
  assert.deepEqual(res.tagged.map((t) => t.testKey), ['IWA-100', 'IWA-101']);
  assert.match(res.text, /  @id:IWA-12-ok @smoke @TEST_IWA-100\n  Scenario: Acceso correcto/);
  assert.match(res.text, /\n  @TEST_IWA-101\n  Scenario Outline: Campos vacíos/);
  assert.match(res.text, /@id:IWA-12-ya @TEST_IWA-99\n/);
  assert.deepEqual(tagFeatureText(res.text, 'f.feature', mapping).tagged, []);
  assert.deepEqual(scenariosOf(res.text, 'f.feature').map((s) => s.testKey), ['IWA-100', 'IWA-101', 'IWA-99']);
});

test('adfToText convierte párrafos, listas y enlaces', () => {
  const adf = { type: 'doc', content: [
    { type: 'heading', content: [{ type: 'text', text: 'Criterios' }] },
    { type: 'bulletList', content: [
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Uno' }] }] },
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Dos' }, { type: 'hardBreak' }, { type: 'inlineCard', attrs: { url: 'https://x' } }] }] },
    ] },
  ] };
  assert.equal(adfToText(adf), 'Criterios\n- Uno\n- Dos\nhttps://x\n');
  assert.equal(adfToText('texto plano'), 'texto plano');
  assert.equal(adfToText(null), '');
});

const step = (status, extra = {}) => ({ keyword: 'Then ', name: 'paso', result: { status, ...extra } });
const el = (tags, steps, line = 1) => ({ type: 'scenario', name: 'Escenario', line, tags: tags.map((name) => ({ name })), steps });
const png = { mime_type: 'image/png', data: 'aGk=' };
const CUCUMBER = [{
  uri: 'features/a.feature', name: 'Acceso', tags: [{ name: '@REQ_IWA-12' }],
  elements: [
    { type: 'background', name: '', steps: [step('passed')] },
    el(['@TEST_IWA-1'], [step('passed')]),
    el(['@TEST_IWA-2'], [step('failed', { error_message: '\u001b[31mError: expect(locator).toHaveText(expected) failed\nExpected: "a"\nReceived: "b"' }), { keyword: 'After', hidden: true, result: { status: 'passed' }, embeddings: [png, { mime_type: 'text/markdown', data: 'eA==' }] }]),
    el(['@TEST_IWA-3'], [step('failed', { error_message: 'TimeoutError: locator.click: Timeout 3000ms exceeded.' }), step('skipped')]),
    el(['@TEST_IWA-4'], [step('passed')], 10),
    el(['@TEST_IWA-4'], [step('failed', { error_message: 'Error: expect(received).toBe(expected)' })], 11),
    el(['@id:sin-clave'], [step('undefined')]),
  ],
}];

test('scenarioResults agrupa por test y calcula el estado', () => {
  const rows = scenarioResults(CUCUMBER);
  assert.deepEqual(rows.map((r) => [r.ref, r.rawStatus, r.runs.length]),
    [['IWA-1', 'passed', 1], ['IWA-2', 'failed', 1], ['IWA-3', 'failed', 1], ['IWA-4', 'failed', 2], ['sin-clave', 'undefined', 1]]);
  assert.deepEqual(rows[0].reqKeys, ['IWA-12']);
  assert.equal(rows[1].runs[0].images.length, 1);
  assert.ok(!rows[1].runs[0].error.includes('\u001b'));
});

test('suggest distingue fallo de producto, fallo de test y reintento inestable', () => {
  const rows = scenarioResults(CUCUMBER);
  assert.deepEqual(rows.map((r) => suggest(r).verdict), ['passed', 'failed', 'ambiguous', 'failed', 'ambiguous']);
  assert.equal(suggest(rows[1], { rawStatus: 'passed' }).verdict, 'ambiguous');
});

const withVerdicts = () => {
  const v = { 'IWA-1': ['passed', ''], 'IWA-2': ['failed', 'Texto distinto'], 'IWA-3': ['ambiguous', 'Timeout'], 'IWA-4': ['failed', 'Una fila falla'], 'sin-clave': ['ambiguous', 'Paso sin definir'] };
  return scenarioResults(CUCUMBER).map((r) => ({ ...r, verdict: v[r.ref][0], reason: v[r.ref][1] }));
};

test('buildResults genera Xray JSON con estados, comentarios y evidencias', () => {
  const json = buildResults(withVerdicts());
  assert.deepEqual(json.tests.map((t) => [t.testKey, t.status]), [['IWA-1', 'PASSED'], ['IWA-2', 'FAILED'], ['IWA-3', 'TODO'], ['IWA-4', 'FAILED']]);
  assert.equal(json.tests[0].comment, undefined);
  assert.deepEqual(json.tests[1].evidence, [{ data: 'aGk=', filename: 'IWA-2-1.png', contentType: 'image/png' }]);
  assert.equal(json.tests[2].comment, 'Requiere revisión manual: Timeout');
  const omit = buildResults(withVerdicts(), { ambiguous: 'omit', maxEvidence: 0, testExec: 'IWA-50' });
  assert.equal(omit.testExecutionKey, 'IWA-50');
  assert.deepEqual(omit.tests.map((t) => t.testKey), ['IWA-1', 'IWA-2', 'IWA-4']);
  assert.equal(omit.tests[1].evidence, undefined);
});

test('buildReport incluye resumen, enlaces y secciones', () => {
  const md = buildReport(withVerdicts(), { jiraBase: 'https://x.atlassian.net', evidence: { 'IWA-2': ['evidencias/a.png'] } });
  assert.match(md, /\| 5 \| 1 \| 2 \| 2 \|/);
  assert.match(md, /\[IWA-2\]\(https:\/\/x\.atlassian\.net\/browse\/IWA-2\)/);
  assert.match(md, /## Fallos/);
  assert.match(md, /## Necesitan revisión manual/);
  assert.match(md, /## Sin enlazar a Xray/);
  assert.match(md, /!\[Evidencia\]\(evidencias\/a\.png\)/);
});

// ───── CLI de extremo a extremo, sin red ─────

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-automation-'));
  fs.mkdirSync(path.join(dir, 'features'));
  fs.mkdirSync(path.join(dir, 'reports'));
  fs.writeFileSync(path.join(dir, 'features/IWA-12-acceso.feature'), FEATURE);
  fs.writeFileSync(path.join(dir, 'xray.config.json'), JSON.stringify({ projectKey: 'IWA' }));
  fs.writeFileSync(path.join(dir, 'reports/cucumber.json'), JSON.stringify(CUCUMBER));
  return dir;
}
const env = { ...process.env, JIRA_BASE_URL: '', JIRA_EMAIL: '', JIRA_API_TOKEN: '' };
const run = (cwd, ...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' }));

test('CLI: build-import + tag-features con el fichero del importador', () => {
  const dir = project();
  const out = run(dir, 'build-import');
  assert.equal(out.total, 2);
  assert.deepEqual(out.skippedAlreadyLinked, [{ id: 'IWA-12-ya', testKey: 'IWA-99' }]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, out.files[0].file), 'utf8')).length, 2);
  fs.writeFileSync(path.join(dir, 'res.json'), JSON.stringify({ result: { issues: [{ elementNumber: 1, key: 'IWA-201' }, { elementNumber: 0, key: 'IWA-200' }] } }));
  const dry = run(dir, 'tag-features', '--results', 'res.json', '--dry-run');
  assert.equal(dry.tagged.length, 2);
  assert.equal(fs.readFileSync(path.join(dir, 'features/IWA-12-acceso.feature'), 'utf8'), FEATURE);
  const tagged = run(dir, 'tag-features', '--results', 'res.json');
  assert.deepEqual(tagged.tagged.map((t) => [t.id, t.testKey]), [['IWA-12-ok', 'IWA-200'], ['iwa-12-acceso-campos-vacios', 'IWA-201']]);
  assert.deepEqual(tagged.stillUnlinked, []);
  assert.equal(run(dir, 'build-import').total, 0);
});

test('CLI: check sin credenciales no hace llamadas y no falla', () => {
  const out = run(project(), 'check');
  assert.equal(out.access, 'sin-claves');
  assert.equal(out.jira.configured, false);
});

test('CLI: summarize → build-results → report, con validación de veredictos', () => {
  const dir = project();
  const sum = run(dir, 'summarize');
  assert.equal(sum.total, 5);
  const vfile = path.join(dir, 'reports/verdicts.json');
  const bad = spawnSync(process.execPath, [cli, 'build-results'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /falta "verdict"/);

  const data = JSON.parse(fs.readFileSync(vfile, 'utf8'));
  for (const v of data.verdicts) { v.verdict = 'passed'; }
  fs.writeFileSync(vfile, JSON.stringify(data));
  const lie = spawnSync(process.execPath, [cli, 'build-results'], { cwd: dir, env, encoding: 'utf8' });
  assert.match(lie.stderr, /IWA-2: no puede ser "passed"/);

  for (const v of data.verdicts) { v.verdict = v.suggestion; v.reason = v.suggestion === 'passed' ? '' : 'motivo'; }
  fs.writeFileSync(vfile, JSON.stringify(data));
  const res = run(dir, 'build-results');
  assert.deepEqual(res.statuses, { PASSED: 1, FAILED: 2, TODO: 1 });
  assert.deepEqual(res.unlinked, ['sin-clave']);
  const rep = run(dir, 'report', '--out-dir', 'reports/r');
  assert.deepEqual([rep.passed, rep.failed, rep.ambiguous], [1, 2, 2]);
  assert.ok(fs.existsSync(path.join(dir, 'reports/r/informe.md')));
  assert.ok(fs.existsSync(path.join(dir, 'reports/r/evidencias/iwa-2-1.png')));

  fs.writeFileSync(path.join(dir, 'reports/cucumber.json'), JSON.stringify(CUCUMBER) + '\n');
  const stale = spawnSync(process.execPath, [cli, 'build-results'], { cwd: dir, env, encoding: 'utf8' });
  assert.match(stale.stderr, /no corresponde/);
});

test('las copias de las skills coinciden con lib/xray.mjs', () => {
  const r = spawnSync(process.execPath, [path.join(root, 'tools/sync-scripts.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

// ───── Lecturas a Jira con fetch simulado ─────

test('stories y tag-features --jql solo hacen lecturas y usan Basic auth', async () => {
  const { main } = await import('../lib/xray.mjs');
  const dir = project();
  const calls = [];
  const saved = { cwd: process.cwd(), fetch: globalThis.fetch, log: console.log, env: { ...process.env } };
  const printed = [];
  const adf = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Como usuario quiero entrar' }] }] };
  globalThis.fetch = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), method: init.method, auth: init.headers.Authorization, body });
    let data;
    if (String(url).includes('/rest/agile/1.0/board?name=')) data = { values: [{ id: 7, name: 'Web' }] };
    else if (String(url).includes('/rest/agile/1.0/board/7/issue')) data = { total: 2, issues: [{ key: 'IWA-12' }, { key: 'IWA-13' }] };
    else if (body.jql.startsWith('key in')) data = { issues: [
      { key: 'IWA-12', fields: { summary: 'Acceso', description: adf, issuetype: { name: 'Historia' }, status: { name: 'Listo' }, labels: [] } },
      { key: 'IWA-13', fields: { summary: 'Un bug', description: null, issuetype: { name: 'Bug' }, status: { name: 'Listo' }, labels: [] } },
    ] };
    else data = { issues: [{ key: 'IWA-300', fields: { labels: ['xa-iwa-12-ok', 'login'] } }] };
    return { ok: true, status: 200, text: async () => JSON.stringify(data) };
  };
  console.log = (s) => printed.push(s);
  Object.assign(process.env, { JIRA_BASE_URL: 'https://x.atlassian.net/', JIRA_EMAIL: 'a@b.c', JIRA_API_TOKEN: 'secreto' });
  process.chdir(dir);
  try {
    assert.equal(await main(['stories', '--board', 'Web']), 0);
    assert.deepEqual(JSON.parse(printed.pop()), [{ key: 'IWA-12', type: 'Historia', status: 'Listo', summary: 'Acceso', description: 'Como usuario quiero entrar', labels: [], url: 'https://x.atlassian.net/browse/IWA-12' }]);
    assert.equal(await main(['tag-features', '--jql']), 0);
    const out = JSON.parse(printed.pop());
    assert.deepEqual(out.tagged.map((t) => [t.id, t.testKey]), [['IWA-12-ok', 'IWA-300']]);
    assert.deepEqual(out.stillUnlinked, ['iwa-12-acceso-campos-vacios']);
  } finally {
    process.chdir(saved.cwd); globalThis.fetch = saved.fetch; console.log = saved.log;
    for (const k of ['JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN']) { if (saved.env[k] === undefined) delete process.env[k]; else process.env[k] = saved.env[k]; }
  }
  assert.ok(calls.length >= 4);
  assert.ok(calls.every((c) => c.auth === 'Basic ' + Buffer.from('a@b.c:secreto').toString('base64')));
  assert.ok(calls.every((c) => c.method === 'GET' || c.url.endsWith('/rest/api/3/search/jql')), 'solo GET o búsquedas JQL');
  assert.ok(!printed.join('').includes('secreto'));
});

test('CLI: build-import --format csv y errores del importador en tag-features', () => {
  const dir = project();
  const out = run(dir, 'build-import', '--format', 'csv');
  assert.equal(out.format, 'csv');
  const csv = fs.readFileSync(path.join(dir, out.files[0].file), 'utf8');
  assert.ok(csv.startsWith('Summary,Test Type,Gherkin definition,Label\r\n"Acceso correcto",Cucumber,"Given que estoy en la página de acceso\nWhen entro con ""ana""'));
  assert.ok(!csv.includes('IWA-12,') && csv.includes('"xa-iwa-12-ok"'));
  fs.writeFileSync(path.join(dir, 'res.json'), JSON.stringify({ errors: [{ elementNumber: 0, errors: { customfield_1: 'Select a valid option' } }], issues: [], warnings: [] }));
  const bad = spawnSync(process.execPath, [cli, 'tag-features', '--results', 'res.json'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /no creó ningún Test[\s\S]*Select a valid option/);
});

test('verify-import detecta enlaces que faltan y link-requirements solo escribe con --apply', async () => {
  const { main } = await import('../lib/xray.mjs');
  const dir = project();
  fs.writeFileSync(path.join(dir, 'xray.config.json'), JSON.stringify({ projectKey: 'IWA', linkType: '[Xray] Test' }));
  const posts = [];
  const links = [];
  const saved = { cwd: process.cwd(), fetch: globalThis.fetch, log: console.log, env: { ...process.env } };
  const printed = [];
  globalThis.fetch = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null;
    if (String(url).endsWith('/rest/api/3/issueLink')) { posts.push(body); links.push({ outwardIssue: { key: body.outwardIssue.key } }); return { ok: true, status: 201, text: async () => '' }; }
    const data = { issues: [{ key: 'IWA-99', fields: { summary: 'Ya importado', labels: ['xa-iwa-12-ya'], issuelinks: links } }] };
    return { ok: true, status: 200, text: async () => JSON.stringify(data) };
  };
  console.log = (s) => printed.push(s);
  Object.assign(process.env, { JIRA_BASE_URL: 'https://x.atlassian.net', JIRA_EMAIL: 'a@b.c', JIRA_API_TOKEN: 't' });
  process.chdir(dir);
  try {
    assert.equal(await main(['verify-import']), 0);
    const v = JSON.parse(printed.pop());
    assert.deepEqual([v.checked, v.ok, v.missingLinks], [1, 0, [{ testKey: 'IWA-99', reqKey: 'IWA-12' }]]);
    assert.equal(await main(['link-requirements']), 0);
    assert.deepEqual(JSON.parse(printed.pop()).wouldCreate, [{ testKey: 'IWA-99', reqKey: 'IWA-12' }]);
    assert.equal(posts.length, 0, 'sin --apply no se escribe');
    assert.equal(await main(['link-requirements', '--apply']), 0);
    const applied = JSON.parse(printed.pop());
    assert.deepEqual(posts, [{ type: { name: '[Xray] Test' }, inwardIssue: { key: 'IWA-99' }, outwardIssue: { key: 'IWA-12' } }]);
    assert.deepEqual(applied.stillMissing, []);
  } finally {
    process.chdir(saved.cwd); globalThis.fetch = saved.fetch; console.log = saved.log;
    for (const k of ['JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN']) { if (saved.env[k] === undefined) delete process.env[k]; else process.env[k] = saved.env[k]; }
  }
});

test('CLI: open resuelve el informe HTML y falla si no existe', () => {
  const dir = project();
  const missing = spawnSync(process.execPath, [cli, 'open', '--dry-run'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(missing.status, 1);
  fs.mkdirSync(path.join(dir, 'reports/html'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'reports/html/index.html'), '<html></html>');
  const out = run(dir, 'open', '--dry-run');
  assert.equal(out.opened, false);
  assert.ok(out.url.startsWith('file://') && out.url.endsWith('/reports/html/index.html'));
});

test('CLI: review enseña los test cases y solo deja aprobar lo que se ha enseñado', () => {
  const dir = project();
  const cmd = (...a) => spawnSync(process.execPath, [cli, ...a], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(cmd('review', '--approved').status, 1, 'no se puede aprobar sin enseñar antes');
  const shown = run(dir, 'review', '--no-open');
  assert.equal(shown.approved, false);
  assert.equal(shown.list.length, shown.testCases);
  const html = fs.readFileSync(shown.file, 'utf8');
  for (const s of shown.list) assert.ok(html.includes(s.name.replace(/&/g, '&amp;').replace(/</g, '&lt;')), s.name);
  assert.deepEqual(run(dir, 'review', '--status'), { testCases: shown.testCases, features: 1, shown: true, approved: false });
  assert.equal(run(dir, 'review', '--approved').approved, true);

  // Añadir @TEST_ no invalida la aprobación; cambiar el contenido sí.
  const file = path.join(dir, 'features/IWA-12-acceso.feature');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/(@id:\S+)/, '$1 @TEST_IWA-900'));
  assert.equal(run(dir, 'review', '--status').approved, true);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/Then /, 'Then de verdad '));
  assert.deepEqual(run(dir, 'review', '--status'), { testCases: shown.testCases, features: 1, shown: false, approved: false });
  assert.equal(cmd('review', '--approved').status, 1);
});

test('review-gate.ts calcula la misma huella que la CLI', async () => {
  const { featuresHash } = await import('../lib/xray.mjs');
  const gate = fs.readFileSync(path.join(root, 'skills/xray-run-tests/templates/review-gate.ts'), 'utf8');
  for (const piece of [".replace(/\\r\\n/g, '\\n').replace(/[ \\t]*@TEST_\\S+/g, '')", ".sort((a, b) => (a[0] < b[0] ? -1 : 1))", "createHash('sha256').update(JSON.stringify(files)).digest('hex')"]) {
    assert.ok(gate.includes(piece), `review-gate.ts ya no contiene: ${piece}`);
  }
  const dir = project();
  assert.match(featuresHash(path.join(dir, 'features')), /^[0-9a-f]{64}$/);
});

test('check-requirements.sh: informa por skill y exige el nombre de la skill', () => {
  const sh = path.join(root, 'lib/check-requirements.sh');
  const dir = project();
  const exec = (...a) => spawnSync('bash', [sh, ...a], { cwd: dir, encoding: 'utf8' });
  assert.equal(exec().status, 2);
  for (const skill of ['generate', 'run']) {
    const r = exec(skill);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^OK {5}Node\.js v\d+/m);
    assert.match(r.stdout, /^OK {5}Proyecto de QA: xray\.config\.json/m);
    assert.match(r.stdout, /^AVISO {2}@playwright\/test sin instalar/m);
    assert.match(r.stdout, /RESULTADO: listo\n$/);
    for (const line of r.stdout.trim().split('\n')) assert.match(line, /^(OK {5}|AVISO {2}|FALTA {2}|RESULTADO: )/);
  }
  assert.match(exec('run').stdout, /playwright-bdd sin instalar/);
  assert.doesNotMatch(exec('generate').stdout, /playwright-bdd/);
  // Sin Node en el PATH falta un requisito imprescindible.
  const noNode = spawnSync('/bin/bash', [sh, 'generate'], { cwd: dir, encoding: 'utf8', env: { PATH: '/nonexistent', HOME: os.homedir() } });
  assert.equal(noNode.status, 1);
  assert.match(noNode.stdout, /^FALTA {2}Node\.js 20 o superior/m);
  assert.match(noNode.stdout, /RESULTADO: faltan requisitos imprescindibles/);
});

test('check-requirements.ps1 comprueba lo mismo que el .sh', () => {
  const lines = (f) => fs.readFileSync(path.join(root, 'lib', f), 'utf8');
  const sh = lines('check-requirements.sh'); const ps = lines('check-requirements.ps1');
  for (const text of ['Node.js 20 o superior', 'npm (viene con Node.js)', '@playwright/test instalado', 'playwright-bdd instalado', 'review-gate.ts presente', 'Chromium de Playwright sin instalar', 'Sin sesión de Jira guardada', 'RESULTADO: listo', 'RESULTADO: faltan requisitos imprescindibles']) {
    assert.ok(sh.includes(text), `.sh: ${text}`);
    assert.ok(ps.includes(text), `.ps1: ${text}`);
  }
});
