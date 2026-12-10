#!/usr/bin/env node
// xray-automation · automatización de la interfaz de Xray con Playwright.
// Hace en el navegador lo que la API de Jira no permite sin API Key de Xray: subir ficheros al
// Test Case Importer, crear Test Executions e importar resultados.
//
// Usa una sesión de Jira que el usuario abre una vez a mano (comando `login`) y que se guarda en
// `.xray-session/` dentro del proyecto de QA. Esa carpeta equivale a la sesión del usuario: no se
// sube a git ni se comparte.
//
// Requiere @playwright/test instalado en el proyecto de QA (lo instala la skill xray-run-tests).
// FUENTE ÚNICA: lib/xray-ui.mjs. Las copias de skills/*/scripts se generan con `npm run sync`.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const SESSION_DIR = '.xray-session';
// Identificador de la app de Xray Cloud dentro de Jira (app/entorno). Se puede cambiar con "xrayAppPath" en xray.config.json.
export const XRAY_APP_PATH = 'aabc368e-39d3-4780-bac0-728244d7a25c/58706501-3c1b-43b8-8ef3-ed808cc0378f';
const IMPORT_RESULTS_ACTION = 'Xray - Import Execution Results';

class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const n = argv[i + 1];
    if (n !== undefined && !n.startsWith('--')) { out[a.slice(2)] = n; i++; } else out[a.slice(2)] = true;
  }
  return out;
}

export function loadConfig(file = 'xray.config.json') {
  if (!fs.existsSync(file)) fail(`No existe ${file}: ejecuta este comando desde el proyecto de QA.`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export const jiraBase = (config) => {
  const base = (process.env.JIRA_BASE_URL || config.jiraBaseUrl || '').replace(/\/+$/, '');
  if (!base) fail('Falta "jiraBaseUrl" en xray.config.json');
  return base;
};

async function playwright() {
  try {
    return createRequire(path.join(process.cwd(), 'package.json'))('@playwright/test');
  } catch {
    fail('Falta Playwright en este proyecto. Ejecuta: npm install -D @playwright/test && npx playwright install chromium');
  }
}

/** Abre el navegador con la sesión guardada. Usa el Chrome instalado si existe (mejor compatibilidad con SSO). */
export async function openBrowser({ headed = false } = {}) {
  const { chromium } = await playwright();
  const options = { headless: !headed, viewport: { width: 1440, height: 900 }, acceptDownloads: true };
  try {
    return await chromium.launchPersistentContext(SESSION_DIR, { ...options, channel: 'chrome' });
  } catch {
    return chromium.launchPersistentContext(SESSION_DIR, options);
  }
}

export async function isLoggedIn(context, base) {
  try {
    const res = await context.request.get(`${base}/rest/api/3/myself`, { failOnStatusCode: false });
    return res.status() === 200 ? (await res.json()).displayName || true : false;
  } catch {
    return false;
  }
}

/** Abre una ventana para que el usuario inicie sesión en Jira (SSO incluido) y guarda la sesión. */
async function cmdLogin(args, config) {
  const base = jiraBase(config);
  fs.mkdirSync(SESSION_DIR, { recursive: true });
  const context = await openBrowser({ headed: true });
  try {
    let user = await isLoggedIn(context, base);
    if (!user) {
      const page = context.pages()[0] || (await context.newPage());
      await page.goto(base, { waitUntil: 'domcontentloaded' }).catch(() => {});
      const deadline = Date.now() + Number(args.timeout || 300) * 1000;
      while (!user && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2000));
        user = await isLoggedIn(context, base);
      }
    }
    if (!user) fail('No se ha iniciado sesión en Jira dentro del tiempo de espera.');
    return { loggedIn: true, user, sessionDir: path.resolve(SESSION_DIR) };
  } finally {
    await context.close();
  }
}

async function cmdStatus(args, config) {
  const base = jiraBase(config);
  if (!fs.existsSync(SESSION_DIR)) return { loggedIn: false, next: 'Ejecuta "login"' };
  const context = await openBrowser();
  try {
    const user = await isLoggedIn(context, base);
    return user ? { loggedIn: true, user } : { loggedIn: false, next: 'La sesión ha caducado: ejecuta "login"' };
  } finally {
    await context.close();
  }
}

// ───────────────────────── utilidades de navegador ─────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
const appPath = (config) => (config.xrayAppPath || XRAY_APP_PATH).replace(/^\/+|\/+$/g, '');

