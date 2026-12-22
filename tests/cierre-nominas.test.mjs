// Cierre de mes: turnos en otro local, ausencias solapadas, compensaciones, fusión de nombres,
// semanas entre dos años, propinas, festivos de 2027/2028 y saldos que pasan de año.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { baseDePrueba, crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { prepararAvisos } = await import('../api/_avisos.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { horasDelMes, aCsv, lineasSemana, revisarNominas } = await import('../api/_nominas.js');
const { misHoras } = await import('../api/_mis-horas.js');
const { prepararBolsa, bolsaDe, cargarFestivosOficiales, festivosDelCentro, avisarFestivosSinCargar, VERSION_FESTIVOS } = await import('../api/_festivos.js');
const { saldoDe, saldosDelAnio, guardarSaldo } = await import('../api/_vacaciones.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { cerrarReparto, verReparto } = await import('../api/_propinas.js');
const mant = await import('../api/mantenimiento.js');

const CM = 'Corte de Manga', SA = 'La Sastreria BCN';
const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
const ENERO = msDeMadrid('2027-01-02', '09:00');

async function nueva(gente = [], { horas = 40 } = {}) {
  const db = baseDePrueba();
  await crearEmpleados(db, gente.map(([n]) => [n, 'h']));
  for (const [n, c = CM] of gente) await db.execute({ sql: 'UPDATE empleados SET centro = ? WHERE nombre = ?', args: [c, n] });
  await initSchema(db);
  // initSchema solo crea las tablas en la primera base de cada proceso: la de auditoría, a mano.
  await db.execute(`CREATE TABLE IF NOT EXISTS evento_auditoria (id INTEGER PRIMARY KEY AUTOINCREMENT, tipo_evento TEXT NOT NULL, entidad TEXT NOT NULL DEFAULT '',
    entidad_id TEXT NOT NULL DEFAULT '', empleado TEXT NOT NULL DEFAULT '', centro TEXT NOT NULL DEFAULT '', ts_servidor INTEGER NOT NULL,
    ip TEXT NOT NULL DEFAULT '', device_id TEXT NOT NULL DEFAULT '', payload TEXT NOT NULL DEFAULT '')`);
  await prepararEsquemaHorarios(db, { forzar: true });
  await prepararAvisos(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', corregido INTEGER NOT NULL DEFAULT 0)`);
  await prepararBolsa(db);
  for (const [n, c = CM] of gente) {
    await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES (?, ?, ?, ?, 1)', args: [n, c, 'sala', horas] });
  }
  return db;
}
const F = (db, emp, tipo, fecha, hora, centro = CM, corregido = 0) => db.execute({
  sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro, corregido) VALUES (?, ?, ?, ?, ?, ?, ?)',
  args: [emp, tipo, fecha, hora, msDeMadrid(fecha, hora), centro, corregido],
});
const A = (db, emp, desde, hasta, tipo, horas = null) => db.execute({
  sql: 'INSERT INTO horario_ausencias (empleado, desde, hasta, tipo, horas_dia) VALUES (?, ?, ?, ?, ?)', args: [emp, desde, hasta, tipo, horas],
});
const fila = async (db, nombre, centro = CM, mes = '2026-12', ahora = ENERO) =>
  (await horasDelMes(db, { mes, centro, ahora })).filas.find((f) => f.nombre === nombre);
const gestion = async (db, method, body = {}, query = {}) => {
  const res = respuesta();
  await atenderModulo(db, peticion({ method, query: { modulo: 'gestion', que: 'ausencia', ...query }, body, headers: ADMIN }), res, { ahora: () => ENERO });
  return res;
};

// ── Un mes normal no cambia ────────────────────────────────────────────────
test('quien solo trabaja en su local: la misma fila y la misma línea del CSV que antes (hasta noviembre cuenta lo fichado)', async () => {
  const db = await nueva([['Paola']]);
  for (const [t, f, h] of [['entrada', '2026-11-02', '10:00'], ['salida', '2026-11-02', '18:00'], ['entrada', '2026-11-05', '18:00'],
    ['inicio_descanso', '2026-11-05', '21:00'], ['fin_descanso', '2026-11-05', '21:20'], ['salida', '2026-11-06', '01:30']]) await F(db, 'Paola', t, f, h);
  await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES ('Paola', ?, '2026-11-02', '10:00', '18:00', 'x', 'validado', 1)", args: [CM] });
  await A(db, 'Paola', '2026-11-09', '2026-11-15', 'vacaciones');
  const inf = await horasDelMes(db, { mes: '2026-11', centro: CM, ahora: ENERO });
  assert.deepEqual(inf.filas[0], {
    nombre: 'Paola', rol: '', centro: CM, contrato_semanal_h: 40, contrato_mes_h: 171.4, esperado_h: 131.4, horario_h: 8,
    trabajado_h: 15.2, fichado_h: 15.2, diferencia_h: -116.2, turnos: 2, turnos_abiertos: 0, ausencias_dias: 7,
    ausencias: [{ tipo: 'vacaciones', desde: '2026-11-09', hasta: '2026-11-15' }], sin_ficha: false, por_encima_h: 0, por_encima_tipo: 'extraordinarias',
  });
  const [cab, linea] = aCsv(inf).split('\r\n');
  assert.ok(cab.endsWith(';Tipo;Local de origen'));
  assert.equal(linea, 'Paola;Corte de Manga;40;131,4;8;15,2;-116,2;7;vacaciones 2026-11-09–2026-11-15;0;;;');
});

// ── 1. Cubrir un turno en otro local ───────────────────────────────────────
async function cubriendo() {
  const db = await nueva([['Carlos'], ['Maikel'], ['Paola', SA]]);
  await F(db, 'Carlos', 'entrada', '2026-12-31', '18:00'); await F(db, 'Carlos', 'salida', '2027-01-01', '01:30');
  await F(db, 'Carlos', 'entrada', '2026-12-30', '10:00', SA); await F(db, 'Carlos', 'salida', '2026-12-30', '18:00', SA);
  // La salida añadida por corrección lleva el local de casa.
  await F(db, 'Maikel', 'entrada', '2026-12-29', '10:00', SA); await F(db, 'Maikel', 'salida', '2026-12-29', '18:00', CM, 1);
  return db;
}

test('1: las horas en otro local van a la fila de su local, con el desglose; allí sale como visita', async () => {
  const db = await cubriendo();
  const casa = await fila(db, 'Carlos');
  assert.equal(casa.trabajado_h, 15.5);
  assert.equal(casa.esperado_h, 177.1);
  assert.deepEqual(casa.otros_locales, [{ centro: SA, trabajado_h: 8 }]);
  const visita = await fila(db, 'Carlos', SA);
  assert.deepEqual([visita.visitante, visita.local_origen, visita.trabajado_h, visita.contrato_semanal_h, visita.esperado_h, visita.diferencia_h],
    [true, CM, 8, 0, 0, 0]);
  const m = await fila(db, 'Maikel');
  assert.deepEqual([m.trabajado_h, m.turnos_abiertos], [8, 0]);
  assert.equal((await fila(db, 'Maikel', SA)).trabajado_h, 8);
  const csvCasa = aCsv(await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: ENERO }));
  assert.match(csvCasa, /;de ellas, 8 h en La Sastreria BCN\r\n/);
  const csvSa = aCsv(await horasDelMes(db, { mes: '2026-12', centro: SA, ahora: ENERO }));
  assert.match(csvSa, /Carlos;La Sastreria BCN;;;0;8;;0;;0;;;Corte de Manga \(visita/);
  for (const n of ['Carlos', 'Maikel']) {
    assert.equal((await misHoras(db, { nombre: n, mes: '2026-12', ahora: ENERO })).resumen.trabajado_h, (await fila(db, n)).trabajado_h);
  }
});

