---
name: xray-generate-tests
description: Genera test cases de Xray en Gherkin a partir de user stories de Jira y del código o la app en marcha, y los deja en un JSON listo para subir con el Test Case Importer de Xray (Jira Cloud), sin API Key de Xray. Úsala cuando el usuario pida crear, generar o redactar test cases, casos de prueba, escenarios Gherkin o features de Cucumber para una historia, un sprint o un tablero de Jira, o exportar test cases a Xray. Use when asked to generate Xray test cases or Gherkin scenarios from Jira user stories.
argument-hint: <claves de historias (IWA-12, IWA-13), tablero, sprint o JQL>
---

# Generar test cases de Xray con Gherkin

Conviertes user stories en escenarios Gherkin bien cubiertos, los guardas como `.feature` en el proyecto de QA y generas el JSON del **Test Case Importer** de Xray, que subes tú con el navegador y la sesión del usuario, o él a mano. Esta skill escribe en Jira en dos momentos, y **en los dos pide antes el permiso expreso del usuario**: importar los Tests (paso 6) y crear los enlaces Test → requisito (paso 8).

## Antes de nada: comprobar requisitos

**Ejecuta esto siempre al empezar**, desde la carpeta del proyecto de QA, antes de cualquier otro paso:

```bash
bash "<directorio de esta skill>/scripts/check-requirements.sh" generate
```

En Windows, sin bash:

```powershell
powershell -NoProfile -File "<directorio de esta skill>\scripts\check-requirements.ps1" generate
```

No instala ni cambia nada. Cada línea empieza por `OK`, `AVISO` o `FALTA`:

- `FALTA` (el script termina con error): para aquí, explica al usuario qué falta y cómo instalarlo, y no sigas hasta que esté resuelto.
- `AVISO`: no bloquea; indica qué se instalará o qué camino manual queda. Tenlo en cuenta en el paso correspondiente.

## La CLI

Junto a este fichero está `scripts/xray.mjs` (Node ≥ 20, sin dependencias). Ejecútala **desde la carpeta del proyecto de QA**, con la ruta absoluta del script:

```bash
node "<directorio de esta skill>/scripts/xray.mjs" <comando>
```

En Claude Code el directorio de esta skill es `${CLAUDE_SKILL_DIR}`. Si ves esa variable sin sustituir, usa la ruta de la carpeta donde está este `SKILL.md`. Todos los comandos devuelven JSON; `help` lista las opciones.

Para lo que hay que hacer en la interfaz de Xray (subir ficheros, crear la Test Execution) está `scripts/xray-ui.mjs`, que maneja un navegador con Playwright y **la sesión de Jira del propio usuario**. Se ejecuta igual, desde el proyecto de QA, y necesita `@playwright/test` instalado en él (`npm install -D @playwright/test` si falta).

```bash
node …/xray-ui.mjs status    # ¿hay sesión de Jira guardada y sigue siendo válida?
node …/xray-ui.mjs login     # abre una ventana para que el usuario inicie sesión (vale SSO y verificación en dos pasos)
```

`login` solo lo puede completar el usuario: avísale de que se abre una ventana y espera. La sesión se guarda en `.xray-session/` dentro del proyecto de QA: equivale a su sesión de Jira, así que debe estar en `.gitignore` y no se copia ni se comparte. `logout` la borra. Si no hay navegador con ventana (entorno remoto) o el usuario no quiere guardar la sesión, usa el camino manual de cada paso.

## Paso 1. Proyecto de QA y configuración

Los `.feature` viven en un **proyecto de QA aparte**, no en el repo de la app. Pregunta al usuario su ruta si no estás ya en él. Si no existe, créalo con una carpeta `features/` y un `xray.config.json`:

```json
{ "projectKey": "IWA", "boardId": "", "jiraBaseUrl": "https://empresa.atlassian.net", "appBaseUrl": "", "appRepoPath": "", "linkType": "Test" }
```

Pregunta lo que falte: clave del proyecto de Jira, tablero, la URL del entorno desplegado de la app (`appBaseUrl`) y, si lo tiene en local, la ruta del repo (`appRepoPath`). Después ejecuta `check` para ver qué acceso hay.

## Paso 2. Leer las historias

Usa la primera vía disponible, en este orden, y pide lo mínimo:

