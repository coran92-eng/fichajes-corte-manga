// «Personal»: procesos con plazo, quién falta, y los avisos al equipo y a gerencia (Coran, 26 dic 2026).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable, emitirSesionEmpleado } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { prepararBolsa, cargarFestivosOficiales } = await import('../api/_festivos.js');
const { prepararPedidas } = await import('../api/_vacaciones-equipo.js');
const { prepararAvisos } = await import('../api/_avisos.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { verPersonal, pendienteDelEquipo, prepararPersonal } = await import('../api/_personal.js');
const { avisarEquipo, avisarGerenciaPersonal } = await import('../api/_personal-avisos.js');

const CM = 'Corte de Manga';
const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
const ENC = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
const DE = (n) => ({ 'x-sesion-empleado': emitirSesionEmpleado(n, `h-${n}`) });
const ms = msDeMadrid;
const HOY = ms('2026-12-26', '19:30');
let db, push, telegram;
const deps = { enviarPush: async (_d, a, c) => { push.push({ a: a[0], ...c }); return { enviados: a[0] === 'Bruno' ? 0 : 1 }; }, avisarTelegram: async (t) => { telegram.push(t); } };
const A = (e, d, h, t = 'vacaciones') => db.execute({ sql: 'INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES (?, ?, ?, ?)', args: [e, d, h, t] });
const llamar = async (headers, { method = 'GET', query = {}, body = {} } = {}, ahora = HOY, modulo = 'personal') => {
  const res = respuesta();
  await atenderModulo(db, peticion({ method, query: { modulo, ...query }, body, headers }), res, { ...deps, ahora: () => ahora, fetch: async () => ({ ok: true, status: 204 }) });
  return res;
};
const ver = (ahora = HOY) => verPersonal(db, ahora);
const busca = (v, clave) => [...v.ahora, ...v.siguiente, ...v.anio].find((p) => p.clave === clave);
const declara = (e, estado = 'pendiente') => db.execute({ sql: "INSERT INTO festivos_declaraciones (empleado, fecha, tipo, horas, estado, creado_en) VALUES (?, '2026-12-08', 'trabajado', 8, ?, 1)", args: [e, estado] });

beforeEach(async () => {
  db = baseDePrueba(); push = []; telegram = [];
  const gente = ['Ana', 'Bruno', 'Carla', 'Eva'];
  await crearEmpleados(db, gente.map((n) => [n, `h-${n}`]));
  await initSchema(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS evento_auditoria (id INTEGER PRIMARY KEY AUTOINCREMENT, tipo_evento TEXT NOT NULL, entidad TEXT NOT NULL DEFAULT '',
    entidad_id TEXT NOT NULL DEFAULT '', empleado TEXT NOT NULL DEFAULT '', centro TEXT NOT NULL DEFAULT '', ts_servidor INTEGER NOT NULL,
    ip TEXT NOT NULL DEFAULT '', device_id TEXT NOT NULL DEFAULT '', payload TEXT NOT NULL DEFAULT '')`);
  await prepararEsquemaHorarios(db, { forzar: true });
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL, fecha TEXT NOT NULL,
    hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', corregido INTEGER NOT NULL DEFAULT 0, por_aprobar INTEGER NOT NULL DEFAULT 0)`);
  await prepararAvisos(db); await prepararBolsa(db); await prepararPedidas(db); await prepararPersonal(db); await cargarFestivosOficiales(db);
  for (const n of gente) await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, alta) VALUES (?, ?, 'sala', 40, '2025-01-01')", args: [n, CM] });
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2026-12-21', 1, 2, 'publicada')", args: [CM] });
  await A('Ana', '2027-05-03', '2027-06-01');   // 30 días: ha elegido todo
  await A('Eva', '2026-12-01', '', 'baja');      // de baja: ni se le avisa ni cuenta como que falta
});