test('1: el resumen de los lunes y el aviso de nóminas no cuentan dos veces', async () => {
  const db = await cubriendo();
  const rango = { desde: msDeMadrid('2026-12-28', '00:00'), hasta: msDeMadrid('2027-01-04', '00:00') };
  const casa = await lineasSemana(db, { ...rango, centro: CM });
  assert.ok(casa.includes('Carlos: 15,5 h de 40 (-24,5 h) · 8 h en La Sastreria BCN'), casa.join('|'));
  const sa = await lineasSemana(db, { ...rango, centro: SA });
  assert.ok(sa.includes('Carlos: 8 h de visita (su local es Corte de Manga)'), sa.join('|'));
  const textos = [];
  await revisarNominas(db, msDeMadrid('2026-12-31', '23:00'), { enviarPush: async (_d, _a, c) => { textos.push(c.cuerpo); return { enviados: 1 }; }, avisarTelegram: async () => {} });
  assert.equal(textos[0].match(/Carlos/g).length, 1);
});

// ── 2. Ausencias solapadas ─────────────────────────────────────────────────
test('2: cada día cuenta una vez, y la baja gana a las vacaciones', async () => {
  const db = await nueva([['Maikel'], ['Albert'], ['Niko']]);
  await A(db, 'Maikel', '2026-12-20', '2026-12-31', 'vacaciones'); await A(db, 'Maikel', '2026-12-20', '2026-12-31', 'vacaciones');
  await A(db, 'Albert', '2026-12-20', '2026-12-31', 'vacaciones'); await A(db, 'Albert', '2026-12-28', '2027-01-10', 'baja');
  await A(db, 'Niko', '2026-12-20', '2026-12-27', 'vacaciones'); await A(db, 'Niko', '2026-12-28', '2027-01-10', 'baja');
  for (const n of ['Maikel', 'Albert']) {
    const f = await fila(db, n);
    assert.deepEqual([f.ausencias_dias, f.esperado_h], [12, 108.6], n);
  }
  const saldo = async (n) => (await saldoDe(db, { nombre: n, anio: 2026, ahora: ENERO })).vacaciones;
  assert.equal((await saldo('Maikel')).quedan, 18);
  assert.equal((await saldo('Albert')).quedan, 22, 'los 4 días de baja se le devuelven');
});

