#!/usr/bin/env node
// xray-automation CLI. Sin dependencias (Node >= 20).
// Genera ficheros que el usuario importa a mano en Xray (Jira Cloud). No escribe en Xray, y en Jira solo lee
// (check, boards, stories, tag-features --jql, verify-import), con una única excepción explícita:
// `link-requirements --apply` crea enlaces Test → requisito, y sin --apply solo muestra lo que haría.
//
// FUENTE ÚNICA: lib/xray.mjs. Las copias de skills/*/scripts/xray.mjs se generan con `npm run sync`.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

// ───────────────────────── utilidades ─────────────────────────

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    let k, v;
    if (eq > -1) { k = a.slice(2, eq); v = a.slice(eq + 1); }
    else {
      k = a.slice(2);
      const n = argv[i + 1];
      if (n !== undefined && !n.startsWith('--')) { v = n; i++; } else v = true;
    }
    out[k] = k in out ? [].concat(out[k], v) : v;
  }
  return out;
}

class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

function loadEnv(file = '.env') {
  if (!fs.existsSync(file)) return false;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const v = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
  return true;
}

function loadConfig(file = 'xray.config.json') {
  if (!fs.existsSync(file)) return {};
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { fail(`${file} no es JSON válido: ${e.message}`); }
}

const readJson = (file) => {
  if (!fs.existsSync(file)) fail(`No existe el fichero ${file}`);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { fail(`${file} no es JSON válido: ${e.message}`); }
};

const writeFile = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

export function slug(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 200);
}

