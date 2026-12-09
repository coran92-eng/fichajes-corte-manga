/**
 * Horas que le tocan a alguien en unos días, descontando sus ausencias. La misma regla en el motor
 * (motor/src/horarios/validador.py, horas_objetivo), en Horas para nóminas y en la bolsa por restricciones:
 *  - Vacaciones, baja, y días sin estar de alta: por días naturales (contrato ÷ 7 cada día).
 *  - Compensación de festivo: su jornada, lo mismo que gasta de la bolsa (api/_festivos.js): las horas
 *    puestas a mano o, si no, contrato ÷ 5.
 * Coran, 9 dic 2026: Jacko (40 h) con dos días de compensación salía «por debajo de sus horas» porque
 * cada día de compensación contaba 40 ÷ 7 = 5,7 h en vez de 8.
 */
const norm = (s) => String(s || '').trim().toLowerCase();

/** ¿Es una compensación de festivo? */
export const esCompensacion = (a) => norm(a?.tipo) === 'compensacion';

/** Horas que gasta un día de compensación. */
export function horasDeCompensacion(a, semanal) {
  const h = a?.horas_dia;
  return h !== null && h !== undefined && h !== '' && Number.isFinite(Number(h)) ? Number(h) : Number(semanal || 0) / 5;
}

/**
 * Horas que le tocan con `semanal` de contrato en `dias` días naturales en los que está de alta, menos
 * sus ausencias (cada una con los `dias` que caen dentro). Sin redondear.
 */
export function horasQueTocan(semanal, dias, ausencias = []) {
  let naturales = 0;
  let compensadas = 0;
  for (const a of ausencias) {
    const n = Number(a.dias || 0);
    if (n <= 0) continue;
    if (esCompensacion(a)) compensadas += n * horasDeCompensacion(a, semanal);
    else naturales += n;
  }
  return Math.max(0, Number(semanal || 0) * Math.max(0, dias - naturales) / 7 - compensadas);
}