test('2: no deja apuntar dos veces lo mismo; si es de otro tipo, apunta y avisa', async () => {
  const db = await nueva([['Maikel']]);
  const v = { empleado: 'Maikel', desde: '2026-12-20', hasta: '2026-12-31', tipo: 'vacaciones' };
  assert.equal((await gestion(db, 'POST', v)).statusCode, 200);
  const otra = await gestion(db, 'POST', { ...v, empleado: 'maikel ', desde: '2026-12-31', hasta: '2027-01-02' });
  assert.equal(otra.statusCode, 409);
  assert.match(otra.body.error, /ya tiene vacaciones apuntadas del 20 dic al 31 dic/);
  const baja = await gestion(db, 'POST', { ...v, desde: '2026-12-28', hasta: '', tipo: 'baja' });
  assert.equal(baja.statusCode, 200);
  assert.ok(baja.body.avisos.some((t) => /Se pisa con sus vacaciones.*cuentan como baja/.test(t)), baja.body.avisos.join('|'));
  assert.equal((await gestion(db, 'POST', { ...v, desde: '2027-03-01', hasta: '2027-03-01', tipo: 'baja' })).statusCode, 409, 'la baja sigue abierta');
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM horario_ausencias')).rows[0].n, 2);
});

// ── 3. Compensación de semana entera ───────────────────────────────────────
test('3: de lunes a domingo se cobran como mucho 5 días, en la bolsa y en nóminas', async () => {
  const db = await nueva([['Jecko']]);
  await A(db, 'Jecko', '2026-12-14', '2026-12-20', 'compensacion');
  await db.execute("INSERT INTO festivos_bolsa_inicio (empleado, inicio, saldo_inicial_h) VALUES ('Jecko', '2026-12-01', 40)");
  const b = await bolsaDe(db, { nombre: 'Jecko', ahora: ENERO });
  assert.deepEqual([b.consumido_h, b.saldo_h], [40, 0]);
  const f = await fila(db, 'Jecko');
  assert.deepEqual([f.esperado_h, f.ausencias_dias], [137.1, 7]);
  assert.equal((await saldoDe(db, { nombre: 'Jecko', anio: 2026, ahora: ENERO })).festivos.compensados, 5);
});

test('3: con turnos puestos la semana no pasa del contrato; las horas a mano se respetan', async () => {
  const db = await nueva([['Jecko'], ['Niko']]);
  for (let d = 14; d <= 20; d++) await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES ('Jecko', ?, ?, '10:00', '19:00', 'x', 'validado', 1)", args: [CM, `2026-12-${d}`] });
  await A(db, 'Jecko', '2026-12-14', '2026-12-20', 'compensacion');
  await A(db, 'Niko', '2026-12-14', '2026-12-20', 'compensacion', 4);
  assert.equal((await bolsaDe(db, { nombre: 'Jecko', ahora: ENERO })).consumido_h, 40);
  assert.equal((await bolsaDe(db, { nombre: 'Niko', ahora: ENERO })).consumido_h, 20);
});

