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

/** Una semana de lunes a domingo gasta como mucho estos días de compensación: los otros dos son su descanso. */
export const DIAS_COMPENSACION_SEMANA = 5;
// Un día es de un solo tipo. La baja gana: los días de vacaciones o de compensación que pisa se le devuelven.
const PRIORIDAD = { baja: 0, compensacion: 1, vacaciones: 2 };
const prioridad = (a) => PRIORIDAD[norm(a.tipo)] ?? 3;
const utc = (f) => Date.parse(`${f}T00:00:00Z`);
const sumar = (f, n) => new Date(utc(f) + n * 86400_000).toISOString().slice(0, 10);
export const lunesDeFecha = (f) => sumar(f, -((new Date(utc(f)).getUTCDay() + 6) % 7));
const cubre = (a, f) => a.desde <= f && f <= (a.hasta || '9999-12-31');

/**
 * La ausencia que vale cada día de [desde, hasta] para UNA persona: Map fecha → ausencia. Aunque haya
 * dos apuntadas encima, el día cuenta una vez. Los días de compensación que pasan de 5 en la semana no
 * gastan nada. Las ausencias deben incluir las de los días desde el lunes de `desde`.
 */
export function ausenciaPorDia(ausencias, desde, hasta) {
  const orden = [...ausencias].sort((a, b) => prioridad(a) - prioridad(b));
  const res = new Map();
  let compensados = 0;
  for (let f = lunesDeFecha(desde); f <= hasta; f = sumar(f, 1)) {
    if (f === lunesDeFecha(f)) compensados = 0;
    let delDia = orden.filter((a) => cubre(a, f));
    if (delDia.length && esCompensacion(delDia[0]) && ++compensados > DIAS_COMPENSACION_SEMANA) {
      delDia = delDia.filter((a) => !esCompensacion(a));
    }
    if (delDia.length && f >= desde) res.set(f, delDia[0]);
  }
  return res;
}

/** Las ausencias con los `dias` que de verdad cuentan en [desde, hasta], para horasQueTocan. */
export function ausenciasContadas(ausencias, desde, hasta) {
  const dias = new Map();
  for (const a of ausenciaPorDia(ausencias, desde, hasta).values()) dias.set(a, (dias.get(a) || 0) + 1);
  return ausencias.map((a) => ({ ...a, dias: dias.get(a) || 0 }));
}