/** Abre el navegador con la sesión guardada y comprueba que sigue siendo válida. */
async function session(args, config) {
  const base = jiraBase(config);
  if (!fs.existsSync(SESSION_DIR)) fail('No hay sesión de Jira guardada. Ejecuta antes: node …/xray-ui.mjs login');
  const context = await openBrowser({ headed: Boolean(args.headed) });
  if (!(await isLoggedIn(context, base))) {
    await context.close();
    fail('La sesión de Jira ha caducado. Ejecuta: node …/xray-ui.mjs login');
  }
  return { base, context, page: context.pages()[0] || (await context.newPage()) };
}

/** Las pantallas de Xray van dentro de un iframe de otro dominio: busca el que contiene lo que se necesita. */
async function frameWith(page, pick, what, timeout = 45000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      if (await pick(frame).first().isVisible().catch(() => false)) return frame;
      if (await pick(frame).count().catch(() => 0)) return frame;
    }
    await sleep(500);
  }
  fail(`No se ha encontrado ${what} en la interfaz de Xray. Vuelve a probar con --headed para verlo.`);
}

async function jiraGet(context, base, apiPath) {
  const res = await context.request.get(base + apiPath, { failOnStatusCode: false });
  if (res.status() !== 200) fail(`Jira ha respondido ${res.status()} a GET ${apiPath}`);
  return res.json();
}

/** Las escrituras van desde la propia página de Jira, que es donde Jira acepta la sesión del navegador. */
async function jiraPost(page, base, apiPath, body) {
  if (!page.url().startsWith(base)) await page.goto(`${base}/rest/api/3/myself`, { waitUntil: 'domcontentloaded' });
  return page.evaluate(async ([url, payload]) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Atlassian-Token': 'no-check' }, body: JSON.stringify(payload) });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
  }, [apiPath, body]);
}

// ───────────────────────── importar Tests (Test Case Importer) ─────────────────────────

/** Sube un JSON al Test Case Importer, espera a que termine y guarda el fichero de resultados. */
async function cmdImportTests(args, config) {
  const file = path.resolve(args.file || fail('Falta --file <xray/import-tests-….json>'));
  if (!fs.existsSync(file)) fail(`No existe ${file}`);
  if (!file.endsWith('.json')) fail('La importación automática solo admite JSON. El CSV necesita asignar columnas a mano en el importador.');
  const tests = JSON.parse(fs.readFileSync(file, 'utf8'));
  const projectKey = args.project || config.projectKey || fail('Falta "projectKey" en xray.config.json');
  const out = path.resolve(args.out || `xray/import-results-${stamp()}.json`);

  const { base, context, page } = await session(args, config);
  try {
    await page.goto(`${base}/jira/apps/${appPath(config)}/test-case-importer`, { waitUntil: 'domcontentloaded' });
    const frame = await frameWith(page, (f) => f.getByRole('heading', { name: 'JSON', exact: true }), 'el Test Case Importer');
    // El importador sigue enseñando el resultado de la importación anterior: se anota para no confundirlo con el nuevo.
    const statusOf = async () => [
      (await frame.getByRole('alert').first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim(),
      await frame.getByRole('alert').getByRole('link').first().getAttribute('href').catch(() => ''),
    ].join(' | ');
    const before = await statusOf();
    await frame.getByRole('heading', { name: 'JSON', exact: true }).click();
    await frame.locator('input[type=file]').setInputFiles(file);
    await frame.getByRole('button', { name: 'Next' }).click();

    const select = frame.locator('input[id^="react-select"]').first();
    await select.fill(projectKey);
    await frame.getByText(new RegExp(`^${projectKey} - `)).first().waitFor({ timeout: 20000 })
      .catch(() => fail(`El importador no ofrece el proyecto ${projectKey} (¿falta el permiso de crear incidencias?).`));
    await select.press('Enter');
    await frame.getByRole('button', { name: 'Begin Import' }).click();

    const download = frame.getByRole('button', { name: /download detailed import results/i });
    const deadline = Date.now() + Number(args.timeout || 600) * 1000;
    let started = false;
    for (;;) {
      const text = await frame.locator('body').innerText().catch(() => '');
      const running = /\d+\s*%|Waiting for import job/i.test(text);
      started ||= running;
      if (!running && (await download.isVisible().catch(() => false)) && (started || (await statusOf()) !== before)) break;
      if (Date.now() > deadline) fail('El importador no ha terminado dentro del tiempo de espera. Revisa su estado en Jira antes de reintentar: puede haber creado Tests.');
      await sleep(300);
    }
    const status = (await frame.getByRole('alert').first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const [saved] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), download.click()]);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await saved.saveAs(out);

    const result = JSON.parse(fs.readFileSync(out, 'utf8'));
    const keys = (result.issues || []).map((i) => i.key);
    return {
      complete: keys.length === tests.length && !(result.errors || []).length,
      file: path.relative(process.cwd(), file), sent: tests.length, created: keys.length, keys,
      errors: result.errors || [], warnings: result.warnings || [], status,
      results: path.relative(process.cwd(), out),
      next: `node …/xray.mjs tag-features --results ${path.relative(process.cwd(), out)}`,
    };
  } finally {
    await context.close();
  }
}