// ── 4. Fusionar nombres ────────────────────────────────────────────────────
test('4: toda tabla con columna «empleado» está en la lista de la fusión o excluida a propósito', () => {
  const conEmpleado = new Set();
  for (const f of readdirSync(new URL('../api/', import.meta.url)).filter((x) => x.endsWith('.js'))) {
    const s = readFileSync(new URL(`../api/${f}`, import.meta.url), 'utf8');
    for (const m of s.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(/g)) {
      let n = 1, i = m.index + m[0].length;
      const ini = i;
      for (; n && i < s.length; i++) n += s[i] === '(' ? 1 : s[i] === ')' ? -1 : 0;
      if (/(^|,)\s*empleado\s+TEXT/.test(s.slice(ini, i))) conEmpleado.add(m[1]);
    }
  }
  assert.ok(conEmpleado.size > 10);
  const cubiertas = new Set(mant.COLUMNAS_CON_NOMBRE.filter(([, c]) => c === 'empleado').map(([t]) => t));
  assert.deepEqual([...conEmpleado].filter((t) => !cubiertas.has(t) && !mant.TABLAS_SIN_FUSION.includes(t)), []);
});

test('4: la fusión mueve todo, respeta lo del nombre bueno y lo cuenta', async () => {
  const db = await nueva([['Jecko']]);
  await crearEmpleados(db, [['Jeco', 'h']]);
  await A(db, 'Jeco', '2026-12-07', '2026-12-13', 'vacaciones');
  await db.execute("INSERT INTO festivos_bolsa_inicio (empleado, inicio, saldo_inicial_h) VALUES ('Jeco', '2026-12-01', 24), ('Jecko', '2026-12-01', 8)");
  await db.execute("INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES ('Jeco', 'Corte de Manga', 'cocina', 20, 1)");
  await db.execute("INSERT INTO horario_preferencias (empleado, dia, valor) VALUES ('Jeco', 1, 'x')");
  await db.execute("INSERT INTO push_suscripciones (endpoint, empleado, p256dh, auth, creado_en) VALUES ('e', 'Jeco', 'p', 'a', 1)");
  await verReparto(db, { centro: CM, periodo: '2026-12' });
  await db.execute("INSERT INTO propinas_lineas VALUES (1, 'Jeco', 60, 1000), (1, 'Jecko', 120, 2000)");
  const r = await mant.fusionarEmpleados(db, 'Jeco', 'Jecko');
  const n = async (t, e) => Number((await db.execute({ sql: `SELECT COUNT(*) AS n FROM ${t} WHERE empleado = ?`, args: [e] })).rows[0].n);
  for (const t of ['horario_ausencias', 'horario_preferencias', 'push_suscripciones']) assert.deepEqual([await n(t, 'Jeco'), await n(t, 'Jecko')], [0, 1], t);
  assert.equal(await n('horario_fichas', 'Jeco'), 0);
  assert.equal((await db.execute("SELECT horas_contrato FROM horario_fichas WHERE empleado = 'Jecko'")).rows[0].horas_contrato, 40);
  assert.equal((await db.execute("SELECT saldo_inicial_h FROM festivos_bolsa_inicio WHERE empleado = 'Jecko'")).rows[0].saldo_inicial_h, 8);
  const l = (await db.execute('SELECT empleado, minutos, importe_cent FROM propinas_lineas')).rows.map((x) => [x.empleado, x.minutos, x.importe_cent]);
  assert.deepEqual(l, [['Jecko', 180, 3000]], 'el dinero repartido se suma, no se pierde');
  assert.deepEqual(r.noFusionado.map((x) => [x.tabla, x.filas.length]), [['horario_fichas', 1], ['festivos_bolsa_inicio', 1]]);
  assert.equal(r.movidos['horario_ausencias.empleado'], 1);
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM empleados WHERE nombre = 'Jeco'")).rows[0].n), 0);
});

test('4: si algo falla no se fusiona nada', async () => {
  const db = await nueva([['Jecko']]);
  await A(db, 'Jeco', '2026-12-07', '2026-12-13', 'vacaciones');
  await F(db, 'Jeco', 'entrada', '2026-12-01', '10:00');
  await db.execute("CREATE TRIGGER romper BEFORE UPDATE ON horario_ausencias BEGIN SELECT RAISE(ABORT, 'roto'); END");
  await assert.rejects(mant.fusionarEmpleados(db, 'Jeco', 'Jecko'));
  assert.equal((await db.execute('SELECT empleado FROM fichajes')).rows[0].empleado, 'Jeco');
});

