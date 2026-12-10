# Steps con playwright-bdd

El proyecto usa [`playwright-bdd`](https://vitalets.github.io/playwright-bdd/): los `.feature` se ejecutan con el runner de Playwright y los pasos se definen al estilo Cucumber.

## Estructura del proyecto de QA

```
features/<CLAVE>-<slug>.feature   # escenarios (los genera xray-generate-tests)
steps/*.steps.ts                  # definiciones de pasos
playwright.config.ts              # ya configurado: informe Cucumber JSON, capturas y trazas en fallo
xray.config.json                  # appBaseUrl, projectKey…
reports/cucumber.json             # salida de cada ejecución
```

`npx bddgen` genera los tests en `.features-gen/` a partir de features y steps; `npx playwright test` los ejecuta. `npm test` hace las dos cosas.

## Definir pasos

```ts
import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';

const { Given, When, Then } = createBdd();

Given('que estoy en la página de acceso', async ({ page }) => {
  await page.goto('acceso');             // relativo a appBaseUrl (sin barra inicial si la app cuelga de una ruta)
});

When('introduzco el usuario {string} y la clave {string}', async ({ page }, user: string, pass: string) => {
  await page.getByLabel('Usuario').fill(user);
  await page.getByLabel('Clave').fill(pass);
});

When('pulso {string}', async ({ page }, name: string) => {
  await page.getByRole('button', { name }).click();
});

Then('veo el mensaje {string}', async ({ page }, text: string) => {
  await expect(page.getByRole('status')).toHaveText(text);
});
```

- El texto del paso va **sin** la palabra clave (`Given`/`When`/`Then`/`And`), y debe coincidir con el `.feature`.
- Parámetros: `{string}` (entre comillas en el feature), `{int}`, `{float}`, `{word}`. En un `Scenario Outline`, `"<usuario>"` llega como `{string}`.
- `And` y `But` usan la definición del tipo de paso anterior; un mismo texto solo se define una vez.
- Tablas de datos: último argumento `DataTable` (`import { DataTable } from 'playwright-bdd'`), con `table.hashes()`.
- Agrupa los steps por pantalla o dominio (`acceso.steps.ts`, `carrito.steps.ts`) y pon los genéricos en `comunes.steps.ts`.

## Selectores

Por orden de preferencia: `getByRole` (con `name`), `getByLabel`, `getByPlaceholder`, `getByText`, `getByTestId`. Usa CSS solo si no hay alternativa.

Sácalos de la app real: busca en el repo el componente de la pantalla (plantilla, etiquetas, `data-testid`, textos) o inspecciona la página. No escribas un selector que no hayas visto.

Antes de escribir los steps de una pantalla, mírala como la ve Playwright: `await page.locator('body').ariaSnapshot()` devuelve roles y nombres accesibles reales, y de ahí salen los `getByRole`.

Trampas frecuentes, que parecen fallos de la app y son del test:

- **Con una modal abierta, el fondo queda oculto a la accesibilidad** (`aria-hidden`): `getByRole` no encuentra nada de la página de detrás. Para comprobar algo del fondo, localízalo por otro medio (clase, `data-testid`).
- **Un diálogo cuyo contenedor no tiene tamaño propio** cuenta como "oculto" para `toBeVisible`. Comprueba su título o un elemento de dentro.
- **Elementos duplicados para escritorio y móvil**: filtra con `.filter({ visible: true })`.
- **Contenido plegado** (acordeones, desplegables): ábrelo en el step antes de comprobar o pulsar lo de dentro.
- **Campos que limitan lo que se puede escribir** (`maxlength`, máscaras): `fill` no falla, pero el valor queda recortado. Si un escenario pide un dato que el campo no admite, el caso está mal planteado: no lo fuerces.

## Aserciones

- Usa las aserciones web de Playwright, que esperan solas: `toHaveText`, `toBeVisible`, `toHaveURL`, `toHaveValue`, `toBeEnabled`, `toHaveCount`.
- No uses `waitForTimeout` ni esperas fijas.
- Cada `Then` comprueba lo que dice, con el dato del escenario: si el paso dice un texto, se compara ese texto.

## Datos y sesión

- Credenciales y datos sensibles: variables de entorno leídas con `process.env`, definidas en `.env` (la plantilla de `playwright.config.ts` ya lo carga).
- Para no repetir el login en cada escenario, usa un proyecto `setup` de Playwright con `storageState`.
- Cada escenario debe poder ejecutarse solo y en cualquier orden.

## Ejecutar y filtrar

```bash
npm test                                         # todo
npx bddgen && npx playwright test --grep "@REQ_IWA-12"     # una historia
npx bddgen && npx playwright test --grep "@TEST_IWA-345"   # un test
npm run test:rerun                               # repite solo los fallidos, en otro informe
npx playwright show-trace test-results/<test>/trace.zip    # traza de un fallo
```

La plantilla usa `missingSteps: 'skip-scenario'`: un escenario con pasos sin definir no bloquea la ejecución, se omite y `summarize` lo marca como pendiente de revisión manual. En ese modo `bddgen` no avisa de lo que falta: los escenarios omitidos aparecen como `skipped` en la salida de Playwright y en `summarize`. Implementa los pasos que puedas verificar en la app y deja el resto sin definir.
