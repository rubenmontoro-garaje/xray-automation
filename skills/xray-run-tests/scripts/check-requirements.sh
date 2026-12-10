#!/usr/bin/env bash
# xray-automation · comprueba los requisitos de una skill antes de empezar.
# Uso (desde la carpeta del proyecto de QA):  bash check-requirements.sh generate|run
# Termina con código 1 si falta algo imprescindible. No instala ni modifica nada.
# FUENTE ÚNICA: lib/check-requirements.sh (y su gemelo .ps1). Las copias de skills/*/scripts se generan con `npm run sync`.

skill="${1:-}"
if [ "$skill" != "generate" ] && [ "$skill" != "run" ]; then
  echo "Uso: bash check-requirements.sh generate|run" >&2
  exit 2
fi

missing=0
ok()   { echo "OK     $1"; }
warn() { echo "AVISO  $1"; }
miss() { echo "FALTA  $1"; missing=1; }

# Node.js 20 o superior: lo usa la CLI del plugin en las dos skills.
if command -v node >/dev/null 2>&1; then
  version="$(node -v 2>/dev/null)"
  major="${version#v}"; major="${major%%.*}"
  if [ "${major:-0}" -ge 20 ] 2>/dev/null; then ok "Node.js $version"
  else miss "Node.js 20 o superior (instalado: ${version:-desconocido}). https://nodejs.org"; fi
else
  miss "Node.js 20 o superior. https://nodejs.org"
fi

# npm: imprescindible para ejecutar tests; para generar solo hace falta en la subida automática.
if command -v npm >/dev/null 2>&1; then ok "npm $(npm -v 2>/dev/null)"
elif [ "$skill" = "run" ]; then miss "npm (viene con Node.js)"
else warn "npm no está: solo hace falta para la subida automática a Xray"; fi

# Proyecto de QA.
if [ -f xray.config.json ]; then ok "Proyecto de QA: xray.config.json en $(pwd)"
else warn "No hay xray.config.json en $(pwd): la skill lo crea en el paso 1 (comprueba que estás en la carpeta del proyecto de QA)"; fi

# Dependencias del proyecto de QA.
if [ -d node_modules/@playwright/test ]; then ok "@playwright/test instalado"
elif [ "$skill" = "run" ]; then warn "@playwright/test sin instalar: la skill lo instala en el paso 1 (npm install)"
else warn "@playwright/test sin instalar: hace falta para la subida automática a Xray (npm install -D @playwright/test); la subida manual no lo necesita"; fi

if [ "$skill" = "run" ]; then
  if [ -d node_modules/playwright-bdd ]; then ok "playwright-bdd instalado"
  else warn "playwright-bdd sin instalar: la skill lo instala en el paso 1 (npm install)"; fi
  if [ -f review-gate.ts ]; then ok "review-gate.ts presente (los tests exigen aprobar antes los test cases)"
  elif [ -f playwright.config.ts ]; then warn "Falta review-gate.ts: cópialo de templates/ y añade globalSetup a playwright.config.ts"; fi
fi

# Navegador: Chromium de Playwright o Chrome instalado.
chromium=0
for dir in "${PLAYWRIGHT_BROWSERS_PATH:-}" "$HOME/Library/Caches/ms-playwright" "$HOME/.cache/ms-playwright"; do
  if [ -n "$dir" ] && ls -d "$dir"/chromium* >/dev/null 2>&1; then chromium=1; break; fi
done
chrome=0
if [ -d "/Applications/Google Chrome.app" ] || command -v google-chrome >/dev/null 2>&1 || command -v google-chrome-stable >/dev/null 2>&1; then chrome=1; fi
if [ "$skill" = "run" ]; then
  if [ "$chromium" -eq 1 ]; then ok "Navegador para los tests: Chromium de Playwright"
  else warn "Chromium de Playwright sin instalar: npx playwright install chromium"; fi
elif [ "$chromium" -eq 1 ]; then ok "Navegador para la subida automática: Chromium de Playwright"
elif [ "$chrome" -eq 1 ]; then ok "Navegador para la subida automática: Google Chrome"
else warn "Sin navegador para la subida automática a Xray: npx playwright install chromium"; fi

# Sesión de Jira para la interfaz de Xray.
if [ -d .xray-session ]; then ok "Hay una sesión de Jira guardada (xray-ui.mjs status dice si sigue siendo válida)"
else warn "Sin sesión de Jira guardada: la subida automática pedirá iniciar sesión (xray-ui.mjs login)"; fi

if [ "$missing" -eq 1 ]; then echo "RESULTADO: faltan requisitos imprescindibles"; exit 1; fi
echo "RESULTADO: listo"
