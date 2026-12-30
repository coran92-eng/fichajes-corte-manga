// Cada uno coge y cambia sus vacaciones desde el móvil; gerencia las aprueba (Coran, 26 dic 2026).
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable, emitirSesionEmpleado } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { verHoy } = await import('../api/_hoy.js');
const { primerDiaPosible, enTrozos, prepararPedidas } = await import('../api/_vacaciones-equipo.js');

const db = baseDePrueba();
const CM = 'Corte de Manga';
let ahora = msDeMadrid('2026-12-26', '17:00');
const push = [];
const deps = { ahora: () => ahora, enviarPush: async (_db, a, c) => { push.push({ a, ...c }); return { enviados: 1 }; }, avisarTelegram: async () => {} };
const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
const ENC = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
const YO = Object.fromEntries(['Ana', 'Bruno', 'Carla', 'Dana', 'Eva'].map((n, i) => [n, { 'x-sesion-empleado': emitirSesionEmpleado(n, `h${i}`) }]));

const llamar = async (headers, { method = 'GET', query = {}, body = {} } = {}, modulo = 'mis-vacaciones') => {
  const res = respuesta();
  await atenderModulo(db, peticion({ method, query: { modulo, ...query }, body, headers }), res, deps);
  return res;
};
const pedir = (quien, body) => llamar(YO[quien], { method: 'POST', query: { accion: 'pedir' }, body: { tipo: 'vacaciones', ...body } });
const resolver = (body, headers = ADMIN) => llamar(headers, { method: 'POST', query: { accion: 'resolver' }, body });
const suyas = async (quien) => (await db.execute({ sql: 'SELECT desde, hasta, tipo FROM horario_ausencias WHERE empleado = ? ORDER BY desde', args: [quien] })).rows.map((a) => `${a.tipo[0]} ${a.desde} ${a.hasta}`);
const semana = (v, desde) => v.anios.flatMap((a) => a.semanas).find((s) => s.desde === desde);

before(async () => {
  await crearEmpleados(db, ['Ana', 'Bruno', 'Carla', 'Dana', 'Eva'].map((n, i) => [n, `h${i}`]));
  await db.execute("UPDATE empleados SET centro = 'La Sastreria BCN' WHERE nombre = 'Eva'");
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await prepararPedidas(db);
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2027-01-18', 1, 2, 'abierta')", args: [CM] });
});

beforeEach(async () => {
  ahora = msDeMadrid('2026-12-26', '17:00');
  push.length = 0;
  for (const t of ['horario_ausencias', 'horario_vacaciones_pedidas', 'horarios', 'avisos_gerencia', 'avisos_hechos']) {
    try { await db.execute(`DELETE FROM ${t}`); } catch { /* aún no existe */ }
  }
  const A = (e, d, h, t = 'vacaciones') => db.execute({ sql: 'INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES (?, ?, ?, ?)', args: [e, d, h, t] });
  await A('Ana', '2027-07-05', '2027-07-11');
  await A('Ana', '2027-08-16', '2027-08-29');
  await A('Ana', '2027-10-25', '2027-10-31');
  await A('Ana', '2027-11-02', '2027-11-03');
  await A('Carla', '2027-07-30', '2027-07-30', 'compensacion');
  await A('Carla', '2027-07-31', '2027-08-15');
});

test('el primer día posible es dentro de un mes', () => {
  assert.equal(primerDiaPosible('2026-12-26'), '2027-01-26');
  assert.equal(primerDiaPosible('2027-01-31'), '2027-02-28');
  assert.equal(primerDiaPosible('2027-11-30'), '2027-12-30');
});

