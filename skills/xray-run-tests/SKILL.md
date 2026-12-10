---
name: xray-run-tests
description: Ejecuta los test cases Gherkin de Xray como tests reales de Playwright (Given/When/Then con playwright-bdd), decide por cada test si pasa, falla o necesita revisión manual, escribe un informe y genera el fichero de resultados listo para importar en la Test Execution de Xray (Jira Cloud), sin API Key de Xray. Úsala cuando el usuario pida ejecutar, automatizar o lanzar los test cases, features o escenarios de Xray, pasar los tests de una historia, o actualizar los resultados de ejecución en Jira/Xray. Use when asked to automate or run Gherkin/Xray test cases with Playwright and report results.
argument-hint: <historias, features o tags a ejecutar (opcional)>
---

# Ejecutar test cases de Xray con Playwright

Conviertes los `.feature` del proyecto de QA en tests reales de Playwright, los ejecutas, juzgas cada resultado y entregas un informe y los resultados en Xray. Solo escribes en Jira al final (crear la Test Execution e importar los resultados, paso 7), con el navegador y la sesión del usuario, y **siempre después de que lo apruebe**.

## Antes de nada: comprobar requisitos

**Ejecuta esto siempre al empezar**, desde la carpeta del proyecto de QA, antes de cualquier otro paso:

```bash
bash "<directorio de esta skill>/scripts/check-requirements.sh" run
```

En Windows, sin bash:

```powershell
powershell -NoProfile -File "<directorio de esta skill>\scripts\check-requirements.ps1" run
```

No instala ni cambia nada. Cada línea empieza por `OK`, `AVISO` o `FALTA`:

- `FALTA` (el script termina con error): para aquí, explica al usuario qué falta y cómo instalarlo, y no sigas hasta que esté resuelto.
- `AVISO`: no bloquea; indica qué se instalará o qué camino manual queda. Tenlo en cuenta en el paso correspondiente.

## La CLI

Junto a este fichero está `scripts/xray.mjs` (Node ≥ 20, sin dependencias). Ejecútala **desde la carpeta del proyecto de QA**, con la ruta absoluta del script:

```bash
node "<directorio de esta skill>/scripts/xray.mjs" <comando>
```

En Claude Code el directorio de esta skill es `${CLAUDE_SKILL_DIR}`. Si ves esa variable sin sustituir, usa la ruta de la carpeta donde está este `SKILL.md`. Todos los comandos devuelven JSON.

Para lo que hay que hacer en la interfaz de Xray (subir ficheros, crear la Test Execution) está `scripts/xray-ui.mjs`, que maneja un navegador con Playwright y **la sesión de Jira del propio usuario**. Se ejecuta igual, desde el proyecto de QA, y necesita `@playwright/test` instalado en él (`npm install -D @playwright/test` si falta).

```bash
node …/xray-ui.mjs status    # ¿hay sesión de Jira guardada y sigue siendo válida?
node …/xray-ui.mjs login     # abre una ventana para que el usuario inicie sesión (vale SSO y verificación en dos pasos)
```

`login` solo lo puede completar el usuario: avísale de que se abre una ventana y espera. La sesión se guarda en `.xray-session/` dentro del proyecto de QA: equivale a su sesión de Jira, así que debe estar en `.gitignore` y no se copia ni se comparte. `logout` la borra. Si no hay navegador con ventana (entorno remoto) o el usuario no quiere guardar la sesión, usa el camino manual de cada paso.

## Paso 1. Preparar el proyecto de QA

Los tests viven en un **proyecto de QA aparte**, no en el repo de la app. Si a la carpeta le falta `playwright.config.ts`:

1. Copia el contenido de `templates/` (junto a este fichero) sin sobrescribir lo que ya exista. Renombra `gitignore` a `.gitignore` y `env.example` a `.env.example`.
2. `npm install` y `npx playwright install chromium`.
3. Rellena `appBaseUrl` en `xray.config.json` con la URL de la app a probar.

**Dónde se prueba.** Siempre que exista, contra un **entorno desplegado** (PRE, DEV, QA…): pregunta su URL al usuario si no la sabes. Solo si no hay ninguno disponible, se prueba en local: usa el repo si ya está en la máquina o pide el enlace de git para clonarlo, y arráncalo siguiendo su README. No propongas el entorno local como primera opción.

Si la app cuelga de una ruta (por ejemplo `https://host/app/`), pon esa ruta **con la barra final** en `appBaseUrl` y navega en los steps con rutas relativas sin barra inicial (`page.goto('clientes/alta')`); con barra inicial Playwright descarta la ruta base.

