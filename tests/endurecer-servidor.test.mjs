// Que un error no cuente por dentro el servidor, que no se publiquen documentos internos y que
// regenerar un PIN quede a nombre de quien lo hizo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'endurecer-')), 'e.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';

const L = await import('../api/_tareas-lib.js');
const db = createClient({ url: URL_BD });
const raiz = new URL('../', import.meta.url);

for (const api of ['fichajes', 'empleados', 'horarios', 'mantenimiento', 'solicitudes']) {
  test(`api/${api}: un error interno no llega al cliente`, async () => {
    const handler = (await import(`../api/${api}.js`)).default;
    const res = respuesta();
    const antes = console.error;
    const registrado = [];
    console.error = (...a) => registrado.push(a.map(String).join(' '));
    try {
      const headers = { 'x-auth-token': L.emitirSesionResponsable('ADMIN', 'adm') };
      await handler({ method: 'GET', headers, body: {}, get query() { throw new Error('SQLITE_ERROR: tabla secreta'); } }, res);
    } finally { console.error = antes; }
    assert.equal(res.statusCode, 500);
    assert.doesNotMatch(JSON.stringify(res.body), /secreta|SQLITE|details|stack/);
    assert.match(res.body.error, /Error del servidor/);
    assert.match(registrado.join('\n'), /tabla secreta/, 'pero queda en el registro del servidor');
  });
}

test('.vercelignore deja fuera los documentos internos y nada que la app lea', () => {
  const reglas = readFileSync(new URL('.vercelignore', raiz), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const fuera = (ruta) => reglas.some((r) => (r.endsWith('/') ? ruta.startsWith(r) || ruta.includes('/' + r)
    : r.startsWith('*') ? ruta.endsWith(r.slice(1)) : ruta === r || ruta.endsWith('/' + r)));
  for (const f of ['README.md', 'SECURITY_UX_AUDIT.md', 'SETUP.md', 'vendor/LEEME.md', '.env.example', 'netlify.toml', '.claude/settings.json', 'tests/ayuda.mjs']) {
    assert.ok(fuera(f), `${f} no se publica`);
  }
  const recorrer = (d) => readdirSync(new URL(d || '.', raiz), { withFileTypes: true }).flatMap((e) => (
    ['node_modules', '.git', 'tests', 'docs', 'motor', '.claude', '.github', '.superpowers'].includes(e.name) ? []
      : e.isDirectory() ? recorrer(`${d}${e.name}/`) : [d + e.name]));
  const hacenFalta = recorrer('').filter((f) => /\.(html|js|mjs|json|png|svg)$/.test(f));
  for (const f of ['package.json', 'package-lock.json', 'vercel.json', 'config.json', 'api/_db.js']) assert.ok(hacenFalta.includes(f));
  assert.deepEqual(hacenFalta.filter(fuera), []);
});

test('regenerar el PIN de alguien queda registrado con quién y cuándo, y sigue como antes', async () => {
  await crearEmpleados(db, [['Ana', 'h']]);
  await L.initSchema(db);
  const empleados = (await import('../api/empleados.js')).default;
  for (const [nivel, clave, quien] of [['ADMIN', 'adm', 'gerencia'], ['ENCARGADO', 'enc', 'encargado']]) {
    const res = respuesta();
    const desde = Date.now();
    await empleados(peticion({ method: 'PUT', body: { nombre: 'Ana', pin: 'generar' },
      headers: { 'x-auth-token': L.emitirSesionResponsable(nivel, clave), 'x-device-id': 'dev_oficina' } }), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.match(res.body.pin, /^\d{6}$/);
    assert.equal(res.body.registrado.por, quien);
    const f = (await db.execute("SELECT * FROM evento_auditoria WHERE tipo_evento = 'PIN_GENERADO' ORDER BY id DESC LIMIT 1")).rows[0];
    assert.equal(f.empleado, 'Ana');
    assert.equal(f.device_id, 'dev_oficina');
    assert.equal(JSON.parse(f.payload).hecho_por, quien);
    assert.ok(Number(f.ts_servidor) >= desde && Math.abs(Number(f.ts_servidor) - res.body.registrado.cuando) < 1000);
    assert.ok(!f.payload.includes(res.body.pin), 'el PIN no se escribe en el registro');
  }
});
