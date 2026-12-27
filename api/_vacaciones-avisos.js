/**
 * Quién no ha elegido aún sus vacaciones y cuántas veces se le ha avisado (Coran, 26 dic 2026). Los avisos
 * los manda api/_personal-avisos.js según el plazo; cada uno queda apuntado en el registro (a quién,
 * cuándo, cuántos días le quedaban y si le llegó al móvil). No se avisa a quien está de baja.
 */
import { fechaMadrid } from './_reloj.js';
import { vacacionesDe } from './_vacaciones.js';
import { conCambios, pendientesEn, prepararPedidas } from './_vacaciones-equipo.js';

/** La app no tiene apuntadas las vacaciones de 2026 enteras: de ese año no se dice nada. */
const PRIMER_ANIO = 2027;
export const EVENTO_VACACIONES = 'VACACIONES_SIN_ELEGIR';
const norm = (s) => String(s || '').trim().toLowerCase();
const filas = async (db, sql, args = []) => (await db.execute({ sql, args })).rows;

/** El año que toca elegir: desde noviembre, el que viene. Antes de 2027, ninguno. */
export function anioPorElegir(hoy) {
  const anio = Number(hoy.slice(0, 4)) + (hoy.slice(5, 7) >= '11' ? 1 : 0);
  return anio >= PRIMER_ANIO ? anio : null;
}

/** La gente de un local con ficha en activo y horas de contrato; aparte, quien está de baja: a esos no se les avisa. */
export async function equipoDelLocal(db, centro, hoy) {
  const gente = (await filas(db, `SELECT e.nombre, f.baja FROM horario_fichas f JOIN empleados e ON LOWER(TRIM(e.nombre)) = LOWER(TRIM(f.empleado))
    WHERE LOWER(TRIM(COALESCE(e.centro, ''))) = LOWER(TRIM(?)) AND f.activo = 1 AND f.horas_contrato > 0 ORDER BY e.nombre`, [centro]))
    .filter((g) => !(g.baja && g.baja < hoy)).map((g) => g.nombre);
  const mal = new Set((await filas(db, "SELECT empleado FROM horario_ausencias WHERE tipo = 'baja' AND desde <= ? AND (hasta = '' OR hasta >= ?)", [hoy, hoy]))
    .map((a) => norm(a.empleado)));
  return { nombres: gente.filter((n) => !mal.has(norm(n))), de_baja: gente.filter((n) => mal.has(norm(n))) };
}

/** A quién le quedan días por elegir en ese local, y cuántas veces se le ha avisado. `solo`: mirar a una persona. */
export async function sinElegirVacaciones(db, centro, ahora = Date.now(), solo = '') {
  const hoy = fechaMadrid(ahora);
  const anio = anioPorElegir(hoy);
  if (!anio) return { anio: null, personas: [] };
  const nombres = (await equipoDelLocal(db, centro, hoy)).nombres.filter((n) => !solo || norm(n) === norm(solo));
  if (!nombres.length) return { anio, personas: [] };
  // Lo que ya ha pedido y espera respuesta cuenta como elegido.
  await prepararPedidas(db);
  const v = await vacacionesDe(db, { nombres, anio, ahora, cambio: conCambios(await pendientesEn(db, centro)) });
  const avisos = new Map();
  for (const e of await filas(db, 'SELECT empleado, ts_servidor, payload FROM evento_auditoria WHERE tipo_evento = ? ORDER BY ts_servidor', [EVENTO_VACACIONES])) {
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