Si los textos de la app dependen del idioma del navegador, fija `appLocale` en `xray.config.json` (por ejemplo `es-ES`) para que coincidan con los de los escenarios.

Comprueba que la app responde en esa URL antes de ejecutar nada. Si hace falta VPN o un usuario de pruebas, pregúntalo; las credenciales de la app van en `.env`, nunca en los `.feature` ni en el código. En un entorno compartido no ejecutes escenarios que creen datos reales (contrataciones, pagos, envíos de correo) sin confirmarlo con el usuario.

## Paso 2. Qué se ejecuta

Por defecto, todos los `.feature` de `features/`. Si el usuario pide una historia o un subconjunto, filtra con tags: `npx playwright test --grep "@REQ_IWA-12"`.

Los escenarios deben tener `@TEST_<CLAVE>` para que su resultado llegue a Xray. Si faltan, avisa: se pueden ejecutar igualmente, pero quedarán fuera del fichero de resultados hasta importarlos con la skill `xray-generate-tests`.

**Antes de ejecutar, el usuario tiene que haber visto y aprobado los test cases. Siempre.** El proyecto lo impone: `playwright.config.ts` carga `review-gate.ts`, que impide la ejecución si los `.feature` actuales no están aprobados.

```bash
node …/xray.mjs review --status     # ¿están enseñados y aprobados los .feature actuales?
node …/xray.mjs review              # abre la página con todos los test cases y devuelve la lista
node …/xray.mjs review --approved   # solo después de que el usuario diga que los aprueba
```

Si no están aprobados: ejecuta `review`, enseña también la lista en el chat, y **espera la respuesta del usuario**. `review --approved` registra una decisión suya: no lo ejecutes por tu cuenta, ni edites `.xray-review.json`, ni quites `review-gate.ts` de la configuración. Si el proyecto de QA es anterior y no tiene `review-gate.ts`, cópialo de `templates/` y añade `globalSetup: './review-gate.ts'` a `playwright.config.ts`. Cualquier cambio en un `.feature` (salvo añadir `@TEST_`) obliga a enseñarlos de nuevo.

## Paso 3. Escribir los steps

Lee `references/playwright-bdd.md` y síguela. Para cada paso Gherkin sin implementar, crea su definición en `steps/*.steps.ts`:

- **Reutiliza** los steps existentes; crea solo los que faltan, parametrizados con `{string}` / `{int}`.
- **Los selectores salen de la app real**: inspecciona la página del entorno desplegado y, si tienes el repo (`appRepoPath`), léelo. El entorno puede llevar una versión distinta de la del repo: manda lo que ves en la página. Prefiere `getByRole`, `getByLabel`, `getByTestId`.
- **No inventes selectores ni comportamiento.** Si no puedes verificar cómo se hace un paso, déjalo sin implementar: el escenario saldrá como pendiente de revisión manual, que es la respuesta correcta.
- **Cada `Then` lleva una aserción `expect` que compruebe exactamente lo que dice el paso.** Un `Then` sin aserción real hace que el test pase sin probar nada.
- No cambies un `.feature` para que el test pase. Si el escenario está mal, díselo al usuario.

## Paso 4. Ejecutar

```bash
npm test                 # bddgen && playwright test → reports/cucumber.json
npm run test:rerun       # solo si hubo fallos: repite los fallidos → reports/cucumber-rerun.json
```

El reintento escribe en carpetas propias (`reports/html-rerun`, `test-results-rerun`), así que el informe HTML de Playwright en `reports/html` y las evidencias de `test-results/` son siempre los de la ejecución completa.

Que el comando termine con error cuando hay tests fallidos es normal. Si falla antes de ejecutar (pasos sin definir, errores de TypeScript), arregla lo que sea del código de test y reintenta.

## Paso 5. Veredicto de cada test

```bash
node …/xray.mjs summarize                                   # sin reintento
node …/xray.mjs summarize --rerun reports/cucumber-rerun.json   # con reintento
```

Crea `reports/verdicts.json` con una entrada por test: estado en bruto, paso que falló, error, y una `suggestion` automática. **La sugerencia es solo una pista; el veredicto lo decides tú.** Lee `references/veredictos.md` y, para cada entrada, examina la evidencia (el error, la captura en `test-results/`, el código del step y, si hace falta, la app) y rellena:

- `"verdict"`: `"passed"`, `"failed"` o `"ambiguous"`.
- `"reason"`: obligatorio en `failed` y `ambiguous`. Una o dos frases para alguien que no ha visto la ejecución: qué se esperaba, qué ocurrió, y en los ambiguos qué hay que comprobar a mano.

