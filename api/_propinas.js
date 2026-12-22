/**
 * Reparto de propinas (gerencia, 8 dic 2026).
 *
 * Cada día 25 se reparte lo del periodo que acaba de terminar: del 25 del mes
 * anterior al 24 de este. Se suma lo de tarjeta y lo de efectivo, y se reparte
 * entre todos los que tienen horas en el horario VALIDADO del local, en
 * proporción a esas horas (como «Horas para nóminas»). No cuentan los turnos de
 * los días de baja, vacaciones o ausencia apuntados en la app. Si gerencia ha
 * decidido un día a mano («no vino», «cuenta lo fichado»), vale lo decidido.
 *
 * El encargado mete lo de tarjeta y efectivo y lo envía («propuesto»); gerencia
 * lo revisa, puede ajustarlo, y lo valida (cierra).
 *
 * Al cerrarlo queda fijo (horas e importes guardados): si luego cambia el
 * horario, el reparto no se mueve salvo que gerencia lo reabra. Cada persona ve
 * su parte en «Mis horas», y solo la suya.
 */
import { auditar } from './_tareas-lib.js';
import { avisarPersona, avisarGerencia } from './_avisos.js';
import { fechaMadrid } from './_reloj.js';
import { ajustesEntre } from './_horas-contadas.js';

const HASTA_ABIERTA = '9999-12-31';
const norm = (s) => String(s || '').trim().toLowerCase();
const r2 = (x) => Math.round(x * 100) / 100;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
  'septiembre', 'octubre', 'noviembre', 'diciembre'];

export async function prepararPropinas(db) {
  await db.execute(`CREATE TABLE IF NOT EXISTS propinas_repartos (
    id INTEGER PRIMARY KEY AUTOINCREMENT, centro TEXT NOT NULL, periodo TEXT NOT NULL,
    desde TEXT NOT NULL, hasta TEXT NOT NULL,
    tarjeta_cent INTEGER NOT NULL DEFAULT 0, efectivo_cent INTEGER NOT NULL DEFAULT 0,
    estado TEXT NOT NULL DEFAULT 'abierto', nota TEXT NOT NULL DEFAULT '',
    cerrado_en INTEGER, cerrado_por TEXT NOT NULL DEFAULT '',
    UNIQUE (centro, periodo))`);
  await db.execute(`CREATE TABLE IF NOT EXISTS propinas_lineas (
    reparto_id INTEGER NOT NULL, empleado TEXT NOT NULL, minutos INTEGER NOT NULL, importe_cent INTEGER NOT NULL,
    PRIMARY KEY (reparto_id, empleado))`);
  for (const c of ["propuesto_por TEXT NOT NULL DEFAULT ''", 'propuesto_en INTEGER']) {
    try { await db.execute(`ALTER TABLE propinas_repartos ADD COLUMN ${c}`); } catch { /* ya está */ }
  }
}

