/**
 * Las tareas le tocan a quien ocupa ese puesto en el horario a esa hora (Coran, 9 dic 2026):
 * las de sala, a quien esté en sala durante la ventana de la tarea; las de cocina, a cocina…
 * Cuenta el cambio de puesto a mitad de turno (rol_primera → rol_segunda a la hora_cambio).
 *
 * Puestos que el horario no suele tener:
 *  - Barra: si nadie está en barra, a quien esté en sala.
 *  - Limpieza: si nadie está en limpieza, a quien esté trabajando a esa hora (quien cierra).
 *  - Encargado: si nadie tiene el puesto de encargado en el horario, a quien sea encargado
 *    en su ficha y esté trabajando a esa hora.
 * Sin horario ese día, `asignacion: 'sin_horario'`: la app sigue con el puesto fijo de la ficha.
 */
import { msDeMadrid } from './_reloj.js';

const HORA = 3_600_000;
const norm = (s) => String(s || '').trim().toLowerCase();
const PUESTOS = {
  sala: ['SALA'], cocina: ['COCINA'], barra: ['BARRA'], limpieza: ['LIMPIEZA'],
  encargado: ['ENCARGADO', 'SALA'], mixto: ['SALA', 'COCINA'], extra: ['SALA'],
};
const valida = (h) => /^\d{1,2}:\d{2}/.test(String(h || ''));

export async function asignarPorPuesto(db, centro, fecha, tareas) {
  const turnos = (await db.execute({
    sql: `SELECT empleado, hora_entrada, hora_salida, rol_primera, hora_cambio, rol_segunda FROM horarios
          WHERE fecha = ? AND LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))
            AND LOWER(TRIM(COALESCE(estado,''))) <> 'rechazado'`,
    args: [fecha, centro],
  })).rows.filter((h) => valida(h.hora_entrada) && valida(h.hora_salida));
  if (!turnos.length) return tareas.map((t) => ({ ...t, responsables: [], asignacion: 'sin_horario' }));

  let fijos = {};
  try {
    fijos = Object.fromEntries((await db.execute('SELECT nombre, rol FROM empleados')).rows.map((e) => [norm(e.nombre), norm(e.rol)]));
  } catch { /* sin tabla de empleados */ }

  // Tramos de puesto: [ini, fin) en ms, con el puesto que se ocupa.
  const tramos = [];
  for (const h of turnos) {
    const nombre = String(h.empleado).trim();
    const a = msDeMadrid(fecha, h.hora_entrada);
    let b = msDeMadrid(fecha, h.hora_salida);
    if (b <= a) b += 24 * HORA;
    const rol1 = norm(h.rol_primera) || fijos[norm(nombre)] || 'sala';
    if (valida(h.hora_cambio) && norm(h.rol_segunda)) {
      let c = msDeMadrid(fecha, h.hora_cambio);
      if (c < a) c += 24 * HORA;
      tramos.push({ nombre, rol: rol1, ini: a, fin: c }, { nombre, rol: norm(h.rol_segunda), ini: c, fin: b });
    } else {
      tramos.push({ nombre, rol: rol1, ini: a, fin: b });
    }
  }
  const de = (rol) => PUESTOS[rol] || ['SALA'];

  return tareas.map((t) => {
    const ta = Number(t.ventana_inicio_ts), tb = Number(t.ventana_fin_ts);
    const R = String(t.rol_responsable || '').toUpperCase();
    const solapa = (x) => x.ini < tb && ta < x.fin;
    let quienes = tramos.filter((x) => solapa(x) && de(x.rol).includes(R));
    if (!quienes.length && R === 'BARRA') quienes = tramos.filter((x) => solapa(x) && de(x.rol).includes('SALA'));
    if (!quienes.length && R === 'LIMPIEZA') quienes = tramos.filter(solapa);
    if (!quienes.length && R === 'ENCARGADO') quienes = tramos.filter((x) => solapa(x) && fijos[norm(x.nombre)] === 'encargado');
    const orden = [...quienes].sort((x, y) => x.ini - y.ini || x.nombre.localeCompare(y.nombre));
    const responsables = [...new Set(orden.map((x) => x.nombre))];
    return { ...t, responsables, asignacion: 'horario' };
  });
}