test('vacaciones y festivos: quién falta, quién está de baja y qué pasos quedan', async () => {
  await declara('Ana');
  const v = await ver();
  const vac = busca(v, 'vacaciones-2027');
  assert.deepEqual([vac.limite, vac.quedan, vac.vencido, vac.hechas, vac.total], ['2026-12-31', 5, false, 1, 3]);
  assert.deepEqual(vac.faltan.map((p) => [p.nombre, p.detalle, p.sin_avisos]), [['Bruno', '30 días', true], ['Carla', '30 días', true]]);
  assert.deepEqual(vac.de_baja, ['Eva']);
  assert.deepEqual(vac.avisos, ['2026-12-28', '2026-12-30']);
  assert.match(vac.mensaje, /antes del 31 de diciembre/);
  const fest = busca(v, 'festivos-2025-2026');
  assert.deepEqual([fest.limite, fest.faltan.map((p) => p.nombre), fest.pasos.map((p) => p.hecho), fest.pasos[1].detalle], ['2026-12-31', ['Bruno', 'Carla'], [false, false], '1 día te espera']);
  assert.ok(v.ahora.every((p, i, l) => !i || l[i - 1].limite <= p.limite), 'por orden de fecha');
});

test('festivos: decir que no queda ninguno cuenta; con todo metido y aprobado, desaparece solo', async () => {
  await declara('Ana', 'aprobada');
  assert.equal((await llamar(DE('Bruno'), { method: 'POST', query: { accion: 'sin-festivos' } })).statusCode, 200);
  assert.deepEqual(busca(await ver(), 'festivos-2025-2026').faltan.map((p) => p.nombre), ['Carla']);
  assert.equal((await llamar(DE('Bruno'), { query: { nombre: 'Bruno' } }, HOY, 'festivos')).body.sin_festivos_por_meter, true, 'su bolsa lo sabe');
  assert.equal((await llamar(ADMIN, { method: 'POST', query: { accion: 'sin-festivos' }, body: { empleado: 'Carla' } })).statusCode, 200);
  assert.equal(busca(await ver(), 'festivos-2025-2026'), undefined);
  // Si luego mete uno, vuelve a contar por lo que ha metido y no por lo que dijo.
  await llamar(DE('Bruno'), { method: 'POST', query: { accion: 'declarar' }, body: { lineas: [{ tipo: 'trabajado', fecha: '2026-12-08', desde: '10:00', hasta: '18:00', nota: 'Turno de mañana en sala' }] } }, HOY, 'festivos');
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM personal_sin_festivos WHERE empleado = 'Bruno'")).rows[0].n, 0);
  assert.deepEqual(busca(await ver(), 'festivos-2025-2026').pasos.map((p) => p.hecho), [true, false], 'falta que lo apruebe gerencia');
});

test('al equipo: a mitad de plazo y el día antes, un solo aviso aunque falten dos cosas', async () => {
  await declara('Ana'); await declara('Carla');
  assert.equal((await avisarEquipo(db, ms('2026-12-27', '13:00'), deps)).avisados, 0, 'ese día no toca');
  assert.equal((await avisarEquipo(db, ms('2026-12-28', '10:00'), deps)).avisados, 0, 'a deshora tampoco');
  assert.equal((await avisarEquipo(db, ms('2026-12-28', '12:10'), deps)).avisados, 2);
  assert.deepEqual(push.map((p) => [p.a, p.titulo, p.url]), [
    ['Bruno', 'Te faltan 2 cosas en la app', '/'], ['Carla', 'Te quedan 30 días de vacaciones de 2027 por elegir', '/mis-vacaciones.html']]);
  assert.match(push[0].cuerpo, /^Elegir 30 días de vacaciones de 2027 y meter tus festivos de 2025 y 2026\. Tienes hasta el 31 de diciembre\./);
  assert.equal((await avisarEquipo(db, ms('2026-12-28', '12:20'), deps)).avisados, 0, 'una vez al día');
  await avisarEquipo(db, ms('2026-12-29', '13:00'), deps);
  await avisarEquipo(db, ms('2026-12-30', '13:00'), deps);
  assert.equal(push.length, 4);
  const v = await ver(ms('2026-12-30', '18:00'));
  assert.deepEqual(busca(v, 'vacaciones-2027').faltan.map((p) => [p.nombre, p.veces, p.ultimo, p.llego]), [['Bruno', 2, '2026-12-30', false], ['Carla', 2, '2026-12-30', true]]);
  assert.deepEqual(busca(v, 'festivos-2025-2026').faltan.map((p) => [p.nombre, p.veces]), [['Bruno', 2]]);
  // Pasado el plazo, el primer lunes de mes.
  push.length = 0;
  await avisarEquipo(db, ms('2027-01-04', '13:00'), deps); await avisarEquipo(db, ms('2027-01-11', '13:00'), deps);
  assert.equal(push.length, 2);
  assert.match(push[0].cuerpo, /Se ha pasado el plazo/);
});