const dado = (v) => v !== undefined && v !== null && String(v).trim() !== '';
const eur = (c) => `${(c / 100).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/** '2026-12' → del 25 de noviembre al 24 de diciembre. */
export function periodoDePropinas(periodo) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periodo || ''));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) throw new Error('Periodo no válido (AAAA-MM)');
  const y = Number(m[1]), mes = Number(m[2]);
  const antes = new Date(Date.UTC(y, mes - 2, 25)).toISOString().slice(0, 10);
  return { periodo, desde: antes, hasta: `${periodo}-24` };
}

/** El periodo que toca ver hoy: el que acaba el 24 de este mes (en curso hasta el 24; recién cerrado del 25 en adelante). */
export function periodoDeHoy(ahora = Date.now()) {
  return fechaMadrid(ahora).slice(0, 7);
}

export function nombrePeriodo({ desde, hasta }) {
  const f = (x) => `${Number(x.slice(8, 10))} ${MESES[Number(x.slice(5, 7)) - 1].slice(0, 3)}`;
  return `${f(desde)} – ${f(hasta)} ${hasta.slice(0, 4)}`;
}

/** «12,50», «12.5», 12.5 → 1250 céntimos. null si no vale. */
export function aCentimos(v) {
  if (v === undefined || v === null || String(v).trim() === '') return 0;
  const t = String(v).trim().replace(/\s|€/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const c = Math.round(Number(t) * 100);
  return c <= 100_000_000 ? c : null;
}

/**
 * Reparte `totalCent` en proporción a los minutos, al céntimo, y que la suma
 * cuadre: se redondea hacia abajo y los céntimos que sobran van a quien más
 * decimales perdió (a igualdad, a quien más horas tiene).
 */
export function repartir(totalCent, personas) {
  const minutos = personas.reduce((n, p) => n + p.minutos, 0);
  if (!minutos) return personas.map((p) => ({ ...p, importe_cent: 0 }));
  const filas = personas.map((p, i) => {
    const exacto = (totalCent * p.minutos) / minutos;
    return { ...p, i, importe_cent: Math.floor(exacto), resto: exacto - Math.floor(exacto) };
  });
  let sobran = totalCent - filas.reduce((n, f) => n + f.importe_cent, 0);
  for (const f of [...filas].sort((a, b) => b.resto - a.resto || b.minutos - a.minutos || a.i - b.i)) {
    if (sobran <= 0) break;
    f.importe_cent++; sobran--;
  }
  return filas.map(({ i, resto, ...f }) => f);
}

function minutosDeHorario(h) {
  const [he, me] = String(h.hora_entrada).slice(0, 5).split(':').map(Number);
  const [hs, ms] = String(h.hora_salida).slice(0, 5).split(':').map(Number);
  let m = (hs * 60 + ms) - (he * 60 + me);
  if (m <= 0) m += 24 * 60;   // turno que acaba pasada la medianoche: cuenta entero en su día
  return m;
}

/** Minutos de horario validado por persona en [desde, hasta], sin los días de ausencia. */
export async function horasDePropinas(db, { centro, desde, hasta }) {
  const h = (await db.execute({
    sql: `SELECT empleado, fecha, hora_entrada, hora_salida, estado FROM horarios
          WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha <= ?`,
    args: [centro, desde, hasta],
  })).rows;
  const ausencias = new Map();
  for (const a of (await db.execute({
    sql: "SELECT empleado, desde, hasta FROM horario_ausencias WHERE desde <= ? AND (hasta = '' OR hasta >= ?)",
    args: [hasta, desde],
  })).rows) {
    const k = norm(a.empleado);
    if (!ausencias.has(k)) ausencias.set(k, []);
    ausencias.get(k).push({ desde: a.desde, hasta: a.hasta || HASTA_ABIERTA });
  }
  const ausente = (emp, fecha) => (ausencias.get(norm(emp)) || []).some((a) => a.desde <= fecha && fecha <= a.hasta);
  const decididos = new Map((await ajustesEntre(db, desde, hasta)).filter((a) => a.minutos !== null).map((a) => [`${norm(a.empleado)}|${a.fecha}`, a]));
  const porPersona = new Map();
  const sumar = (empleado, minutos) => {
    const k = norm(empleado);
    if (!porPersona.has(k)) porPersona.set(k, { empleado: String(empleado).trim(), minutos: 0 });
    porPersona.get(k).minutos += minutos;
  };
  let sinValidar = 0;
  for (const x of h) {
    const estado = norm(x.estado);
    if (estado === 'rechazado') continue;
    if (ausente(x.empleado, x.fecha)) continue;
    if (estado !== 'validado') { sinValidar++; continue; }
    if (!decididos.has(`${norm(x.empleado)}|${x.fecha}`)) sumar(x.empleado, minutosDeHorario(x));
  }
  for (const a of decididos.values()) if (norm(a.centro) === norm(centro)) sumar(a.empleado, a.minutos);
  const personas = [...porPersona.values()].filter((p) => p.minutos > 0)
    .sort((a, b) => a.empleado.localeCompare(b.empleado, 'es'));
  return { personas, sinValidar };
}

async function guardado(db, centro, periodo) {
  return (await db.execute({
    sql: 'SELECT * FROM propinas_repartos WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND periodo = ?', args: [centro, periodo],
  })).rows[0] || null;
}

const conPorcentaje = (filas) => {
  const total = filas.reduce((n, f) => n + f.minutos, 0);
  return filas.map((f) => ({
    empleado: f.empleado, horas: r2(f.minutos / 60),
    porcentaje: total ? Math.round((f.minutos / total) * 1000) / 10 : 0,
    importe: f.importe_cent / 100,
  }));
};

/** Lo que ve gerencia: si está cerrado, lo guardado; si no, el cálculo con el horario de ahora. */
export async function verReparto(db, { centro, periodo, tarjeta, efectivo, ahora = Date.now() }) {
  await prepararPropinas(db);
  const p = periodoDePropinas(periodo);
  const g = await guardado(db, centro, periodo);
  const hoy = fechaMadrid(ahora);
  const base = { ...p, centro, nombre: nombrePeriodo(p), terminado: hoy > p.hasta };
  if (g && g.estado === 'cerrado') {
    const lineas = (await db.execute({
      sql: 'SELECT empleado, minutos, importe_cent FROM propinas_lineas WHERE reparto_id = ? ORDER BY empleado', args: [g.id],
    })).rows.map((l) => ({ empleado: l.empleado, minutos: Number(l.minutos), importe_cent: Number(l.importe_cent) }));
    return {
      ...base, estado: 'cerrado', tarjeta: Number(g.tarjeta_cent) / 100, efectivo: Number(g.efectivo_cent) / 100,
      total: (Number(g.tarjeta_cent) + Number(g.efectivo_cent)) / 100, nota: g.nota,
      cerrado_en: Number(g.cerrado_en), cerrado_por: g.cerrado_por, sin_validar: 0, personas: conPorcentaje(lineas),
    };
  }
  const tecleado = dado(tarjeta) || dado(efectivo);
  const tc = tecleado ? aCentimos(tarjeta) : Number(g?.tarjeta_cent || 0);
  const ec = tecleado ? aCentimos(efectivo) : Number(g?.efectivo_cent || 0);
  if (tc === null || ec === null) throw new Error('Importe no válido');
  const { personas, sinValidar } = await horasDePropinas(db, { centro, desde: p.desde, hasta: p.hasta });
  const propuesto = g?.estado === 'propuesto';
  return {
    ...base, estado: propuesto ? 'propuesto' : 'abierto', tarjeta: tc / 100, efectivo: ec / 100, total: (tc + ec) / 100, nota: g?.nota || '',
    propuesta: propuesto ? {
      tarjeta: Number(g.tarjeta_cent) / 100, efectivo: Number(g.efectivo_cent) / 100, nota: g.nota,
      por: g.propuesto_por, en: Number(g.propuesto_en),
    } : null,
    sin_validar: sinValidar, personas: conPorcentaje(repartir(tc + ec, personas)),
  };
}

export async function cerrarReparto(db, { centro, periodo, tarjeta, efectivo, nota = '' }, por, req, deps = {}, ahora = Date.now()) {
  await prepararPropinas(db);
  let p;
  try { p = periodoDePropinas(periodo); } catch (e) { return [400, { error: e.message }]; }
  if (!centro) return [400, { error: 'Falta el local' }];
  if (fechaMadrid(ahora) <= p.hasta) {
    return [409, { error: `Este periodo acaba el ${Number(p.hasta.slice(8, 10))}/${Number(p.hasta.slice(5, 7))}: se puede cerrar a partir del día 25.` }];
  }
  const g = await guardado(db, centro, periodo);
  if (g?.estado === 'cerrado') return [409, { error: 'Ese reparto ya está cerrado. Reábrelo para cambiarlo.' }];
  const usarPropuesta = g?.estado === 'propuesto' && !dado(tarjeta) && !dado(efectivo);
  const tc = usarPropuesta ? Number(g.tarjeta_cent) : aCentimos(tarjeta);
  const ec = usarPropuesta ? Number(g.efectivo_cent) : aCentimos(efectivo);
  if (usarPropuesta && !dado(nota)) nota = g.nota;
  if (tc === null || ec === null) return [400, { error: 'Importe no válido.' }];
  if (tc + ec <= 0) return [400, { error: 'Pon lo que se ha hecho de propina (tarjeta y efectivo).' }];
  const { personas } = await horasDePropinas(db, { centro, desde: p.desde, hasta: p.hasta });
  if (!personas.length) return [400, { error: 'No hay horas de horario validado en ese periodo.' }];
  const lineas = repartir(tc + ec, personas);

  // Todo o nada: si falla una línea no puede quedar un reparto cerrado al que le falta gente.
  const esteReparto = '(SELECT id FROM propinas_repartos WHERE centro = ? AND periodo = ?)';
  await db.batch([
    {
      sql: `INSERT INTO propinas_repartos (centro, periodo, desde, hasta, tarjeta_cent, efectivo_cent, estado, nota, cerrado_en, cerrado_por)
            VALUES (?, ?, ?, ?, ?, ?, 'cerrado', ?, ?, ?)
            ON CONFLICT(centro, periodo) DO UPDATE SET tarjeta_cent = excluded.tarjeta_cent, efectivo_cent = excluded.efectivo_cent,
              estado = 'cerrado', nota = excluded.nota, cerrado_en = excluded.cerrado_en, cerrado_por = excluded.cerrado_por,
              desde = excluded.desde, hasta = excluded.hasta`,
      args: [centro, periodo, p.desde, p.hasta, tc, ec, String(nota || '').slice(0, 200), ahora, por || ''],
    },
    { sql: `DELETE FROM propinas_lineas WHERE reparto_id = ${esteReparto}`, args: [centro, periodo] },
    ...lineas.map((l) => ({
      sql: `INSERT INTO propinas_lineas (reparto_id, empleado, minutos, importe_cent) VALUES (${esteReparto}, ?, ?, ?)`,
      args: [centro, periodo, l.empleado, l.minutos, l.importe_cent],
    })),
  ], 'write');
  const id = (await guardado(db, centro, periodo)).id;
  await auditar(db, req || { headers: {} }, {
    tipo_evento: 'PROPINAS_CERRADAS', entidad: 'propinas', entidad_id: String(id), centro,
    payload: {
      periodo, tarjeta_cent: tc, efectivo_cent: ec, lineas, por,
      propuesta: g?.estado === 'propuesto' ? { por: g.propuesto_por, tarjeta_cent: Number(g.tarjeta_cent), efectivo_cent: Number(g.efectivo_cent) } : null,
    },
  });
  const nombre = nombrePeriodo(p);
  for (const l of lineas) {
    await avisarPersona(db, l.empleado, {
      titulo: 'Reparto de propinas', cuerpo: `Ya está el reparto de propinas (${nombre}). Mira tu parte en «Mis horas».`, url: '/mis-horas.html',
    }, `propinas|${centro}|${periodo}|${l.empleado}|${ahora}`, deps);
  }
  return [200, { ok: true }];
}

/** El encargado (o gerencia) mete lo de tarjeta y efectivo y lo envía a gerencia para validar. */
export async function proponerReparto(db, { centro, periodo, tarjeta, efectivo, nota = '' }, por, req, deps = {}, ahora = Date.now()) {
  await prepararPropinas(db);
  let p;
  try { p = periodoDePropinas(periodo); } catch (e) { return [400, { error: e.message }]; }
  if (!centro) return [400, { error: 'Falta el local' }];
  if (fechaMadrid(ahora) <= p.hasta) {
    return [409, { error: `Este periodo acaba el ${Number(p.hasta.slice(8, 10))}/${Number(p.hasta.slice(5, 7))}: se envía a partir del día 25.` }];
  }
  const g = await guardado(db, centro, periodo);
  if (g?.estado === 'cerrado') return [409, { error: 'Gerencia ya lo ha validado. Si hay que cambiar algo, díselo.' }];
  const tc = aCentimos(tarjeta), ec = aCentimos(efectivo);
  if (tc === null || ec === null) return [400, { error: 'Importe no válido.' }];
  if (tc + ec <= 0) return [400, { error: 'Pon lo que se ha hecho de propina (tarjeta y efectivo).' }];
  await db.execute({
    sql: `INSERT INTO propinas_repartos (centro, periodo, desde, hasta, tarjeta_cent, efectivo_cent, estado, nota, propuesto_por, propuesto_en)
          VALUES (?, ?, ?, ?, ?, ?, 'propuesto', ?, ?, ?)
          ON CONFLICT(centro, periodo) DO UPDATE SET tarjeta_cent = excluded.tarjeta_cent, efectivo_cent = excluded.efectivo_cent,
            estado = 'propuesto', nota = excluded.nota, propuesto_por = excluded.propuesto_por, propuesto_en = excluded.propuesto_en`,
    args: [centro, periodo, p.desde, p.hasta, tc, ec, String(nota || '').slice(0, 200), por || '', ahora],
  });
  const id = (await guardado(db, centro, periodo)).id;
  await auditar(db, req || { headers: {} }, {
    tipo_evento: 'PROPINAS_PROPUESTAS', entidad: 'propinas', entidad_id: String(id), centro,
    payload: { periodo, tarjeta_cent: tc, efectivo_cent: ec, nota, por },
  });
  if (por !== 'gerencia') {
    await avisarGerencia(db, {
      nivel: 'momento', tipo: 'propinas_por_validar', centro,
      titulo: `Propinas de ${nombrePeriodo(p)} por validar`,
      texto: `${eur(tc + ec)} (tarjeta ${eur(tc)}, efectivo ${eur(ec)}). Revísalo y valídalo.`,
      url: `/propinas.html?centro=${encodeURIComponent(centro)}&periodo=${periodo}`,
      clave: `propinas|${centro}|${periodo}|${ahora}`,
    }, deps);
  }
  return [200, { ok: true }];
}

/** Para «Hoy»: repartos que el encargado ha enviado y gerencia aún no ha validado. */
export async function propinasPorValidar(db) {
  try { await prepararPropinas(db); } catch { return []; }
  return (await db.execute("SELECT * FROM propinas_repartos WHERE estado = 'propuesto' ORDER BY periodo, centro")).rows.map((g) => ({
    centro: g.centro, periodo: g.periodo, nombre: nombrePeriodo(g),
    total: (Number(g.tarjeta_cent) + Number(g.efectivo_cent)) / 100, por: g.propuesto_por,
  }));
}

export async function reabrirReparto(db, { centro, periodo }, por, req) {
  await prepararPropinas(db);
  const g = await guardado(db, centro, periodo);
  if (!g || g.estado !== 'cerrado') return [409, { error: 'Ese reparto no está cerrado.' }];
  await db.execute({ sql: "UPDATE propinas_repartos SET estado = 'abierto', cerrado_en = NULL WHERE id = ?", args: [g.id] });
  await db.execute({ sql: 'DELETE FROM propinas_lineas WHERE reparto_id = ?', args: [g.id] });
  await auditar(db, req || { headers: {} }, {
    tipo_evento: 'PROPINAS_REABIERTAS', entidad: 'propinas', entidad_id: String(g.id), centro, payload: { periodo, por },
  });
  return [200, { ok: true }];
}

/** Para «Mis horas»: los repartos cerrados en los que entra esta persona (los últimos 12), solo su parte. */
export async function propinasDe(db, nombre) {
  try { await prepararPropinas(db); } catch { return []; }
  const filas = (await db.execute({
    sql: `SELECT r.periodo, r.desde, r.hasta, r.tarjeta_cent, r.efectivo_cent, r.id, l.minutos, l.importe_cent
          FROM propinas_lineas l JOIN propinas_repartos r ON r.id = l.reparto_id
          WHERE LOWER(TRIM(l.empleado)) = LOWER(TRIM(?)) AND r.estado = 'cerrado'
          ORDER BY r.periodo DESC LIMIT 12`,
    args: [nombre],
  })).rows;
  const salida = [];
  for (const f of filas) {
    const total = Number((await db.execute({ sql: 'SELECT COALESCE(SUM(minutos), 0) AS m FROM propinas_lineas WHERE reparto_id = ?', args: [f.id] })).rows[0].m);
    salida.push({
      periodo: f.periodo, desde: f.desde, hasta: f.hasta, nombre: nombrePeriodo(f),
      total: (Number(f.tarjeta_cent) + Number(f.efectivo_cent)) / 100,
      horas: r2(Number(f.minutos) / 60), porcentaje: total ? Math.round((Number(f.minutos) / total) * 1000) / 10 : 0,
      importe: Number(f.importe_cent) / 100,
    });
  }
  return salida;
}

/** CSV para gerencia (Excel en español: «;» y coma decimal). */
export function propinasCsv(r) {
  const coma = (x) => String(x).replace('.', ',');
  const celda = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
  const filas = [['Persona', 'Horas', '%', 'Importe (€)'].map(celda).join(';')];
  for (const p of r.personas) filas.push([p.empleado, coma(p.horas), coma(p.porcentaje), coma(p.importe.toFixed(2))].map(celda).join(';'));
  filas.push(['Total', '', '', coma(r.total.toFixed(2))].map(celda).join(';'));
  filas.push(['Tarjeta', '', '', coma(r.tarjeta.toFixed(2))].map(celda).join(';'));
  filas.push(['Efectivo', '', '', coma(r.efectivo.toFixed(2))].map(celda).join(';'));
  return '﻿' + filas.join('\r\n') + '\r\n';
}