test('cada uno ve su saldo, sus semanas por separado y con quién está cogida cada semana', async () => {
  const v = (await llamar(YO.Ana)).body;
  assert.equal(v.disponible, true);
  assert.equal(v.minimo, '2027-01-26');
  assert.deepEqual(v.anios.map((a) => a.anio), [2027]);
  assert.deepEqual(v.anios[0].saldo, { total: 30, usados: 30, quedan: 0, semanas: 4, semanas_total: 4, sueltos: 2, sueltos_total: 2 });
  assert.deepEqual(v.mias.map((m) => `${m.clase} ${m.desde} ${m.hasta}`), [
    'semana 2027-07-05 2027-07-11', 'semana 2027-08-16 2027-08-22', 'semana 2027-08-23 2027-08-29',
    'semana 2027-10-25 2027-10-31', 'sueltos 2027-11-02 2027-11-03']);
  assert.equal(semana(v, '2027-07-05').estado, 'mia');
  assert.equal(semana(v, '2027-07-19').estado, 'libre');
  assert.equal(semana(v, '2027-01-25').estado, 'pronto');
  assert.equal(semana(v, '2027-07-26').estado, 'ocupada');
  assert.deepEqual(semana(v, '2027-07-26').quien.map((x) => x.quien), ['Carla', 'Carla']);
  // No se dice por qué libra un compañero, y las bajas no salen.
  assert.ok(!JSON.stringify(semana(v, '2027-07-26')).includes('compensacion'));
});

test('coger una semana: queda reservada, avisa a gerencia y no cambia nada hasta que se aprueba', async () => {
  const r = await pedir('Bruno', { accion: 'coger', desde: '2027-07-19', hasta: '2027-07-25', mensaje: 'viaje' });
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  assert.deepEqual(await suyas('Bruno'), []);
  assert.match(push[0].cuerpo, /Bruno quiere coger vacaciones del 19 al 25 jul 2027/);
  // Reservada: otro no la puede coger.
  const otro = await pedir('Dana', { accion: 'coger', desde: '2027-07-19', hasta: '2027-07-25' });
  assert.equal(otro.statusCode, 409);
  assert.match(otro.body.error, /Bruno ha pedido antes/);
  assert.equal(semana((await llamar(YO.Dana)).body, '2027-07-19').estado, 'ocupada');
  // Su saldo ya cuenta lo pedido.
  assert.equal((await llamar(YO.Bruno)).body.anios[0].saldo.quedan, 23);
  const ok = await resolver({ id: r.body.id, aprobar: true });
  assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
  assert.deepEqual(await suyas('Bruno'), ['v 2027-07-19 2027-07-25']);
  assert.deepEqual(push.at(-1).a, ['Bruno']);
  assert.equal((await resolver({ id: r.body.id, aprobar: true })).statusCode, 409);
  assert.deepEqual(await suyas('Bruno'), ['v 2027-07-19 2027-07-25']);
});

test('nunca libran dos a la vez, ni con la compensación de otro', async () => {
  const r = await pedir('Bruno', { accion: 'coger', desde: '2027-07-26', hasta: '2027-08-01' });
  assert.equal(r.statusCode, 409);
  assert.match(r.body.error, /Carla libra/);
  assert.ok(!/compensaci/i.test(r.body.error));
});

test('con un mes de antelación, para coger y para cambiar', async () => {
  const r = await pedir('Bruno', { accion: 'coger', desde: '2027-01-25', hasta: '2027-01-31' });
  assert.match(r.body.error, /como pronto, el 26 ene 2027/);
  ahora = msDeMadrid('2027-06-10', '12:00');
  const c = await pedir('Ana', { accion: 'cambiar', antes_desde: '2027-07-05', antes_hasta: '2027-07-11', desde: '2027-09-20', hasta: '2027-09-26' });
  assert.match(c.body.error, /Falta menos de un mes/);
  assert.equal((await llamar(YO.Ana)).body.mias[0].se_puede, false);
});

test('cambiar una sola semana de dos seguidas parte el tramo', async () => {
  const r = await pedir('Ana', { accion: 'cambiar', antes_desde: '2027-08-16', antes_hasta: '2027-08-22', desde: '2027-09-20', hasta: '2027-09-26' });
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  assert.match(push[0].cuerpo, /Ana quiere cambiar sus vacaciones del 16 al 22 ago 2027 por otras del 20 al 26 sept? 2027/);
  // Hasta que se apruebe, la vieja sigue siendo suya y la nueva está reservada.
  assert.equal(semana((await llamar(YO.Bruno)).body, '2027-08-16').estado, 'ocupada');
  assert.equal((await resolver({ id: r.body.id, aprobar: true })).statusCode, 200);
  assert.deepEqual(await suyas('Ana'), ['v 2027-07-05 2027-07-11', 'v 2027-08-23 2027-08-29', 'v 2027-09-20 2027-09-26', 'v 2027-10-25 2027-10-31', 'v 2027-11-02 2027-11-03']);
  assert.equal(semana((await llamar(YO.Bruno)).body, '2027-08-16').estado, 'libre');
});

