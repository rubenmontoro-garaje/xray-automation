# xray-automation · comprueba los requisitos de una skill antes de empezar.
# Uso (desde la carpeta del proyecto de QA):  powershell -NoProfile -File check-requirements.ps1 generate|run
# Termina con código 1 si falta algo imprescindible. No instala ni modifica nada.
# FUENTE ÚNICA: lib/check-requirements.ps1 (y su gemelo .sh). Las copias de skills/*/scripts se generan con `npm run sync`.
param([string]$Skill = '')

if ($Skill -ne 'generate' -and $Skill -ne 'run') {
  [Console]::Error.WriteLine('Uso: powershell -NoProfile -File check-requirements.ps1 generate|run')
  exit 2
}

$script:missing = $false
function Ok($text)   { Write-Output "OK     $text" }
function Warn($text) { Write-Output "AVISO  $text" }
function Miss($text) { Write-Output "FALTA  $text"; $script:missing = $true }
function Has($name)  { return [bool](Get-Command $name -ErrorAction SilentlyContinue) }

# Node.js 20 o superior: lo usa la CLI del plugin en las dos skills.
if (Has 'node') {
  $version = (& node -v 2>$null)
  $major = 0
  [void][int]::TryParse(($version -replace '^v', '').Split('.')[0], [ref]$major)
  if ($major -ge 20) { Ok "Node.js $version" } else { Miss "Node.js 20 o superior (instalado: $version). https://nodejs.org" }
} else {
  Miss 'Node.js 20 o superior. https://nodejs.org'
}

# npm: imprescindible para ejecutar tests; para generar solo hace falta en la subida automática.
if (Has 'npm') { Ok "npm $(& npm -v 2>$null)" }
elseif ($Skill -eq 'run') { Miss 'npm (viene con Node.js)' }
else { Warn 'npm no está: solo hace falta para la subida automática a Xray' }

# Proyecto de QA.
$here = (Get-Location).Path
if (Test-Path 'xray.config.json') { Ok "Proyecto de QA: xray.config.json en $here" }
else { Warn "No hay xray.config.json en ${here}: la skill lo crea en el paso 1 (comprueba que estás en la carpeta del proyecto de QA)" }

# Dependencias del proyecto de QA.
if (Test-Path 'node_modules/@playwright/test') { Ok '@playwright/test instalado' }
elseif ($Skill -eq 'run') { Warn '@playwright/test sin instalar: la skill lo instala en el paso 1 (npm install)' }
else { Warn '@playwright/test sin instalar: hace falta para la subida automática a Xray (npm install -D @playwright/test); la subida manual no lo necesita' }

if ($Skill -eq 'run') {
  if (Test-Path 'node_modules/playwright-bdd') { Ok 'playwright-bdd instalado' }
  else { Warn 'playwright-bdd sin instalar: la skill lo instala en el paso 1 (npm install)' }
  if (Test-Path 'review-gate.ts') { Ok 'review-gate.ts presente (los tests exigen aprobar antes los test cases)' }
  elseif (Test-Path 'playwright.config.ts') { Warn 'Falta review-gate.ts: cópialo de templates/ y añade globalSetup a playwright.config.ts' }
}

# Navegador: Chromium de Playwright o Chrome instalado.
$caches = @($env:PLAYWRIGHT_BROWSERS_PATH, (Join-Path $env:LOCALAPPDATA 'ms-playwright'), (Join-Path $HOME '.cache/ms-playwright'), (Join-Path $HOME 'Library/Caches/ms-playwright')) | Where-Object { $_ }
$chromium = [bool]($caches | Where-Object { Test-Path (Join-Path $_ 'chromium*') })
$chromePaths = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")
$chrome = [bool]($chromePaths | Where-Object { $_ -and (Test-Path $_) })
if ($Skill -eq 'run') {
  if ($chromium) { Ok 'Navegador para los tests: Chromium de Playwright' }
  else { Warn 'Chromium de Playwright sin instalar: npx playwright install chromium' }
} elseif ($chromium) { Ok 'Navegador para la subida automática: Chromium de Playwright' }
elseif ($chrome) { Ok 'Navegador para la subida automática: Google Chrome' }
else { Warn 'Sin navegador para la subida automática a Xray: npx playwright install chromium' }

# Sesión de Jira para la interfaz de Xray.
if (Test-Path '.xray-session') { Ok 'Hay una sesión de Jira guardada (xray-ui.mjs status dice si sigue siendo válida)' }
else { Warn 'Sin sesión de Jira guardada: la subida automática pedirá iniciar sesión (xray-ui.mjs login)' }

if ($script:missing) { Write-Output 'RESULTADO: faltan requisitos imprescindibles'; exit 1 }
Write-Output 'RESULTADO: listo'
