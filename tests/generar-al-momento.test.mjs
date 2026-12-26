// «Generar» lanza el motor al momento (con la llave de GitHub) y el reloj lo despierta si algo se ha quedado atrás.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, respuesta, peticion, crearEmpleados } from './ayuda.mjs';

process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.ADMIN_PASSWORD = 'adm';
process.env.MOTOR_SECRET = 'motor-de-prueba';

const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { emitirSesionResponsable } = await import('../api/_tareas-lib.js');

const CM = 'Corte de Manga';
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 20, 23, 0);
let db, ahora, llamadas, respuestaGitHub;
const adm = () => ({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') });
const fetch = async (url, op) => { llamadas.push([url, JSON.parse(op.body)]); return { status: respuestaGitHub }; };
const deps = () => ({ ahora: () => ahora, fetch, enviarPush: async () => ({}), avisarEmpleado: async () => {}, avisarTelegram: async () => {} });
const llamar = async (req) => { const res = respuesta(); await atenderModulo(db, req, res, deps()); return res; };
const generar = (lunes = '2027-01-11') => llamar(peticion({ method: 'POST', query: { modulo: 'gestion', accion: 'generar', lunes, centro: CM }, headers: adm() }));
const reloj = () => llamar(peticion({ method: 'POST', query: { modulo: 'reloj', centro: CM }, headers: adm() }));
const cola = async () => (await db.execute('SELECT accion, lunes FROM horario_solicitudes')).rows.map((f) => [f.accion, f.lunes]);

beforeEach(async () => {
  db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  await crearEmpleados(db, [['Paola', 'h1']]);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, tipo TEXT,
    fecha TEXT, hora TEXT, timestamp INTEGER, centro TEXT DEFAULT '')`);
  ahora = T0; llamadas = []; respuestaGitHub = 204;
  process.env.GITHUB_DISPATCH_TOKEN = 'tk';
});

test('con llave: «Generar» se apunta y despierta al motor al momento', async () => {
  const res = await generar();
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.inmediato, true);
  assert.match(res.body.mensaje, /1 o 2 minutos/);
  assert.equal(llamadas.length, 1);
  assert.match(llamadas[0][0], /actions\/workflows\/horarios\.yml\/dispatches$/);
  // El motor hace una pasada normal, que recoge lo apuntado: si GitHub pierde la orden, no se pierde la petición.
  assert.deepEqual(llamadas[0][1].inputs, { accion: 'ciclo', centro: CM });
  assert.deepEqual(await cola(), [['generar', '2027-01-11']]);
});

test('dos «Generar» seguidos: cada clic lanza el motor', async () => {
  await generar('2027-01-11');
  ahora += MIN;
  await generar('2027-01-18');
  assert.equal(llamadas.length, 2);
  assert.deepEqual((await cola()).sort(), [['generar', '2027-01-11'], ['generar', '2027-01-18']]);
});

test('llave caducada: queda apuntado y lo dice claro', async () => {
  respuestaGitHub = 401;
  const res = await generar();
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.inmediato, false);
  assert.match(res.body.mensaje, /llave de GitHub/);
  assert.deepEqual(await cola(), [['generar', '2027-01-11']]);
});

test('sin llave: queda apuntado y avisa de que no es al momento', async () => {
  delete process.env.GITHUB_DISPATCH_TOKEN;
  const res = await generar();
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.inmediato, false);
  assert.match(res.body.mensaje, /próxima pasada/);
  assert.equal(llamadas.length, 0);
});

test('la lista de semanas dice si es al momento y qué hay en cola', async () => {
  await generar();
  const con = await llamar(peticion({ query: { modulo: 'gestion', que: 'semanas', centro: CM }, headers: adm() }));
  assert.equal(con.body.inmediato, true);
  assert.deepEqual(con.body.cola.map((c) => [c.accion, c.lunes]), [['generar', '2027-01-11']]);
  delete process.env.GITHUB_DISPATCH_TOKEN;
  const sin = await llamar(peticion({ query: { modulo: 'gestion', que: 'semanas', centro: CM }, headers: adm() }));
  assert.equal(sin.body.inmediato, false);
});

const motorPasoHace = (min) => db.execute({ sql: "INSERT INTO horario_config (clave, valor) VALUES ('motor_ultima_pasada', ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor", args: [String(ahora - min * MIN)] });

test('reloj: sin nada atrasado no despierta al motor', async () => {
  await motorPasoHace(5);
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2027-01-11', ?, ?, 'abierta')",
    args: [CM, T0 - 60 * MIN, T0 + 60 * MIN] });
  await reloj();
  assert.equal(llamadas.length, 0);
});

test('reloj: plazo vencido sin cerrar → despierta al motor, y no más de una vez cada 10 minutos', async () => {
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2027-01-11', ?, ?, 'abierta')",
    args: [CM, T0 - 600 * MIN, T0 - MIN] });
  await reloj();
  assert.deepEqual(llamadas.map((l) => l[1].inputs), [{ accion: 'ciclo', centro: CM }]);
  ahora += 5 * MIN;
  await reloj();
  assert.equal(llamadas.length, 1);
  ahora += 6 * MIN;
  await reloj();
  assert.equal(llamadas.length, 2);
});

test('reloj: también despierta por plazo por abrir, semana cerrada sin generar y petición olvidada', async () => {
  const casos = [
    ["'programada'", T0 - MIN, T0 + 600 * MIN, '{}'],
    ["'cerrada'", T0 - 600 * MIN, T0 - 60 * MIN, '{}'],
  ];
  for (const [estado, abre, cierra, resumen] of casos) {
    db = baseDePrueba();
    await prepararEsquemaHorarios(db, { forzar: true });
    await crearEmpleados(db, [['Paola', 'h1']]);
    await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, tipo TEXT,
      fecha TEXT, hora TEXT, timestamp INTEGER, centro TEXT DEFAULT '')`);
    await db.execute({ sql: `INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, resumen) VALUES (?, '2027-01-11', ?, ?, ${estado}, ?)`,
      args: [CM, abre, cierra, resumen] });
    llamadas = [];
    await reloj();
    assert.equal(llamadas.length, 1, estado);
  }
  // Una semana cerrada con error no se reintenta sola (el motor tampoco lo hace).
  await db.execute("UPDATE horario_semanas SET resumen = '{\"error\":\"sin plantilla\"}'");
  await db.execute("DELETE FROM horario_config WHERE clave LIKE 'motor_%'");
  llamadas = []; ahora += 20 * MIN;
  await motorPasoHace(5);
  await reloj();
  assert.equal(llamadas.length, 0);
  // Petición apuntada hace más de 2 minutos que nadie ha recogido.
  await db.execute({ sql: "INSERT INTO horario_solicitudes (centro, lunes, accion, creado_en) VALUES (?, '2027-01-18', 'generar', ?)", args: [CM, ahora - 3 * MIN] });
  ahora += 5 * MIN;
  await reloj();
  assert.equal(llamadas.length, 1);
});

