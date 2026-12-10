import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Los tests no se ejecutan hasta que el usuario ha visto y aprobado los test cases actuales.
// La aprobación la registra la CLI de xray-automation (`xray.mjs review` y `xray.mjs review --approved`)
// en .xray-review.json. No edites ese fichero ni quites esta comprobación: enseña los test cases.
// El cálculo de la huella es el mismo que featuresHash() de la CLI.
function featuresHash(dir: string): string {
  const files = (fs.readdirSync(dir, { recursive: true }) as string[])
    .map((f) => f.split(path.sep).join('/'))
    .filter((f) => f.endsWith('.feature') && !f.split('/').some((part) => part.startsWith('.') || part === 'node_modules'))
    .map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n').replace(/[ \t]*@TEST_\S+/g, '')])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return createHash('sha256').update(JSON.stringify(files)).digest('hex');
}

export default function reviewGate() {
  const state = fs.existsSync('.xray-review.json') ? JSON.parse(fs.readFileSync('.xray-review.json', 'utf8')) : {};
  if (state.approvedHash === featuresHash('features')) return;
  throw new Error(
    'Los test cases no están aprobados por el usuario, o han cambiado desde que los aprobó.\n'
    + 'Enséñaselos con "node <skill>/scripts/xray.mjs review", espera su respuesta y, si los aprueba, '
    + 'ejecuta "node <skill>/scripts/xray.mjs review --approved". Después vuelve a lanzar los tests.',
  );
}
