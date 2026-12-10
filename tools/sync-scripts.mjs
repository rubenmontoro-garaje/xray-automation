#!/usr/bin/env node
// Copia los scripts de lib/ (CLI y comprobación de requisitos) a cada skill. Cada skill lleva su propia copia porque en Copilot
// los scripts solo se pueden referenciar con rutas relativas al SKILL.md.
// Con --check no escribe: termina con error si alguna copia difiere.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
let stale = 0;

for (const name of ['xray.mjs', 'xray-ui.mjs', 'check-requirements.sh', 'check-requirements.ps1']) {
  const source = fs.readFileSync(path.join(root, 'lib', name));
  for (const skill of fs.readdirSync(path.join(root, 'skills'))) {
    const target = path.join(root, 'skills', skill, 'scripts', name);
    const same = fs.existsSync(target) && fs.readFileSync(target).equals(source);
    if (same) continue;
    if (check) { console.error(`Desactualizado: ${path.relative(root, target)}`); stale++; continue; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source);
    console.log(`Actualizado: ${path.relative(root, target)}`);
  }
}
if (stale) { console.error('Ejecuta "npm run sync".'); process.exit(1); }