test('a gerencia: los lunes, lo que toca; otro día, solo si algo vence o acaba de vencer', async () => {
  const v = (h, hora = '09:05') => avisarGerenciaPersonal(db, ms(h, hora), deps);
  assert.equal((await v('2026-12-28', '08:00')).avisado, false);
  assert.equal((await v('2026-12-28')).avisado, true);
  assert.match(push[0].titulo, /^Esta semana con el equipo: \d cosas$/);
  assert.match(push[0].texto ?? push[0].cuerpo, /Cerrar las vacaciones de 2027: hasta el 31 dic/);
  assert.equal(push[0].url, '/personal.html');
  assert.equal((await v('2026-12-28', '15:00')).avisado, false, 'una vez');
  assert.equal((await v('2026-12-29')).avisado, true, 'vence en dos días');
  assert.equal((await v('2026-12-30')).avisado, false);
  assert.equal((await v('2027-01-01')).avisado, true, 'venció ayer');
  assert.match(push.at(-1).cuerpo, /venció el 31 dic/);
});

test('contratos: completar fichas, fin de la prueba, fin de contrato, altas y salidas', async () => {
  const contrato = (empleado, c, alta = '2025-01-01', baja = '') => llamar(ADMIN, { method: 'PUT', query: { que: 'ficha' }, body: { empleado, centro: CM, areas: 'sala', horas_contrato: 40, alta, baja, contrato: c } }, HOY, 'gestion');
  assert.deepEqual(busca(await ver(), 'contratos-datos').fichas.map((f) => f.nombre), ['Ana', 'Bruno', 'Carla', 'Eva']);
  assert.equal((await contrato('Ana', { tipo: 'indefinido' })).statusCode, 200);
  assert.equal((await contrato('Bruno', { tipo: 'temporal' })).statusCode, 400, 'temporal sin fecha de fin');
  await contrato('Bruno', { tipo: 'temporal', contrato_hasta: '2027-01-31' }, '2026-08-01');
  await contrato('Carla', { tipo: 'indefinido', prueba_hasta: '2027-01-10' }, '2026-12-12');
  await contrato('Eva', { tipo: 'indefinido' }, '2025-01-01', '2027-01-08');
  const v = await ver();
  assert.equal(busca(v, 'contratos-datos'), undefined, 'ya están todas');
  const p = busca(v, 'prueba-carla-2027-01-10');
  assert.deepEqual([p.titulo, p.limite, v.ahora.includes(p)], ['Carla acaba el período de prueba', '2027-01-10', true]);
  assert.deepEqual([busca(v, 'contrato-bruno-2027-01-31').limite, busca(v, 'alta-carla-2026-12-12').limite, busca(v, 'salida-eva-2027-01-08').limite], ['2027-01-16', '2027-01-11', '2027-01-08']);
  assert.equal(busca(await ver(ms('2027-01-11', '10:00')), 'prueba-carla-2027-01-10'), undefined, 'acabada la prueba, ya no hay nada que decidir');
  push.length = 0;
  await avisarGerenciaPersonal(db, ms('2027-01-05', '10:00'), deps);   // quedan 5 días de prueba; martes
  assert.match(push[0].cuerpo, /Carla acaba el período de prueba: hasta el 10 ene/);
  // Guardar la ficha desde una app sin actualizar no borra el contrato.
  await llamar(ADMIN, { method: 'PUT', query: { que: 'ficha' }, body: { empleado: 'Bruno', centro: CM, areas: 'sala', horas_contrato: 30, alta: '2026-08-01' } }, HOY, 'gestion');
  assert.deepEqual((await llamar(ADMIN, { query: { nombre: 'Bruno' } }, HOY, 'persona')).body.contrato, { tipo: 'temporal', prueba_hasta: '', contrato_hasta: '2027-01-31' });
});