test('no más días de los que tocan, y solo dos sueltos', async () => {
  const mas = await pedir('Ana', { accion: 'coger', desde: '2027-05-03', hasta: '2027-05-09' });
  assert.match(mas.body.error, /te quedan 0 días/);
  const partida = await pedir('Bruno', { accion: 'coger', desde: '2027-05-05', hasta: '2027-05-11' });
  assert.match(partida.body.error, /semanas completas, de lunes a domingo/);
  assert.match(partida.body.error, /tendrías 7/);
  assert.equal((await pedir('Bruno', { accion: 'coger', desde: '2027-05-05', hasta: '2027-05-06' })).statusCode, 201);
  assert.match((await pedir('Bruno', { accion: 'coger', desde: '2027-06-01', hasta: '2027-06-01' })).body.error, /como mucho 2 días sueltos/);
  // Quitar un día de en medio dejaría la semana en sueltos.
  assert.match((await pedir('Ana', { accion: 'quitar', antes_desde: '2027-07-07', antes_hasta: '2027-07-07' })).body.error, /semanas completas/);
});

test('quitar una semana, y rechazar deja todo igual con su motivo', async () => {
  const q = await pedir('Ana', { accion: 'quitar', antes_desde: '2027-10-25', antes_hasta: '2027-10-31' });
  assert.equal(q.statusCode, 201, JSON.stringify(q.body));
  assert.match((await pedir('Ana', { accion: 'quitar', antes_desde: '2027-10-25', antes_hasta: '2027-10-31' })).body.error, /Ya has pedido cambiar/);
  const no = await resolver({ id: q.body.id, aprobar: false, nota: 'Hay evento' });
  assert.equal(no.body.estado, 'rechazada');
  assert.equal((await suyas('Ana')).length, 4);
  assert.match(push.at(-1).cuerpo, /Hay evento/);
  assert.equal((await llamar(YO.Ana)).body.pedidas[0].estado, 'rechazada');
});

test('si mientras tanto gerencia ha apuntado a otro, no se puede aprobar', async () => {
  const r = await pedir('Bruno', { accion: 'coger', desde: '2027-05-10', hasta: '2027-05-16' });
  const apunta = (mas) => llamar(ADMIN, { method: 'POST', query: { que: 'ausencia' }, body: { empleado: 'Dana', tipo: 'vacaciones', desde: '2027-05-10', hasta: '2027-05-16', ...mas } }, 'gestion');
  assert.equal((await apunta()).statusCode, 409, 'encima de lo que ha pedido otro, hay que confirmarlo');
  const manual = await apunta({ confirmar: true });
  assert.equal(manual.statusCode, 200);
  assert.ok(manual.body.avisos.some((a) => /Bruno ha pedido/.test(a)), JSON.stringify(manual.body));
  const ok = await resolver({ id: r.body.id, aprobar: true });
  assert.equal(ok.statusCode, 409);
  assert.match(ok.body.error, /Dana libra/);
  assert.deepEqual(await suyas('Bruno'), []);
  const hoy = await verHoy(db, ahora, { gerencia: true });
  assert.match(hoy.vacaciones[0].problema, /Dana libra/);
});

test('dos a la vez por la misma semana: solo entra una', async () => {
  const rs = await Promise.all([pedir('Bruno', { accion: 'coger', desde: '2027-04-05', hasta: '2027-04-11' }), pedir('Dana', { accion: 'coger', desde: '2027-04-05', hasta: '2027-04-11' })]);
  assert.deepEqual(rs.map((r) => r.statusCode).sort(), [201, 409]);
});

test('la compensación de festivos también se cambia, y no gasta vacaciones', async () => {
  const r = await pedir('Carla', { accion: 'cambiar', tipo: 'compensacion', antes_desde: '2027-07-30', antes_hasta: '2027-07-30', desde: '2027-06-25', hasta: '2027-06-25' });
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  await resolver({ id: r.body.id, aprobar: true });
  assert.deepEqual(await suyas('Carla'), ['c 2027-06-25 2027-06-25', 'v 2027-07-31 2027-08-15']);
});

