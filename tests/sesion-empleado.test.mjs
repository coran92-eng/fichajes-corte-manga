// Las sesiones del móvil no caducaban nunca: ahora caducan a los 90 días sin usarlas y se renuevan solas.
// Y el PIN pasa de un SHA-256 rápido a scrypt sin echar a nadie (en dos fases, para poder volver atrás).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { baseDePrueba, crearEmpleados, respuesta, peticion } from './ayuda.mjs';

process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';

const L = await import('../api/_tareas-lib.js');

const DIA = 24 * 3600_000;
const HOY = Date.parse('2026-12-22T12:00:00Z');
const viejoHash = (n, pin) => createHash('sha256').update(`${n.toLowerCase()}:${pin}`).digest('hex');

/** Ejecuta algo como si fuera otro día. */
async function enFecha(ts, fn) {
  const real = Date.now;
  Date.now = () => ts;
  try { return await fn(); } finally { Date.now = real; }
}
const emitir = (ts, nombre, hash) => enFecha(ts, () => L.emitirSesionEmpleado(nombre, hash));

let db;
const hashDe = async (n) => (await db.execute({ sql: 'SELECT pin_hash FROM empleados WHERE nombre = ?', args: [n] })).rows[0].pin_hash;
const valida = (t, ts = HOY) => enFecha(ts, async () => !!(await L.validarSesionEmpleado(db, t)));

/** El interruptor de fase 2; se deja puesto en las pruebas de scrypt y quitado en las de fase 1. */
const conScrypt = (si) => { L.AJUSTES_PIN.guardarScrypt = si; };

beforeEach(async () => {
  conScrypt(true);
  db = baseDePrueba();
  await crearEmpleados(db, [['Ana', viejoHash('Ana', '123456')], ['Luis', viejoHash('Luis', '222333')]]);
  // initSchema solo prepara la primera base del proceso: aquí cada prueba tiene la suya.
  await db.execute(`CREATE TABLE IF NOT EXISTS evento_auditoria (id INTEGER PRIMARY KEY AUTOINCREMENT, tipo_evento TEXT, entidad TEXT,
    entidad_id TEXT, empleado TEXT, centro TEXT, ts_servidor INTEGER, ip TEXT, device_id TEXT, payload TEXT)`);
});

test('una sesión de antes de hoy sigue valiendo, hasta 60 días después del 22 dic', async () => {
  const antigua = await emitir(HOY - 200 * DIA, 'Ana', await hashDe('Ana'));
  assert.equal(await valida(antigua, HOY + DIA), true);
  assert.equal(await valida(antigua, Date.parse('2027-02-19T12:00:00Z')), true);
  assert.equal(await valida(antigua, Date.parse('2027-02-21T12:00:00Z')), false);
  assert.equal(await enFecha(HOY + DIA, () => L.hayQueRenovarSesion(antigua)), true, 'se cambia al primer uso');
});

test('una sesión de ahora caduca a los 90 días sin usarla, y se renueva pasados 7', async () => {
  const t = await emitir(HOY + DIA, 'Ana', await hashDe('Ana'));
  assert.equal(await valida(t, HOY + 90 * DIA), true);
  assert.equal(await valida(t, HOY + 92 * DIA), false);
  assert.equal(await enFecha(HOY + 7 * DIA, () => L.hayQueRenovarSesion(t)), false);
  assert.equal(await enFecha(HOY + 9 * DIA, () => L.hayQueRenovarSesion(t)), true);
  const [n, , f] = t.split('.');
  assert.equal(await valida(`${n}.${HOY + 80 * DIA}.${f}`, HOY + 92 * DIA), false, 'la fecha va firmada');
});

test('el PIN antiguo entra, se guarda con scrypt y nadie se queda fuera', async () => {
  const antes = await emitir(HOY - DIA, 'Ana', await hashDe('Ana'));
  assert.equal((await L.identificarPorPin(db, '123456')).nombre, 'Ana');
  const nuevo = await hashDe('Ana');
  assert.match(nuevo, /^s1\$[\w-]+\$[\w-]+/);
  assert.ok(!nuevo.includes(viejoHash('Ana', '123456')), 'el hash rápido no queda a la vista');
  assert.equal(await hashDe('Luis'), viejoHash('Luis', '222333'), 'solo cambia el de quien entra');

  assert.equal(await valida(antes), true, 'la sesión de antes sigue');
  assert.equal((await L.identificarPorPin(db, '123456')).nombre, 'Ana', 'el mismo PIN sigue valiendo');
  assert.equal(await hashDe('Ana'), nuevo, 'no se reescribe cada vez');
  assert.equal(await L.identificarPorPin(db, '999999'), null);
  const despues = await emitir(HOY, 'Ana', nuevo);
  assert.equal(await valida(despues), true);
});

