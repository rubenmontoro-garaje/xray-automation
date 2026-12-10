import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, fieldValue, executionFields, statusCounts, matchesResults } from '../lib/xray-ui.mjs';

const META = [
  { fieldId: 'summary', name: 'Summary', required: true, schema: { type: 'string' } },
  { fieldId: 'project', name: 'Project', required: true, schema: { type: 'project' } },
  { fieldId: 'issuetype', name: 'Issue Type', required: true, schema: { type: 'issuetype' } },
  { fieldId: 'customfield_1', name: 'Inicio', required: true, schema: { type: 'date' } },
  { fieldId: 'customfield_2', name: 'Plan de pruebas', required: true, schema: { type: 'option' }, allowedValues: [{ value: 'Regresión' }, { value: 'UAT' }] },
  { fieldId: 'customfield_3', name: 'Con valor por defecto', required: true, hasDefaultValue: true, schema: { type: 'option' } },
  { fieldId: 'labels', name: 'Labels', required: false, schema: { type: 'array', items: 'string' } },
  { fieldId: 'customfield_4', name: 'Entornos', required: false, schema: { type: 'array', items: 'option' } },
];

test('parseArgs separa opciones con valor, banderas y posicionales', () => {
  assert.deepEqual(parseArgs(['import-results', '--exec', 'QA-1', '--headed']), { _: ['import-results'], exec: 'QA-1', headed: true });
});

test('fieldValue adapta el valor al tipo del campo de Jira', () => {
  assert.deepEqual(fieldValue(META[4], 'UAT', '2026-01-02'), { value: 'UAT' });
  assert.equal(fieldValue(META[3], 'today', '2026-01-02'), '2026-01-02');
  assert.equal(fieldValue(META[3], '2026-03-04', '2026-01-02'), '2026-03-04');
  assert.deepEqual(fieldValue(META[6], 'auto', '2026-01-02'), ['auto']);
  assert.deepEqual(fieldValue(META[7], ['PRE', 'DEV'], '2026-01-02'), [{ value: 'PRE' }, { value: 'DEV' }]);
  assert.deepEqual(fieldValue(META[4], { id: '7' }, '2026-01-02'), { id: '7' });
});

test('executionFields lista los obligatorios que faltan, con sus opciones', () => {
  const { fields, missing, unknown } = executionFields(META, {}, '2026-01-02');
  assert.deepEqual(fields, {});
  assert.deepEqual(unknown, []);
  assert.deepEqual(missing, [
    { name: 'Inicio', type: 'date', options: [] },
    { name: 'Plan de pruebas', type: 'option', options: ['Regresión', 'UAT'] },
  ]);
});

test('executionFields resuelve los campos por nombre o por id y avisa de los desconocidos', () => {
  const { fields, missing, unknown } = executionFields(META, { 'plan de pruebas': 'UAT', customfield_1: 'today', 'No existe': 1 }, '2026-01-02');
  assert.deepEqual(fields, { customfield_2: { value: 'UAT' }, customfield_1: '2026-01-02' });
  assert.deepEqual(missing, []);
  assert.deepEqual(unknown, ['No existe']);
});

test('statusCounts usa el nombre que muestra el tablero de Xray', () => {
  assert.deepEqual(statusCounts([{ status: 'PASSED' }, { status: 'passed' }, { status: 'TODO' }, { status: 'FAILED' }]), { PASSED: 2, 'TO DO': 1, FAILED: 1 });
});

test('matchesResults exige estados exactos en una ejecución solo con esos Tests', () => {
  const expected = { PASSED: 1, 'TO DO': 1 };
  assert.equal(matchesResults({ total: 2, statuses: { PASSED: 1, 'TO DO': 1 } }, expected), true);
  assert.equal(matchesResults({ total: 2, statuses: { 'TO DO': 2 } }, expected), false);
  assert.equal(matchesResults({ total: 0, statuses: {} }, expected), false);
  assert.equal(matchesResults(null, expected), false);
  assert.equal(matchesResults({ total: 5, statuses: { PASSED: 3, 'TO DO': 1, FAILED: 1 } }, expected), true);
  assert.equal(matchesResults({ total: 5, statuses: { PASSED: 5 } }, expected), false);
});