test('un día de compensación nunca cae encima de las vacaciones de otro, ni al pedirlo, ni al moverlo, ni al aprobarlo', async () => {
  const comp = (quien, desde, hasta = desde, mas = {}) => pedir(quien, { accion: 'coger', tipo: 'compensacion', desde, hasta, ...mas });
  // Primer día, uno de en medio, el último, y un tramo que solo pisa una punta.
  for (const [d, h] of [['2027-07-05'], ['2027-07-08'], ['2027-07-11'], ['2027-07-11', '2027-07-12'], ['2027-07-03', '2027-07-05']]) {
    const r = await comp('Bruno', d, h);
    assert.equal(r.statusCode, 409, `${d}-${h}`);
    assert.match(r.body.error, /Ana libra/);
  }
  // Pegado, pero sin pisar: sí. Y encima de la compensación de otro, no.
  assert.equal((await comp('Bruno', '2027-07-12')).statusCode, 201);
  assert.match((await comp('Bruno', '2027-07-30')).body.error, /Carla libra/);
  // Mover la suya encima de las vacaciones de otro, tampoco.
  assert.match((await pedir('Carla', { accion: 'cambiar', tipo: 'compensacion', antes_desde: '2027-07-30', antes_hasta: '2027-07-30', desde: '2027-07-06', hasta: '2027-07-06' })).body.error, /Ana libra/);
  // Ni encima de unas vacaciones que otro ha pedido antes y están esperando respuesta.
  assert.equal((await pedir('Dana', { accion: 'coger', desde: '2027-12-27', hasta: '2028-01-02' })).statusCode, 409);
  assert.equal((await pedir('Dana', { accion: 'coger', desde: '2027-12-13', hasta: '2027-12-19' })).statusCode, 201);
  assert.match((await comp('Bruno', '2027-12-17')).body.error, /Dana ha pedido antes/);
  // Se pidió libre, pero mientras esperaba gerencia le puso vacaciones a otro: ya no se puede aprobar.
  const p = await comp('Bruno', '2027-12-30');
  assert.equal(p.statusCode, 201);
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Ana', '2027-12-30', '2027-12-31', 'vacaciones')");
  const r = await resolver({ id: p.body.id, aprobar: true });
  assert.equal(r.statusCode, 409);
  assert.match(r.body.error, /Ana libra/);
  assert.deepEqual(await suyas('Bruno'), []);
});

test('la compensación no se pide en festivos fuertes ni en sus vísperas; las vacaciones sí', async () => {
  const { cargarFestivosOficiales, prepararBolsa } = await import('../api/_festivos.js');
  await prepararBolsa(db);
  await cargarFestivosOficiales(db);
  const pide = (desde, hasta = desde, tipo = 'compensacion') => pedir('Bruno', { accion: 'coger', tipo, desde, hasta });
  assert.match((await pide('2027-12-07')).body.error, /7 dic 2027 es víspera de festivo.*plantilla/);
  assert.match((await pide('2027-10-12')).body.error, /12 oct 2027 es festivo/);
  assert.match((await pide('2027-09-10', '2027-09-11')).body.error, /10 sept? 2027 es víspera de festivo y el 11 sept? 2027 es festivo/);
  assert.equal((await pide('2027-10-13')).statusCode, 201, 'el día después, sí');
  assert.match((await pedir('Carla', { accion: 'cambiar', tipo: 'compensacion', antes_desde: '2027-07-30', antes_hasta: '2027-07-30', desde: '2027-12-07', hasta: '2027-12-07' })).body.error, /víspera/);
  // Un festivo que gerencia ha puesto «como un día normal» no cuenta; y el de otra ciudad, tampoco.
  await db.execute("UPDATE horario_festivos SET modo = 'normal' WHERE fecha = '2027-11-01'");
  assert.equal((await pide('2027-11-01')).statusCode, 201);
  assert.equal((await pide('2027-11-09')).statusCode, 201, 'La Almudena es de Madrid');
  await db.execute("UPDATE horario_festivos SET modo = 'fuerte' WHERE fecha = '2027-11-01'");
  // Una semana de vacaciones con un festivo dentro se puede coger como siempre.
  assert.equal((await pide('2027-12-06', '2027-12-12', 'vacaciones')).statusCode, 201);
  // Una que se pidió antes de esta regla: gerencia decide, avisada.
  await db.execute({ sql: "INSERT INTO horario_vacaciones_pedidas (centro, empleado, accion, tipo, desde, hasta, creado_en) VALUES (?, 'Dana', 'coger', 'compensacion', '2027-10-11', '2027-10-11', 1)", args: [CM] });
  const suya = (await verHoy(db, ahora, { gerencia: true })).vacaciones.find((v) => v.empleado === 'Dana');
  assert.ok(!suya.problema, suya.problema);
  assert.match(suya.avisos.join(' '), /11 oct 2027 es víspera de festivo: la norma/);
});

