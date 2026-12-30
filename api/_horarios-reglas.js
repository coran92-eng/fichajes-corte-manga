/**
 * Reglas de las peticiones de los empleados (funciones puras, sin base de datos).
 *
 * Decidido con Coran (diseño del 7 dic 2026):
 * - El día libre se reserva con plaza: el primero que lo pide se lo queda.
 * - Un día libre reservado por semana; el segundo lo pone el generador pegado a este.
 * - Cocina: como mucho 1 por día (ya viene así en las plazas).
 * - Como mucho 1 sábado, domingo o festivo pedido al mes.
 * - Mañana o tarde: sin plazas; es un deseo, no una garantía.
 */

export const TIPOS_PETICION = ['libre', 'manana', 'tarde'];

/**
 * Días que no se pueden pedir libres ningún año: ni el libre de la semana, ni días sueltos de vacaciones, ni
 * compensación (Coran, 30 dic 2026). Dentro de una semana entera de vacaciones, sí. No dependen de que los
 * festivos de ese año estén cargados.
 */
const SIN_LIBRAR = ['12-24', '12-25', '12-31', '01-01'];
export const TEXTO_SIN_LIBRAR = 'El 24, el 25 y el 31 de diciembre y el 1 de enero no se pueden pedir libres.';
export const sinLibrar = (fecha) => SIN_LIBRAR.includes(String(fecha || '').slice(5, 10));
export const TEXTO_SEMANA_ENTERA = 'De vacaciones, solo dentro de una semana entera, de lunes a domingo.';
/** ¿Pide alguno de esos días suelto? No cuentan los que van en una semana entera (de lunes a domingo) de vacaciones. */
export function pideSinLibrar({ tipo, desde, hasta }) {
  for (let f = desde; f <= hasta; f = sumarDiasIso(f, 1)) {
    if (!sinLibrar(f)) continue;
    const lunes = sumarDiasIso(f, -((new Date(`${f}T12:00:00Z`).getUTCDay() + 6) % 7));
    if (tipo !== 'vacaciones' || lunes < desde || sumarDiasIso(lunes, 6) > hasta) return true;
  }
  return false;
}

/** Plaza de cocina solo para quien es solo de cocina; los demás (sala y polivalentes), sala. */
export function areaDePlaza(ficha) {
  const areas = String(ficha?.areas || '').split(',').map((a) => a.trim()).filter(Boolean);
  return areas.length === 1 && areas[0] === 'cocina' ? 'cocina' : 'sala';
}

export function sumarDiasIso(fecha, dias) {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

export function esFinDeSemana(fecha) {
  const dia = new Date(`${fecha}T12:00:00Z`).getUTCDay();
  return dia === 0 || dia === 6;
}

function cubre(ausencia, fecha) {
  return ausencia.desde <= fecha && (!ausencia.hasta || fecha <= ausencia.hasta);
}

/**
 * ¿Se puede hacer esta petición? Devuelve { ok: true } o { ok: false, motivo } con el texto que verá
 * el empleado.
 */
export function comprobarPeticion({
  tipo, fecha, ficha, semana, ahora, misPeticiones = [], ocupadasDia = 0, plazasDia = 0,
  festivos = [], ausencias = [], peticionesMes = [],
}) {
  const no = (motivo) => ({ ok: false, motivo });
  if (!TIPOS_PETICION.includes(tipo)) return no('Tipo de petición no válido.');
  if (!semana || semana.estado !== 'abierta' || ahora < semana.abre_en || ahora >= semana.cierra_en) {
    return no('El plazo para pedir días de esta semana está cerrado.');
  }
  if (!fecha || fecha < semana.lunes || fecha > sumarDiasIso(semana.lunes, 6)) {
    return no('Ese día no es de la semana abierta.');
  }
  if (ausencias.some((a) => cubre(a, fecha))) return no('Ese día ya estás de vacaciones o de baja.');
  if (misPeticiones.some((p) => p.fecha === fecha)) return no('Ya tienes una petición ese día. Quítala antes.');
  if (tipo !== 'libre') return { ok: true };
  if (sinLibrar(fecha)) return no(TEXTO_SIN_LIBRAR);

  if (misPeticiones.some((p) => p.tipo === 'libre')) {
    return no('Ya tienes un día libre pedido esta semana. El segundo lo pone el horario pegado a ese.');
  }
  if (ocupadasDia >= plazasDia) return no('No quedan plazas ese día.');
  const festivo = new Set(festivos);
  const cuenta = (f) => esFinDeSemana(f) || festivo.has(f);
  if (cuenta(fecha)) {
    const mes = fecha.slice(0, 7);
    if (peticionesMes.some((p) => p.tipo === 'libre' && p.fecha.slice(0, 7) === mes && p.fecha !== fecha && cuenta(p.fecha))) {
      return no('Ya has pedido un sábado, domingo o festivo este mes.');
    }
  }
  return { ok: true };
}
