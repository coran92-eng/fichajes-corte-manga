/**
 * Bolsa de horas de festivos.
 *
 * Norma de la casa: cada festivo trabajado genera descanso por las mismas horas
 * que se trabajaron (el turno entero que empieza ese día, aunque acabe pasada la
 * medianoche). Se devuelve en descanso, no se paga.
 *  - Suma sola: festivos del local de cada uno con fichajes ese día.
 *  - Resta: días de «compensación de festivo» (las horas de su turno ese día; si
 *    no tiene turno, su contrato ÷ 5; o las que se pongan a mano) y compensaciones
 *    de unas horas sueltas (salir antes).
 *  - Saldo de partida: lo que traía de antes, a una fecha; desde ahí se cuenta solo.
 * Cada movimiento queda en una lista: la ve gerencia y cada persona la suya.
 *
 * Los festivos son de cada local: «centros» vacío es de todos; si no, solo de
 * los locales que lista (Barcelona y Madrid no comparten los locales ni algunos
 * autonómicos). El generador de horarios lee la misma columna.
 */
import { fechaMadrid } from './_reloj.js';
import { registroDeJornada } from './_registro.js';
import { auditar } from './_tareas-lib.js';

const DIA = 86400_000;
const norm = (s) => String(s || '').trim().toLowerCase();
const r2 = (x) => Math.round(x * 100) / 100;
const utc = (f) => { const [y, m, d] = f.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const sumar = (f, n) => new Date(utc(f) + n * DIA).toISOString().slice(0, 10);
const INICIO_POR_DEFECTO = '2026-01-01';
const HASTA_ABIERTA = '9999-12-31';

/** Festivos oficiales comprobados (cuestioneslaborales.es, 8 dic 2026). Faltan los locales de 2027. */
const OFICIALES = {
  BCN: [
    ['2026-01-01', 'Año Nuevo'], ['2026-01-06', 'Reyes'], ['2026-04-03', 'Viernes Santo'], ['2026-04-06', 'Lunes de Pascua'],
    ['2026-05-01', 'Fiesta del Trabajo'], ['2026-05-25', 'Segunda Pascua (local)'], ['2026-06-24', 'Sant Joan'],
    ['2026-08-15', 'Asunción'], ['2026-09-11', 'Diada'], ['2026-09-24', 'La Mercè (local)'], ['2026-10-12', 'Fiesta Nacional'],
    ['2026-12-08', 'Inmaculada'], ['2026-12-25', 'Navidad'], ['2026-12-26', 'Sant Esteve'],
    ['2027-01-01', 'Año Nuevo'], ['2027-01-06', 'Reyes'], ['2027-03-26', 'Viernes Santo'], ['2027-03-29', 'Lunes de Pascua'],
    ['2027-05-01', 'Fiesta del Trabajo'], ['2027-06-24', 'Sant Joan'], ['2027-09-11', 'Diada'], ['2027-10-12', 'Fiesta Nacional'],
    ['2027-11-01', 'Todos los Santos'], ['2027-12-06', 'Constitución'], ['2027-12-08', 'Inmaculada'], ['2027-12-25', 'Navidad'],
  ],
  MAD: [
    ['2026-01-01', 'Año Nuevo'], ['2026-01-06', 'Reyes'], ['2026-04-02', 'Jueves Santo'], ['2026-04-03', 'Viernes Santo'],
    ['2026-05-01', 'Fiesta del Trabajo'], ['2026-05-02', 'Comunidad de Madrid'], ['2026-05-15', 'San Isidro (local)'],
    ['2026-08-15', 'Asunción'], ['2026-10-12', 'Fiesta Nacional'], ['2026-11-02', 'Lunes tras Todos los Santos'],
    ['2026-11-09', 'La Almudena (local)'], ['2026-12-07', 'Lunes tras la Constitución'], ['2026-12-08', 'Inmaculada'], ['2026-12-25', 'Navidad'],
    ['2027-01-01', 'Año Nuevo'], ['2027-01-06', 'Reyes'], ['2027-03-19', 'San José'], ['2027-03-25', 'Jueves Santo'],
    ['2027-03-26', 'Viernes Santo'], ['2027-05-01', 'Fiesta del Trabajo'], ['2027-08-16', 'Lunes tras la Asunción'],
    ['2027-10-12', 'Fiesta Nacional'], ['2027-11-01', 'Todos los Santos'], ['2027-12-06', 'Constitución'],
    ['2027-12-08', 'Inmaculada'], ['2027-12-25', 'Navidad'],
  ],
};
const ciudadDe = (centro) => (/madrid|mdr/i.test(centro) ? 'MAD' : 'BCN');

export async function prepararBolsa(db) {
  for (const sql of [
    "ALTER TABLE horario_festivos ADD COLUMN centros TEXT NOT NULL DEFAULT ''",
    'ALTER TABLE horario_ausencias ADD COLUMN horas_dia REAL',
  ]) { try { await db.execute(sql); } catch { /* ya existe */ } }
  await db.execute(`CREATE TABLE IF NOT EXISTS festivos_bolsa_inicio (
    empleado TEXT PRIMARY KEY, inicio TEXT NOT NULL, saldo_inicial_h REAL NOT NULL DEFAULT 0,
    nota TEXT NOT NULL DEFAULT '', actualizado_en INTEGER NOT NULL DEFAULT 0)`);
  await db.execute(`CREATE TABLE IF NOT EXISTS festivos_movimientos (
    id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, fecha TEXT NOT NULL, horas REAL NOT NULL,
    tipo TEXT NOT NULL, nota TEXT NOT NULL DEFAULT '', creado_en INTEGER NOT NULL, creado_por TEXT NOT NULL DEFAULT '')`);
}

/** Los locales que hay: de los empleados y de la configuración de centros. */
async function centrosConocidos(db) {
  const nombres = new Set();
  for (const sql of ["SELECT DISTINCT centro FROM empleados WHERE TRIM(centro) <> ''", 'SELECT centro FROM centros_cfg']) {
    try { for (const r of (await db.execute(sql)).rows) nombres.add(r.centro); } catch { /* sin tabla */ }
  }
  return [...nombres];
}

/**
 * Carga los festivos oficiales de cada ciudad. No pisa el nombre ni el modo de
 * lo que ya estuviera apuntado; solo fija de qué locales es cada día.
 */
export async function cargarFestivosOficiales(db) {
  await prepararBolsa(db);
  const centros = await centrosConocidos(db);
  const porCiudad = { BCN: centros.filter((c) => ciudadDe(c) === 'BCN'), MAD: centros.filter((c) => ciudadDe(c) === 'MAD') };
  const dias = new Map();
  for (const [ciudad, lista] of Object.entries(OFICIALES)) {
    for (const [fecha, nombre] of lista) {
      if (!dias.has(fecha)) dias.set(fecha, { nombre, ciudades: new Set() });
      dias.get(fecha).ciudades.add(ciudad);
    }
  }
  let n = 0;
  for (const [fecha, { nombre, ciudades }] of dias) {
    const deTodas = ciudades.size === Object.keys(OFICIALES).length;
    const lista = deTodas ? '' : [...ciudades].flatMap((c) => porCiudad[c]).join(',');
    if (!deTodas && !lista) continue; // festivo de una ciudad sin locales
    await db.execute({
      sql: `INSERT INTO horario_festivos (fecha, nombre, modo, centros) VALUES (?, ?, 'fuerte', ?)
            ON CONFLICT(fecha) DO UPDATE SET centros = excluded.centros,
              nombre = CASE WHEN horario_festivos.nombre = '' THEN excluded.nombre ELSE horario_festivos.nombre END`,
      args: [fecha, nombre, lista],
    });
    n++;
  }
  return { cargados: n };
}

const delCentro = (centros, centro) => {
  const lista = String(centros || '').split(',').map(norm).filter(Boolean);
  return !lista.length || lista.includes(norm(centro));
};

export async function festivosDelCentro(db, centro, desde, hasta) {
  await prepararBolsa(db);
  return (await db.execute({ sql: 'SELECT fecha, nombre, centros FROM horario_festivos WHERE fecha >= ? AND fecha <= ? ORDER BY fecha', args: [desde, hasta] }))
    .rows.filter((f) => delCentro(f.centros, centro)).map((f) => ({ fecha: f.fecha, nombre: f.nombre || '' }));
}

const minutosTurno = (e, s) => {
  const [he, me] = String(e).slice(0, 5).split(':').map(Number);
  const [hs, ms] = String(s).slice(0, 5).split(':').map(Number);
  let m = hs * 60 + ms - (he * 60 + me);
  if (m <= 0) m += 24 * 60;
  return m;
};

/** Horas que consume un día de compensación: las puestas a mano, las de su turno ese día o su contrato ÷ 5. */
async function horasDeUnDia(db, nombre, fecha, horasDia, contratoSemanal) {
  if (horasDia != null && horasDia !== '') return Number(horasDia);
  const h = (await db.execute({
    sql: "SELECT hora_entrada, hora_salida FROM horarios WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND fecha = ? AND LOWER(TRIM(estado)) = 'validado'",
    args: [nombre, fecha],
  })).rows;
  if (h.length) return r2(h.reduce((n, t) => n + minutosTurno(t.hora_entrada, t.hora_salida), 0) / 60);
  return r2((contratoSemanal || 40) / 5);
}

/** La bolsa de una persona: movimientos con fecha y horas, saldo hasta hoy y lo ya planificado. */
export async function bolsaDe(db, { nombre, ahora = Date.now() }) {
  await prepararBolsa(db);
  const hoy = fechaMadrid(ahora);
  const emp = (await db.execute({ sql: 'SELECT nombre, centro FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', args: [nombre] })).rows[0];
  const quien = emp?.nombre || nombre;
  const ini = (await db.execute({ sql: 'SELECT * FROM festivos_bolsa_inicio WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', args: [quien] })).rows[0];
  const inicio = ini?.inicio || INICIO_POR_DEFECTO;
  const ficha = (await db.execute({ sql: 'SELECT horas_contrato FROM horario_fichas WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', args: [quien] })).rows[0];
  const movimientos = [];
  if (ini && Number(ini.saldo_inicial_h)) {
    movimientos.push({ fecha: inicio, tipo: 'inicial', horas: Number(ini.saldo_inicial_h), detalle: ini.nota || 'Saldo de partida' });
  }

  // Festivos trabajados: el turno entero que empieza ese día (ver registroDeJornada).
  const festivos = emp?.centro ? await festivosDelCentro(db, emp.centro, inicio, hoy) : [];
  if (festivos.length) {
    const reg = await registroDeJornada(db, { empleado: quien, desde: festivos[0].fecha, hasta: festivos.at(-1).fecha });
    for (const f of festivos) {
      const d = reg.dias.find((x) => x.fecha === f.fecha);
      if (!d) continue;
      if (d.minutos) movimientos.push({ fecha: f.fecha, tipo: 'festivo', horas: r2(d.minutos / 60), detalle: `${f.nombre}: ${d.tramos.map((t) => `${t.entrada}–${t.salida}`).join(', ')}` });
      if (d.sin_cerrar) movimientos.push({ fecha: f.fecha, tipo: 'aviso', horas: 0, detalle: `${f.nombre}: hay un turno sin cerrar que no suma. Arréglalo y se sumará solo.` });
    }
  }

  // A mano: compensaciones de unas horas y ajustes.
  for (const m of (await db.execute({
    sql: 'SELECT id, fecha, horas, tipo, nota FROM festivos_movimientos WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) ORDER BY id', args: [quien],
  })).rows) {
    movimientos.push({ id: Number(m.id), fecha: m.fecha, tipo: m.tipo, horas: Number(m.horas), detalle: m.nota || (m.tipo === 'parcial' ? 'Compensación de unas horas' : 'Ajuste') });
  }

  // Días de compensación (ausencias): los que ya han pasado gastan; los que vienen, están planificados.
  for (const a of (await db.execute({
    sql: "SELECT id, desde, hasta, horas_dia FROM horario_ausencias WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND tipo = 'compensacion' AND (hasta = '' OR hasta >= ?) ORDER BY desde",
    args: [quien, inicio],
  })).rows) {
    const fin = a.hasta || HASTA_ABIERTA;
    for (let f = a.desde > inicio ? a.desde : inicio; f <= fin && f <= sumar(hoy, 400); f = sumar(f, 1)) {
      const horas = await horasDeUnDia(db, quien, f, a.horas_dia, Number(ficha?.horas_contrato || 0));
      movimientos.push({ fecha: f, tipo: 'compensacion', horas: -horas, detalle: 'Día de compensación', ausencia: Number(a.id), planificado: f > hoy });
    }
  }

  movimientos.sort((x, y) => x.fecha.localeCompare(y.fecha));
  const hechos = movimientos.filter((m) => m.fecha <= hoy);
  const saldo = r2(hechos.reduce((n, m) => n + m.horas, 0));
  const planificado = r2(-movimientos.filter((m) => m.fecha > hoy).reduce((n, m) => n + m.horas, 0));
  return {
    nombre: quien, centro: emp?.centro || '', inicio, saldo_inicial_h: Number(ini?.saldo_inicial_h || 0),
    generado_h: r2(movimientos.filter((m) => m.tipo === 'festivo').reduce((n, m) => n + m.horas, 0)),
    consumido_h: r2(-hechos.filter((m) => m.horas < 0).reduce((n, m) => n + m.horas, 0)),
    saldo_h: saldo, planificado_h: planificado, saldo_tras_planificado_h: r2(saldo - planificado),
    horas_dia_contrato: r2((Number(ficha?.horas_contrato) || 40) / 5),
    movimientos,
  };
}

/** Lista del local: la bolsa de cada uno, resumida. */
export async function bolsasDelCentro(db, centro, ahora = Date.now()) {
  const gente = (await db.execute({ sql: 'SELECT nombre FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) ORDER BY nombre', args: [centro] })).rows;
  const personas = [];
  for (const e of gente) {
    const b = await bolsaDe(db, { nombre: e.nombre, ahora });
    const { movimientos, ...resto } = b;
    personas.push({ ...resto, festivos_trabajados: movimientos.filter((m) => m.tipo === 'festivo').length, avisos: movimientos.filter((m) => m.tipo === 'aviso').length });
  }
  return { centro, personas: personas.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')) };
}

export async function guardarInicio(db, b, req, ahora = Date.now()) {
  await prepararBolsa(db);
  if (!b.empleado || !/^\d{4}-\d{2}-\d{2}$/.test(b.inicio || '')) return [400, { error: 'Falta la persona o la fecha de inicio.' }];
  const saldo = Number(b.saldo_inicial_h || 0);
  if (!Number.isFinite(saldo) || Math.abs(saldo) > 2000) return [400, { error: 'Saldo no válido.' }];
  await db.execute({
    sql: `INSERT INTO festivos_bolsa_inicio (empleado, inicio, saldo_inicial_h, nota, actualizado_en) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(empleado) DO UPDATE SET inicio = excluded.inicio, saldo_inicial_h = excluded.saldo_inicial_h,
            nota = excluded.nota, actualizado_en = excluded.actualizado_en`,
    args: [String(b.empleado).trim(), b.inicio, saldo, String(b.nota || '').slice(0, 200), ahora],
  });
  await auditar(db, req || { headers: {} }, { tipo_evento: 'BOLSA_FESTIVOS_INICIO', entidad: 'festivos', empleado: String(b.empleado).trim(), payload: { inicio: b.inicio, saldo_inicial_h: saldo, nota: b.nota || '' } });
  return [200, { ok: true }];
}

export async function apuntarMovimiento(db, b, por, req, ahora = Date.now()) {
  await prepararBolsa(db);
  const horas = Number(b.horas);
  if (!b.empleado || !/^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '') || !Number.isFinite(horas) || !horas || Math.abs(horas) > 200) {
    return [400, { error: 'Falta la persona, la fecha o las horas.' }];
  }
  const tipo = b.tipo === 'parcial' ? 'parcial' : 'ajuste';
  // Una compensación de unas horas siempre resta.
  const valor = tipo === 'parcial' ? -Math.abs(horas) : horas;
  const r = await db.execute({
    sql: 'INSERT INTO festivos_movimientos (empleado, fecha, horas, tipo, nota, creado_en, creado_por) VALUES (?, ?, ?, ?, ?, ?, ?)',
    args: [String(b.empleado).trim(), b.fecha, valor, tipo, String(b.nota || '').slice(0, 200), ahora, por || ''],
  });
  await auditar(db, req || { headers: {} }, { tipo_evento: 'BOLSA_FESTIVOS_MOVIMIENTO', entidad: 'festivos', entidad_id: String(r.lastInsertRowid), empleado: String(b.empleado).trim(), payload: { fecha: b.fecha, horas: valor, tipo, nota: b.nota || '', por } });
  return [201, { id: Number(r.lastInsertRowid) }];
}

export async function borrarMovimiento(db, id, req) {
  await prepararBolsa(db);
  const m = (await db.execute({ sql: 'SELECT * FROM festivos_movimientos WHERE id = ?', args: [Number(id) || 0] })).rows[0];
  if (!m) return [404, { error: 'Ese movimiento no existe.' }];
  await db.execute({ sql: 'DELETE FROM festivos_movimientos WHERE id = ?', args: [m.id] });
  await auditar(db, req || { headers: {} }, { tipo_evento: 'BOLSA_FESTIVOS_BORRADO', entidad: 'festivos', entidad_id: String(m.id), empleado: m.empleado, payload: { ...m } });
  return [200, { ok: true }];
}

/** Al apuntar días de compensación: ¿le llega el saldo? */
export async function avisoSaldoCompensacion(db, { empleado }, ahora = Date.now()) {
  const b = await bolsaDe(db, { nombre: empleado, ahora });
  // La ausencia ya está guardada: su consumo ya está en la bolsa.
  if (b.saldo_tras_planificado_h >= 0) return [];
  return [`Con esto no le llega la bolsa de festivos: se queda en ${String(b.saldo_tras_planificado_h).replace('.', ',')} h.`];
}