// Coran, 30 dic 2026: «las semanas no es necesario, solo los días».
test('el 24, 25 y 31 de diciembre y el 1 de enero no se piden sueltos ni de compensación; en una semana entera de vacaciones, sí', async () => {
  const pide = (desde, hasta, tipo = 'vacaciones') => pedir('Bruno', { accion: 'coger', tipo, desde, hasta });
  for (const [d, h, t] of [['2027-12-24', '2027-12-24'], ['2027-12-23', '2027-12-26'], ['2027-12-31', '2027-12-31'], ['2027-12-25', '2027-12-25', 'compensacion'],
    ['2027-12-31', '2027-12-31', 'compensacion'], ['2027-12-20', '2027-12-26', 'compensacion']]) {
    const r = await pide(d, h, t);
    assert.equal(r.statusCode, 409, `${d}-${h}`);
    assert.match(r.body.error, t ? /no se pueden pedir libres\.$/ : /no se pueden pedir libres.*semana entera/, `${d}-${h}`);
  }
  assert.match((await pedir('Carla', { accion: 'cambiar', tipo: 'compensacion', antes_desde: '2027-07-30', antes_hasta: '2027-07-30', desde: '2027-12-24', hasta: '2027-12-24' })).body.error, /no se pueden pedir libres/);
  // Los de alrededor, sí; y la semana de Navidad entera sale libre en su calendario y se puede coger.
  assert.equal((await pide('2027-12-28', '2027-12-29')).statusCode, 201);
  assert.equal(semana((await llamar(YO.Carla)).body, '2027-12-20').estado, 'libre');
  assert.equal((await pedir('Dana', { accion: 'coger', desde: '2027-12-13', hasta: '2027-12-26' })).statusCode, 201, 'dos semanas enteras');
  ahora = msDeMadrid('2027-01-04', '12:00');
  assert.equal((await pedir('Ana', { accion: 'coger', desde: '2028-12-25', hasta: '2028-12-31' })).statusCode, 201, 'con dos de esos días dentro');

  // Gerencia sí puede apuntarlos sueltos, confirmándolo; una semana entera no lo pide.
  const apunta = (desde, hasta, mas) => llamar(ADMIN, { method: 'POST', query: { que: 'ausencia' }, body: { empleado: 'Bruno', tipo: 'vacaciones', desde, hasta, ...mas } }, 'gestion');
  const antes = await apunta('2027-12-31', '2027-12-31');
  assert.equal(antes.statusCode, 409);
  assert.match(antes.body.avisos.join(' '), /24, el 25 y el 31.*Tú sí puedes/);
  assert.doesNotMatch(antes.body.avisos.join(' '), /dos a la vez/);
  assert.equal((await apunta('2027-12-31', '2027-12-31', { confirmar: true })).statusCode, 200);
  assert.equal((await apunta('2028-12-18', '2028-12-24')).statusCode, 200);
  // Lo que se pidió antes de esta norma lo decide gerencia, avisada.
  await db.execute({ sql: "INSERT INTO horario_vacaciones_pedidas (centro, empleado, accion, tipo, desde, hasta, creado_en) VALUES (?, 'Carla', 'coger', 'vacaciones', '2028-01-01', '2028-01-01', 1)", args: [CM] });
  const suya = (await verHoy(db, ahora, { gerencia: true })).vacaciones.find((x) => x.empleado === 'Carla');
  assert.ok(!suya.problema, suya.problema);
  assert.match(suya.avisos.join(' '), /no se pueden pedir libres/);
});