test('reloj sin llave: no intenta nada', async () => {
  delete process.env.GITHUB_DISPATCH_TOKEN;
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2027-01-11', ?, ?, 'abierta')",
    args: [CM, T0 - 600 * MIN, T0 - MIN] });
  const r = await reloj();
  assert.equal(r.statusCode, 200);
  assert.equal(llamadas.length, 0);
});

test('cuando el reloj lo pide el propio motor, no se despierta a sí mismo', async () => {
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2027-01-11', ?, ?, 'abierta')",
    args: [CM, T0 - 600 * MIN, T0 - MIN] });
  const r = await llamar(peticion({ method: 'POST', query: { modulo: 'reloj', centro: CM }, headers: { 'x-motor-clave': 'motor-de-prueba' } }));
  assert.equal(r.statusCode, 200);
  assert.equal(llamadas.length, 0);
});

test('reloj: si el motor lleva más de 1 hora sin pasar, lo despierta aunque no haya nada atrasado', async () => {
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2027-01-11', ?, ?, 'abierta')",
    args: [CM, T0 - 60 * MIN, T0 + 600 * MIN] });
  await motorPasoHace(61);
  await reloj();
  assert.deepEqual(llamadas.map((l) => l[1].inputs), [{ accion: 'ciclo', centro: CM }]);
  // Lanzado hace menos de una hora y aún sin noticias del motor: no se insiste en bucle.
  ahora += 11 * MIN;
  await reloj();
  assert.equal(llamadas.length, 1);
  ahora += 50 * MIN;
  await reloj();
  assert.equal(llamadas.length, 2);
});

