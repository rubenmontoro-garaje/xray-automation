# Criterios de veredicto

El veredicto responde a una sola pregunta: **¿la aplicación hace lo que dice el escenario?** No a "¿el test terminó en verde?".

## passed

Todos los pasos pasan y además:

- cada `Then` tiene una aserción `expect` que comprueba justo lo que dice el paso (el texto exacto, el elemento concreto, la URL);
- el test llegó a la pantalla que debía y actuó sobre los elementos correctos.

Si el test pasa pero un `Then` no comprueba nada, o comprueba algo más débil de lo que dice (por ejemplo "veo un mensaje" cuando el escenario pide un texto concreto), no es `passed`: arregla el step y vuelve a ejecutar, o márcalo `ambiguous` explicándolo.

La CLI no admite `passed` si la ejecución no terminó en verde.

## failed

La aplicación se comporta de forma distinta a lo que pide el escenario, y puedes señalar la evidencia:

- una aserción recibe un valor distinto del esperado (`Expected: "La clave no es correcta"` / `Received: "Credenciales incorrectas"`);
- el elemento existe y la acción se ejecuta, pero el resultado no es el del escenario (no navega, no guarda, muestra otro estado);
- la captura confirma lo que dice el error.

El motivo debe decir qué se esperaba y qué ocurrió, en términos del producto y no del código.

La CLI no admite `failed` si la ejecución no terminó en fallo.

## ambiguous (necesita revisión manual)

No se puede afirmar si el producto funciona o no:

| Señal | Por qué es ambiguo |
|---|---|
| Timeout esperando un elemento, `element(s) not found` | Puede faltar la función o estar mal el selector |
| `strict mode violation` (varios elementos coinciden) | El selector es impreciso: es un problema del test |
| `net::ERR_*`, `ECONNREFUSED`, página en blanco, error 5xx | El entorno no estaba disponible |
| Fallo en el `Given` o en la preparación de datos | No se llegó a probar el comportamiento |
| Paso sin definir, pendiente u omitido | El test no está completo |
| Resultado distinto al reintentar | Test o entorno inestable |
| Login caducado, usuario sin permisos, datos de prueba ausentes | Problema de datos o configuración |
| Pasa, pero sin aserción real en el `Then` | El verde no demuestra nada |
| La historia y el escenario se contradicen o el criterio es interpretable | Hace falta que decida una persona |
| El escenario pide algo que la app impide por diseño (un dato que el campo no deja escribir) | El caso de prueba está mal planteado: propón corregirlo |

El motivo debe decir qué hay que comprobar a mano ("comprobar si existe la casilla Recordarme en la pantalla de acceso").

## Antes de decidir

1. Lee el error completo, no solo la primera línea.
2. Mira la captura del fallo en `test-results/<test>/` (y `error-context.md` si existe).
3. Si falló una acción o una espera, comprueba en el repo o en la app si el elemento existe con otro nombre. Si el error es tuyo, corrige el step y vuelve a ejecutar: no se reporta un fallo causado por el propio test.
4. Si falló un escenario con varias filas de `Examples`, basta una fila fallida para que el Test sea `failed`; dilo en el motivo.

## Regla de desempate

Ante la duda, `ambiguous`. Marcar como fallo algo que funciona, o como correcto algo que no se ha probado, hace que el equipo deje de fiarse de los resultados.
