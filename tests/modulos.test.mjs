import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, respuesta, peticion, crearEmpleados } from './ayuda.mjs';

process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.ADMIN_PASSWORD = 'adm';
process.env.MOTOR_SECRET = 'motor-de-prueba';

const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { atenderModulo, alValidarSemana, lunesDeSemanaIso } = await import('../api/_horarios-modulos.js');
const { emitirSesionEmpleado, emitirSesionResponsable } = await import('../api/_tareas-lib.js');

const CENTRO = 'Corte de Manga';
let db;
const enviados = [];
const deps = {
  enviarPush: async (_db, a, aviso) => { enviados.push({ a, ...aviso }); return { enviados: 1, borrados: 0 }; },
  avisarEmpleado: async () => {},
  avisarTelegram: async (t) => { enviados.push({ a: 'gerencia', titulo: t }); },
  ahora: () => 5000,
};
const sesion = (n, h) => ({ 'x-sesion-empleado': emitirSesionEmpleado(n, h) });
const llamar = async (req) => { const res = respuesta(); await atenderModulo(db, req, res, deps); return res; };

before(async () => {
  db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  await crearEmpleados(db, [['Paola', 'h1'], ['Albert', 'h2'], ['Jecko', 'h3']]);
  for (const [n, areas] of [['Paola', 'sala'], ['Albert', 'sala,cocina'], ['Jecko', 'cocina']]) {
    await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES (?, ?, ?, 40)', args: [n, CENTRO, areas] });
  }
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2027-01-11', 1000, 9000, 'abierta')", args: [CENTRO] });
  for (let i = 0; i < 7; i++) {
    const f = `2027-01-1${1 + i}`;
    await db.execute({ sql: "INSERT INTO horario_plazas VALUES (?, ?, 'sala', ?)", args: [CENTRO, f, f === '2027-01-13' ? 1 : 2] });
    await db.execute({ sql: "INSERT INTO horario_plazas VALUES (?, ?, 'cocina', 1)", args: [CENTRO, f] });
  }
});

test('sin sesión de empleado no se puede pedir nada', async () => {
  const res = await llamar(peticion({ query: { modulo: 'mis-dias' } }));
  assert.equal(res.statusCode, 401);
});