// ───────────────────────── Test Execution ─────────────────────────

const ALWAYS_SET = new Set(['project', 'issuetype', 'summary', 'reporter']);

/** Convierte un valor de xray.config.json al formato que pide Jira según el tipo del campo. */
export function fieldValue(meta, value, today) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value;
  const one = (v) => (v === 'today' || v === 'hoy' ? today : v);
  const type = meta.schema?.type;
  if (type === 'option') return { value: String(value) };
  if (type === 'array') {
    const items = (Array.isArray(value) ? value : [value]).map(String);
    return meta.schema?.items === 'option' ? items.map((v) => ({ value: v })) : items;
  }
  if (type === 'date') return String(one(value));
  if (type === 'number') return Number(value);
  if (['priority', 'version', 'component', 'issuetype'].includes(type)) return { name: String(value) };
  return one(value);
}

/**
 * Campos para crear la Test Execution: los indicados con --fields (por nombre o id de campo)
 * y la lista de obligatorios que faltan, con sus valores posibles.
 */
export function executionFields(metaFields, configured = {}, today = new Date().toISOString().slice(0, 10)) {
  const fields = {};
  const unknown = [];
  const norm = (t) => String(t).trim().toLowerCase();
  for (const [name, value] of Object.entries(configured)) {
    const meta = metaFields.find((f) => f.fieldId === name || norm(f.name) === norm(name));
    if (!meta) { unknown.push(name); continue; }
    fields[meta.fieldId] = fieldValue(meta, value, today);
  }
  const missing = metaFields
    .filter((f) => f.required && !f.hasDefaultValue && !ALWAYS_SET.has(f.fieldId) && !(f.fieldId in fields))
    .map((f) => ({ name: f.name, type: f.schema?.type, options: (f.allowedValues || []).map((v) => v.value ?? v.name) }));
  return { fields, missing, unknown };
}