test('al fichar con el PIN también se pasa a scrypt; uno malo no', async () => {
  assert.equal((await L.verificarPin(db, 'Luis', '000000')).ok, false);
  assert.equal(await hashDe('Luis'), viejoHash('Luis', '222333'));
  assert.equal((await L.verificarPin(db, 'luis', '222333')).ok, true);
  assert.match(await hashDe('Luis'), /^s1\$/);
  assert.equal((await L.verificarPin(db, 'Luis', '222333')).ok, true);
  assert.equal((await L.verificarPin(db, 'Luis', '000000')).ok, false);
});

test('dar otro PIN, quitarlo o borrar la ficha cierra sus sesiones', async () => {
  await L.identificarPorPin(db, '123456');
  const antigua = await emitir(HOY - DIA, 'Ana', await hashDe('Ana'));
  const luis = await emitir(HOY, 'Luis', await hashDe('Luis'));
  const poner = (h) => db.execute({ sql: 'UPDATE empleados SET pin_hash = ? WHERE nombre = ?', args: [h, 'Ana'] });
  await poner(L.hashPin('Ana', '123456'));   // otro PIN, aunque sean las mismas cifras
  assert.equal(await valida(antigua), false);
  const nueva = await emitir(HOY, 'Ana', await hashDe('Ana'));
  assert.equal(await valida(nueva), true);
  await poner('');
  assert.equal(await valida(nueva), false);
  await db.execute("DELETE FROM empleados WHERE nombre = 'Luis'");
  assert.equal(await valida(luis), false);
});

test('el PIN de gerencia y el de una cuenta propia también migran sin cerrar su sesión', async () => {
  const { prepararTablaCuentas } = await import('../api/_cuentas.js');
  await db.execute("CREATE TABLE IF NOT EXISTS mantenimiento (clave TEXT PRIMARY KEY, ts INTEGER, valor TEXT)");
  await db.execute({ sql: "INSERT INTO mantenimiento VALUES ('pin_admin', 0, ?)", args: [viejoHash('\u0000gerencia', '777777')] });
  await prepararTablaCuentas(db);
  await db.execute({ sql: "INSERT INTO cuentas_gerencia (id, nombre, pin_hash) VALUES (1, 'Dani', ?)", args: [viejoHash('\u0000cuenta', '888888')] });

  assert.equal(await L.esPinAdmin(db, '777777'), true);
  assert.match((await db.execute("SELECT valor FROM mantenimiento WHERE clave = 'pin_admin'")).rows[0].valor, /^s1\$/);
  assert.equal(await L.esPinAdmin(db, '777777'), true);
  assert.equal(await L.esPinAdmin(db, '777778'), false);

  const req = (t) => ({ headers: { 'x-auth-token': t } });
  const vieja = L.emitirSesionCuenta({ id: 1, pin_hash: viejoHash('\u0000cuenta', '888888') });
  const c = await L.cuentaPorPin(db, '888888');
  assert.equal(c.nombre, 'Dani');
  assert.match(c.pin_hash, /^s1\$/);
  await L.prepararSesion(db, req(vieja));
  assert.equal(L.nivelDesdeReq(req(vieja)), 'ADMIN');
  assert.equal((await L.cuentaPorPin(db, '888888')).nombre, 'Dani');
  assert.equal(await L.cuentaPorPin(db, '888880'), null);
  assert.equal(await L.pinYaEnUso(db, '888888'), true);
});

// ── Fase 1: se comprueban los dos formatos, se escribe el antiguo ──
test('tal como se publica, no se escribe scrypt', async () => {
  const fuente = readFileSync(new URL('../api/_tareas-lib.js', import.meta.url), 'utf8');
  assert.match(fuente, /const GUARDAR_PIN_SCRYPT = false;/);
});

test('fase 1: entrar o fichar no cambia el hash, y un PIN nuevo se guarda como antes', async () => {
  conScrypt(false);
  assert.equal(L.hashPin('Ana', '123456'), viejoHash('Ana', '123456'));
  assert.equal((await L.identificarPorPin(db, '123456')).nombre, 'Ana');
  assert.equal((await L.verificarPin(db, 'Luis', '222333')).ok, true);
  assert.equal(await hashDe('Ana'), viejoHash('Ana', '123456'));
  assert.equal(await hashDe('Luis'), viejoHash('Luis', '222333'));
  // Volver a poner las mismas cifras no cierra la sesión, como antes.
  const s = await emitir(HOY, 'Ana', await hashDe('Ana'));
  await db.execute({ sql: "UPDATE empleados SET pin_hash = ? WHERE nombre = 'Ana'", args: [L.hashPin('Ana', '123456')] });
  assert.equal(await valida(s), true);
});

test('fase 1: lo que ya esté en scrypt (vuelta desde la fase 2) sigue entrando', async () => {
  await L.identificarPorPin(db, '123456');
  const guardado = await hashDe('Ana');
  const sesion = await emitir(HOY, 'Ana', guardado);
  conScrypt(false);
  assert.equal((await L.identificarPorPin(db, '123456')).nombre, 'Ana');
  assert.equal((await L.verificarPin(db, 'Ana', '123456')).ok, true);
  assert.equal(await valida(sesion), true);
  assert.equal(await hashDe('Ana'), guardado);
});