// ── 5. Semana completa entre dos años ──────────────────────────────────────
test('5: lunes 28 dic a domingo 3 ene es una semana completa del año de su jueves', async () => {
  const db = await nueva([['Jecko']]);
  await A(db, 'Jecko', '2026-12-28', '2027-01-03', 'vacaciones');
  const v = async (anio) => (await saldoDe(db, { nombre: 'Jecko', anio, ahora: ENERO })).vacaciones;
  const a = await v(2026), b = await v(2027);
  assert.deepEqual([a.semanas_completas, a.sueltos, a.cogidas + a.planificadas], [1, 0, 4]);
  assert.deepEqual([b.semanas_completas, b.sueltos, b.cogidas + b.planificadas], [0, 0, 3]);
});

// ── 6. Propinas en una sola transacción ────────────────────────────────────
test('6: si falla una línea, el reparto no queda cerrado a medias', async () => {
  const db = await nueva([['Paola'], ['Jecko']]);
  for (const n of ['Paola', 'Jecko']) await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, '2026-12-01', '10:00', '18:00', 'x', 'validado', 1)", args: [n, CM] });
  await verReparto(db, { centro: CM, periodo: '2026-12' });
  await db.execute("CREATE TRIGGER romper BEFORE INSERT ON propinas_lineas WHEN NEW.empleado = 'Paola' BEGIN SELECT RAISE(ABORT, 'roto'); END");
  await assert.rejects(cerrarReparto(db, { centro: CM, periodo: '2026-12', tarjeta: 100 }, 'gerencia', null, {}, ENERO));
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM propinas_repartos')).rows[0].n, 0);
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM propinas_lineas')).rows[0].n, 0);
});

// ── 7. Festivos ────────────────────────────────────────────────────────────
test('7: festivos locales de 2027 y aviso cuando un año no tiene ninguno', async () => {
  const db = await nueva([['Paola'], ['Mare', 'La Sastreria MDR']]);
  await cargarFestivosOficiales(db);
  assert.ok(VERSION_FESTIVOS > '2026-12-08b');
  const de = async (c) => (await festivosDelCentro(db, c, '2027-01-01', '2027-12-31')).filter((f) => f.nombre.includes('(local)')).map((f) => `${f.fecha} ${f.nombre}`);
  assert.deepEqual(await de(CM), ['2027-05-17 Segunda Pascua (local)', '2027-09-24 La Mercè (local)']);
  assert.deepEqual(await de('La Sastreria MDR'), ['2027-05-15 San Isidro (local)', '2027-11-09 La Almudena (local)']);
  assert.equal((await saldosDelAnio(db, { anio: 2027, centro: CM, ahora: ENERO })).aviso_festivos, '');
  assert.match((await saldosDelAnio(db, { anio: 2028, centro: CM, ahora: ENERO })).aviso_festivos, /No hay festivos cargados para 2028/);
  const textos = [];
  const deps = { enviarPush: async (_d, _a, c) => { textos.push(c.cuerpo); return { enviados: 1 }; }, avisarTelegram: async () => {} };
  await avisarFestivosSinCargar(db, msDeMadrid('2027-06-01', '12:00'), deps);
  assert.equal(textos.length, 0);
  await revisarNominas(db, msDeMadrid('2027-12-02', '12:00'), deps);
  await revisarNominas(db, msDeMadrid('2027-12-03', '12:00'), deps);
  assert.equal(textos.length, 1);
  assert.match(textos[0], /2028/);
});

// ── 8. Los saldos pasan de año ─────────────────────────────────────────────
const NOCHEVIEJA = msDeMadrid('2026-12-31', '12:00');
const UNO = msDeMadrid('2027-01-01', '12:00');
async function conSaldo() {
  const db = await nueva([['Paola'], ['Nuevo']]);
  await guardarSaldo(db, { empleado: 'Paola', anio: 2026, vacaciones_dias: 30, festivos_previos: 6 });
  await A(db, 'Paola', '2026-08-01', '2026-08-27', 'vacaciones'); // 27 días: quedan 3
  return db;
}
const de = (db, anio, ahora = UNO, nombre = 'Paola') => saldoDe(db, { nombre, anio, ahora });

const confirmar = (db, datos) => guardarSaldo(db, { empleado: 'Paola', anio: 2027, ...datos });