En resumen:

- **passed**: todos los pasos pasan **y** has comprobado que los `Then` verifican de verdad lo que dicen.
- **failed**: la app hace algo distinto de lo que pide el escenario y la evidencia lo demuestra.
- **ambiguous**: no puedes afirmar ni lo uno ni lo otro (timeout, elemento no encontrado, entorno caído, datos de prueba, paso sin definir, resultado distinto al reintentar, o test que pasa sin aserción real).

Ante la duda, `ambiguous`. Un fallo falso o un pase falso en Jira cuesta más que una revisión manual.

Si un fallo se debe a un error tuyo en el step (selector mal escrito, espera que falta), corrígelo y vuelve a ejecutar desde el paso 4 en lugar de reportarlo. Cada vez que cambie `reports/cucumber.json` hay que repetir `summarize`.

## Paso 6. Informe

```bash
node …/xray.mjs report
```

Genera `reports/<fecha>/informe.md` con el resumen, los resultados por historia, el detalle y las capturas de fallos y casos a revisar. Enseña al usuario el resumen (totales y una línea por fallo o caso ambiguo) y la ruta completa del informe.

Después abre el informe HTML de Playwright en el navegador del usuario, sin que tenga que pedirlo:

```bash
node …/xray.mjs open        # abre reports/html/index.html
```

Es el informe de la ejecución completa (cada fila de `Examples` cuenta como un caso, así que puede haber más casos que Tests). Si la sesión no tiene navegador (entorno remoto), da la ruta del fichero en su lugar.

## Paso 7. Resultados para Xray

```bash
node …/xray.mjs build-results
```

Genera `xray/results-<fecha>.json` en formato Xray JSON: `passed` → `PASSED`, `failed` → `FAILED`, `ambiguous` → `TODO` con el comentario "Requiere revisión manual: …". Los fallos y ambiguos llevan la captura como evidencia. La salida incluye `testKeys` (los Tests del fichero) y `unlinked` (escenarios sin `@TEST_`, que no se pueden subir).

**Subida automática.** Pregunta al usuario si los resultados van a una Test Execution nueva o a una existente (su clave), y espera su aprobación antes de escribir.

```bash
node …/xray-ui.mjs execution-fields                                  # solo lee: campos obligatorios que faltan
node …/xray-ui.mjs create-execution --summary "<título>" --fields '<json>'   # crea la Test Execution vacía
node …/xray-ui.mjs import-results --exec <CLAVE> --file xray/results-<fecha>.json
```

- Cada proyecto exige sus propios campos al crear una Test Execution (fechas, plan, ciclo…). `execution-fields` lista en `missing` los obligatorios, con sus valores posibles. **Pregunta sus valores al usuario en cada ejecución**: no los elijas tú, no reutilices los de una ejecución anterior y no los guardes en `xray.config.json` ni en ningún otro fichero. Pásalos por nombre de campo; en las fechas vale `"today"`:

  ```bash
  node …/xray-ui.mjs create-execution --summary "<título>" --fields '{"Plan de pruebas": "Regresión", "Inicio": "today", "Fin": "today"}'
  ```

- No hace falta añadir los Tests a la ejecución: Xray los añade al importar los resultados.
- `import-results` termina cuando la ejecución refleja los resultados y devuelve su total y sus estados (`TODO` aparece como `TO DO`). Si Xray rechaza el fichero, el comando falla con el mensaje de Xray. `execution-status --exec <CLAVE>` vuelve a leer el estado.

**Subida manual.** Si no se puede usar el navegador, da al usuario la ruta completa del fichero y estos pasos:

1. En Jira, crea una incidencia de tipo **Test Execution** en el proyecto, o abre una existente.
2. Ábrela como incidencia → menú **⋯** (More actions) → **Xray - Import Execution Results**.
3. Sube el fichero JSON. Xray añade a la ejecución los Tests del fichero.

Si Xray rechaza el estado `TODO`, regenera con `--ambiguous omit`: los ambiguos se quedan fuera del fichero (siguen en el informe) y el usuario los revisa a mano. Si el fichero pesa demasiado, usa `--max-evidence 1` o `--no-evidence`. Si el usuario te da la clave de la Test Execution, puedes añadir `--test-exec <CLAVE>`.

Cierra con: totales, fallos reales, casos que necesitan revisión manual y la clave de la Test Execution actualizada, o lo que le queda por hacer al usuario en Xray.
