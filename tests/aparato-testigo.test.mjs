// Los identificadores de los aparatos de confianza los podía leer cualquiera (hasta el 22 dic 2026):
// ahora hace falta un testigo firmado, y el iPad que ya estaba marcado se pasa solo, desde la wifi.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { createHmac } from 'node:crypto';
import { createClient } from '@libsql/client';
import { respuesta, peticion } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'testigo-')), 't.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';

const L = await import('../api/_tareas-lib.js');
const fichajes = (await import('../api/fichajes.js')).default;
const db = createClient({ url: URL_BD });
const CM = 'Corte de Manga';
const SIN_RED = 'La Sastreria BCN';
const WIFI = '81.40.1.2';
const FUERA = '88.1.1.1';
const VIEJO = 'dev_ipadviejo';
const OTRO = 'dev_otroipad';
const ADMIN = () => ({ 'x-auth-token': L.emitirSesionResponsable('ADMIN', 'adm') });

async function llamar({ method = 'GET', query = {}, body = {}, headers = {}, ip = WIFI } = {}) {
  const res = respuesta();
  await fichajes(peticion({ method, query, body, headers: { 'x-forwarded-for': ip, ...headers } }), res);
  return res;
}
const red = ({ query = {}, centro = CM, ...o } = {}) => llamar({ ...o, query: { modulo: 'red', centro, ...query } });
const qr = ({ centro = CM, ...o } = {}) => llamar({ ...o, query: { recurso: 'qr', centro } });
const lista = async (centro = CM) => (await L.getCentroCfg(db, centro)).dispositivos_confianza.split(',').filter(Boolean);
const poner = (ids, centro = CM) => db.execute({ sql: 'UPDATE centros_cfg SET dispositivos_confianza = ? WHERE centro = ?', args: [ids.join(','), centro] });
/** La página nueva: dice que sabe guardar testigos. */
const nuevo = (id, testigo) => ({ 'x-device-id': id, 'x-aparato-acepta': '1', ...(testigo ? { 'x-aparato': testigo } : {}) });
const confianza = async (headers, ip = WIFI, centro = CM) => (await red({ headers, ip, centro })).body.es_de_confianza;

await L.initSchema(db);
await llamar({ headers: ADMIN() });
await L.getCentroCfg(db, CM);
await L.getCentroCfg(db, SIN_RED);
await db.execute({ sql: 'UPDATE centros_cfg SET ips_autorizadas = ? WHERE centro = ?', args: [WIFI, CM] });

beforeEach(async () => {
  await poner([VIEJO, OTRO]);
  await poner([], SIN_RED);
  await db.execute('DELETE FROM evento_auditoria');
});

test('ataque: con el identificador filtrado, desde fuera del local ya no se es el iPad', async () => {
  assert.equal(await confianza(nuevo(VIEJO), FUERA), false);
  assert.equal(await confianza({ 'x-device-id': VIEJO }, FUERA), false);
  const r = await red({ headers: nuevo(VIEJO), ip: FUERA });
  assert.equal(r.headers['X-Aparato-Nuevo'], undefined);
  assert.deepEqual(await lista(), [VIEJO, OTRO]);
});

for (const [nombre, sondeo] of [['el código (qr.html)', qr], ['la red (index.html)', red]]) {
  test(`el iPad marcado antes, en el local, recibe su testigo al pedir ${nombre} y sigue valiendo`, async () => {
    const r = await sondeo({ headers: nuevo(VIEJO) });
    assert.equal(r.statusCode, 200);
    const t = r.headers['X-Aparato-Nuevo'];
    assert.ok(t, 'llega el testigo');
    // Mientras no lo presente, el de antes se conserva: si la respuesta se pierde no se queda fuera.
    assert.ok((await lista()).includes(VIEJO));
    assert.equal((await sondeo({ headers: nuevo(VIEJO) })).headers['X-Aparato-Nuevo'], t, 'el mismo');

    await sondeo({ headers: nuevo(VIEJO, t) });
    const l = await lista();
    assert.equal(l.length, 2);
    assert.ok(!l.includes(VIEJO), 'el identificador filtrado ya no está en la lista');
    assert.ok(l.includes(OTRO), 'los demás no se tocan');
    assert.equal(await confianza(nuevo(VIEJO, t)), true);
    assert.equal(await confianza(nuevo(VIEJO, t), FUERA), true, 'con testigo vale aunque cambie la IP');
    assert.equal(await confianza(nuevo(VIEJO), WIFI), false, 'sin testigo, el identificador viejo ya no');
    assert.equal((await sondeo({ headers: nuevo(VIEJO) })).headers['X-Aparato-Nuevo'], undefined);
  });
}

