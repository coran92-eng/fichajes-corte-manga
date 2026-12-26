/**
 * Avisar a quien aún no ha elegido sus vacaciones (Coran, 26 dic 2026).
 *
 * Los lunes, de 12:00 a 20:00, al móvil de cada persona a la que le queden días por elegir:
 *  - en noviembre y diciembre, cada lunes, los del año que viene;
 *  - el resto del año, el primer lunes de cada mes, los de este año.
 * No se avisa a quien está de baja. Cada aviso queda apuntado en el registro (a quién, cuándo, cuántos
 * días le quedaban y si le llegó al móvil). Gerencia ve en Vacaciones quién falta y cuántas veces se le ha avisado.
 */
import { fechaMadrid } from './_reloj.js';
import { avisarPersona } from './_avisos.js';
import { auditar } from './_tareas-lib.js';
import { vacacionesDe } from './_vacaciones.js';
import { conCambios, pendientesEn, prepararPedidas } from './_vacaciones-equipo.js';

/** La app no tiene apuntadas las vacaciones de 2026 enteras: de ese año no se dice nada. */
const PRIMER_ANIO = 2027;
const EVENTO = 'VACACIONES_SIN_ELEGIR';
const norm = (s) => String(s || '').trim().toLowerCase();
const horaMadrid = (ms) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms)));
const esLunes = (f) => new Date(`${f}T12:00:00Z`).getUTCDay() === 1;
const filas = async (db, sql, args = []) => (await db.execute({ sql, args })).rows;
const dias = (n) => `${String(n).replace('.', ',')} ${n === 1 ? 'día' : 'días'}`;

/** El año que toca elegir: desde noviembre, el que viene. Antes de 2027, ninguno. */
export function anioPorElegir(hoy) {
  const anio = Number(hoy.slice(0, 4)) + (hoy.slice(5, 7) >= '11' ? 1 : 0);
  return anio >= PRIMER_ANIO ? anio : null;
}

/** ¿Toca avisar hoy? Lunes; de enero a octubre, solo el primero del mes. */
export const tocaAvisar = (hoy) => esLunes(hoy) && (hoy.slice(5, 7) >= '11' || Number(hoy.slice(8, 10)) <= 7);

/** Con ficha en activo y horas de contrato, y sin estar de baja. */
async function equipo(db, centro, hoy) {
  const gente = await filas(db, `SELECT e.nombre, f.baja FROM horario_fichas f JOIN empleados e ON LOWER(TRIM(e.nombre)) = LOWER(TRIM(f.empleado))
    WHERE LOWER(TRIM(COALESCE(e.centro, ''))) = LOWER(TRIM(?)) AND f.activo = 1 AND f.horas_contrato > 0 ORDER BY e.nombre`, [centro]);
  const deBaja = new Set((await filas(db, "SELECT empleado FROM horario_ausencias WHERE tipo = 'baja' AND desde <= ? AND (hasta = '' OR hasta >= ?)", [hoy, hoy]))
    .map((a) => norm(a.empleado)));
  return gente.filter((g) => !(g.baja && g.baja < hoy) && !deBaja.has(norm(g.nombre))).map((g) => g.nombre);
}

/** A quién le quedan días por elegir en ese local, y cuántas veces se le ha avisado. */
export async function sinElegirVacaciones(db, centro, ahora = Date.now()) {
  const hoy = fechaMadrid(ahora);
  const anio = anioPorElegir(hoy);
  if (!anio) return { anio: null, personas: [] };
  const nombres = await equipo(db, centro, hoy);
  if (!nombres.length) return { anio, personas: [] };
  // Lo que ya ha pedido y espera respuesta cuenta como elegido.
  await prepararPedidas(db);
  const v = await vacacionesDe(db, { nombres, anio, ahora, cambio: conCambios(await pendientesEn(db, centro)) });
  const avisos = new Map();
  for (const e of await filas(db, 'SELECT empleado, ts_servidor, payload FROM evento_auditoria WHERE tipo_evento = ? ORDER BY ts_servidor', [EVENTO])) {
    let p = {};
    try { p = JSON.parse(e.payload || '{}'); } catch { /* sin detalle */ }
    if (p.anio !== anio) continue;
    const a = avisos.get(norm(e.empleado)) || { veces: 0 };
    avisos.set(norm(e.empleado), { veces: a.veces + 1, ultimo: p.dia || fechaMadrid(Number(e.ts_servidor)), llego: !!p.llego });
  }
  return {
    anio,
    personas: nombres.filter((n) => v.get(n).quedan > 0)
      .map((n) => ({ nombre: n, quedan: v.get(n).quedan, veces: 0, ultimo: '', llego: false, ...avisos.get(norm(n)) })),
  };
}

/** Lo llama el reloj cada pocos minutos: solo trabaja una vez, el lunes que toca. */
export async function avisarSinElegir(db, ahora = Date.now(), deps = {}) {
  const hoy = fechaMadrid(ahora);
  const hora = horaMadrid(ahora);
  if (!tocaAvisar(hoy) || hora < 12 || hora >= 20) return { avisados: 0 };
  const clave = 'vacaciones_avisado';
  if ((await filas(db, 'SELECT valor FROM horario_config WHERE clave = ?', [clave]))[0]?.valor === hoy) return { avisados: 0 };
  let avisados = 0;
  for (const { centro } of await filas(db, "SELECT DISTINCT TRIM(centro) AS centro FROM horario_semanas WHERE TRIM(centro) <> ''")) {
    const { anio, personas } = await sinElegirVacaciones(db, centro, ahora);
    for (const p of personas) {
      const r = await avisarPersona(db, p.nombre, {
        titulo: `Te ${p.quedan === 1 ? 'queda' : 'quedan'} ${dias(p.quedan)} de vacaciones de ${anio} por elegir`,
        cuerpo: 'Entra en «Mi semana» → «Mis vacaciones» y coge tus semanas. Se las queda quien las pide primero.',
        url: '/mis-vacaciones.html',
      }, `vacaciones-elige|${norm(p.nombre)}|${hoy}`, deps);
      if (r?.repetido) continue;
      avisados++;
      await auditar(db, { headers: {} }, { tipo_evento: EVENTO, entidad: 'vacaciones', empleado: p.nombre, centro, payload: { anio, quedan: p.quedan, dia: hoy, llego: Number(r?.enviados || 0) > 0 } });
    }
  }
  await db.execute({ sql: 'INSERT INTO horario_config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor', args: [clave, hoy] });
  return { avisados };
}