test('la pasada del motor queda apuntada al llamar al reloj (aunque el reloj acabe de correr)', async () => {
  await reloj();                       // el iPad acaba de pasar: el reloj queda «reciente»
  llamadas = [];
  ahora += MIN;
  const r = await llamar(peticion({ method: 'POST', query: { modulo: 'reloj' }, headers: { 'x-motor-clave': 'motor-de-prueba' } }));
  assert.equal(r.statusCode, 200);
  const v = await db.execute("SELECT valor FROM horario_config WHERE clave = 'motor_ultima_pasada'");
  assert.equal(Number(v.rows[0].valor), ahora);
  ahora += 5 * MIN;
  await reloj();
  assert.equal(llamadas.length, 0);
});

test('solo se despierta al motor para los locales que ya lleva (nunca empieza uno nuevo)', async () => {
  await db.execute("INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES ('Paola', 'La Sastrería', 'sala', 40)");
  await reloj();                       // sin semanas: solo Corte de Manga
  assert.deepEqual(llamadas.map((l) => l[1].inputs.centro), [CM]);
});

test('reabrir el plazo: descarta la propuesta del motor (no lo puesto a mano) y vuelve a admitir peticiones', async () => {
  const L = '2027-01-11';
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, resumen) VALUES (?, ?, ?, ?, 'generada', '{\"horas\":{}}')",
    args: [CM, L, T0 - 600 * MIN, T0 + 10 * 24 * 60 * MIN] });
  const turno = (empleado, fecha, notas, estado = 'pendiente') => db.execute({
    sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en, notas) VALUES (?, ?, ?, '10:00', '18:00', '2027-W02', ?, 1, ?)",
    args: [empleado, CM, fecha, estado, notas],
  });
  await turno('Paola', '2027-01-11', 'auto');
  await turno('Paola', '2027-01-12', '');                   // puesto a mano: se queda
  await turno('Paola', '2027-01-13', 'auto', 'validado');   // validado: se queda
  await db.execute({ sql: "INSERT INTO horario_huecos (centro, lunes, fecha, area, inicio, fin) VALUES (?, ?, '2027-01-11', 'sala', '20:00', '23:00')", args: [CM, L] });
  const reabrir = (headers) => llamar(peticion({ method: 'POST', query: { modulo: 'gestion', accion: 'reabrir', lunes: L, centro: CM }, headers }));
  assert.equal((await reabrir({ 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') })).statusCode, 403, 'solo gerencia');
  const r = await reabrir(adm());
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.match(r.body.mensaje, /reabierto/i);
  const s = (await db.execute({ sql: 'SELECT estado FROM horario_semanas WHERE lunes = ?', args: [L] })).rows[0];
  assert.equal(s.estado, 'abierta');
  const quedan = (await db.execute("SELECT fecha FROM horarios WHERE empleado = 'Paola' ORDER BY fecha")).rows.map((f) => f.fecha);
  assert.deepEqual(quedan, ['2027-01-12', '2027-01-13']);
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM horario_huecos')).rows[0].n, 0);
  // Al reabrir se avisa al motor para que reparta los cupos de días libres y avise al equipo.
  assert.deepEqual(await cola(), [['abrir', L]]);
});

test('reabrir con el plazo ya pasado (semana generada «al momento»): se elige hasta qué día, antes de que empiece', async () => {
  // Coran, 9 dic 2026: generó la semana del 21/12 sin plazo y luego quiso pedir al equipo sus preferencias.
  ahora = Date.UTC(2026, 11, 9, 12, 40);   // 9 dic, 13:40 en Madrid
  const L = '2026-12-21';
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, resumen) VALUES (?, ?, 0, ?, 'generada', '{}')",
    args: [CM, L, Date.UTC(2026, 10, 29, 22, 59)] });
  await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en, notas) VALUES ('Paola', ?, '2026-12-22', '10:00', '18:00', '2026-W52', 'pendiente', 1, 'auto')", args: [CM] });
  const reabrir = (hasta) => llamar(peticion({ method: 'POST', query: { modulo: 'gestion', accion: 'reabrir', lunes: L, centro: CM, ...(hasta ? { hasta } : {}) }, headers: adm() }));
  assert.equal((await reabrir('2026-12-10')).statusCode, 409, 'menos de 2 días de plazo');
  assert.equal((await reabrir('2026-12-21')).statusCode, 409, 'tiene que cerrar antes de que empiece la semana');
  const r = await reabrir('2026-12-13');
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.match(r.body.mensaje, /13\/12/);
  const s = (await db.execute({ sql: 'SELECT estado, cierra_en FROM horario_semanas WHERE lunes = ?', args: [L] })).rows[0];
  assert.equal(s.estado, 'abierta');
  assert.equal(Number(s.cierra_en), Date.UTC(2026, 11, 13, 22, 59), 'el 13 a las 23:59 en Madrid');
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM horarios WHERE notas = 'auto'")).rows[0].n, 0, 'fuera la propuesta');
  assert.deepEqual(await cola(), [['abrir', L]]);

  // Sin elegir día: 2 días desde hoy.
  await db.execute({ sql: "UPDATE horario_semanas SET estado = 'generada', cierra_en = ? WHERE lunes = ?", args: [Date.UTC(2026, 10, 29, 22, 59), L] });
  assert.equal((await reabrir()).statusCode, 200);
  const s2 = (await db.execute({ sql: 'SELECT cierra_en FROM horario_semanas WHERE lunes = ?', args: [L] })).rows[0];
  assert.equal(Number(s2.cierra_en), Date.UTC(2026, 11, 11, 22, 59));

  // Una semana que ya ha empezado no se reabre.
  ahora = Date.UTC(2026, 11, 21, 9);
  await db.execute({ sql: "UPDATE horario_semanas SET estado = 'generada', cierra_en = ? WHERE lunes = ?", args: [Date.UTC(2026, 10, 29, 22, 59), L] });
  assert.equal((await reabrir()).statusCode, 409);
});