test('el empleado ve la semana abierta con las plazas de su área', async () => {
  const res = await llamar(peticion({ query: { modulo: 'mis-dias' }, headers: sesion('Paola', 'h1') }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.semana.lunes, '2027-01-11');
  assert.equal(res.body.area, 'sala');
  assert.equal(res.body.dias.length, 7);
  assert.deepEqual(res.body.dias.find((d) => d.fecha === '2027-01-13'), { fecha: '2027-01-13', plazas: 1, ocupadas: 0, quedan: 1 });
});

test('dos piden a la vez la última plaza: solo uno se la queda', async () => {
  const pedir = (n, h) => llamar(peticion({ method: 'POST', query: { modulo: 'mis-dias' }, headers: sesion(n, h),
    body: { fecha: '2027-01-13', tipo: 'libre' } }));
  const [a, b] = await Promise.all([pedir('Paola', 'h1'), pedir('Albert', 'h2')]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [201, 409]);
  const perdedor = a.statusCode === 409 ? a : b;
  assert.match(perdedor.body.error, /No quedan plazas/);
  const n = await db.execute("SELECT COUNT(*) AS n FROM horario_peticiones WHERE fecha = '2027-01-13'");
  assert.equal(Number(n.rows[0].n), 1);
});

test('quien toca «Librar» en dos días muy seguidos se queda con un solo libre esa semana', async () => {
  // Pasó de verdad: dos toques antes de que la pantalla bloqueara el resto y entraron los dos.
  const pedir = (fecha) => llamar(peticion({ method: 'POST', query: { modulo: 'mis-dias' }, headers: sesion('Jecko', 'h3'),
    body: { fecha, tipo: 'libre' } }));
  const [a, b] = await Promise.all([pedir('2027-01-12'), pedir('2027-01-15')]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [201, 409]);
  assert.match((a.statusCode === 409 ? a : b).body.error, /Ya tienes un día libre/);
  const n = await db.execute("SELECT COUNT(*) AS n FROM horario_peticiones WHERE empleado = 'Jecko' AND tipo = 'libre'");
  assert.equal(Number(n.rows[0].n), 1);
  await db.execute("DELETE FROM horario_peticiones WHERE empleado = 'Jecko'");
});

test('un libre en sábado sigue entrando (la regla de un fin de semana al mes va en la misma consulta)', async () => {
  const sinLibre = (await db.execute("SELECT nombre FROM empleados WHERE nombre IN ('Paola', 'Albert') AND nombre NOT IN (SELECT empleado FROM horario_peticiones WHERE tipo = 'libre')")).rows[0].nombre;
  const res = await llamar(peticion({ method: 'POST', query: { modulo: 'mis-dias' }, headers: sesion(sinLibre, sinLibre === 'Paola' ? 'h1' : 'h2'),
    body: { fecha: '2027-01-16', tipo: 'libre' } }));
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  await db.execute({ sql: 'DELETE FROM horario_peticiones WHERE id = ?', args: [res.body.id] });
});

test('mañana o tarde no gasta plaza; se puede quitar una petición propia', async () => {
  const res = await llamar(peticion({ method: 'POST', query: { modulo: 'mis-dias' }, headers: sesion('Jecko', 'h3'),
    body: { fecha: '2027-01-14', tipo: 'tarde' } }));
  assert.equal(res.statusCode, 201);
  const otro = await llamar(peticion({ method: 'DELETE', query: { modulo: 'mis-dias', id: String(res.body.id) }, headers: sesion('Paola', 'h1') }));
  assert.equal(otro.statusCode, 404);
  const suyo = await llamar(peticion({ method: 'DELETE', query: { modulo: 'mis-dias', id: String(res.body.id) }, headers: sesion('Jecko', 'h3') }));
  assert.equal(suyo.statusCode, 200);
});

test('preferencias habituales: se guardan y se leen', async () => {
  const put = await llamar(peticion({ method: 'PUT', query: { modulo: 'preferencias' }, headers: sesion('Paola', 'h1'),
    body: { 1: 'tarde', 2: 'librar', 3: 'nada-valido' } }));
  assert.equal(put.statusCode, 200);
  const get = await llamar(peticion({ query: { modulo: 'mis-dias' }, headers: sesion('Paola', 'h1') }));
  assert.equal(get.body.preferencias['1'], 'tarde');
  assert.equal(get.body.preferencias['2'], 'librar');
  assert.equal(get.body.preferencias['3'], 'igual');
});

test('los avisos del motor exigen su clave y llegan a la plantilla del centro', async () => {
  const sin = await llamar(peticion({ method: 'POST', query: { modulo: 'avisos' }, body: { tipo: 'plazo_abierto' } }));
  assert.equal(sin.statusCode, 403);
  enviados.length = 0;
  const con = await llamar(peticion({ method: 'POST', query: { modulo: 'avisos' }, headers: { 'x-motor-clave': 'motor-de-prueba' },
    body: { tipo: 'plazo_abierto', centro: CENTRO, lunes: '2027-01-11', cierra_en: 9000 } }));
  assert.equal(con.statusCode, 200);
  assert.deepEqual(enviados[0].a.sort(), ['Albert', 'Jecko', 'Paola']);
  assert.match(enviados[0].titulo, /pedir tus días/i);
  enviados.length = 0;
  await llamar(peticion({ method: 'POST', query: { modulo: 'avisos' }, headers: { 'x-motor-clave': 'motor-de-prueba' },
    body: { tipo: 'horario_generado', centro: CENTRO, lunes: '2027-01-11', resumen: { horas_que_faltan: { sala: 32 }, horas_sobrantes: {} } } }));
  assert.deepEqual(enviados[0].a, ['__gerencia__'], 'al momento, al push de gerencia');
  assert.match(enviados[0].cuerpo, /32 h/);
});

test('gestión solo para encargado o gerencia; la ficha, solo gerencia', async () => {
  const sin = await llamar(peticion({ query: { modulo: 'gestion', que: 'semanas', centro: CENTRO } }));
  assert.equal(sin.statusCode, 403);
  const enc = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
  const res = await llamar(peticion({ query: { modulo: 'gestion', que: 'semanas', centro: CENTRO }, headers: enc }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.semanas[0].lunes, '2027-01-11');
  assert.equal(res.body.semanas[0].peticiones, 1);
  const ficha = await llamar(peticion({ method: 'PUT', query: { modulo: 'gestion', que: 'ficha' }, headers: enc,
    body: { empleado: 'Paola', centro: CENTRO, areas: 'sala', horas_contrato: 30 } }));
  assert.equal(ficha.statusCode, 403);
  const adm = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
  const ok = await llamar(peticion({ method: 'PUT', query: { modulo: 'gestion', que: 'ficha' }, headers: adm,
    body: { empleado: 'Paola', centro: CENTRO, areas: 'sala', horas_contrato: 30, puede_abrir: false } }));
  assert.equal(ok.statusCode, 200);
  const f = await db.execute("SELECT horas_contrato, puede_abrir FROM horario_fichas WHERE empleado = 'Paola'");
  assert.deepEqual([f.rows[0].horas_contrato, f.rows[0].puede_abrir], [30, 0]);
});

test('con llave de GitHub, generar lanza el motor al momento', async () => {
  const adm = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
  process.env.GITHUB_DISPATCH_TOKEN = 'tk';
  const llamadas = [];
  const fetch = async (url, op) => { llamadas.push([url, JSON.parse(op.body)]); return { status: 204 }; };
  const res = respuesta();
  await atenderModulo(db, peticion({ method: 'POST', query: { modulo: 'gestion', accion: 'generar', lunes: '2027-01-11', centro: CENTRO }, headers: adm }), res, { ...deps, fetch });
  delete process.env.GITHUB_DISPATCH_TOKEN;
  assert.equal(res.statusCode, 202);
  assert.match(llamadas[0][0], /actions\/workflows\/horarios\.yml\/dispatches$/);
  // Lanza una pasada normal, que recoge lo apuntado (ver tests/generar-al-momento.test.mjs).
  assert.deepEqual(llamadas[0][1].inputs, { accion: 'ciclo', centro: CENTRO });
  const cola = await db.execute("SELECT accion FROM horario_solicitudes WHERE lunes = '2027-01-11'");
  assert.deepEqual(cola.rows.map((f) => f.accion), ['generar']);
  await db.execute('DELETE FROM horario_solicitudes');
});

test('al validar la semana: aviso a cada uno y la semana queda publicada', async () => {
  assert.equal(lunesDeSemanaIso('2027-W02'), '2027-01-11');
  assert.equal(lunesDeSemanaIso('2026-W53'), '2026-12-28');
  await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES ('Paola', ?, '2027-01-12', '15:00', '23:00', '2027-W02', 'validado', 1)", args: [CENTRO] });
  enviados.length = 0;
  await alValidarSemana(db, '2027-W02', CENTRO, deps);
  assert.deepEqual(enviados[0].a, ['Paola']);
  const s = await db.execute("SELECT estado FROM horario_semanas WHERE lunes = '2027-01-11'");
  assert.equal(s.rows[0].estado, 'publicada');
});

test('aviso de prueba: le llega solo a quien lo pide', async () => {
  enviados.length = 0;
  const res = await llamar(peticion({ method: 'POST', query: { modulo: 'push', accion: 'prueba' }, headers: sesion('Paola', 'h1') }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.enviados, 1);
  assert.deepEqual(enviados[0].a, ['Paola']);
  assert.equal(enviados[0].titulo, 'Aviso de prueba');
  const subs = await db.execute("SELECT COUNT(*) AS n FROM push_suscripciones WHERE empleado = 'Paola'");
  assert.equal(Number(subs.rows[0].n), 0, 'la prueba no guarda ninguna suscripción');
});

test('aviso de prueba sin avisos activados en ningún móvil: lo dice claro', async () => {
  const res = respuesta();
  await atenderModulo(db, peticion({ method: 'POST', query: { modulo: 'push', accion: 'prueba' }, headers: sesion('Paola', 'h1') }), res,
    { ...deps, enviarPush: async () => ({ enviados: 0, borrados: 0 }) });
  assert.equal(res.statusCode, 404);
  assert.match(res.body.error, /no tienes los avisos activados/i);
});

// ── Fase 1: avisos de gerencia y reloj ───────────────────────────────────────
const gerenciaH = () => ({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') });
const encargadoH = () => ({ 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') });
const subG = { endpoint: 'https://fcm.googleapis.com/gerencia', keys: { p256dh: 'p', auth: 'a' } };

test('push de gerencia: solo gerencia puede darse de alta, y la prueba le llega a ella', async () => {
  const enc = await llamar(peticion({ method: 'POST', query: { modulo: 'push-gerencia' }, headers: encargadoH(), body: { suscripcion: subG } }));
  assert.equal(enc.statusCode, 403);
  const alta = await llamar(peticion({ method: 'POST', query: { modulo: 'push-gerencia' }, headers: gerenciaH(), body: { suscripcion: subG } }));
  assert.equal(alta.statusCode, 200);
  const ver = await llamar(peticion({ query: { modulo: 'push-gerencia' }, headers: gerenciaH() }));
  assert.equal(ver.body.activos, 1);
  enviados.length = 0;
  const prueba = await llamar(peticion({ method: 'POST', query: { modulo: 'push-gerencia', accion: 'prueba' }, headers: gerenciaH() }));
  assert.equal(prueba.statusCode, 200);
  assert.deepEqual(enviados[0].a, ['__gerencia__']);
});

test('reloj: sin nadie que lo pida no corre; con gerencia sí, y no más de una vez cada 4 minutos', async () => {
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, tipo TEXT,
    fecha TEXT, hora TEXT, timestamp INTEGER, centro TEXT DEFAULT '')`);
  const nadie = await llamar(peticion({ method: 'POST', query: { modulo: 'reloj' } }));
  assert.equal(nadie.statusCode, 401);
  const una = await llamar(peticion({ method: 'POST', query: { modulo: 'reloj' }, headers: gerenciaH() }));
  assert.equal(una.statusCode, 200);
  assert.equal(una.body.omitido, undefined);
  const otra = await llamar(peticion({ method: 'POST', query: { modulo: 'reloj' }, headers: sesion('Paola', 'h1') }));
  assert.equal(otra.statusCode, 200);
  assert.equal(otra.body.omitido, true);
});

test('horario generado: aviso al momento a gerencia (push)', async () => {
  enviados.length = 0;
  const res = await llamar(peticion({
    method: 'POST', query: { modulo: 'avisos' }, headers: { 'x-motor-clave': 'motor-de-prueba' },
    body: { tipo: 'horario_generado', centro: CENTRO, lunes: '2027-01-11', resumen: {} },
  }));
  assert.equal(res.statusCode, 200);
  assert.ok(enviados.some((e) => Array.isArray(e.a) && e.a.includes('__gerencia__') && /Horario/.test(e.titulo)));
});

test('volver a validar una semana ya publicada avisa de que ha cambiado', async () => {
  await db.execute("INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES ('Paola', 'Corte de Manga', '2027-01-12', '10:00', '18:00', '2027-W02', 'validado', 1)");
  await db.execute("UPDATE horario_semanas SET estado = 'publicada' WHERE lunes = '2027-01-11'");
  enviados.length = 0;
  await alValidarSemana(db, '2027-W02', CENTRO, deps);
  assert.equal(enviados[0].titulo, 'Ha cambiado tu horario');
});

test('Hoy: solo para responsables; «Visto» se guarda', async () => {
  const nadie = await llamar(peticion({ query: { modulo: 'hoy' } }));
  assert.equal(nadie.statusCode, 403);
  const res = await llamar(peticion({ query: { modulo: 'hoy' }, headers: gerenciaH() }));
  assert.equal(res.statusCode, 200);
  assert.ok('pendientes' in res.body && 'equipo' in res.body);
  const v = await llamar(peticion({ method: 'POST', query: { modulo: 'hoy', accion: 'visto' }, headers: gerenciaH(), body: { tipo: 'caja', ref: '7' } }));
  assert.equal(v.statusCode, 200);
  const mal = await llamar(peticion({ method: 'POST', query: { modulo: 'hoy', accion: 'visto' }, headers: gerenciaH(), body: { tipo: 'otra', ref: '7' } }));
  assert.equal(mal.statusCode, 400);
});

// Coran, 30 dic 2026. Con plazas de sobra y sin los festivos de 2028 cargados: no depende de ninguna de las dos cosas.
test('el 24, 25 y 31 de diciembre y el 1 de enero no se puede pedir libre; mañana o tarde, sí', async () => {
  await db.execute("UPDATE horario_semanas SET estado = 'publicada'");
  await db.execute("DELETE FROM horario_peticiones");
  for (const lunes of ['2027-12-20', '2027-12-27']) {
    await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, ?, 1000, 9000, 'abierta')", args: [CENTRO, lunes] });
    const dias = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${lunes}T12:00:00Z`) + i * 86400000).toISOString().slice(0, 10));
    for (const f of dias) await db.execute({ sql: "INSERT INTO horario_plazas VALUES (?, ?, 'sala', 3)", args: [CENTRO, f] });
    const cerrados = dias.filter((f) => ['12-24', '12-25', '12-31', '01-01'].includes(f.slice(5)));
    assert.equal(cerrados.length, 2);
    const vista = (await llamar(peticion({ query: { modulo: 'mis-dias' }, headers: sesion('Paola', 'h1') }))).body.dias;
    assert.deepEqual(vista.filter((x) => x.cerrado).map((x) => x.fecha), cerrados);
    assert.ok(vista.every((x) => x.quedan === (x.cerrado ? 0 : 3)));
    const pedir = (fecha, tipo) => llamar(peticion({ method: 'POST', query: { modulo: 'mis-dias' }, headers: sesion('Paola', 'h1'), body: { fecha, tipo } }));
    for (const f of cerrados) {
      const r = await pedir(f, 'libre');
      assert.equal(r.statusCode, 409, f);
      assert.match(r.body.error, /24, el 25 y el 31 de diciembre y el 1 de enero no se pueden pedir libres/);
    }
    assert.equal((await pedir(cerrados[0], 'manana')).statusCode, 201);
    assert.equal((await pedir(dias[2], 'libre')).statusCode, 201, 'los demás días, como siempre');
    await db.execute({ sql: "UPDATE horario_semanas SET estado = 'publicada' WHERE lunes = ?", args: [lunes] });
  }
});
