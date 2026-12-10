# xray-automation

Plugin para **Claude** y **GitHub Copilot** que automatiza los test cases de Xray (Jira Cloud) con Gherkin y Playwright. Incluye dos skills:

| Skill | Qué hace |
|---|---|
| `xray-generate-tests` | Lee user stories y la app o su repo, escribe los escenarios Gherkin y los importa en Xray con el **Test Case Importer** |
| `xray-run-tests` | Convierte los escenarios en tests de Playwright (Given/When/Then), los ejecuta, decide si cada test pasa, falla o necesita revisión manual, genera un informe y sube los resultados a una **Test Execution** de Xray |

## Permisos y claves

El plugin **no necesita API Key de Xray**. Genera los ficheros que Xray sabe importar y los sube por la interfaz de Xray con un navegador (Playwright) y **tu propia sesión de Jira**. Todo lo que escribe en Jira lo hace con tus permisos y pidiéndote confirmación antes.

| Qué | Fichero | Cómo se sube |
|---|---|---|
| Test cases | `xray/import-tests-<fecha>.json` | `xray-ui.mjs import-tests`: Test Case Importer → JSON, y guarda el fichero de resultados |
| Test Execution | — | `xray-ui.mjs create-execution`: crea la incidencia con los valores que te pregunta en cada ejecución |
| Resultados | `xray/results-<fecha>.json` | `xray-ui.mjs import-results`: acción "Xray - Import Execution Results" de la Test Execution |

- **Sesión de Jira.** La primera vez se abre una ventana para que inicies sesión como siempre (vale SSO). La sesión queda en `.xray-session/` del proyecto de QA: equivale a tu sesión de Jira, no la subas a git ni la compartas. `xray-ui.mjs logout` la borra.
- **Sin navegador** (entorno remoto) todo se puede hacer a mano con los mismos ficheros: Testing Board → Test Case Importer, y menú ⋯ de la Test Execution → Xray - Import Execution Results.
- El importador no crea el enlace entre cada Test y su tarjeta: el plugin lo crea por la API de Jira, con el token y tu permiso.

- **Sin ningún token** se pueden generar e importar los Tests y subir resultados: pegas las historias en el chat.
- **Opcional:** un MCP de Jira, o un token personal de Jira en `.env` (`JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`), para leer las historias del tablero, comprobar la importación y, si lo apruebas, crear los enlaces Test → tarjeta. El token lo crea cada persona en https://id.atlassian.com/manage-profile/security/api-tokens.
- **En Jira** necesitas "Create Issues" en el proyecto y el permiso global "Make Bulk Changes" para usar el Test Case Importer.

Requisito local: Node.js 20 o superior. Cada skill empieza ejecutando `scripts/check-requirements.sh` (o `.ps1` en Windows), que comprueba Node, npm, las dependencias del proyecto de QA, el navegador y la sesión de Jira, sin instalar nada.

## Instalación

Sustituye `<repo>` por la URL de Git o `owner/repo` donde publiques este repositorio, o por su ruta local.

**Claude Code (CLI)**

```bash
claude plugin marketplace add <repo>
claude plugin install xray-automation@xray-automation
```

**Claude Desktop, pestaña Code.** Comparte la configuración con la CLI: instalado con los comandos anteriores, aparece también en Desktop. También desde **+ → Add plugins**.

**Claude Desktop, Cowork.** En **Customize → Plugins**, añade el marketplace de GitHub o sube `dist/xray-automation.zip` (`npm run zip`). Soporte parcial: Cowork ejecuta en una máquina virtual, así que hay que permitir tu dominio de Jira en *Settings → Capabilities → Allowed websites* si usas el token, y ejecutar Playwright contra una app local puede no funcionar. Para ejecutar tests usa la pestaña Code.

**Claude Desktop, Chat.** No soportado: no tiene acceso a ficheros ni navegador locales.

**Copilot CLI**

```bash
copilot plugin marketplace add <repo>
copilot plugin install xray-automation@xray-automation
```

**Copilot en VS Code.** Añade el repositorio en el ajuste `chat.plugins.marketplaces` (o la carpeta local en `chat.pluginLocations`) e instala el plugin desde el chat.

## Uso

Trabaja en un **proyecto de QA** (una carpeta o repo aparte del de la app). Pide, por ejemplo:

- "Genera los test cases de Xray para IWA-12 y IWA-13"
- "Ejecuta los tests de la historia IWA-12 y prepárame los resultados para Xray"

Estructura que se crea en el proyecto de QA:

```
xray.config.json        # projectKey, boardId, jiraBaseUrl, appBaseUrl, appLocale, appRepoPath, linkType
review-gate.ts          # impide ejecutar tests sin haber aprobado los test cases
.xray-session/          # sesión de Jira del navegador (fuera de git)
features/               # .feature, uno por historia
steps/                  # definiciones de pasos de Playwright
xray/                   # ficheros de importación y de resultados de Xray
reports/<fecha>/informe.md
```

**Los test cases se enseñan siempre antes de ejecutarlos.** `xray.mjs review` abre una página con todos ellos y, hasta que los apruebas, Playwright se niega a arrancar; si un `.feature` cambia después, hay que volver a aprobarlos.

Los tests se ejecutan contra un entorno desplegado (PRE, DEV…) siempre que exista; el entorno local es el último recurso.

Estados que se suben a Xray: pasa → `PASSED`, falla → `FAILED`, revisión manual → `TODO` con un comentario que explica qué comprobar.

## Desarrollo

```bash
npm test         # tests unitarios de la CLI
npm run sync     # copia lib/xray.mjs a cada skill (ejecutar tras editar lib/)
npm run zip      # dist/xray-automation.zip
```

La CLI se edita en `lib/xray.mjs`. Cada skill lleva una copia en `scripts/` porque Copilot solo permite referenciar scripts por ruta relativa a la skill.