// Revisión del 22 dic 2026: rehacer una semana publicada pondría turnos nuevos encima de los que el equipo ya tiene.
test('una semana ya publicada no se vuelve a generar: se dice al momento y no se apunta', async () => {
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, resumen, actualizado_en) VALUES (?, '2027-01-11', 0, 0, 'publicada', '{}', 0)", args: [CM] });
  const res = await generar();
  assert.equal(res.statusCode, 409);
  assert.match(res.body.error, /publicada/);
  assert.deepEqual(await cola(), []);
  assert.equal(llamadas.length, 0);
});

test('una semana que ya ha pasado entera no se genera; la que está en marcha, sí', async () => {
  // T0 es el lunes 21 dic 2026 a las 00:00 de Madrid: la semana del 14 ya pasó; la del 21 empieza hoy.
  const pasada = await generar('2026-12-14');
  assert.equal(pasada.statusCode, 409);
  assert.match(pasada.body.error, /ya ha pasado/);
  assert.equal((await generar('2026-12-21')).statusCode, 202);
});

// Coran, 26 dic 2026: publicó la semana del 18/01 con el plazo aún abierto y no había forma de reabrirla.
test('reabrir una semana publicada: vuelve a borrador sin perder turnos, el equipo deja de verla y se le avisa', async () => {
  const L = '2027-01-18';
  const { prepararBolsa } = await import('../api/_festivos.js');
  const { prepararCambios } = await import('../api/_cambios.js');
  await prepararBolsa(db);
  if (prepararCambios) await prepararCambios(db);
  await crearEmpleados(db, [['Niko', 'h2'], ['Otra', 'h3']]);
  ahora = Date.UTC(2026, 11, 26, 22, 10);
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, resumen) VALUES (?, ?, 0, ?, 'publicada', '{\"horas\":{\"Paola\":8}}')",
    args: [CM, L, Date.UTC(2026, 11, 27, 22, 59)] });
  const turno = async (empleado, fecha, notas, estado = 'validado', centro = CM) => Number((await db.execute({
    sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en, notas) VALUES (?, ?, ?, '10:00', '18:00', '2027-W03', ?, 1, ?)",
    args: [empleado, centro, fecha, estado, notas],
  })).lastInsertRowid);
  const suyo = await turno('Paola', '2027-01-18', 'auto');
  await turno('Niko', '2027-01-24', '');                              // puesto a mano
  await turno('Niko', '2027-01-20', 'auto', 'rechazado');
  await turno('Paola', '2027-01-25', 'auto');                         // la semana siguiente no se toca
  await turno('Otra', '2027-01-19', 'auto', 'validado', 'La Sastrería');  // ni otro local
  await db.execute({ sql: "INSERT INTO horario_huecos (centro, lunes, fecha, area, inicio, fin, quien) VALUES (?, ?, '2027-01-18', 'sala', '20:00', '23:00', 'Un extra')", args: [CM, L] });
  await db.execute("INSERT INTO festivos_movimientos (empleado, fecha, horas, tipo, nota, creado_en, creado_por) VALUES ('Paola', '2027-01-19', -4, 'restriccion', 'x', 1, 'app')");
  await db.execute("INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES ('Paola', 'Corte de Manga', 'sala', 40)");
  await db.execute({ sql: "INSERT INTO horario_cambios (centro, solicitante, companero, horario_id, mensaje, avisos, creado_en, estado) VALUES (?, 'Paola', 'Niko', ?, '', '[]', 1, 'espera_gerencia')", args: [CM, suyo] });

  const push = [];
  const pedir = async (headers, accion = 'borrador', mas = {}) => {
    const res = respuesta();
    await atenderModulo(db, peticion({ method: 'POST', query: { modulo: 'gestion', accion, lunes: L, centro: CM, ...mas }, headers }), res,
      { ...deps(), enviarPush: async (_db, a, c) => { push.push([a, c]); return {}; } });
    return res;
  };
  assert.equal((await pedir({ 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') })).statusCode, 403, 'solo gerencia');
  assert.equal((await pedir(adm(), 'reabrir')).statusCode, 409, 'el plazo no se reabre sin pasar por borrador');
  const r = await pedir(adm());
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.match(r.body.mensaje, /18\/01 vuelve a ser un borrador con sus 2 turnos/);
  const estados = async () => (await db.execute('SELECT empleado, fecha, estado FROM horarios ORDER BY fecha, empleado')).rows.map((f) => `${f.empleado} ${f.fecha.slice(5)} ${f.estado}`);
  assert.deepEqual(await estados(), ['Paola 01-18 pendiente', 'Otra 01-19 validado', 'Niko 01-20 rechazado', 'Niko 01-24 pendiente', 'Paola 01-25 validado']);
  const s = (await db.execute({ sql: 'SELECT estado, resumen, cierra_en FROM horario_semanas WHERE lunes = ?', args: [L] })).rows[0];
  assert.equal(s.estado, 'generada');
  assert.match(s.resumen, /Paola/, 'el informe de horas se queda');
  assert.equal((await db.execute('SELECT quien FROM horario_huecos')).rows[0].quien, 'Un extra', 'y los extras que ya tenía apuntados');
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM festivos_movimientos WHERE tipo = 'restriccion'")).rows[0].n, 0, 'nada descontado de una semana sin publicar');
  assert.equal((await db.execute('SELECT estado FROM horario_cambios')).rows[0].estado, 'cancelado');
  assert.equal(push.length, 1);
  assert.deepEqual(push[0][0].sort(), ['Niko', 'Paola']);
  assert.match(push[0][1].cuerpo, /18\/01: el que viste ya no vale/);

  // Dos veces no; y a partir de ahí, los botones de siempre.
  assert.equal((await pedir(adm())).statusCode, 409);
  assert.equal((await pedir(adm(), 'generar')).statusCode, 202);
  await db.execute('DELETE FROM horario_solicitudes');
  assert.equal((await pedir(adm(), 'reabrir', { hasta: '2026-12-27' })).statusCode, 409, 'al menos dos días');
  const p = await pedir(adm(), 'reabrir', { hasta: '2026-12-30' });
  assert.equal(p.statusCode, 200, JSON.stringify(p.body));
  assert.deepEqual(await estados(), ['Otra 01-19 validado', 'Niko 01-20 rechazado', 'Niko 01-24 pendiente', 'Paola 01-25 validado']);

  // Con la semana en marcha ya no se reabre.
  await db.execute({ sql: "UPDATE horario_semanas SET estado = 'publicada' WHERE lunes = ?", args: [L] });
  ahora = Date.UTC(2027, 0, 18, 8);
  assert.equal((await pedir(adm())).statusCode, 409);
});