test('una página antigua en caché no sabe guardar el testigo: no se le cambia nada', async () => {
  const r = await qr({ headers: { 'x-device-id': VIEJO } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['X-Aparato-Nuevo'], undefined);
  assert.deepEqual(await lista(), [VIEJO, OTRO]);
  assert.equal(await confianza({ 'x-device-id': VIEJO }), true);
});

test('varias peticiones a la vez: un solo testigo por iPad y nadie se pierde', async () => {
  const rs = await Promise.all([qr({ headers: nuevo(VIEJO) }), red({ headers: nuevo(VIEJO) }), qr({ headers: nuevo(OTRO) }), qr({ headers: nuevo(VIEJO) })]);
  const t = rs[0].headers['X-Aparato-Nuevo'], t2 = rs[2].headers['X-Aparato-Nuevo'];
  assert.ok(t && t2 && t !== t2);
  assert.equal(rs[1].headers['X-Aparato-Nuevo'], t);
  assert.equal(rs[3].headers['X-Aparato-Nuevo'], t);
  await Promise.all([qr({ headers: nuevo(VIEJO, t) }), qr({ headers: nuevo(OTRO, t2) }), red({ headers: nuevo(VIEJO, t) })]);
  const l = await lista();
  assert.equal(l.length, 2);
  assert.ok(l.every((id) => id.startsWith('ap_')));
  assert.equal(await confianza(nuevo(VIEJO, t)), true);
  assert.equal(await confianza(nuevo(OTRO, t2)), true);
});

test('el iPad ya pasado manda el identificador nuevo: con testigo vale, sin él no', async () => {
  const t = (await qr({ headers: nuevo(VIEJO) })).headers['X-Aparato-Nuevo'];
  const id = t.split('.')[1];
  await qr({ headers: nuevo(id, t) });
  assert.deepEqual((await lista()).sort(), [OTRO, id].sort());
  assert.equal(await confianza(nuevo(id, t), FUERA), true);
  assert.equal(await confianza(nuevo(id), WIFI), false);
  const info = (await red({ headers: { ...ADMIN(), ...nuevo(id, t) } })).body.dispositivos_info;
  assert.equal(info.find((i) => i.este).id, id);
});

test('después de «Quitar», el testigo deja de valer (también a medio pasar)', async () => {
  const t = (await qr({ headers: nuevo(VIEJO) })).headers['X-Aparato-Nuevo'];
  // Antes de confirmarlo: la lista enseña ese iPad una sola vez y «Quitar» se lleva las dos formas.
  const info = (await red({ headers: ADMIN() })).body.dispositivos_info;
  assert.equal(info.length, 2);
  await red({ method: 'DELETE', query: { recurso: 'dispositivo', id: info.find((i) => i.id !== OTRO).id }, headers: ADMIN() });
  assert.deepEqual(await lista(), [OTRO]);
  assert.equal(await confianza(nuevo(VIEJO, t)), false);
  assert.equal(await confianza(nuevo(VIEJO)), false);
  const r = await qr({ headers: nuevo(VIEJO, t) });
  assert.equal(r.headers['X-Aparato-Nuevo'], undefined, 'no vuelve solo');
  assert.deepEqual(await lista(), [OTRO]);
});

test('la lista sigue diciendo desde cuándo y cuál es este; «este» se puede quitar', async () => {
  await L.auditar(db, { headers: {} }, { tipo_evento: 'DISPOSITIVO_DE_CONFIANZA', centro: CM, device_id: VIEJO });
  const marcado = (await red({ headers: ADMIN() })).body.dispositivos_info[0].marcado_en;
  assert.ok(marcado > 0);
  const t = (await qr({ headers: nuevo(VIEJO) })).headers['X-Aparato-Nuevo'];
  await qr({ headers: nuevo(VIEJO, t) });
  const d = (await red({ headers: { ...ADMIN(), ...nuevo(VIEJO, t) } })).body;
  const mio = d.dispositivos_info.find((i) => i.este);
  assert.ok(mio && mio.id === d.este_dispositivo);
  assert.equal(mio.marcado_en, marcado, 'conserva la fecha en que se marcó');
  // admin.js pide quitar por el identificador del navegador.
  await red({ method: 'DELETE', query: { recurso: 'dispositivo', id: VIEJO }, headers: { ...ADMIN(), ...nuevo(VIEJO, t) } });
  assert.deepEqual(await lista(), [OTRO]);
});

test('ataque: testigo falsificado, de otro local, o el id de la lista puesto como aparato', async () => {
  const t = (await qr({ headers: nuevo(VIEJO) })).headers['X-Aparato-Nuevo'];
  await qr({ headers: nuevo(VIEJO, t) });
  const [c, id, firma] = t.split('.');
  const mala = createHmac('sha256', 'otro').update(`aparato:v1:corte de manga:${id}`).digest('base64url');
  for (const falso of [`${c}.${id}.${mala}`, `${c}.${id}.`, `${c}.ap_inventado.${firma}`, id, 'x']) {
    assert.equal(await confianza(nuevo('dev_intruso', falso), FUERA), false, falso);
  }
  assert.equal(await confianza({ 'x-device-id': id }, WIFI), false, 'un id con testigo nunca vale solo');
  assert.equal(await confianza({ 'x-device-id': id, 'x-aparato-acepta': '1' }), false);
  await poner([id], SIN_RED);
  assert.equal(await confianza(nuevo('dev_intruso', t), FUERA, SIN_RED), false, 'firmado para otro local');
});

test('local sin wifi configurada: el de antes sigue valiendo, y el panel pide volver a marcarlo', async () => {
  await poner([VIEJO], SIN_RED);
  const r = await red({ centro: SIN_RED, headers: nuevo(VIEJO), ip: FUERA });
  assert.equal(r.body.es_de_confianza, true);
  assert.equal(r.headers['X-Aparato-Nuevo'], undefined);
  const d = (await red({ centro: SIN_RED, headers: { ...ADMIN(), ...nuevo(VIEJO) } })).body;
  assert.equal(d.dispositivos_info[0].volver_a_marcar, true);

  const m = await red({ method: 'POST', query: { recurso: 'dispositivo' }, centro: SIN_RED, headers: { ...ADMIN(), ...nuevo(VIEJO) } });
  assert.equal(m.statusCode, 201, JSON.stringify(m.body));
  const t = m.headers['X-Aparato-Nuevo'];
  assert.ok(t);
  const l = await lista(SIN_RED);
  assert.equal(l.length, 1);
  assert.ok(l[0].startsWith('ap_'));
  assert.equal(await confianza(nuevo(VIEJO, t), FUERA, SIN_RED), true);
  assert.equal(await confianza(nuevo(VIEJO), WIFI, SIN_RED), false);
});

test('marcar: identificador al azar, testigo de vuelta; repetirlo no duplica; dos locales a la vez', async () => {
  await poner([]);
  const marcar = (headers, centro = CM) => red({ method: 'POST', query: { recurso: 'dispositivo' }, centro, headers: { ...ADMIN(), ...headers } });
  const a = await marcar(nuevo('dev_nuevo'));
  assert.equal(a.statusCode, 201);
  const t = a.headers['X-Aparato-Nuevo'];
  assert.ok(!(await lista()).includes('dev_nuevo'));
  assert.equal((await marcar(nuevo('dev_nuevo', t))).body.ya_estaba, true);
  assert.equal((await lista()).length, 1);
  const b = await marcar(nuevo('dev_nuevo', t), SIN_RED);
  const ambos = `${t},${b.headers['X-Aparato-Nuevo']}`;
  assert.equal(await confianza(nuevo('dev_nuevo', ambos), FUERA), true);
  assert.equal(await confianza(nuevo('dev_nuevo', ambos), FUERA, SIN_RED), true);
  // Una página antigua no guardaría el testigo: se marca como antes (y se pasará sola).
  await poner([]);
  assert.equal((await marcar({ 'x-device-id': 'dev_viejapagina' })).statusCode, 201);
  assert.deepEqual(await lista(), ['dev_viejapagina']);
});

// ── El navegador ────────────────────────────────────────────
function pagina(local, cabeceras = {}) {
  const m = new Map(Object.entries(local));
  const localStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  const vistas = [];
  const window = {
    location: { href: 'https://x/qr.html', origin: 'https://x' },
    fetch: async (u, op) => { vistas.push(op.headers); return new Response('{}', { headers: cabeceras }); },
  };
  const ctx = vm.createContext({ window, localStorage, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, Headers, Request, URL, Date, JSON, Number, String, Math });
  vm.runInContext(readFileSync(new URL('../api-cliente.js', import.meta.url), 'utf8'), ctx);
  return { window, vistas, m };
}
const de = (c) => `${Buffer.from(c).toString('base64url')}.ap_x.f`;

test('api-cliente guarda el testigo que llega (uno por local) y lo manda', async () => {
  const uno = de('corte de manga'), dos = de('la sastreria bcn'), otro = `${uno}2`;
  const p = pagina({ device_id: VIEJO, aparato: `${uno},${dos}` }, { 'X-Aparato-Nuevo': otro });
  await p.window.fetch('/api/fichajes?recurso=qr');
  assert.equal(p.vistas[0].get('X-Aparato'), `${uno},${dos}`);
  assert.equal(p.vistas[0].get('X-Aparato-Acepta'), '1');
  assert.equal(p.m.get('aparato'), `${dos},${otro}`);
  assert.equal(p.m.get('device_id'), 'ap_x', 'lo que miraría la versión anterior si se vuelve atrás');
});

test('si el navegador no puede guardar, no dice que acepta testigos', async () => {
  const p = pagina({ device_id: VIEJO });
  p.m.set = () => { throw new Error('lleno'); };
  await p.window.fetch('/api/fichajes?recurso=qr');
  assert.equal(p.vistas[0].get('X-Aparato-Acepta'), null);
});