const stripAnsi = (s) => String(s ?? '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

// ───────────────────────── Gherkin ─────────────────────────

const KW = {
  feature: ['Feature', 'Característica', 'Caracteristica', 'Necesidad del negocio', 'Requisito'],
  background: ['Background', 'Antecedentes'],
  outline: ['Scenario Outline', 'Scenario Template', 'Esquema del escenario', 'Esquema de escenario'],
  scenario: ['Scenario', 'Example', 'Escenario', 'Ejemplo'],
  examples: ['Examples', 'Scenarios', 'Ejemplos'],
  rule: ['Rule', 'Regla'],
};

function matchKw(trimmed, list) {
  for (const kw of list) if (trimmed.startsWith(kw + ':')) return trimmed.slice(kw.length + 1).trim();
  return null;
}

function tidy(lines) {
  const l = [...lines];
  while (l.length && !l[0].trim()) l.shift();
  while (l.length && !l[l.length - 1].trim()) l.pop();
  const indent = Math.min(...l.filter((x) => x.trim()).map((x) => x.match(/^\s*/)[0].length), Infinity);
  return l.map((x) => (x.trim() ? x.slice(indent).trimEnd() : ''));
}

/** Analiza un .feature. Devuelve { name, tags, background[], scenarios[] } con posiciones de línea. */
export function parseFeature(text) {
  const lines = text.split(/\r?\n/);
  const f = { name: '', tags: [], background: [], scenarios: [], lines };
  let pending = [];
  let mode = null; // 'feature' | 'background' | objeto escenario
  let doc = null;
  const body = (raw) => {
    if (mode === 'background') f.background.push(raw);
    else if (mode && typeof mode === 'object') mode.body.push(raw);
  };
  lines.forEach((raw, i) => {
    const t = raw.trim();
    if (doc) { body(raw); if (t.startsWith(doc)) doc = null; return; }
    if (t.startsWith('"""') || t.startsWith('```')) { doc = t.slice(0, 3); body(raw); return; }
    if (t.startsWith('#')) return;
    if (t.startsWith('@')) {
      pending.push({ line: i, tags: t.split(/\s+/).filter((x) => x.startsWith('@')) });
      return;
    }
    let name;
    if ((name = matchKw(t, KW.feature)) !== null) {
      f.name = name; f.tags = pending.flatMap((p) => p.tags); pending = []; mode = 'feature'; return;
    }
    if (matchKw(t, KW.rule) !== null) { pending = []; mode = 'feature'; return; }
    if (matchKw(t, KW.background) !== null) { pending = []; mode = 'background'; return; }
    const outline = matchKw(t, KW.outline);
    name = outline !== null ? outline : matchKw(t, KW.scenario);
    if (name !== null) {
      mode = {
        name, outline: outline !== null, headerLine: i,
        tagLines: pending.map((p) => p.line), tags: pending.flatMap((p) => p.tags), body: [],
      };
      f.scenarios.push(mode); pending = []; return;
    }
    if (matchKw(t, KW.examples) !== null) {
      for (const p of pending) body(lines[p.line]);
      pending = []; body(raw); return;
    }
    body(raw);
  });
  return f;
}

const tagValue = (tags, re) => tags.map((t) => t.match(re)?.[1]).filter(Boolean);
const TEST_RE = /^@TEST_([A-Za-z][A-Za-z0-9_]*-\d+)$/;
const REQ_RE = /^@REQ_([A-Za-z][A-Za-z0-9_]*-\d+)$/;
const ID_RE = /^@id:(.+)$/;

/** Datos de Xray de cada escenario de un fichero .feature. */
export function scenariosOf(text, file) {
  const f = parseFeature(text);
  const bg = tidy(f.background);
  return f.scenarios.map((s) => {
    const all = [...f.tags, ...s.tags];
    const id = tagValue(s.tags, ID_RE)[0] || slug(`${path.basename(file, '.feature')}-${s.name}`);
    return {
      file, feature: f.name, name: s.name, outline: s.outline, id, label: `xa-${slug(id)}`,
      testKey: tagValue(s.tags, TEST_RE)[0] || null,
      reqKeys: [...new Set(tagValue(all, REQ_RE))],
      labels: [...new Set(all.filter((t) => !TEST_RE.test(t) && !REQ_RE.test(t) && !ID_RE.test(t)).map((t) => t.slice(1)))],
      gherkin: [...bg, ...tidy(s.body)].join('\n'),
      headerLine: s.headerLine, tagLines: s.tagLines,
    };
  });
}

function featureFiles(dir) {
  if (!fs.existsSync(dir)) fail(`No existe la carpeta de features: ${dir}`);
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.feature')) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

function allScenarios(dir) {
  const list = featureFiles(dir).flatMap((file) => scenariosOf(fs.readFileSync(file, 'utf8'), file));
  const seen = new Map();
  for (const s of list) {
    if (seen.has(s.label)) fail(`Identificador de escenario repetido "${s.id}" en ${seen.get(s.label)} y ${s.file}. Cada escenario necesita un @id: único.`);
    seen.set(s.label, s.file);
  }
  return list;
}

// ───────────────────────── revisión de los test cases ─────────────────────────

export const REVIEW_FILE = '.xray-review.json';

/**
 * Huella de los .feature. No cambia al añadir @TEST_<CLAVE> (eso lo hace tag-features después de la revisión),
 * pero sí con cualquier otro cambio. El mismo cálculo está en templates/review-gate.ts: deben coincidir.
 */
export function featuresHash(dir = 'features') {
  const files = featureFiles(dir).map((file) => [
    path.relative(dir, file).split(path.sep).join('/'),
    fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/[ \t]*@TEST_\S+/g, ''),
  ]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return createHash('sha256').update(JSON.stringify(files)).digest('hex');
}

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function reviewHtml(scenarios, { project = '', date = '' } = {}) {
  const byFeature = new Map();
  for (const s of scenarios) byFeature.set(s.file, [...(byFeature.get(s.file) || []), s]);
  const sections = [...byFeature].map(([file, list]) => `
  <section>
    <h2>${esc(list[0].feature)}</h2>
    <p class="meta">${esc(file)} · ${list[0].reqKeys.map(esc).join(', ') || 'sin tarjeta'} · ${list.length} test cases</p>
    ${list.map((s, i) => `<article>
      <h3>${i + 1}. ${esc(s.name)}</h3>
      <p class="meta">${s.testKey ? esc(s.testKey) : 'sin importar'}${s.outline ? ' · con tabla de ejemplos' : ''}</p>
      <pre>${esc(s.gherkin)}</pre>
    </article>`).join('\n')}
  </section>`).join('\n');
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Test cases a revisar${project ? ` · ${esc(project)}` : ''}</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 920px; margin: 2rem auto; padding: 0 1rem; color: #1c2430; background: #fff; }
  h1 { font-size: 1.5rem; } h2 { font-size: 1.2rem; margin-top: 2.5rem; border-bottom: 1px solid #d5dbe3; padding-bottom: .3rem; }
  h3 { font-size: 1rem; margin: 1.4rem 0 .1rem; } .meta { color: #5b6675; font-size: .85rem; margin: 0 0 .4rem; }
  pre { background: #f4f6f9; border: 1px solid #e1e6ed; border-radius: 6px; padding: .7rem .9rem; overflow-x: auto; font-size: .85rem; white-space: pre-wrap; }
  @media (prefers-color-scheme: dark) { body { background: #14181e; color: #e6eaf0; } pre { background: #1d232c; border-color: #2c3441; } h2 { border-color: #2c3441; } .meta { color: #98a4b5; } }
</style></head><body>
<h1>Test cases a revisar</h1>
<p class="meta">${scenarios.length} test cases en ${byFeature.size} ficheros${project ? ` · proyecto ${esc(project)}` : ''}${date ? ` · ${esc(date)}` : ''}. Revísalos y dile al agente si los apruebas o qué hay que cambiar: no se ejecutan hasta que los apruebes.</p>
${sections}
</body></html>
`;
}

/**
 * Enseña los test cases al usuario (abre una página en su navegador) y, con --approved, registra su aprobación.
 * Los tests no se ejecutan si la huella aprobada no coincide con los .feature actuales.
 */
function cmdReview(args, config) {
  const dir = args.features || 'features';
  const scenarios = allScenarios(dir);
  if (!scenarios.length) fail(`No hay escenarios en ${dir}.`);
  const hash = featuresHash(dir);
  const state = fs.existsSync(REVIEW_FILE) ? JSON.parse(fs.readFileSync(REVIEW_FILE, 'utf8')) : {};
  const summary = { testCases: scenarios.length, features: [...new Set(scenarios.map((s) => s.file))].length };

  if (args.status) return { ...summary, shown: state.shownHash === hash, approved: state.approvedHash === hash };

  if (args.approved) {
    if (state.shownHash !== hash) fail('Estos test cases no se han enseñado al usuario, o han cambiado desde entonces. Ejecuta antes "review" y espera su respuesta.');
    fs.writeFileSync(REVIEW_FILE, `${JSON.stringify({ ...state, approvedHash: hash, approvedAt: new Date().toISOString() }, null, 2)}\n`);
    return { ...summary, approved: true };
  }

  const out = path.resolve(args.out || 'reports/test-cases.html');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, reviewHtml(scenarios, { project: config.projectKey, date: new Date().toISOString().slice(0, 10) }));
  const opened = args.open === false || args['no-open'] ? { opened: false } : cmdOpen({ _: ['open', out] });
  fs.writeFileSync(REVIEW_FILE, `${JSON.stringify({ shownHash: hash, shownAt: new Date().toISOString(), ...(state.approvedHash === hash ? { approvedHash: state.approvedHash, approvedAt: state.approvedAt } : {}) }, null, 2)}\n`);
  return {
    ...summary, file: out, opened: opened.opened, approved: state.approvedHash === hash,
    list: scenarios.map((s) => ({ feature: s.feature, name: s.name, reqKeys: s.reqKeys, testKey: s.testKey })),
    next: 'Enseña también la lista en el chat, espera la respuesta del usuario y, solo si los aprueba, ejecuta: review --approved',
  };
}

// ───────────────────────── build-import ─────────────────────────

const IMPORT_LIMIT = 1000;

/** Convierte escenarios en el JSON que acepta el Test Case Importer de Xray Cloud. */
export function buildImport(scenarios, { project, linkType = 'Test', folder } = {}) {
  return scenarios.map((s) => {
    const t = {
      testtype: 'Cucumber',
      fields: { summary: s.name, project: { key: project }, labels: [s.label, ...s.labels.map((l) => l.replace(/\s+/g, '_'))] },
      gherkin_def: s.gherkin,
    };
    if (s.reqKeys.length) {
      t.update = { issuelinks: s.reqKeys.map((key) => ({ add: { type: { name: linkType }, outwardIssue: { key } } })) };
    }
    if (folder) t.xray_test_repository_folder = folder;
    return t;
  });
}

const CSV_COLUMNS = ['Summary', 'Test Type', 'Gherkin definition', 'Label'];
const csvCell = (v) => `"${String(v).replace(/"/g, '""')}"`;

/** Alternativa en CSV para el Test Case Importer. Sin enlace al requisito: el importador no tiene una columna fiable para él. */
export function buildImportCsv(scenarios) {
  return [CSV_COLUMNS.join(','), ...scenarios.map((s) => [csvCell(s.name), 'Cucumber', csvCell(s.gherkin), csvCell(s.label)].join(','))].join('\r\n') + '\r\n';
}

function cmdBuildImport(args, config) {
  const project = args.project || config.projectKey;
  if (!project) fail('Falta la clave del proyecto de Jira: usa --project o "projectKey" en xray.config.json');
  const dir = args.features || 'features';
  const scenarios = allScenarios(dir);
  const pending = scenarios.filter((s) => !s.testKey);
  const empty = pending.filter((s) => !s.gherkin.trim());
  if (empty.length) fail(`Escenarios sin pasos: ${empty.map((s) => `${s.file}: ${s.name}`).join('; ')}`);
  const format = args.format || 'json';
  if (!['json', 'csv'].includes(format)) fail('--format admite "json" o "csv"');
  const outDir = args.out || 'xray';
  const base = `import-tests-${stamp()}`;
  const files = [];
  for (let i = 0; i < pending.length; i += IMPORT_LIMIT) {
    const chunk = pending.slice(i, i + IMPORT_LIMIT);
    const name = pending.length > IMPORT_LIMIT ? `${base}-${i / IMPORT_LIMIT + 1}` : base;
    const file = path.join(outDir, `${name}.${format}`);
    const map = path.join(outDir, `${name}.map.json`);
    if (format === 'csv') writeFile(file, buildImportCsv(chunk));
    else writeFile(file, JSON.stringify(buildImport(chunk, { project, linkType: args['link-type'] || config.linkType, folder: args.folder || config.testRepositoryFolder }), null, 2) + '\n');
    writeFile(map, JSON.stringify(chunk.map((s, n) => ({ elementNumber: n, id: s.id, label: s.label, summary: s.name, file: s.file })), null, 2) + '\n');
    files.push({ file, map, tests: chunk.length });
  }
  return {
    project, format, files, total: pending.length,
    ...(format === 'csv' ? { csvColumns: CSV_COLUMNS, note: 'El CSV no lleva el enlace al requisito: tras importar, usa verify-import y link-requirements.' } : {}),
    skippedAlreadyLinked: scenarios.filter((s) => s.testKey).map((s) => ({ id: s.id, testKey: s.testKey })),
    withoutStory: pending.filter((s) => !s.reqKeys.length).map((s) => s.id),
  };
}

// ───────────────────────── Jira (solo lectura) ─────────────────────────

function jiraEnv(config = {}) {
  const base = (process.env.JIRA_BASE_URL || config.jiraBaseUrl || '').replace(/\/+$/, '');
  const missing = [];
  if (!base) missing.push('JIRA_BASE_URL');
  if (!process.env.JIRA_EMAIL) missing.push('JIRA_EMAIL');
  if (!process.env.JIRA_API_TOKEN) missing.push('JIRA_API_TOKEN');
  return { base, email: process.env.JIRA_EMAIL, token: process.env.JIRA_API_TOKEN, missing };
}

function jiraClient(config) {
  const env = jiraEnv(config);
  if (env.missing.length) fail(`Faltan credenciales de Jira (${env.missing.join(', ')}). Ponlas en el fichero .env del proyecto de QA.`);
  const auth = 'Basic ' + Buffer.from(`${env.email}:${env.token}`).toString('base64');
  const call = async (pathname, body) => {
    const res = await fetch(env.base + pathname, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) fail(`Jira respondió ${res.status} en ${pathname}: ${text.slice(0, 300)}`);
    return text.trim() ? JSON.parse(text) : null;
  };
  const search = async (jql, fields, max = 50) => {
    const issues = [];
    let nextPageToken;
    while (issues.length < max) {
      const data = await call('/rest/api/3/search/jql', { jql, fields, maxResults: Math.min(100, max - issues.length), ...(nextPageToken ? { nextPageToken } : {}) });
      issues.push(...(data.issues || []));
      nextPageToken = data.nextPageToken;
      if (!nextPageToken || !data.issues?.length) break;
    }
    return issues;
  };
  return { base: env.base, call, search };
}

/** Atlassian Document Format → texto plano. */
export function adfToText(node, depth = 0) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map((n) => adfToText(n, depth)).join('');
  const kids = () => adfToText(node.content || [], depth);
  switch (node.type) {
    case 'text': return node.text || '';
    case 'hardBreak': return '\n';
    case 'mention': case 'emoji': case 'status': return node.attrs?.text || node.attrs?.shortName || '';
    case 'inlineCard': case 'blockCard': return node.attrs?.url || '';
    case 'paragraph': case 'heading': case 'codeBlock': return kids() + '\n';
    case 'rule': return '---\n';
    case 'bulletList': case 'orderedList':
      return (node.content || []).map((li, i) => '  '.repeat(depth) + (node.type === 'orderedList' ? `${i + 1}. ` : '- ') + adfToText(li.content || [], depth + 1).trim()).join('\n') + '\n';
    case 'tableRow': return (node.content || []).map((c) => adfToText(c.content || [], depth).trim()).join(' | ') + '\n';
    default: return kids();
  }
}

async function cmdCheck(args, config, envLoaded) {
  const env = jiraEnv(config);
  const out = {
    node: process.version, config: fs.existsSync('xray.config.json'), envFile: envLoaded,
    projectKey: config.projectKey || null,
    access: 'sin-claves', jira: { configured: env.missing.length === 0, missing: env.missing },
  };
  if (!env.missing.length) {
    try {
      const me = await jiraClient(config).call('/rest/api/3/myself');
      out.jira.ok = true; out.jira.user = me.displayName; out.access = 'jira-lectura';
      const types = (await jiraClient(config).call('/rest/api/3/issueLinkType'))?.issueLinkTypes || [];
      out.linkType = { configured: config.linkType || 'Test', candidates: types.filter((t) => /test/i.test(`${t.name} ${t.inward} ${t.outward}`)).map((t) => t.name) };
    } catch (e) { out.jira.ok = false; out.jira.error = e.message; }
  }
  return out;
}

async function cmdBoards(args, config) {
  const jira = jiraClient(config);
  const q = new URLSearchParams({ maxResults: '50' });
  const project = args.project || config.projectKey;
  if (project) q.set('projectKeyOrId', project);
  if (args.name) q.set('name', args.name);
  const data = await jira.call(`/rest/agile/1.0/board?${q}`);
  return (data.values || []).map((b) => ({ id: b.id, name: b.name, type: b.type }));
}

async function cmdStories(args, config) {
  const jira = jiraClient(config);
  const max = Number(args.max || 50);
  const extra = args.fields ? String(args.fields).split(',').map((s) => s.trim()).filter(Boolean) : [];
  let jql;
  if (args.keys) jql = `key in (${String(args.keys).split(',').map((k) => `"${k.trim()}"`).join(',')})`;
  else if (args.jql) jql = args.jql;
  else {
    let board = args.board || config.boardId;
    if (!board) fail('Indica qué historias leer: --keys, --jql o --board (o "boardId" en xray.config.json)');
    if (!/^\d+$/.test(String(board))) {
      const found = (await jira.call(`/rest/agile/1.0/board?name=${encodeURIComponent(board)}`)).values || [];
      if (found.length !== 1) fail(`El tablero "${board}" ${found.length ? `es ambiguo (${found.map((b) => `${b.id}: ${b.name}`).join(', ')})` : 'no existe'}. Usa su id numérico.`);
      board = found[0].id;
    }
    let source = `/rest/agile/1.0/board/${board}/issue`;
    if (args.sprint) {
      let sprint = args.sprint;
      if (sprint === 'active' || sprint === true) {
        const sprints = (await jira.call(`/rest/agile/1.0/board/${board}/sprint?state=active`)).values || [];
        if (!sprints.length) fail('El tablero no tiene ningún sprint activo.');
        sprint = sprints[0].id;
      }
      source = `/rest/agile/1.0/sprint/${sprint}/issue`;
    }
    const keys = [];
    for (let startAt = 0; keys.length < 500; ) {
      const data = await jira.call(`${source}?fields=issuetype&maxResults=100&startAt=${startAt}`);
      keys.push(...(data.issues || []).map((i) => i.key));
      startAt += data.issues?.length || 0;
      if (!data.issues?.length || startAt >= (data.total ?? 0)) break;
    }
    if (!keys.length) return [];
    jql = `key in (${keys.join(',')})`;
  }
  const types = args.types === undefined ? ['story', 'historia', 'user story', 'historia de usuario'] : String(args.types).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const issues = await jira.search(jql, ['summary', 'description', 'issuetype', 'status', 'labels', ...extra], args.keys ? 1000 : Math.max(max, 500));
  return issues
    .filter((i) => args.keys || !types.length || types.includes((i.fields.issuetype?.name || '').toLowerCase()))
    .slice(0, max)
    .map((i) => ({
      key: i.key, type: i.fields.issuetype?.name, status: i.fields.status?.name, summary: i.fields.summary,
      description: adfToText(i.fields.description).trim(), labels: i.fields.labels || [],
      ...(extra.length ? { extra: Object.fromEntries(extra.map((f) => [f, adfToText(i.fields[f]).trim()])) } : {}),
      url: `${jira.base}/browse/${i.key}`,
    }));
}

// ───────────────────────── tag-features ─────────────────────────

function findImportResults(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => findImportResults(n, out));
  else if (node && typeof node === 'object') {
    if (Number.isInteger(node.elementNumber) && typeof node.key === 'string') out.push(node);
    else Object.values(node).forEach((n) => findImportResults(n, out));
  }
  return out;
}

/** Inserta @TEST_<KEY> en los escenarios de un texto .feature. mapping: id → clave. */
export function tagFeatureText(text, file, mapping) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const tagged = [];
  for (const s of scenariosOf(text, file).reverse()) {
    const key = mapping[s.id];
    if (!key || s.testKey) continue;
    const tag = `@TEST_${key}`;
    if (s.tagLines.length) {
      const i = s.tagLines[s.tagLines.length - 1];
      lines[i] = `${lines[i].trimEnd()} ${tag}`;
    } else {
      lines.splice(s.headerLine, 0, lines[s.headerLine].match(/^\s*/)[0] + tag);
    }
    tagged.push({ id: s.id, testKey: key });
  }
  return { text: lines.join(eol), tagged: tagged.reverse() };
}

async function cmdTagFeatures(args, config) {
  const dir = args.features || 'features';
  const scenarios = allScenarios(dir);
  const mapping = {};
  const conflicts = [];
  let importErrors = [];
  for (const pair of [].concat(args.set || [])) {
    const [id, key] = String(pair).split('=');
    if (!id || !key) fail(`--set espera id=CLAVE, recibido "${pair}"`);
    mapping[id] = key;
  }
  if (args.results) {
    let mapFile = args.map;
    if (!mapFile) {
      const outDir = args.out || 'xray';
      const maps = fs.existsSync(outDir) ? fs.readdirSync(outDir).filter((f) => /^import-tests-.*\.map\.json$/.test(f)).sort() : [];
      if (!maps.length) fail('No encuentro el fichero .map.json generado por build-import; indícalo con --map');
      mapFile = path.join(outDir, maps[maps.length - 1]);
    }
    const map = readJson(mapFile);
    const raw = readJson(args.results);
    const results = findImportResults(raw);
    importErrors = Array.isArray(raw.errors) ? raw.errors : [];
    if (!results.length && importErrors.length) fail(`La importación no creó ningún Test. Errores de Xray:\n${[...new Set(importErrors.map((e) => JSON.stringify(e.errors ?? e)))].join('\n')}`);
    if (!results.length) fail(`En ${args.results} no hay entradas con "elementNumber" y "key". ¿Es el fichero de resultados detallados del Test Case Importer?`);
    for (const r of results) {
      const entry = map.find((m) => m.elementNumber === r.elementNumber);
      if (entry) mapping[entry.id] = r.key;
    }
  }
  if (args.jql) {
    const project = args.project || config.projectKey;
    if (!project) fail('Falta la clave del proyecto: --project o "projectKey" en xray.config.json');
    const jira = jiraClient(config);
    const wanted = scenarios.filter((s) => !s.testKey && !mapping[s.id]);
    for (let i = 0; i < wanted.length; i += 40) {
      const chunk = wanted.slice(i, i + 40);
      const issues = await jira.search(`project = "${project}" AND labels in (${chunk.map((s) => `"${s.label}"`).join(',')})`, ['labels'], 1000);
      for (const s of chunk) {
        const hits = issues.filter((it) => (it.fields.labels || []).includes(s.label)).map((it) => it.key);
        if (hits.length === 1) mapping[s.id] = hits[0];
        else if (hits.length > 1) conflicts.push({ id: s.id, keys: hits });
      }
    }
  }
  if (!args.results && !args.jql && !args.set) fail('Indica de dónde salen las claves: --results <fichero del importador>, --jql o --set id=CLAVE');

  const tagged = [];
  for (const file of featureFiles(dir)) {
    const text = fs.readFileSync(file, 'utf8');
    const res = tagFeatureText(text, file, mapping);
    if (res.tagged.length) {
      if (!args['dry-run']) fs.writeFileSync(file, res.text);
      tagged.push(...res.tagged.map((t) => ({ ...t, file })));
    }
  }
  const ids = new Set(scenarios.map((s) => s.id));
  const taggedIds = new Set(tagged.map((t) => t.id));
  return {
    dryRun: Boolean(args['dry-run']), tagged,
    stillUnlinked: scenarios.filter((s) => !s.testKey && !taggedIds.has(s.id)).map((s) => s.id),
    unknownIds: Object.keys(mapping).filter((id) => !ids.has(id)),
    conflicts, importErrors,
  };
}

// ───────────────────────── verificación y enlaces ─────────────────────────

/** Compara los escenarios etiquetados con sus Tests en Jira (solo lectura). */
async function importStatus(jira, scenarios) {
  const linked = scenarios.filter((s) => s.testKey);
  const issues = new Map();
  for (let i = 0; i < linked.length; i += 50) {
    const keys = linked.slice(i, i + 50).map((s) => `"${s.testKey}"`).join(',');
    for (const it of await jira.search(`key in (${keys})`, ['summary', 'labels', 'issuelinks'], 100)) issues.set(it.key, it);
  }
  const out = { checked: linked.length, ok: 0, notFound: [], mismatches: [], missingLinks: [] };
  for (const s of linked) {
    const it = issues.get(s.testKey);
    if (!it) { out.notFound.push(s.testKey); continue; }
    const problems = [];
    if (it.fields.summary !== s.name) problems.push(`el resumen en Jira es "${it.fields.summary}"`);
    if (!(it.fields.labels || []).includes(s.label)) problems.push(`falta la etiqueta ${s.label}`);
    if (problems.length) out.mismatches.push({ testKey: s.testKey, id: s.id, problems });
    const related = new Set((it.fields.issuelinks || []).flatMap((l) => [l.outwardIssue?.key, l.inwardIssue?.key]));
    const missing = s.reqKeys.filter((k) => !related.has(k));
    for (const reqKey of missing) out.missingLinks.push({ testKey: s.testKey, reqKey });
    if (!problems.length && !missing.length) out.ok++;
  }
  return out;
}

async function cmdVerifyImport(args, config) {
  const scenarios = allScenarios(args.features || 'features');
  const status = await importStatus(jiraClient(config), scenarios);
  return { ...status, untagged: scenarios.filter((s) => !s.testKey).map((s) => s.id), note: 'El tipo de test y la definición Gherkin viven en Xray y no se pueden comprobar por la API de Jira.' };
}

/** Única escritura de la CLI: crea en Jira los enlaces Test → requisito que falten. Sin --apply no escribe nada. */
async function cmdLinkRequirements(args, config) {
  const jira = jiraClient(config);
  const linkType = args['link-type'] || config.linkType || 'Test';
  const { missingLinks, notFound } = await importStatus(jira, allScenarios(args.features || 'features'));
  if (!args.apply) return { dryRun: true, linkType, wouldCreate: missingLinks, notFound, next: 'Enseña esta lista al usuario y, solo si la aprueba, repite con --apply' };
  const created = [];
  for (const l of missingLinks) {
    await jira.call('/rest/api/3/issueLink', { type: { name: linkType }, inwardIssue: { key: l.testKey }, outwardIssue: { key: l.reqKey } });
    created.push(l);
  }
  const after = await importStatus(jira, allScenarios(args.features || 'features'));
  return { dryRun: false, linkType, created, stillMissing: after.missingLinks, notFound };
}

// ───────────────────────── resultados ─────────────────────────

const RANK = { passed: 0, skipped: 1, pending: 2, undefined: 3, ambiguous: 3, failed: 4 };

/** Aplana un Cucumber JSON en un escenario lógico por Test (agrupa las filas de un Scenario Outline). */
export function scenarioResults(features) {
  if (!Array.isArray(features)) fail('El informe Cucumber JSON debe ser un array de features.');
  const byRef = new Map();
  for (const feat of features) {
    const ftags = (feat.tags || []).map((t) => t.name);
    for (const el of feat.elements || []) {
      if (el.type === 'background' || el.keyword === 'Background') continue;
      const tags = [...new Set([...ftags, ...(el.tags || []).map((t) => t.name)])];
      const steps = el.steps || [];
      let status = 'passed';
      for (const st of steps) {
        const s = st.result?.status || 'undefined';
        if ((RANK[s] ?? 3) > RANK[status]) status = s in RANK ? s : 'undefined';
      }
      if (!steps.length) status = 'undefined';
      const bad = steps.find((st) => !['passed', 'skipped'].includes(st.result?.status));
      const run = {
        name: el.name, line: el.line, rawStatus: status,
        failedStep: bad ? `${bad.keyword || ''}${bad.name || ''}`.trim() : null,
        error: bad ? stripAnsi(bad.result?.error_message || '') : '',
        images: steps.flatMap((st) => st.embeddings || []).filter((e) => /^image\//.test(e.mime_type || '') && e.data),
      };
      const testKey = tagValue(tags, TEST_RE)[0] || null;
      const id = tagValue(tags, ID_RE)[0] || null;
      const ref = testKey || id || `${feat.uri || feat.name}:${el.name}`;
      if (!byRef.has(ref)) {
        byRef.set(ref, { ref, testKey, id, reqKeys: [...new Set(tagValue(tags, REQ_RE))], feature: feat.name, uri: feat.uri, name: el.name, rawStatus: 'passed', runs: [] });
      }
      const sc = byRef.get(ref);
      sc.runs.push(run);
      if (RANK[status] > RANK[sc.rawStatus]) sc.rawStatus = status;
    }
  }
  return [...byRef.values()];
}

/** Sugerencia automática de veredicto. Es solo una pista: quien decide es el agente leyendo la evidencia. */
export function suggest(sc, rerun) {
  if (rerun && rerun.rawStatus !== sc.rawStatus) return { verdict: 'ambiguous', why: `resultado distinto al reintentar (${sc.rawStatus} → ${rerun.rawStatus})` };
  if (sc.rawStatus === 'passed') return { verdict: 'passed', why: 'todos los pasos pasan; comprobar que los Then tienen una aserción real' };
  if (sc.rawStatus !== 'failed') return { verdict: 'ambiguous', why: `pasos en estado "${sc.rawStatus}" (sin definir, pendientes u omitidos)` };
  const err = sc.runs.map((r) => r.error).join('\n');
  if (/net::ERR|ECONNREFUSED|ENOTFOUND|browser has been closed|Target (page|closed)|page\.goto/i.test(err)) return { verdict: 'ambiguous', why: 'error de entorno o de red' };
  if (/expect\(/.test(err)) {
    if (/element\(s\) not found|strict mode violation/i.test(err)) return { verdict: 'ambiguous', why: 'la aserción no encontró el elemento: puede ser el selector o el producto' };
    return { verdict: 'failed', why: 'una aserción sobre el comportamiento esperado no se cumple' };
  }
  return { verdict: 'ambiguous', why: 'el fallo no viene de una aserción (timeout, selector o error del test)' };
}

const fingerprint = (file) => { const s = fs.statSync(file); return { file: path.resolve(file), size: s.size, mtimeMs: Math.round(s.mtimeMs) }; };

function cmdSummarize(args) {
  const src = args.cucumber || 'reports/cucumber.json';
  const scenarios = scenarioResults(readJson(src));
  const rerun = args.rerun ? new Map(scenarioResults(readJson(args.rerun)).map((s) => [s.ref, s])) : new Map();
  const out = args.out || 'reports/verdicts.json';
  const verdicts = scenarios.map((sc) => {
    const sug = suggest(sc, rerun.get(sc.ref));
    return {
      ref: sc.ref, testKey: sc.testKey, name: sc.name, feature: sc.feature, reqKeys: sc.reqKeys, rawStatus: sc.rawStatus,
      ...(rerun.has(sc.ref) ? { rerunStatus: rerun.get(sc.ref).rawStatus } : {}),
      suggestion: sug.verdict, suggestionWhy: sug.why,
      runs: sc.runs.map((r) => ({ line: r.line, rawStatus: r.rawStatus, failedStep: r.failedStep, error: r.error.slice(0, 1500), images: r.images.length })),
      verdict: '', reason: '',
    };
  });
  writeFile(out, JSON.stringify({ source: fingerprint(src), verdicts }, null, 2) + '\n');
  const counts = {};
  for (const v of verdicts) counts[v.rawStatus] = (counts[v.rawStatus] || 0) + 1;
  return { verdictsFile: out, total: verdicts.length, rawCounts: counts, unlinked: verdicts.filter((v) => !v.testKey).map((v) => v.ref), next: `Rellena "verdict" (passed | failed | ambiguous) y "reason" en cada entrada de ${out}` };
}

const VERDICTS = ['passed', 'failed', 'ambiguous'];

function loadRun(args) {
  const src = args.cucumber || 'reports/cucumber.json';
  const vfile = args.verdicts || 'reports/verdicts.json';
  const scenarios = scenarioResults(readJson(src));
  const data = readJson(vfile);
  const fp = fingerprint(src);
  if (!data.source || data.source.size !== fp.size || data.source.mtimeMs !== fp.mtimeMs) {
    fail(`${vfile} no corresponde a ${src} (el informe de tests ha cambiado). Vuelve a ejecutar "summarize" y revisa los veredictos.`);
  }
  const byRef = new Map((data.verdicts || []).map((v) => [v.ref, v]));
  const problems = [];
  const rows = scenarios.map((sc) => {
    const v = byRef.get(sc.ref);
    if (!v || !VERDICTS.includes(v.verdict)) { problems.push(`${sc.ref}: falta "verdict" (passed | failed | ambiguous)`); return null; }
    if (v.verdict !== 'passed' && !String(v.reason || '').trim()) problems.push(`${sc.ref}: un veredicto "${v.verdict}" necesita "reason"`);
    if (v.verdict === 'passed' && sc.rawStatus !== 'passed') problems.push(`${sc.ref}: no puede ser "passed" si la ejecución terminó en "${sc.rawStatus}"`);
    if (v.verdict === 'failed' && sc.rawStatus !== 'failed') problems.push(`${sc.ref}: no puede ser "failed" si la ejecución terminó en "${sc.rawStatus}"; usa "ambiguous"`);
    return { ...sc, verdict: v.verdict, reason: String(v.reason || '').trim() };
  });
  if (problems.length) fail(`Veredictos incompletos o incoherentes en ${vfile}:\n- ${problems.join('\n- ')}`);
  return rows;
}

const XRAY_STATUS = { passed: 'PASSED', failed: 'FAILED', ambiguous: 'TODO' };
const MANUAL = 'Requiere revisión manual';
const ext = (mime) => (mime.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '');

/** Veredictos → formato Xray JSON para "Xray - Import Execution Results". */
export function buildResults(rows, { ambiguous = 'todo', maxEvidence = 2, testExec } = {}) {
  const tests = [];
  for (const r of rows) {
    if (!r.testKey || (r.verdict === 'ambiguous' && ambiguous === 'omit')) continue;
    const t = { testKey: r.testKey, status: XRAY_STATUS[r.verdict] };
    if (r.reason) t.comment = r.verdict === 'ambiguous' ? `${MANUAL}: ${r.reason}` : r.reason;
    if (r.verdict !== 'passed' && maxEvidence > 0) {
      const imgs = r.runs.flatMap((run) => run.images).slice(0, maxEvidence);
      if (imgs.length) t.evidence = imgs.map((e, i) => ({ data: e.data, filename: `${r.testKey}-${i + 1}.${ext(e.mime_type)}`, contentType: e.mime_type }));
    }
    tests.push(t);
  }
  return { ...(testExec ? { testExecutionKey: testExec } : {}), tests };
}

function cmdBuildResults(args) {
  const rows = loadRun(args);
  const mode = args.ambiguous || 'todo';
  if (!['todo', 'omit'].includes(mode)) fail('--ambiguous admite "todo" u "omit"');
  const json = buildResults(rows, { ambiguous: mode, maxEvidence: args['no-evidence'] ? 0 : Number(args['max-evidence'] ?? 2), testExec: args['test-exec'] });
  const file = path.join(args.out || 'xray', `results-${stamp()}.json`);
  const content = JSON.stringify(json, null, 2) + '\n';
  writeFile(file, content);
  const counts = {};
  for (const t of json.tests) counts[t.status] = (counts[t.status] || 0) + 1;
  return {
    file, tests: json.tests.length, statuses: counts, sizeBytes: Buffer.byteLength(content),
    testKeys: json.tests.map((t) => t.testKey),
    unlinked: rows.filter((r) => !r.testKey).map((r) => r.ref),
    omittedAmbiguous: mode === 'omit' ? rows.filter((r) => r.testKey && r.verdict === 'ambiguous').map((r) => r.testKey) : [],
  };
}

// ───────────────────────── informe ─────────────────────────

const LABEL = { passed: '✅ Pasa', failed: '❌ Falla', ambiguous: '⚠️ Revisión manual' };
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

/** Informe en Markdown. evidence: ref → rutas relativas de imágenes. */
export function buildReport(rows, { jiraBase, evidence = {}, date = new Date() } = {}) {
  const link = (key) => (key ? (jiraBase ? `[${key}](${jiraBase}/browse/${key})` : key) : '—');
  const count = (v) => rows.filter((r) => r.verdict === v).length;
  const out = [];
  out.push('# Informe de ejecución de tests', '');
  out.push(`Fecha: ${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`, '');
  out.push('## Resumen', '');
  out.push('| Total | Pasan | Fallan | Revisión manual |', '|---|---|---|---|');
  out.push(`| ${rows.length} | ${count('passed')} | ${count('failed')} | ${count('ambiguous')} |`, '');

  out.push('## Resultados por historia', '');
  const groups = new Map();
  for (const r of rows) {
    const k = r.reqKeys[0] || '';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  for (const [story, list] of groups) {
    out.push(`### ${story ? link(story) : 'Sin historia asociada'}${list[0].feature ? ` · ${list[0].feature}` : ''}`, '');
    out.push('| Test | Escenario | Veredicto | Motivo |', '|---|---|---|---|');
    for (const r of list) out.push(`| ${link(r.testKey)} | ${cell(r.name)} | ${LABEL[r.verdict]} | ${cell(r.reason)} |`);
    out.push('');
  }

  const detail = (title, verdict, intro) => {
    const list = rows.filter((r) => r.verdict === verdict);
    if (!list.length) return;
    out.push(`## ${title}`, '', intro, '');
    for (const r of list) {
      out.push(`### ${r.testKey ? `${link(r.testKey)} · ` : ''}${r.name}`, '');
      out.push(`**Motivo:** ${r.reason}`, '');
      for (const run of r.runs.filter((x) => x.rawStatus !== 'passed')) {
        if (r.runs.length > 1) out.push(`_Caso de la línea ${run.line} del .feature_`, '');
        if (run.failedStep) out.push(`**Paso:** \`${run.failedStep}\``, '');
        if (run.error) out.push('```', run.error.slice(0, 2000).trim(), '```', '');
      }
      for (const img of evidence[r.ref] || []) out.push(`![Evidencia](${img})`, '');
    }
  };
  detail('Fallos', 'failed', 'Tests en los que el comportamiento esperado no se cumple.');
  detail('Necesitan revisión manual', 'ambiguous', 'Tests cuyo resultado no permite afirmar si el producto funciona o no.');

  const unlinked = rows.filter((r) => !r.testKey);
  if (unlinked.length) {
    out.push('## Sin enlazar a Xray', '', 'Escenarios sin etiqueta `@TEST_<CLAVE>`: no se incluyen en el fichero de resultados para Xray.', '');
    for (const r of unlinked) out.push(`- ${r.name} (${LABEL[r.verdict]})`);
    out.push('');
  }
  return out.join('\n');
}

function cmdReport(args, config) {
  const rows = loadRun(args);
  const dir = args['out-dir'] || path.join('reports', stamp());
  const evidence = {};
  for (const r of rows) {
    if (r.verdict === 'passed') continue;
    r.runs.flatMap((run) => run.images).slice(0, 4).forEach((img, i) => {
      const rel = path.join('evidencias', `${slug(r.ref)}-${i + 1}.${ext(img.mime_type)}`);
      writeFile(path.join(dir, rel), Buffer.from(img.data, 'base64'));
      (evidence[r.ref] ||= []).push(rel.split(path.sep).join('/'));
    });
  }
  const file = path.join(dir, 'informe.md');
  writeFile(file, buildReport(rows, { jiraBase: jiraEnv(config).base || null, evidence }));
  const c = (v) => rows.filter((r) => r.verdict === v).length;
  return { file, total: rows.length, passed: c('passed'), failed: c('failed'), ambiguous: c('ambiguous') };
}

// ───────────────────────── abrir en el navegador ─────────────────────────

/** Abre un fichero (por defecto el informe HTML de Playwright) en el navegador predeterminado, sin dejar ningún servidor. */
function cmdOpen(args) {
  const file = path.resolve(args._[1] || 'reports/html/index.html');
  if (!fs.existsSync(file)) fail(`No existe ${file}. Ejecuta antes los tests.`);
  const [cmd, cmdArgs] = process.platform === 'darwin' ? ['open', [file]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', file]]
    : ['xdg-open', [file]];
  if (!args['dry-run']) spawn(cmd, cmdArgs, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  return { opened: !args['dry-run'], file, url: pathToFileURL(file).href };
}

// ───────────────────────── main ─────────────────────────

const HELP = `xray-automation · uso: node xray.mjs <comando> [opciones]   (ejecutar desde el proyecto de QA)

  check                     Muestra qué acceso hay configurado (sin imprimir secretos)
  boards [--project K] [--name N]   Lista tableros de Jira (requiere token)
  stories --board <id|nombre> [--sprint active|<id>] | --jql "<JQL>" | --keys A-1,A-2
          [--types Story,...] [--fields customfield_1,...] [--max 50]   Lee historias (requiere token)
  review [--no-open] | --approved | --status
                            Enseña los test cases al usuario (página en su navegador) / registra su aprobación.
                            Los tests no se ejecutan sin la aprobación de los .feature actuales
  build-import [--format json|csv] [--features features] [--project K] [--folder "Ruta/Xray"] [--link-type Test] [--out xray]
                            features → fichero para el Test Case Importer de Xray
  tag-features --results <fichero del importador> [--map <.map.json>] | --jql | --set id=CLAVE [--dry-run]
                            Escribe @TEST_<CLAVE> en cada escenario
  verify-import             Comprueba en Jira que cada @TEST_ existe, coincide y está enlazado a su requisito (requiere token)
  link-requirements [--apply] [--link-type "[Xray] Test"]
                            Lista los enlaces Test → requisito que faltan; con --apply los crea en Jira (ESCRIBE: solo con permiso del usuario)
  summarize [--cucumber reports/cucumber.json] [--rerun <otro.json>] [--out reports/verdicts.json]
                            Resume la ejecución y crea el borrador de veredictos
  build-results [--ambiguous todo|omit] [--max-evidence 2] [--no-evidence] [--test-exec K] [--out xray]
                            Veredictos → Xray JSON para "Xray - Import Execution Results"
  report [--out-dir reports/<fecha>]   Informe en Markdown
  open [fichero]            Abre en el navegador el informe HTML de Playwright (reports/html/index.html) u otro fichero

Credenciales opcionales (.env): JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN. Solo se usan para leer, salvo link-requirements --apply.`;

const COMMANDS = {
  check: cmdCheck, boards: cmdBoards, stories: cmdStories, 'build-import': cmdBuildImport, review: cmdReview,
  'tag-features': cmdTagFeatures, 'verify-import': cmdVerifyImport, 'link-requirements': cmdLinkRequirements, summarize: cmdSummarize, 'build-results': cmdBuildResults, report: cmdReport, open: cmdOpen,
};

export async function main(argv) {
  const args = parseArgs(argv);
  const cmd = args._[0];
  if (!cmd || cmd === 'help' || args.help) { console.log(HELP); return 0; }
  if (!COMMANDS[cmd]) { console.error(`Comando desconocido: ${cmd}\n\n${HELP}`); return 1; }
  try {
    const envLoaded = loadEnv(typeof args.env === 'string' ? args.env : '.env');
    const config = loadConfig(typeof args.config === 'string' ? args.config : 'xray.config.json');
    console.log(JSON.stringify(await COMMANDS[cmd](args, config, envLoaded), null, 2));
    return 0;
  } catch (e) {
    console.error(e instanceof UserError ? `Error: ${e.message}` : e.stack || String(e));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