test('8: las vacaciones de 2026 se proponen y no cuentan hasta confirmarlas; los festivos a favor pasan solos', async () => {
  const db = await conSaldo();
  for (const ahora of [NOCHEVIEJA, UNO]) {
    const s = await de(db, 2027, ahora);
    assert.deepEqual([s.vacaciones.arrastre, s.vacaciones.quedan, s.vacaciones.arrastre_propuesto, s.vacaciones.arrastre_sin_confirmar, s.vacaciones.dias_registrados_2026],
      [0, 30, 3, true, 27]);
    assert.deepEqual([s.festivos.arrastre, s.festivos.pendientes, s.festivos.origen, s.festivos.arrastre_sin_confirmar], [6, 6, 'automático', undefined]);
  }
  await confirmar(db, { arrastre_vacaciones: '3' });
  const s = await de(db, 2027);
  assert.deepEqual([s.vacaciones.arrastre, s.vacaciones.quedan, s.vacaciones.arrastre_sin_confirmar], [3, 33, undefined]);
  // Años siguientes: automático, y un número puesto lo sustituye.
  assert.equal((await de(db, 2028)).vacaciones.quedan, 63);
  await guardarSaldo(db, { empleado: 'Paola', anio: 2028, arrastre_vacaciones: 5 });
  assert.equal((await de(db, 2028)).vacaciones.quedan, 35);
  await guardarSaldo(db, { empleado: 'Paola', anio: 2028, arrastre_vacaciones: '' });
  assert.equal((await de(db, 2028)).vacaciones.quedan, 63);
});

test('8: confirmar 0 vale', async () => {
  const db = await conSaldo();
  await confirmar(db, { arrastre_vacaciones: 0 });
  const v = (await de(db, 2027)).vacaciones;
  assert.deepEqual([v.quedan, v.arrastre_sin_confirmar], [30, undefined]);
});

test('8: festivos en negativo sin saldo de partida en 2026 son un dato que falta, no una deuda', async () => {
  const db = await conSaldo();
  await A(db, 'Nuevo', '2026-12-07', '2026-12-08', 'compensacion');
  let f = (await de(db, 2027, UNO, 'Nuevo')).festivos;
  assert.deepEqual([f.arrastre, f.pendientes, f.arrastre_propuesto, f.arrastre_sin_confirmar], [0, 0, -2, true]);
  await guardarSaldo(db, { empleado: 'Nuevo', anio: 2027, festivos_previos: -2 });
  f = (await de(db, 2027, UNO, 'Nuevo')).festivos;
  assert.deepEqual([f.pendientes, f.arrastre_sin_confirmar], [-2, undefined]);
  // Con saldo de partida en 2026 la deuda es real y pasa sola; un cambio en 2026 actualiza 2027.
  await A(db, 'Paola', '2026-12-07', '2026-12-11', 'compensacion'); await A(db, 'Paola', '2026-12-14', '2026-12-15', 'compensacion');
  assert.equal((await de(db, 2027)).festivos.pendientes, -1);
  await A(db, 'Paola', '2026-12-01', '2026-12-05', 'vacaciones');
  assert.equal((await de(db, 2027)).vacaciones.arrastre_propuesto, -2);
});

test('8: la lista por confirmar trae a la gente en activo y se vacía al confirmar; queda auditado', async () => {
  const db = await conSaldo();
  const lista = async () => (await saldosDelAnio(db, { anio: 2026, centro: CM, ahora: NOCHEVIEJA })).por_confirmar;
  await db.execute("UPDATE horario_fichas SET alta = '2025-01-01' WHERE empleado = 'Paola'");
  assert.deepEqual((await lista()).find((p) => p.nombre === 'Paola'),
    { nombre: 'Paola', dias_2026: 27, vac: { propuesta: 3, confirmado: null }, fest: null, vacaciones: 0, festivos: 6 });
  assert.equal((await saldosDelAnio(db, { anio: 2026, centro: CM, ahora: msDeMadrid('2026-11-30', '12:00') })).por_confirmar.length, 0);
  await db.execute("UPDATE horario_fichas SET activo = 0 WHERE empleado = 'Nuevo'");
  const res = respuesta();
  await atenderModulo(db, peticion({ method: 'PUT', query: { modulo: 'vacaciones', accion: 'saldo' }, body: { empleado: 'Paola', anio: 2027, arrastre_vacaciones: '2' }, headers: ADMIN }), res, { ahora: () => NOCHEVIEJA });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(await lista(), []);
  const a = (await db.execute("SELECT * FROM evento_auditoria WHERE tipo_evento = 'SALDO_ARRASTRE'")).rows;
  assert.equal(a.length, 1);
  assert.ok(a[0].ts_servidor > 0);
  assert.deepEqual(JSON.parse(a[0].payload), { anio: 2027, por: 'gerencia', antes: { arrastre_vacaciones: null, festivos: null }, despues: { arrastre_vacaciones: 2, festivos: null } });
});