test('quién puede: cada uno lo suyo, solo gerencia aprueba, y solo en los locales con horario automático', async () => {
  const r = await pedir('Bruno', { accion: 'coger', desde: '2027-04-12', hasta: '2027-04-18' });
  assert.equal((await resolver({ id: r.body.id, aprobar: true }, ENC)).statusCode, 403);
  assert.equal((await resolver({ id: r.body.id, aprobar: true }, YO.Bruno)).statusCode, 403);
  assert.equal((await llamar({})).statusCode, 401);
  assert.equal((await llamar(ADMIN)).statusCode, 403);
  assert.equal((await llamar(YO.Dana, { method: 'POST', query: { accion: 'anular' }, body: { id: r.body.id } })).statusCode, 409);
  assert.match((await pedir('Dana', { accion: 'cambiar', antes_desde: '2027-07-05', antes_hasta: '2027-07-11', desde: '2027-09-20', hasta: '2027-09-26' })).body.error, /ya no los tienes/);
  assert.equal((await llamar(YO.Eva)).body.disponible, false);
  assert.equal((await pedir('Eva', { accion: 'coger', desde: '2027-04-19', hasta: '2027-04-25' })).statusCode, 403);
  assert.equal((await verHoy(db, ahora, { gerencia: false })).vacaciones.length, 0);
  assert.equal((await llamar(ENC, { query: { centro: CM, anio: '2027' } }, 'vacaciones')).body.pedidas, undefined);
  assert.equal((await llamar(ADMIN, { query: { centro: CM, anio: '2027' } }, 'vacaciones')).body.pedidas.length, 1);
  assert.equal((await llamar(YO.Bruno, { method: 'POST', query: { accion: 'anular' }, body: { id: r.body.id } })).statusCode, 200);
  assert.equal((await pedir('Dana', { accion: 'coger', desde: '2027-04-12', hasta: '2027-04-18' })).statusCode, 201);
});

test('con el horario ya publicado esos días no se puede pedir', async () => {
  await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES ('Bruno', ?, '2027-02-03', '10:00', '18:00', 'x', 'validado', 1)", args: [CM] });
  assert.match((await pedir('Bruno', { accion: 'coger', desde: '2027-02-01', hasta: '2027-02-07' })).body.error, /horario publicado/);
});

test('quien ya va pasado de días puede mover, pero no coger más', async () => {
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Dana', '2027-03-01', '2027-04-04', 'vacaciones'), ('Dana', '2027-01-01', '2027-01-06', 'vacaciones')");
  assert.equal((await llamar(YO.Dana)).body.anios[0].saldo.quedan, -11);
  assert.equal((await pedir('Dana', { accion: 'cambiar', antes_desde: '2027-03-01', antes_hasta: '2027-03-07', desde: '2027-05-17', hasta: '2027-05-23' })).statusCode, 201);
  assert.match((await pedir('Dana', { accion: 'coger', desde: '2027-06-14', hasta: '2027-06-20' })).body.error, /te quedan 0 días/);
});

test('fechas imposibles o peticiones raras: error claro, nunca un 500', async () => {
  for (const body of [{}, { accion: 'coger' }, { accion: 'coger', desde: '2027-02-30', hasta: '2027-03-05' }, { accion: 'coger', desde: '2027-05-10', hasta: '2027-05-01' },
    { accion: 'borrar', desde: '2027-05-10' }, { accion: 'coger', tipo: 'baja', desde: '2027-05-10', hasta: '2027-05-16' }, { accion: 'cambiar', desde: '2027-05-10', hasta: '2027-05-16' },
    { accion: 'coger', desde: '2027-03-01', hasta: '2027-06-30' }]) {
    const r = await pedir('Bruno', body);
    assert.equal(r.statusCode, 400, JSON.stringify([body, r.body]));
  }
  assert.match((await pedir('Bruno', { accion: 'coger', desde: '2028-02-07', hasta: '2028-02-13' })).body.error, /hasta el final de 2027/);
});

test('los trozos: la semana se reconoce aunque esté apuntada en dos partes', () => {
  assert.deepEqual(enTrozos([{ desde: '2027-05-03', hasta: '2027-05-05', tipo: 'vacaciones' }, { desde: '2027-05-06', hasta: '2027-05-11', tipo: 'vacaciones' }]).map((t) => `${t.clase} ${t.dias}`), ['semana 7', 'sueltos 2']);
});
