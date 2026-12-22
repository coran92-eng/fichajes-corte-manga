// Cuentas de gerencia propias (Coran, 9 dic 2026: Dani «que lo pueda ver todo», con su propia
// cuenta, y que le salten solo los avisos de La Sastrería BCN y Madrid y los de Paola R.).
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'cuentas-')), 'a.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';

const lib = await import('../api/_tareas-lib.js');
const { emitirSesionResponsable, initSchema, auditar, prepararSesion, pinYaEnUso } = lib;
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { GERENCIA, prepararAvisos, avisarGerencia, avisarSeguidores } = await import('../api/_avisos.js');
const auth = (await import('../api/auth.js')).default;

const SB = 'La Sastreria BCN', MDR = 'La Sastreria MDR', CM = 'Corte de Manga';
const db = createClient({ url: URL_BD });
const ADM = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
let pushes;
const deps = { enviarPush: async (_db, a, carga) => { pushes.push({ a, ...carga }); return { enviados: 1 }; }, avisarTelegram: async () => {} };
const modulo = async (method, query, headers, body = {}) => {
  const res = respuesta();
  await atenderModulo(db, peticion({ method, query, headers, body }), res, deps);
  return res;
};
const cuentas = (method, headers = ADM, body = {}, query = {}) => modulo(method, { modulo: 'cuentas', ...query }, headers, body);
const entrar = async (pin) => { const res = respuesta(); await auth(peticion({ method: 'POST', body: { rol: 'empleado', pin } }), res); return res; };
const restricciones = (headers) => modulo('GET', { modulo: 'gestion', centro: CM, que: 'restricciones' }, headers);
let dani;   // { id, pin }

before(async () => {
  await crearEmpleados(db, [['Paola R.', 'h1'], ['Carlos', 'h2']]);
  await initSchema(db);
  await prepararAvisos(db);
});
beforeEach(() => { pushes = []; });

test('gerencia crea la cuenta de Dani: su PIN se ve una sola vez y no coincide con el de nadie', async () => {
  const r = await cuentas('POST', ADM, { nombre: 'Dani', locales: [SB, MDR], personas: ['Paola R.'] });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.match(r.body.pin, /^\d{6}$/);
  dani = { id: r.body.id, pin: r.body.pin };
  assert.equal(await pinYaEnUso(db, dani.pin), true, 'ningún PIN nuevo del equipo podrá ser el suyo');
  const l = (await cuentas('GET')).body.cuentas;
  assert.equal(l.length, 1);
  assert.deepEqual([l[0].nombre, l[0].activa, l[0].locales, l[0].personas], ['Dani', 1, [SB, MDR], ['Paola R.']]);
  assert.equal(l[0].pin, undefined);
  assert.equal((await cuentas('GET', {})).statusCode, 403, 'sin sesión de gerencia, nada');
});

test('Dani entra con su PIN en el mismo teclado y ve lo mismo que gerencia', async () => {
  const r = await entrar(dani.pin);
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.nivel, 'admin');
  assert.equal(r.body.nombre, 'Dani');
  dani.token = r.body.token;
  assert.equal((await restricciones({ 'x-auth-token': dani.token })).statusCode, 200);
});

test('las cuentas las gestiona solo la gerencia principal, no Dani', async () => {
  const r = await cuentas('POST', { 'x-auth-token': dani.token }, { nombre: 'Otro', locales: [] });
  assert.equal(r.statusCode, 403);
  assert.equal((await cuentas('GET', { 'x-auth-token': dani.token })).statusCode, 403);
});

test('lo que hace Dani queda a su nombre en el registro', async () => {
  const req = peticion({ headers: { 'x-auth-token': dani.token } });
  await prepararSesion(db, req);
  await auditar(db, req, { tipo_evento: 'PRUEBA_CUENTA', entidad: 'prueba' });
  const f = (await db.execute("SELECT payload FROM evento_auditoria WHERE tipo_evento = 'PRUEBA_CUENTA'")).rows[0];
  assert.equal(JSON.parse(f.payload).hecho_por, 'Dani');
});

test('los avisos van a gerencia siempre y a Dani solo de sus locales o de quien sigue', async () => {
  await avisarGerencia(db, { nivel: 'momento', tipo: 'caja', centro: CM, titulo: 'Caja CM' }, deps);
  await avisarGerencia(db, { nivel: 'momento', tipo: 'caja', centro: SB, titulo: 'Caja SB' }, deps);
  await avisarGerencia(db, { nivel: 'momento', tipo: 'sin_salida', centro: CM, empleado: 'Paola R.', titulo: 'Paola en CM' }, deps);
  await avisarGerencia(db, { nivel: 'resumen', tipo: 'caja', centro: SB, titulo: 'Resumen SB' }, deps);
  const a = (t) => pushes.filter((p) => p.titulo === t).flatMap((p) => p.a).sort();
  const suyo = `${GERENCIA}:${dani.id}`;
  assert.deepEqual(a('Caja CM'), [GERENCIA]);
  assert.deepEqual(a('Caja SB'), [GERENCIA, suyo].sort());
  assert.deepEqual(a('Paola en CM'), [GERENCIA, suyo].sort());
  assert.deepEqual(a('Resumen SB'), [], 'lo que va al resumen no se manda al momento a nadie');
});