test('horario sin publicar, horas del mes y papeles, cada uno en su montón', async () => {
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2026-12-28', 1, 2, 'generada')", args: [CM] });
  await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES ('Ana', ?, '2026-12-22', '10:00', '18:00', 'x', 'validado', 1)", args: [CM] });
  const v = await ver();
  const h = busca(v, 'horario-corte de manga-2026-12-28');
  assert.deepEqual([h.limite, h.vencido, h.titulo], ['2026-12-25', true, 'Publicar el horario del 28 de diciembre']);
  assert.deepEqual(busca(v, 'nominas-2026-12').pasos.map((p) => [p.hecho, p.detalle ?? '']), [[false, '1 día'], [true, ''], [false, '']]);
  assert.ok(v.siguiente.some((p) => p.clave === 'calendario-laboral-2027' && p.limite === '2027-02-19'));
  assert.ok(v.anio.some((p) => p.clave === 'registro-salarios-2026'));
  assert.ok(!v.ahora.some((p) => p.area === 'papeles'));
  assert.ok(![...v.ahora, ...v.siguiente, ...v.anio].some((p) => p.limite < '2026-12-25'), 'nada de antes de que existiera');
  // Al año siguiente se abren solas las de 2028.
  const nov = await ver(ms('2027-11-03', '10:00'));
  assert.equal(nov.ahora.filter((p) => p.clave === 'vacaciones-2028').length, 1);
  assert.deepEqual(busca(nov, 'vacaciones-2028').faltan.map((p) => p.nombre), ['Ana', 'Bruno', 'Carla'], 'todos menos quien sigue de baja');
});

test('horas por disfrutar: solo quien pasa de 40 h sin día puesto', async () => {
  await db.execute("INSERT INTO festivos_movimientos (empleado, fecha, horas, tipo, creado_en) VALUES ('Ana', '2027-02-01', 48, 'ajuste', 1), ('Carla', '2027-02-01', 48, 'ajuste', 1)");
  await A('Carla', '2027-04-06', '2027-04-06', 'compensacion');
  const x = (await pendienteDelEquipo(db, CM, ms('2027-03-16', '13:00'))).find((p) => p.tipo === 'horas');
  assert.deepEqual([x.limite, x.avisos, x.faltan.map((p) => [p.nombre, p.detalle])], ['2027-03-31', ['2027-03-15', '2027-03-30'], [['Ana', '48 h']]]);
});

test('darlo por hecho, deshacerlo y cambiar la fecha; lo automático no se marca', async () => {
  const pon = (accion, body, h = ADMIN) => llamar(h, { method: 'POST', query: { accion }, body });
  assert.equal((await pon('hecho', { clave: 'festivos-2025-2026' })).statusCode, 400);
  assert.equal((await pon('hecho', { clave: 'no-existe' })).statusCode, 404);
  assert.equal((await pon('hecho', { clave: 'calendario-laboral-2027' }, ENC)).statusCode, 403);
  assert.equal((await pon('hecho', { clave: 'calendario-laboral-2027' })).statusCode, 200);
  let v = await ver();
  assert.equal(busca(v, 'calendario-laboral-2027'), undefined);
  assert.deepEqual(v.hechos, [{ clave: 'calendario-laboral-2027', titulo: 'Colgar el calendario laboral de 2027', dia: '2026-12-26' }]);
  await pon('deshacer', { clave: 'calendario-laboral-2027' });
  assert.equal((await pon('fecha', { clave: 'prevencion-2027', limite: '2027-13-01' })).statusCode, 400);
  await pon('fecha', { clave: 'prevencion-2027', limite: '2027-01-15' });
  v = await ver();
  assert.ok(busca(v, 'calendario-laboral-2027'));
  assert.deepEqual([busca(v, 'prevencion-2027').limite, busca(v, 'prevencion-2027').quedan], ['2027-01-15', 20]);
});

test('cada uno ve lo suyo en su inicio; quien está de baja o ya lo ha hecho, nada', async () => {
  const mio = async (n) => (await llamar(DE(n))).body.pendiente.map((p) => p.texto);
  assert.deepEqual(await mio('Bruno'), ['Elegir 30 días de vacaciones de 2027', 'Meter tus festivos de 2025 y 2026']);
  assert.deepEqual(await mio('Ana'), ['Meter tus festivos de 2025 y 2026']);
  assert.deepEqual(await mio('Eva'), []);
  const b = (await llamar(DE('Bruno'))).body;
  assert.deepEqual(Object.keys(b).sort(), ['hoy', 'pendiente', 'preguntas'], 'nada de los demás');
  assert.equal((await llamar(ENC)).statusCode, 403);
  assert.equal((await llamar({})).statusCode, 401);
});

test('el reloj lanza los dos avisos', async () => {
  assert.equal((await llamar(ADMIN, { method: 'POST' }, ms('2026-12-28', '12:10'), 'reloj')).statusCode, 200);
  assert.ok(push.some((p) => p.a === 'Bruno' && /Te faltan 2 cosas/.test(p.titulo)));
  assert.ok(push.some((p) => /Esta semana con el equipo/.test(p.titulo)));
});
