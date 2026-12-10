#!/usr/bin/env node
// Genera dist/xray-automation.zip con solo lo que necesita el plugin (para subirlo en Cowork).
// Usa el comando `zip` del sistema (macOS y Linux lo traen; en Windows, usar el marketplace de GitHub).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
execFileSync(process.execPath, [path.join(root, 'tools/sync-scripts.mjs')], { stdio: 'inherit' });

const out = path.join(root, 'dist', 'xray-automation.zip');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.rmSync(out, { force: true });
execFileSync('zip', ['-r', '-q', out, '.claude-plugin/plugin.json', 'skills', 'README.md', '-x', '*.DS_Store'], { cwd: root, stdio: 'inherit' });
console.log(`Creado ${path.relative(root, out)} (${fs.statSync(out).size} bytes)`);