test('entradas y salidas: solo a las cuentas que siguen a esa persona', async () => {
  await avisarSeguidores(db, { empleado: 'Paola R.', centro: SB, tipo: 'entrada', hora: '08:02:11', detalle: 'por ubicación, a 20 m' }, deps);
  await avisarSeguidores(db, { empleado: 'Carlos', centro: CM, tipo: 'entrada', hora: '10:00:00' }, deps);
  assert.equal(pushes.length, 1);
  assert.deepEqual(pushes[0].a, [`${GERENCIA}:${dani.id}`]);
  assert.match(pushes[0].titulo, /Paola R\.: entrada a las 08:02/);
  assert.match(pushes[0].cuerpo, /La Sastreria BCN · por ubicación, a 20 m/);
});

test('el móvil de Dani se apunta a sus avisos, no a los de gerencia', async () => {
  const sub = { endpoint: 'https://fcm.googleapis.com/dani', keys: { p256dh: 'p', auth: 'a' } };
  const r = await modulo('POST', { modulo: 'push-gerencia' }, { 'x-auth-token': dani.token }, { suscripcion: sub });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  const f = (await db.execute({ sql: 'SELECT empleado FROM push_suscripciones WHERE endpoint = ?', args: [sub.endpoint] })).rows[0];
  assert.equal(f.empleado, `${GERENCIA}:${dani.id}`);
});

test('cambiar sus avisos, desactivarla o darle otro PIN surte efecto al momento', async () => {
  const cambiar = (body) => cuentas('PUT', ADM, { id: dani.id, ...body });
  assert.equal((await cambiar({ locales: [SB] })).statusCode, 200);
  assert.deepEqual((await cuentas('GET')).body.cuentas[0].locales, [SB]);

  assert.equal((await cambiar({ activa: false })).statusCode, 200);
  assert.equal((await restricciones({ 'x-auth-token': dani.token })).statusCode, 403, 'desactivada: fuera al momento');
  assert.equal((await entrar(dani.pin)).statusCode, 401);
  await avisarGerencia(db, { nivel: 'momento', tipo: 'caja', centro: SB, titulo: 'Caja SB 2' }, deps);
  assert.deepEqual(pushes.filter((p) => p.titulo === 'Caja SB 2').flatMap((p) => p.a), [GERENCIA], 'ni avisos');

  await cambiar({ activa: true });
  const nuevo = await cambiar({ nuevo_pin: true });
  assert.match(nuevo.body.pin, /^\d{6}$/);
  assert.equal((await restricciones({ 'x-auth-token': dani.token })).statusCode, 403, 'con PIN nuevo, la sesión vieja ya no vale');
  const otra = await entrar(nuevo.body.pin);
  assert.equal((await restricciones({ 'x-auth-token': otra.body.token })).statusCode, 200);
});

test('cada pantalla del servidor que mira la sesión de gerencia prepara antes la de las cuentas', () => {
  const api = join(dirname(fileURLToPath(import.meta.url)), '..', 'api');
  const sinPreparar = readdirSync(api)
    .filter((f) => f.endsWith('.js') && !f.startsWith('_'))
    .filter((f) => /esEncargadoOSuperior\(|nivelDesdeReq\(|quienPide\(|atenderModulo\(/.test(readFileSync(join(api, f), 'utf8')))
    .filter((f) => !/prepararSesion\(/.test(readFileSync(join(api, f), 'utf8')));
  assert.deepEqual(sinPreparar, []);
});

test('una cuenta propia no puede cambiar ni quitar el PIN de gerencia principal', async () => {
  const empleados = (await import('../api/empleados.js')).default;
  const nuevo = await cuentas('PUT', ADM, { id: dani.id, nuevo_pin: true });
  const sesion = (await entrar(nuevo.body.pin)).body.token;
  for (const method of ['POST', 'DELETE']) {
    const res = respuesta();
    await empleados(peticion({ method, query: { recurso: 'pin-admin' }, headers: { 'x-auth-token': sesion } }), res);
    assert.equal(res.statusCode, 403, method);
  }
});

test('al entrar Dani, «Hoy» le enseña sus locales (y todo, si lo pide)', async () => {
  const otro = await cuentas('PUT', ADM, { id: dani.id, nuevo_pin: true, locales: [SB, MDR] });
  const sesion = (await entrar(otro.body.pin)).body.token;
  const hoy = (q = {}) => modulo('GET', { modulo: 'hoy', ...q }, { 'x-auth-token': sesion });
  const suyo = await hoy();
  assert.equal(suyo.statusCode, 200, JSON.stringify(suyo.body));
  assert.deepEqual(suyo.body.filtro, { locales: [SB, MDR] });
  assert.deepEqual(suyo.body.cuenta, { nombre: 'Dani', locales: [SB, MDR] });
  assert.equal((await hoy({ todos: '1' })).body.filtro, undefined);
  assert.equal((await modulo('GET', { modulo: 'hoy' }, ADM)).body.filtro, undefined, 'gerencia principal: todo, como siempre');
});