test('8: lo puesto a mano para 2027 sustituye al arrastre de festivos; al vaciarlo vuelve', async () => {
  const db = await conSaldo();
  await guardarSaldo(db, { empleado: 'Paola', anio: 2027, vacaciones_dias: 30, festivos_previos: 2 });
  let f = (await de(db, 2027)).festivos;
  assert.deepEqual([f.arrastre, f.pendientes, f.origen], [2, 2, 'a mano']);
  await guardarSaldo(db, { empleado: 'Paola', anio: 2027, vacaciones_dias: 31 }); // cambiar solo vacaciones no lo borra
  assert.equal((await de(db, 2027)).festivos.origen, 'a mano');
  await guardarSaldo(db, { empleado: 'Paola', anio: 2027, vacaciones_dias: 30, festivos_previos: '' });
  f = (await de(db, 2027)).festivos;
  assert.deepEqual([f.arrastre, f.origen], [6, 'automático']);
  await guardarSaldo(db, { empleado: 'Paola', anio: 2027, festivos_previos: 0 });
  assert.equal((await de(db, 2027)).festivos.pendientes, 0, 'un 0 puesto a mano también manda');
});

test('8: quien entra en 2027 no arrastra nada', async () => {
  const db = await conSaldo();
  await db.execute("UPDATE horario_fichas SET alta = '2027-02-01' WHERE empleado = 'Nuevo'");
  const s = await de(db, 2027, msDeMadrid('2027-03-01', '12:00'), 'Nuevo');
  assert.deepEqual([s.vacaciones.arrastre, s.vacaciones.quedan, s.festivos.pendientes], [0, 27.5, 0]); // 30 en proporción desde febrero
});

// ── Segunda revisión ───────────────────────────────────────────────────────
const MDR = 'La Sastreria MDR';
const contrato = (db, nombre, alta = '2000-01-01', baja = '') => db.execute({ sql: 'UPDATE horario_fichas SET alta = ?, baja = ? WHERE empleado = ?', args: [alta, baja, nombre] });
const turnoFichado = async (db, emp, fecha, centro = CM) => { await F(db, emp, 'entrada', fecha, '10:00', centro); await F(db, emp, 'salida', fecha, '18:00', centro); };

test('R1: solo cuentan los festivos del local de cada uno (trabajados, previstos, arrastre y «Mis horas»)', async () => {
  const db = await nueva([['Paola'], ['Marga', MDR]]);
  await cargarFestivosOficiales(db);
  for (const n of ['Paola', 'Marga']) {
    for (const f of ['2026-11-02', '2026-11-09', '2026-12-08']) await turnoFichado(db, n, f, n === 'Paola' ? CM : MDR); // 2 y 9 nov: solo Madrid
    for (const f of ['2026-12-25', '2026-12-26']) /* el 26, solo Barcelona */ await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, '10:00', '18:00', 'x', 'validado', 1)", args: [n, n === 'Paola' ? CM : MDR, f] });
  }
  const ahora = msDeMadrid('2026-12-22', '12:00');
  const de = async (nombre, anio, cuando = ahora) => (await saldoDe(db, { nombre, anio, ahora: cuando })).festivos;
  assert.deepEqual([(await de('Paola', 2026)).trabajados, (await de('Paola', 2026)).previstos], [1, 2]);
  assert.deepEqual([(await de('Marga', 2026)).trabajados, (await de('Marga', 2026)).previstos], [3, 1]);
  assert.equal((await de('Paola', 2027, ENERO)).arrastre, 1);
  const r = await saldosDelAnio(db, { anio: 2026, centro: CM, ahora });
  assert.ok(!r.festivos.some((f) => f.fecha === '2026-11-02'));
  assert.ok(r.festivos.some((f) => f.fecha === '2026-12-26'));
  assert.equal((await misHoras(db, { nombre: 'Paola', mes: '2026-12', ahora })).saldo.festivos.trabajados, 1);
});