async function executionMeta(context, base, projectKey, typeName) {
  const types = await jiraGet(context, base, `/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  const type = (types.issueTypes || []).find((t) => t.name.toLowerCase() === typeName.toLowerCase())
    || fail(`El proyecto ${projectKey} no tiene el tipo de incidencia "${typeName}". Indícalo en testExecution.issueType.`);
  const meta = await jiraGet(context, base, `/rest/api/3/issue/createmeta/${projectKey}/issuetypes/${type.id}?maxResults=200`);
  return { type, fields: meta.fields || [] };
}

/** Los valores de los campos los da el usuario en cada ejecución (--fields), no se guardan en la configuración. */
function executionConfig(args, config) {
  let fields = {};
  if (typeof args.fields === 'string') {
    try { fields = JSON.parse(args.fields); } catch { fail('--fields debe ser un objeto JSON: --fields \'{"Nombre del campo": "valor"}\''); }
  }
  return { issueType: config.testExecution?.issueType || 'Test Execution', fields };
}

/** Solo lectura: qué campos obligatorios pide el proyecto para una Test Execution y cuáles faltan en la configuración. */
async function cmdExecutionFields(args, config) {
  const projectKey = config.projectKey || fail('Falta "projectKey" en xray.config.json');
  const exec = executionConfig(args, config);
  const { base, context } = await session(args, config);
  try {
    const { fields: metaFields } = await executionMeta(context, base, projectKey, exec.issueType);
    const { fields, missing, unknown } = executionFields(metaFields, exec.fields);
    return { issueType: exec.issueType, configured: Object.keys(fields).length, missing, unknown, ready: !missing.length && !unknown.length };
  } finally {
    await context.close();
  }
}

/** Crea la Test Execution vacía; los Tests se añaden solos al importar los resultados. */
async function cmdCreateExecution(args, config) {
  const projectKey = config.projectKey || fail('Falta "projectKey" en xray.config.json');
  const exec = executionConfig(args, config);
  const summary = typeof args.summary === 'string' ? args.summary : fail('Falta --summary "<título de la ejecución>"');
  const { base, context, page } = await session(args, config);
  try {
    const { type, fields: metaFields } = await executionMeta(context, base, projectKey, exec.issueType);
    const { fields, missing, unknown } = executionFields(metaFields, exec.fields);
    if (unknown.length) fail(`--fields tiene campos que el proyecto no ofrece: ${unknown.join(', ')}`);
    if (missing.length) {
      fail('Faltan campos obligatorios para crear la Test Execution. Pregunta sus valores al usuario y pásalos con --fields \'{"Campo": "valor"}\':\n'
        + missing.map((m) => `  - ${m.name}${m.options.length ? `: ${m.options.join(' | ')}` : ` (${m.type}${m.type === 'date' ? ', admite "today"' : ''})`}`).join('\n'));
    }
    const res = await jiraPost(page, base, '/rest/api/3/issue', { fields: { ...fields, project: { key: projectKey }, issuetype: { id: type.id }, summary } });
    if (res.status !== 201) fail(`Jira no ha creado la Test Execution (${res.status}): ${JSON.stringify(res.data).slice(0, 400)}`);
    return { created: true, key: res.data.key, id: res.data.id, url: `${base}/browse/${res.data.key}`, summary };
  } finally {
    await context.close();
  }
}

/** Lee del tablero de Xray cuántos Tests tiene la ejecución y en qué estado. */
async function readExecution(page, base, config, key, id) {
  const project = key.split('-').slice(0, -1).join('-');
  await page.goto(`${base}/jira/software/projects/${project}/apps/${appPath(config)}/testing-board#page=test-execution-board&testExecutionId=${id}&testPlanId=`, { waitUntil: 'domcontentloaded' });
  const frame = await frameWith(page, (f) => f.getByText(/TOTAL TESTS:/), 'el resumen de la Test Execution', 30000);
  await sleep(2000);
  const total = Number(((await frame.getByText(/TOTAL TESTS:/).first().innerText()).match(/TOTAL TESTS:\s*(\d+)/) || [])[1]);
  const statuses = {};
  for (const label of await frame.getByRole('listitem').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.getAttribute('title') || ''))) {
    const m = label.match(/^([A-Z][A-Z _]*):\s*(\d+)/);
    if (m) statuses[m[1].trim()] = Number(m[2]);
  }
  return { total, statuses };
}

/** Estados del fichero de resultados, con el nombre que les da el tablero de Xray. */
export function statusCounts(results) {
  const counts = {};
  for (const r of results) {
    const name = String(r.status || '').toUpperCase() === 'TODO' ? 'TO DO' : String(r.status || '').toUpperCase();
    counts[name] = (counts[name] || 0) + 1;
  }
  return counts;
}

/**
 * ¿Refleja la ejecución los resultados enviados? Si solo contiene esos Tests, los estados deben coincidir;
 * si ya tenía otros, basta con que cada estado tenga al menos los enviados.
 */
export function matchesResults(state, expected) {
  const sent = Object.values(expected).reduce((a, b) => a + b, 0);
  if (!state || !(state.total >= sent)) return false;
  return Object.entries(expected).every(([name, n]) => (state.total === sent ? (state.statuses[name] || 0) === n : (state.statuses[name] || 0) >= n));
}

async function cmdExecutionStatus(args, config) {
  const key = args.exec || fail('Falta --exec <clave de la Test Execution>');
  const { base, context, page } = await session(args, config);
  try {
    const issue = await jiraGet(context, base, `/rest/api/3/issue/${key}?fields=summary`);
    return { key, summary: issue.fields.summary, ...(await readExecution(page, base, config, key, issue.id)) };
  } finally {
    await context.close();
  }
}

