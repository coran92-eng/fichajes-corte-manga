/**
 * ¿Arranca cada función como en Vercel? Vercel convierte api/*.js de ESM a CommonJS: «import.meta» o un
 * «await» suelto tumban la función al arrancar aunque todas las pruebas pasen (22 dic 2026: fichar daba
 * error 500). Aquí se convierte igual con TypeScript, se carga cada función y se le hace una petición
 * inofensiva (GET sin sesión, contra una base vacía y sin red): tiene que contestar, no reventar.
 *
 *   npm run arranca            (o: node scripts/arranca-como-vercel.cjs [carpeta del proyecto])
 */
const ts = require('typescript');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const proyecto = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const salida = fs.mkdtempSync(path.join(os.tmpdir(), 'como-vercel-'));
fs.mkdirSync(path.join(salida, 'api'));
for (const f of fs.readdirSync(path.join(proyecto, 'api')).filter((x) => x.endsWith('.js'))) {
  const js = ts.transpileModule(fs.readFileSync(path.join(proyecto, 'api', f), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, allowJs: true },
  }).outputText;
  fs.writeFileSync(path.join(salida, 'api', f), js);
}
fs.writeFileSync(path.join(salida, 'package.json'), '{"type":"commonjs"}');
// Las dependencias, las de este proyecto.
fs.symlinkSync(path.join(__dirname, '..', 'node_modules'), path.join(salida, 'node_modules'), 'junction');

// Valores inventados: nunca los de verdad, aunque estén en el entorno.
Object.assign(process.env, {
  TURSO_DATABASE_URL: `file:${path.join(salida, 'vacia.db')}`, TURSO_AUTH_TOKEN: 'x', AUTH_SECRET: 'x', QR_SECRET: 'x',
  ADMIN_PASSWORD: 'x', CRON_SECRET: 'x', TELEGRAM_WEBHOOK_SECRET: 'x', TELEGRAM_EMPLEADOS_WEBHOOK_SECRET: 'x',
});
for (const v of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_EMPLEADOS_BOT_TOKEN', 'GITHUB_DISPATCH_TOKEN']) delete process.env[v];
globalThis.fetch = async () => { throw new Error('sin red'); };
console.error = () => {};

const respuesta = () => ({
  statusCode: 200, enviada: false,
  status(c) { this.statusCode = c; return this; },
  json() { this.enviada = true; return this; },
  send() { this.enviada = true; return this; },
  end() { this.enviada = true; return this; },
  setHeader() {},
});

(async () => {
  const funciones = fs.readdirSync(path.join(salida, 'api')).filter((x) => !x.startsWith('_')).sort();
  let fallos = 0;
  for (const f of funciones) {
    try {
      const handler = require(path.join(salida, 'api', f)).default;
      if (typeof handler !== 'function') throw new Error('no exporta una función por defecto');
      const res = respuesta();
      await handler({ method: 'GET', query: {}, body: {}, headers: {}, socket: {} }, res);
      if (!res.enviada) throw new Error('no contesta');
      if (res.statusCode >= 500) throw new Error(`contesta ${res.statusCode}`);
      console.log(`arranca  ${f} (${res.statusCode})`);
    } catch (e) {
      fallos++;
      console.log(`CAE      ${f} → ${String(e && e.message).split('\n')[0]}`);
    }
  }
  console.log(`${funciones.length - fallos} de ${funciones.length} funciones arrancan.`);
  fs.rmSync(salida, { recursive: true, force: true });
  process.exit(fallos ? 1 : 0);
})();