test('fase 1: gerencia y cuentas propias, igual que antes', async () => {
  conScrypt(false);
  const { prepararTablaCuentas } = await import('../api/_cuentas.js');
  await db.execute("CREATE TABLE IF NOT EXISTS mantenimiento (clave TEXT PRIMARY KEY, ts INTEGER, valor TEXT)");
  await prepararTablaCuentas(db);
  // prepararTablaCuentas solo crea la tabla en la primera base del proceso.
  await db.execute(`CREATE TABLE IF NOT EXISTS cuentas_gerencia (id INTEGER PRIMARY KEY, nombre TEXT, pin_hash TEXT, activa INTEGER NOT NULL DEFAULT 1,
    locales TEXT DEFAULT '[]', personas TEXT DEFAULT '[]', creado_en INTEGER DEFAULT 0, ultimo_acceso INTEGER DEFAULT 0)`);
  await L.guardarPinAdmin(db, '777777');
  await db.execute({ sql: "INSERT INTO cuentas_gerencia (id, nombre, pin_hash) VALUES (1, 'Dani', ?)", args: [viejoHash('\u0000cuenta', '888888')] });
  assert.equal(await L.esPinAdmin(db, '777777'), true);
  assert.equal((await L.cuentaPorPin(db, '888888')).pin_hash, viejoHash('\u0000cuenta', '888888'));
  assert.equal((await db.execute("SELECT valor FROM mantenimiento WHERE clave = 'pin_admin'")).rows[0].valor, viejoHash('\u0000gerencia', '777777'));
});

// ── Renovación ──────────────────────────────────────────────
test('/api/auth?rol=renovar da una sesión nueva solo a quien tiene una válida y ya vieja', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { createClient } = await import('@libsql/client');
  const url = 'file:' + mkdtempSync(`${tmpdir()}/ren-`) + '/r.db';
  process.env.TURSO_DATABASE_URL = url;
  process.env.TURSO_AUTH_TOKEN = 'x';
  const d = createClient({ url });
  await crearEmpleados(d, [['Ana', viejoHash('Ana', '123456')]]);
  const auth = (await import('../api/auth.js')).default;
  const pedir = async (t, ts) => {
    const res = respuesta();
    await enFecha(ts, () => auth(peticion({ method: 'GET', query: { rol: 'renovar' }, headers: { 'x-sesion-empleado': t } }), res));
    return res;
  };
  const t = await emitir(HOY - 30 * DIA, 'Ana', viejoHash('Ana', '123456'));
  const r = await pedir(t, HOY);
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.ok(r.body.sesion && r.body.sesion !== t);
  assert.equal(r.headers['Cache-Control'], 'no-store');
  assert.equal((await pedir(r.body.sesion, HOY + DIA)).body.sesion, null);
  assert.equal((await pedir('falsa.1.x', HOY)).statusCode, 401);
});

test('api-cliente renueva y guarda la sesión, sin pisar un cambio de persona', async () => {
  const abrir = async (sesion, alResponder = () => {}) => {
    const m = new Map([['sesionEmpleado', JSON.stringify({ sesion, nombre: 'Ana', centro: 'CM' })]]);
    const localStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
    const urls = [];
    const window = {
      location: { href: 'https://x/', origin: 'https://x' },
      fetch: async (u) => {
        urls.push(u);
        if (!String(u).includes('renovar')) return new Response('{}');
        alResponder(m);
        return new Response(JSON.stringify({ sesion: 'nueva' }));
      },
    };
    const ctx = vm.createContext({ window, localStorage, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, Headers, Request, URL, Date, JSON, Number, String, Math });
    vm.runInContext(readFileSync(new URL('../api-cliente.js', import.meta.url), 'utf8'), ctx);
    await window.fetch('/api/hoy');
    await window.fetch('/api/hoy');
    await new Promise((r) => setTimeout(r, 20));
    return { urls, m, guardada: JSON.parse(m.get('sesionEmpleado') || 'null') };
  };
  const vieja = `QW5h.${Date.now() - 8 * DIA}.f`;
  const a = await abrir(vieja);
  assert.equal(a.urls.filter((u) => u.includes('renovar')).length, 1);
  assert.deepEqual(a.guardada, { sesion: 'nueva', nombre: 'Ana', centro: 'CM' });
  // Mientras, ha cerrado sesión: no se resucita.
  assert.equal((await abrir(vieja, (m) => m.delete('sesionEmpleado'))).guardada, null);
  const reciente = await abrir(`QW5h.${Math.max(Date.now(), HOY)}.f`);
  assert.equal(reciente.urls.filter((u) => u.includes('renovar')).length, 0);
});