/** Sube el fichero de resultados con la acción "Xray - Import Execution Results" de la Test Execution. */
async function cmdImportResults(args, config) {
  const key = args.exec || fail('Falta --exec <clave de la Test Execution>');
  const file = path.resolve(args.file || fail('Falta --file <xray/results-….json>'));
  if (!fs.existsSync(file)) fail(`No existe ${file}`);
  const results = JSON.parse(fs.readFileSync(file, 'utf8')).tests || [];
  if (!results.length) fail(`${file} no contiene ningún resultado.`);
  const expected = statusCounts(results);

  const { base, context, page } = await session(args, config);
  try {
    const issue = await jiraGet(context, base, `/rest/api/3/issue/${key}?fields=summary,issuetype`);
    await page.goto(`${base}/browse/${key}`, { waitUntil: 'domcontentloaded' });
    const more = page.getByTestId('issue-meatball-menu--trigger').or(page.getByRole('button', { name: /^(More actions|Más acciones)$/ })).first();
    await more.click({ timeout: 45000 });
    const action = page.getByRole('menuitem', { name: IMPORT_RESULTS_ACTION });
    await action.waitFor({ timeout: 15000 })
      .catch(() => fail(`${key} (${issue.fields.issuetype.name}) no ofrece la acción "${IMPORT_RESULTS_ACTION}". Tiene que ser una Test Execution.`));
    await action.click();

    const frame = await frameWith(page, (f) => f.locator('input[type=file]'), 'el diálogo de importación de resultados');
    await frame.locator('input[type=file]').setInputFiles(file);
    await frame.getByRole('button', { name: 'Submit' }).click();
    // El diálogo se cierra enseguida. Si Xray rechaza el fichero lo avisa unos segundos después en la página de Jira;
    // si lo acepta no avisa de nada, así que la confirmación se lee de la propia ejecución.
    const errorUntil = Date.now() + 20000;
    while (Date.now() < errorUntil) {
      const alerts = await page.getByRole('alert').allInnerTexts().catch(() => []);
      const notice = alerts.find((t) => /Error Importing Execution Results/i.test(t));
      if (notice) fail(`Xray ha rechazado el fichero de resultados: ${notice.replace(/\s+/g, ' ').replace(/\bDismiss\b/g, '').trim()}`);
      await sleep(300);
    }

    const deadline = Date.now() + Number(args.timeout || 180) * 1000;
    let state = null;
    for (;;) {
      state = await readExecution(page, base, config, key, issue.id).catch(() => null);
      if (state && matchesResults(state, expected)) break;
      if (Date.now() > deadline) {
        fail(`Xray no ha mostrado ningún error, pero ${key} todavía no refleja los resultados (${JSON.stringify(state)}). `
          + `Compruébalo dentro de un momento con: execution-status --exec ${key}`);
      }
      await sleep(5000);
    }
    return { imported: true, key, url: `${base}/browse/${key}`, sent: results.length, ...state };
  } finally {
    await context.close();
  }
}

function cmdLogout() {
  fs.rmSync(SESSION_DIR, { recursive: true, force: true });
  return { loggedIn: false, removed: path.resolve(SESSION_DIR) };
}

const COMMANDS = {
  login: cmdLogin, status: cmdStatus, logout: cmdLogout,
  'import-tests': cmdImportTests, 'execution-fields': cmdExecutionFields, 'create-execution': cmdCreateExecution,
  'import-results': cmdImportResults, 'execution-status': cmdExecutionStatus,
};

const HELP = `xray-automation · interfaz de Xray · uso: node xray-ui.mjs <comando>   (desde el proyecto de QA)

  login [--timeout 300]   Abre una ventana para iniciar sesión en Jira y guarda la sesión en ${SESSION_DIR}/
  status                  Indica si la sesión guardada sigue siendo válida
  logout                  Borra la sesión guardada

  import-tests --file <xray/import-tests-….json> [--out <fichero>]
                          Sube el JSON al Test Case Importer y guarda el fichero de resultados (ESCRIBE en Jira)
  execution-fields [--fields '<json>']
                          Campos obligatorios de una Test Execution en el proyecto, con sus valores posibles
  create-execution --summary "<título>" --fields '{"Campo": "valor"}'
                          Crea una Test Execution vacía con los valores que ha dado el usuario (ESCRIBE en Jira)
  import-results --exec <clave> --file <xray/results-….json>
                          Importa los resultados en esa Test Execution; Xray le añade los Tests (ESCRIBE en Jira)
  execution-status --exec <clave>
                          Total de Tests y estados de una Test Execution

  Opciones comunes: --headed (ver el navegador), --timeout <segundos>`;

export async function main(argv, commands = COMMANDS) {
  const args = parseArgs(argv);
  const cmd = args._[0];
  if (!cmd || cmd === 'help') { console.log(HELP); return 0; }
  if (!commands[cmd]) { console.error(`Comando desconocido: ${cmd}\n\n${HELP}`); return 1; }
  try {
    console.log(JSON.stringify(await commands[cmd](args, loadConfig()), null, 2));
    return 0;
  } catch (e) {
    console.error(e instanceof UserError ? `Error: ${e.message}` : e.stack || String(e));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
