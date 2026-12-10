import fs from 'node:fs';
import { defineConfig } from '@playwright/test';
import { defineBddConfig, cucumberReporter } from 'playwright-bdd';

// Carga .env si existe (credenciales de la app de pruebas, APP_BASE_URL…).
try { process.loadEnvFile('.env'); } catch {}

// La URL de la app sale de APP_BASE_URL o de "appBaseUrl" en xray.config.json.
const config = fs.existsSync('xray.config.json') ? JSON.parse(fs.readFileSync('xray.config.json', 'utf8')) : {};

// El reintento de fallidos (npm run test:rerun) escribe en carpetas propias para no pisar
// el informe ni las evidencias de la ejecución completa.
const rerun = process.argv.includes('--last-failed');

const testDir = defineBddConfig({
  features: 'features/**/*.feature',
  steps: 'steps/**/*.ts',
  // Un escenario con pasos sin definir no bloquea la ejecución: se omite y queda como pendiente de revisión manual.
  missingSteps: 'skip-scenario',
});

export default defineConfig({
  testDir,
  // No se ejecuta nada hasta que el usuario ha visto y aprobado los test cases (ver review-gate.ts).
  globalSetup: './review-gate.ts',
  // Sin reintentos automáticos: el reintento se hace aparte (npm run test:rerun) para detectar resultados inestables.
  retries: 0,
  reporter: [
    ['list'],
    // Informe Cucumber JSON que lee la CLI de xray-automation. Incluye las capturas, pero no vídeos ni trazas.
    cucumberReporter('json', {
      outputFile: rerun ? 'reports/cucumber-rerun.json' : 'reports/cucumber.json',
      skipAttachments: ['video/webm', 'application/zip'],
    }),
    ['html', { open: 'never', outputFolder: rerun ? 'reports/html-rerun' : 'reports/html' }],
  ],
  outputDir: rerun ? 'test-results-rerun' : 'test-results',
  use: {
    baseURL: process.env.APP_BASE_URL || config.appBaseUrl,
    // Idioma del navegador: muchas apps eligen con él el idioma en que se muestran.
    locale: process.env.APP_LOCALE || config.appLocale || undefined,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