test('R2: sin número de gerencia, las vacaciones van en proporción al tiempo de alta en el año', async () => {
  const db = await nueva([['Nueva'], ['Fin'], ['Sin'], ['Puesta']]);
  await contrato(db, 'Nueva', '2026-12-15');
  await contrato(db, 'Fin', '2020-03-01', '2027-06-30');
  await contrato(db, 'Puesta', '2026-12-15');
  await guardarSaldo(db, { empleado: 'Puesta', anio: 2026, vacaciones_dias: 30 });
  await guardarSaldo(db, { empleado: 'Nueva', anio: 2026, festivos_pagados: 1 }); // guardar otra cosa no fija los 30
  const de = async (nombre, anio = 2026) => saldoDe(db, { nombre, anio, ahora: ENERO });
  assert.equal((await de('Nueva')).vacaciones.tocan, 1.5);
  assert.equal((await de('Fin', 2027)).vacaciones.tocan, 15);
  assert.equal((await de('Puesta')).vacaciones.tocan, 30);
  assert.deepEqual([(await de('Sin')).vacaciones.tocan, (await de('Sin')).sin_fecha_alta, (await de('Nueva')).sin_fecha_alta], [30, true, undefined]);
});

const DIC = msDeMadrid('2026-12-22', '12:00');
const pendientes = async (db, ahora = DIC) => Object.fromEntries((await saldosDelAnio(db, { anio: 2026, centro: CM, ahora })).por_confirmar.map((p) => [p.nombre, p]));
const confirma = (db, empleado, campos) => guardarSaldo(db, { empleado, anio: 2027, ...campos }, DIC);

test('R3: sin vacaciones apuntadas en 2026 o sin fecha de alta, no se propone ningún número', async () => {
  const db = await nueva([['Con'], ['Cero'], ['SinAlta']]);
  await contrato(db, 'Con', '2025-01-01'); await contrato(db, 'Cero', '2025-01-01');
  await A(db, 'Con', '2026-08-01', '2026-08-16', 'vacaciones');
  await A(db, 'SinAlta', '2026-08-01', '2026-08-16', 'vacaciones');
  const p = await pendientes(db);
  assert.deepEqual([p.Con.vac, p.Con.dias_2026], [{ propuesta: 14, confirmado: null }, 16]);
  assert.deepEqual(p.Cero.vac, { propuesta: null, confirmado: null });
  assert.deepEqual(p.SinAlta.vac, { propuesta: null, confirmado: null });
});

test('R4: lo confirmado no se mueve, y si cambian los datos de 2026 se vuelve a preguntar', async () => {
  const db = await nueva([['Ana']]);
  await contrato(db, 'Ana', '2025-01-01');
  await A(db, 'Ana', '2026-08-01', '2026-08-16', 'vacaciones');
  await confirma(db, 'Ana', { arrastre_vacaciones: '16' });
  assert.deepEqual(await pendientes(db), {});
  const cuenta = async () => (await saldoDe(db, { nombre: 'Ana', anio: 2027, ahora: DIC })).vacaciones.arrastre;
  // Se quita una ausencia.
  await db.execute('DELETE FROM horario_ausencias');
  assert.deepEqual((await pendientes(db)).Ana.vac, { propuesta: 30, confirmado: 16 });
  assert.equal(await cuenta(), 16);
  // Se añade otra, y gerencia teclea los días de 2026.
  await A(db, 'Ana', '2026-09-01', '2026-09-07', 'vacaciones');
  assert.deepEqual((await pendientes(db)).Ana.vac, { propuesta: 23, confirmado: 16 });
  await confirma(db, 'Ana', { arrastre_vacaciones: '16' });
  assert.deepEqual(await pendientes(db), {}, 'volver a confirmar el mismo número también vale');
  await guardarSaldo(db, { empleado: 'Ana', anio: 2026, vacaciones_dias: 35 }, DIC);
  assert.deepEqual((await pendientes(db)).Ana.vac, { propuesta: 28, confirmado: 16 });
  assert.equal(await cuenta(), 16);
});

test('R6: el total del resumen semanal es la suma de las líneas', async () => {
  const db = await nueva([['Paola'], ['Visita', SA]]);
  await turnoFichado(db, 'Paola', '2026-12-14'); await turnoFichado(db, 'Paola', '2026-12-15', SA); await turnoFichado(db, 'Visita', '2026-12-16');
  const lineas = await lineasSemana(db, { desde: msDeMadrid('2026-12-14', '00:00'), hasta: msDeMadrid('2026-12-21', '00:00'), centro: CM });
  assert.equal(lineas.total_h, 24);
});
