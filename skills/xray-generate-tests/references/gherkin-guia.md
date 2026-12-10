# Guía de Gherkin para Xray

## Plantilla

```gherkin
@REQ_IWA-12
Feature: Acceso a la aplicación

  Background:
    Given que estoy en la página de acceso

  @id:IWA-12-acceso-correcto
  Scenario: Acceso con credenciales válidas
    When introduzco el usuario "ana" y la clave "secreta"
    And pulso "Entrar"
    Then veo el mensaje "Hola, ana"

  @id:IWA-12-campos-obligatorios
  Scenario Outline: Campos obligatorios
    When introduzco el usuario "<usuario>" y la clave "<clave>"
    And pulso "Entrar"
    Then veo el mensaje "<mensaje>"

    Examples:
      | usuario | clave   | mensaje                  |
      |         | secreta | Rellena todos los campos |
      | ana     |         | Rellena todos los campos |
```

## Etiquetas

| Etiqueta | Dónde | Para qué |
|---|---|---|
| `@REQ_<CLAVE>` | Encima de `Feature:` | Enlaza los Tests con la historia (enlace "Test" en Jira) |
| `@id:<CLAVE>-<slug>` | Encima de cada escenario | Identificador único y estable del escenario. Se convierte en la etiqueta de Jira `xa-<id>` |
| `@TEST_<CLAVE>` | Encima de cada escenario | Clave del Test de Xray. **La escribe `tag-features`**, no la pongas a mano |
| Cualquier otra (`@smoke`) | Feature o escenario | Se importa como etiqueta de Jira |

El `@id:` solo admite letras, números y guiones, y no puede repetirse en todo el proyecto de QA.

## Cómo queda cada escenario en Xray

Un escenario es un Test de tipo **Cucumber**: el nombre del escenario es el resumen del Test y sus pasos son la definición Gherkin. Consecuencias:

- **El nombre del escenario debe entenderse solo**, sin leer el `Feature`: "Acceso con clave incorrecta", no "Caso 2".
- Los pasos del `Background` se copian al principio de cada Test.
- Un `Scenario Outline` es un único Test con su tabla `Examples`.
- No escribas texto libre de descripción entre `Scenario:` y el primer paso: acabaría dentro de la definición.
- Palabras clave en inglés (`Given`, `When`, `Then`, `And`, `But`) y el texto de los pasos en el idioma de las historias. No uses `# language:` salvo que el usuario lo pida.

## Buenos escenarios

- **Un comportamiento por escenario.** Si el nombre necesita una "y", probablemente son dos.
- **Declarativo, no un guion de clics.** `When inicio sesión como administrador`, no cinco pasos de escribir y pulsar, salvo que el formulario sea lo que se prueba.
- **`Then` comprobable y concreto**: texto exacto, estado visible, navegación a una pantalla. Evita "funciona correctamente" o "se muestra bien".
- **Datos explícitos** entre comillas (`"ana"`) para que el paso sea reutilizable con parámetros.
- **Independientes**: ningún escenario depende de que otro se haya ejecutado antes.
- **Reutiliza frases.** Antes de inventar un paso, busca uno equivalente en `features/` y `steps/`. Dos frases distintas para lo mismo duplican el código de automatización.

## Cobertura por criterio de aceptación

Para cada criterio, plantéate:

1. El caso feliz.
2. Variantes válidas (otros roles, otros datos, límites: mínimo, máximo, vacío).
3. Errores y validaciones: qué mensaje o estado ve el usuario.
4. Permisos: quién no debe poder hacerlo.

No inventes requisitos. Si la historia no dice qué debe pasar en un caso, no escribas el `Then` de memoria: apúntalo como hueco y pregúntalo.

## Formato del JSON de importación

`build-import` genera, por escenario:

```json
{
  "testtype": "Cucumber",
  "fields": { "summary": "<nombre del escenario>", "project": { "key": "IWA" }, "labels": ["xa-iwa-12-acceso-correcto"] },
  "gherkin_def": "Given …\nWhen …\nThen …",
  "update": { "issuelinks": [ { "add": { "type": { "name": "Test" }, "outwardIssue": { "key": "IWA-12" } } } ] }
}
```

El enlace al requisito (`update.issuelinks`) no siempre se aplica: hay instancias en las que el importador crea el Test y lo ignora sin avisar. Compruébalo siempre con `verify-import`.

Alternativa en CSV (`build-import --format csv`): columnas `Summary`, `Test Type`, `Gherkin definition` y `Label`, que el usuario mapea a mano en el importador. No lleva enlace al requisito.

Límites del importador: 1000 tests por fichero (la CLI parte en varios si hace falta) y una importación a la vez. Si en la instancia el tipo de enlace entre Test e historia no se llama "Test", usa `--link-type "<nombre>"` o `"linkType"` en `xray.config.json` (por ejemplo `[Xray] Test`). Con token de Jira, los nombres están en `GET /rest/api/3/issueLinkType`.