1. **MCP de Jira.** Si tienes herramientas de un MCP de Jira o Atlassian, lee con ellas las historias (resumen, descripción y criterios de aceptación).
2. **Token personal de Jira.** Si `check` devuelve `"access": "jira-lectura"`, usa la CLI:
   ```bash
   node …/xray.mjs stories --keys IWA-12,IWA-13
   node …/xray.mjs stories --board "Nombre o id del tablero" --sprint active
   node …/xray.mjs stories --jql "project = IWA AND status = 'Ready for QA'"
   ```
   `boards` lista los tableros del proyecto. Si los criterios de aceptación están en un campo personalizado, añade `--fields customfield_XXXXX`.
3. **Sin claves.** Pide al usuario que pegue las historias o indique un fichero con ellas.

Si el usuario quiere usar el token y no está configurado, indícale que cree un `.env` en el proyecto de QA con `JIRA_BASE_URL`, `JIRA_EMAIL` y `JIRA_API_TOKEN` (el token se crea en https://id.atlassian.com/manage-profile/security/api-tokens, sin ser admin) y que `.env` esté en `.gitignore`. **No le pidas que pegue el token en el chat** y no imprimas nunca su valor. El token solo se usa para leer, salvo en el paso 8 si el usuario lo aprueba.

## Paso 3. Entender la app

Antes de escribir escenarios, averigua cómo se comporta de verdad la funcionalidad. Fuentes, por orden de preferencia:

1. **Un entorno desplegado** (PRE, DEV, QA…): pregunta su URL y guárdala en `appBaseUrl`. Si tienes herramientas de navegador, recorre el flujo en él.
2. **El repo de la app** (`appRepoPath`), si el usuario lo tiene en local: rutas y pantallas implicadas, formularios, validaciones, mensajes de error, textos visibles, estados y permisos. Úsalo también junto al entorno desplegado para sacar textos y selectores exactos.
3. **Solo si no hay entorno desplegado ni repo local**, pide el enlace de git para clonarlo. No propongas levantar la app en local como primera opción.

Anota las diferencias entre lo que pide la historia y lo que hace la app: no las resuelvas tú, se las enseñas al usuario en el paso 5.

## Paso 4. Escribir los `.feature`

Lee `references/gherkin-guia.md` y síguela. Lo esencial:

- Un fichero por historia: `features/<CLAVE>-<slug>.feature`, con `@REQ_<CLAVE>` encima de `Feature:`.
- Cada escenario lleva un `@id:<CLAVE>-<slug>` único y estable. No lo cambies después: es lo que enlaza el escenario con su Test de Xray.
- Cubre cada criterio de aceptación con el caso feliz, los alternativos y los de error. Usa `Scenario Outline` cuando solo cambian los datos.
- Reutiliza las frases de pasos que ya existan en `features/` y `steps/` del proyecto.
- No toques los escenarios que ya tienen `@TEST_<CLAVE>` salvo que el usuario lo pida.

Si el proyecto no tiene historias de usuario (solo tareas, épicas…) o ninguna describe la funcionalidad pedida, elige las tarjetas que mejor correspondan, **dile al usuario cuáles has elegido y por qué**, y deja que las cambie antes de exportar: el `@REQ_` decide a qué tarjeta se enlaza cada Test.

## Paso 5. Revisión con el usuario

Muestra una tabla historia → criterio → escenarios, y debajo:

- criterios de aceptación sin cubrir o demasiado ambiguos para escribir un test;
- diferencias detectadas entre la historia y la app.

Ajusta según lo que diga antes de exportar.

**Enseña siempre los test cases completos, no solo el resumen.** Antes de exportar nada:

```bash
node …/xray.mjs review
```

Abre en el navegador del usuario una página con todos los test cases y su Gherkin (`reports/test-cases.html`) y devuelve la lista: enséñala también en el chat. Espera su respuesta. Si pide cambios, hazlos y vuelve a ejecutar `review`. Solo cuando los apruebe:

```bash
node …/xray.mjs review --approved
```

Nunca ejecutes `review --approved` por tu cuenta: registra una decisión del usuario. Los tests no se pueden ejecutar sin ella, y cualquier cambio posterior en un `.feature` (salvo añadir `@TEST_`) la invalida.

## Paso 6. Generar el fichero e importarlo en Xray

```bash
node …/xray.mjs build-import                 # JSON (por defecto). Opcional: --folder "Carpeta/Del/Repositorio de tests"
node …/xray.mjs build-import --format csv    # alternativa en CSV: mismo resultado en Xray, más pasos manuales
```

Crea `xray/import-tests-<fecha>.json` o `.csv` (más un `.map.json` que necesitarás después). Solo incluye escenarios sin `@TEST_`.

**Importación automática (JSON).** Di al usuario cuántos Tests se van a crear y en qué proyecto, y espera su aprobación. Después:

```bash
node …/xray-ui.mjs import-tests --file xray/import-tests-<fecha>.json
```

Sube el fichero al Test Case Importer, espera a que termine y guarda el fichero de resultados en `xray/import-results-<fecha>.json` (`results` en la salida). `complete: false` significa que no se crearon todos: lee `errors` antes de seguir. Si el comando falla por tiempo de espera, **no lo repitas sin mirar antes Jira**: la importación puede haber creado Tests y repetirla los duplicaría.

**Importación manual.** Si no se puede usar el navegador, da al usuario la ruta completa del fichero y estos pasos:

1. En Jira, abre el proyecto → **Testing Board** → **Test Case Importer** (también en Apps → Xray → Test Case Importer).
2. Elige **JSON** o **CSV**, sube el fichero y lanza la importación.
3. Cuando termine, descarga el **fichero de resultados detallados** (contiene la clave de cada Test creado, o los errores) y pásalo o guárdalo en `xray/`.

Con **CSV** hay que mapear las columnas a mano, y solo estas cuatro: `Summary` → resumen, `Test Type` → tipo de test, `Gherkin definition` → definición Gherkin, `Label` → etiquetas. Avisa al usuario de que no mapee ninguna columna a campos de requisito ni añada otras: un campo personalizado de Jira mal mapeado hace que se rechacen todos los Tests.

El importador exige al usuario el permiso de proyecto "Create Issues" y el permiso global "Make Bulk Changes". Si Xray rechaza el fichero, lee los errores del fichero de resultados y corrige la causa; no inventes otro formato.

## Paso 7. Enlazar los escenarios con sus Tests

Con el fichero de resultados (el que guardó `import-tests` o el que te pase el usuario):

```bash
node …/xray.mjs tag-features --results <fichero de resultados>.json
node …/xray.mjs tag-features --jql          # alternativa con token de Jira: busca por etiqueta
node …/xray.mjs tag-features --set <id>=<CLAVE> --set <id>=<CLAVE>   # alternativa manual
```

Esto escribe `@TEST_<CLAVE>` en cada escenario. Si la importación falló, el comando muestra los errores de Xray y no etiqueta nada. Revisa la salida: `stillUnlinked` son escenarios aún sin Test y `conflicts` son etiquetas con más de un Test (importación duplicada: pregunta al usuario cuál vale).

Si el usuario borra Tests en Xray para reimportarlos, quita antes sus `@TEST_` de los `.feature`: las claves antiguas dejan de existir.

## Paso 8. Comprobar la importación y los enlaces al requisito

Con token de Jira:

```bash
node …/xray.mjs verify-import
```

Comprueba, solo leyendo, que cada Test existe, que su resumen y etiqueta coinciden con el escenario, y que está enlazado a su tarjeta (`missingLinks`).

**El importador puede crear los Tests sin el enlace al requisito y sin avisar** (con JSON puede ignorarlo; el CSV no lo lleva). Si `missingLinks` no está vacío, enseña la lista al usuario y ofrécele dos caminos:

- enlazarlos él desde Xray o Jira;
- que los crees tú con su token: `link-requirements` muestra lo que se crearía y `link-requirements --apply` lo crea. **Es la única escritura en Jira de este plugin: ejecútala con `--apply` solo después de que el usuario lo apruebe expresamente**, y vuelve a pasar `verify-import` después.

El nombre del tipo de enlace cambia entre instancias (`Test`, `[Xray] Test`…): `check` lo lista en `linkType.candidates`; guárdalo en `"linkType"` de `xray.config.json`. Sin token, el usuario enlaza a mano.

Lo que no se puede comprobar por la API de Jira es el tipo de test ni la definición Gherkin, que viven en Xray: pide al usuario que abra un Test y confirme que es Cucumber y tiene sus pasos. La columna de tipo de las listas de Xray puede mostrar "Manual" aunque el Test sea Cucumber por dentro; lo que cuenta es el detalle del Test.

Termina con un resumen: tarjetas cubiertas, Tests creados, enlaces, y qué queda pendiente. Para ejecutarlos, la skill `xray-run-tests`.
