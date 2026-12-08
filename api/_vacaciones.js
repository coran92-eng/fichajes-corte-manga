/**
 * Vacaciones y festivos con saldo.
 *
 * Por persona y año:
 *  - Vacaciones: las que tocan (30 días naturales si no se dice otra cosa),
 *    las ya cogidas, las planificadas y las que quedan; y cuántas son semanas
 *    completas de lunes a domingo y cuántas días sueltos (la norma de la casa
 *    es 4 semanas completas y 2 días sueltos).
 *  - Festivos: los trabajados (con fichaje ese día), los previstos (en el
 *    horario), los compensados con días libres, los pagados y los pendientes,
 *    sumando los que venían de años anteriores.
 * Y los días en que coinciden de vacaciones dos personas del mismo local: la
 * norma es que no coincidan, y la compensación de festivos cuenta igual.
 */
import { fechaMadrid } from './_reloj.js';

const DIA = 86400_000;
const HASTA_ABIERTA = '9999-12-31';
const VACACIONES_POR_DEFECTO = 30;
const LIBRA = ['vacaciones', 'compensacion'];
const norm = (s) => String(s || '').trim().toLowerCase();
const utc = (f) => { const [y, m, d] = f.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const sumar = (f, n) => new Date(utc(f) + n * DIA).toISOString().slice(0, 10);
const entre = (a, b) => Math.round((utc(b) - utc(a)) / DIA);
const solape = (a, b, desde, hasta) => { const i = a > desde ? a : desde; const f = b < hasta ? b : hasta; return i > f ? 0 : entre(i, f) + 1; };
const corta = (f) => new Date(`${f}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');

export async function prepararSaldos(db) {
  await db.execute(`CREATE TABLE IF NOT EXISTS horario_saldos (
    empleado TEXT NOT NULL,
    anio INTEGER NOT NULL,
    vacaciones_dias REAL NOT NULL DEFAULT ${VACACIONES_POR_DEFECTO},
    festivos_previos REAL NOT NULL DEFAULT 0,
    festivos_pagados REAL NOT NULL DEFAULT 0,
    actualizado_en INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (empleado, anio)
  )`);
}

export async function guardarSaldo(db, b, ahora = Date.now()) {
  await prepararSaldos(db);
  const anio = Number(b.anio);
  if (!b.empleado || !(anio >= 2020 && anio <= 2100)) return [400, { error: 'Falta la persona o el año.' }];
  const n = (x, def) => (x === undefined || x === null || x === '' ? def : Number(x));
  const vac = n(b.vacaciones_dias, VACACIONES_POR_DEFECTO);
  const previos = n(b.festivos_previos, 0);
  const pagados = n(b.festivos_pagados, 0);
  if (![vac, previos, pagados].every((x) => Number.isFinite(x) && x >= 0 && x <= 400)) return [400, { error: 'Números no válidos.' }];
  await db.execute({
    sql: `INSERT INTO horario_saldos (empleado, anio, vacaciones_dias, festivos_previos, festivos_pagados, actualizado_en) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(empleado, anio) DO UPDATE SET vacaciones_dias = excluded.vacaciones_dias, festivos_previos = excluded.festivos_previos,
            festivos_pagados = excluded.festivos_pagados, actualizado_en = excluded.actualizado_en`,
    args: [String(b.empleado).trim(), anio, vac, previos, pagados, ahora],
  });
  return [200, { ok: true }];
}

async function datosDelAnio(db, anio, nombres) {
  await prepararSaldos(db);
  const ini = `${anio}-01-01`;
  const fin = `${anio}-12-31`;
  const ausencias = (await db.execute({
    sql: "SELECT id, empleado, desde, hasta, tipo FROM horario_ausencias WHERE desde <= ? AND (hasta = '' OR hasta >= ?) ORDER BY desde",
    args: [fin, ini],
  })).rows.filter((a) => !nombres || nombres.has(norm(a.empleado)));
  const festivos = (await db.execute({ sql: 'SELECT fecha, nombre FROM horario_festivos WHERE fecha >= ? AND fecha <= ? ORDER BY fecha', args: [ini, fin] }))
    .rows.map((f) => ({ fecha: f.fecha, nombre: f.nombre || '' }));
  const saldos = new Map((await db.execute({ sql: 'SELECT * FROM horario_saldos WHERE anio = ?', args: [anio] })).rows.map((s) => [norm(s.empleado), s]));
  let fichados = new Set();
  let enHorario = new Set();
  if (festivos.length) {
    const marcas = festivos.map(() => '?').join(',');
    const fs = festivos.map((f) => f.fecha);
    try {
      fichados = new Set((await db.execute({ sql: `SELECT DISTINCT empleado, fecha FROM fichajes WHERE tipo = 'entrada' AND fecha IN (${marcas})`, args: fs }))
        .rows.map((r) => `${norm(r.empleado)}|${r.fecha}`));
    } catch { /* sin fichajes todavía */ }
    enHorario = new Set((await db.execute({ sql: `SELECT DISTINCT empleado, fecha FROM horarios WHERE LOWER(TRIM(estado)) = 'validado' AND fecha IN (${marcas})`, args: fs }))
      .rows.map((r) => `${norm(r.empleado)}|${r.fecha}`));
  }
  return { ini, fin, ausencias, festivos, saldos, fichados, enHorario };
}

function saldoDePersona(nombre, d, hoy) {
  const k = norm(nombre);
  const s = d.saldos.get(k);
  const suyas = d.ausencias.filter((a) => norm(a.empleado) === k).map((a) => ({ ...a, hasta: a.hasta || HASTA_ABIERTA }));
  const hastaHoy = hoy < d.fin ? hoy : d.fin;
  let total = 0, cogidas = 0, semanas = 0;
  for (const a of suyas.filter((x) => x.tipo === 'vacaciones')) {
    const desde = a.desde > d.ini ? a.desde : d.ini;
    const hasta = a.hasta < d.fin ? a.hasta : d.fin;
    if (desde > hasta) continue;
    total += entre(desde, hasta) + 1;
    cogidas += hastaHoy >= d.ini ? solape(desde, hasta, d.ini, hastaHoy) : 0;
    // Semanas completas de lunes a domingo dentro del periodo.
    let lunes = sumar(desde, (8 - new Date(utc(desde)).getUTCDay()) % 7);
    while (sumar(lunes, 6) <= hasta) { semanas++; lunes = sumar(lunes, 7); }
  }
  const tocan = Number(s?.vacaciones_dias ?? VACACIONES_POR_DEFECTO);
  const compensados = suyas.filter((a) => a.tipo === 'compensacion').reduce((n, a) => n + solape(a.desde, a.hasta, d.ini, d.fin), 0);
  const trabajados = d.festivos.filter((f) => f.fecha <= hoy && d.fichados.has(`${k}|${f.fecha}`)).length;
  const previstos = d.festivos.filter((f) => f.fecha > hoy && d.enHorario.has(`${k}|${f.fecha}`)).length;
  const previos = Number(s?.festivos_previos || 0);
  const pagados = Number(s?.festivos_pagados || 0);
  return {
    vacaciones: { tocan, cogidas, planificadas: total - cogidas, quedan: tocan - total, semanas_completas: semanas, sueltos: total - semanas * 7 },
    festivos: { previos, trabajados, previstos, compensados, pagados, pendientes: previos + trabajados - compensados - pagados },
  };
}

/** Días en que libran a la vez dos o más personas (vacaciones o compensación), agrupados en tramos. */
function coincidencias(ausencias, ini, fin) {
  const libres = ausencias.filter((a) => LIBRA.includes(a.tipo)).map((a) => ({ ...a, hasta: a.hasta || HASTA_ABIERTA }));
  const tramos = [];
  let actual = null;
  for (let f = ini; f <= fin; f = sumar(f, 1)) {
    const quien = [...new Set(libres.filter((a) => a.desde <= f && a.hasta >= f).map((a) => a.empleado))].sort((a, b) => a.localeCompare(b, 'es'));
    const clave = quien.length >= 2 ? quien.join('|') : '';
    if (clave && actual && actual.clave === clave && sumar(actual.hasta, 1) === f) actual.hasta = f;
    else if (clave) { actual = { clave, desde: f, hasta: f, personas: quien }; tramos.push(actual); }
    else actual = null;
  }
  return tramos.map(({ desde, hasta, personas }) => ({ desde, hasta, personas }));
}

export async function saldosDelAnio(db, { anio, centro, ahora = Date.now() }) {
  const gente = (await db.execute({ sql: 'SELECT nombre, rol FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) ORDER BY nombre', args: [centro] })).rows;
  const nombres = new Set(gente.map((e) => norm(e.nombre)));
  const d = await datosDelAnio(db, anio, nombres);
  const hoy = fechaMadrid(ahora);
  return {
    anio, centro, hoy, festivos: d.festivos,
    personas: gente.map((e) => ({ nombre: e.nombre, rol: e.rol || '', ...saldoDePersona(e.nombre, d, hoy) }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')),
    ausencias: d.ausencias.map((a) => ({ id: Number(a.id), empleado: a.empleado, desde: a.desde, hasta: a.hasta, tipo: a.tipo })),
    coincidencias: coincidencias(d.ausencias, d.ini, d.fin),
  };
}

/** El saldo de una persona (para «Mis horas»). */
export async function saldoDe(db, { nombre, anio, ahora = Date.now() }) {
  const d = await datosDelAnio(db, anio, new Set([norm(nombre)]));
  return saldoDePersona(nombre, d, fechaMadrid(ahora));
}

/** Al apuntar una ausencia: con quién del mismo local coincide libre esos días. */
export async function coincidenciasCon(db, { empleado, desde, hasta, tipo }) {
  if (!LIBRA.includes(tipo)) return [];
  const yo = (await db.execute({ sql: 'SELECT centro FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', args: [empleado] })).rows[0];
  const companeros = new Set((await db.execute({
    sql: 'SELECT nombre FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND LOWER(TRIM(nombre)) <> LOWER(TRIM(?))', args: [yo?.centro || '', empleado],
  })).rows.map((e) => norm(e.nombre)));
  const fin = hasta || HASTA_ABIERTA;
  const otros = (await db.execute({
    sql: "SELECT empleado, desde, hasta, tipo FROM horario_ausencias WHERE desde <= ? AND (hasta = '' OR hasta >= ?)", args: [fin, desde],
  })).rows.filter((a) => LIBRA.includes(a.tipo) && companeros.has(norm(a.empleado)));
  return otros.map((a) => {
    const i = a.desde > desde ? a.desde : desde;
    const f = (a.hasta || HASTA_ABIERTA) < fin ? (a.hasta || HASTA_ABIERTA) : fin;
    const tramo = f === HASTA_ABIERTA ? `desde el ${corta(i)}` : i === f ? `el ${corta(i)}` : `del ${corta(i)} al ${corta(f)}`;
    return `Coincide con ${a.empleado} ${tramo}.`;
  });
}
