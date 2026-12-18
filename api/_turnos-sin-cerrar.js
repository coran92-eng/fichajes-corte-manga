// Turnos sin cerrar: la última marca de alguien no es una salida.
//
// Un turno así de otro día bloquea a esa persona: el móvil la da por «en turno»
// y no le deja fichar la entrada de hoy. Antes solo se veía en «Arreglar
// fichajes» (y solo la última semana) y en Hoy (los últimos 3 días); el iPad
// del bar no lo enseñaba, así que en el local nadie entendía qué pasaba.
import { fechaMadrid } from "./_reloj.js";

const HORA = 3600_000;
/** La jornada corta a las 07:00, igual que en el móvil (§ fechaOperativa en app.js). */
const CORTE_JORNADA_H = 7;
/** Menos de esto puede ser un turno largo de verdad: no se da por olvidado. */
export const HORAS_OLVIDADO = 12;

const jornadaDe = (ms) => fechaMadrid(ms - CORTE_JORNADA_H * HORA);

/**
 * ¿Es una entrada olvidada? De otra jornada y de hace más de 12 h.
 * La misma regla está en turno-olvidado.js para el móvil: si se cambia una, se cambia la otra.
 */
export function esTurnoOlvidado(tsEntrada, ahora = Date.now()) {
  const ts = Number(tsEntrada);
  if (!Number.isFinite(ts)) return false;
  return ahora - ts > HORAS_OLVIDADO * HORA && jornadaDe(ts) !== jornadaDe(ahora);
}

/**
 * Todos los turnos abiertos, de cualquier local y sin límite de días.
 * Se mira la última marca de cada persona en toda la base (no solo en un local:
 * quien entró en uno y salió en otro tiene el turno cerrado).
 */
export async function turnosSinCerrar(db, ahora = Date.now()) {
  const ultimas = await db.execute({
    sql: `SELECT f.empleado, f.tipo, f.timestamp FROM fichajes f
          JOIN (SELECT empleado, MAX(timestamp) AS m FROM fichajes WHERE timestamp <= ? GROUP BY empleado) u
            ON f.empleado = u.empleado AND f.timestamp = u.m`,
    args: [ahora],
  });
  const abiertos = new Map();
  for (const f of ultimas.rows) if (f.tipo !== 'salida' && !abiertos.has(f.empleado)) abiertos.set(f.empleado, f);

  const turnos = [];
  for (const empleado of abiertos.keys()) {
    const r = await db.execute({
      sql: `SELECT tipo, fecha, hora, timestamp, centro FROM fichajes
            WHERE empleado = ? AND timestamp <= ? AND timestamp > COALESCE(
              (SELECT MAX(timestamp) FROM fichajes WHERE empleado = ? AND tipo = 'salida' AND timestamp <= ?), -1)
            ORDER BY timestamp DESC`,
      args: [empleado, ahora, empleado, ahora],
    });
    const registros = r.rows;
    const entrada = registros.find((f) => f.tipo === 'entrada');
    if (!entrada || !registros.length) continue;
    turnos.push({
      empleado,
      centro: entrada.centro || '',
      fecha: entrada.fecha,
      hora: entrada.hora,
      timestamp: Number(entrada.timestamp),
      horas_abierto: Math.round((ahora - Number(entrada.timestamp)) / HORA),
      ultimo_tipo: registros[0].tipo,
      ultimo_ts: Number(registros[0].timestamp),
      // Todo lo fichado desde esa entrada: si cerrar el turno no basta, suele
      // ser porque hay algo después —un descanso sin cerrar, otra entrada—
      // que sigue siendo lo último y por eso la persona sigue saliendo aquí.
      movimientos: registros
        .filter((f) => Number(f.timestamp) >= Number(entrada.timestamp))
        .map((f) => ({ tipo: f.tipo, fecha: f.fecha, hora: f.hora, timestamp: Number(f.timestamp) }))
        .reverse(),
    });
  }
  turnos.sort((a, b) => a.timestamp - b.timestamp);
  return turnos;
}

const mismo = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/**
 * Los olvidados que importan en un local: el turno es de ese local (o no tiene
 * local), o la persona es de ese local aunque el turno se quedara abierto en otro.
 * Lo justo para el iPad del bar: nombre y desde cuándo.
 */
export async function olvidadosDelLocal(db, centro, ahora = Date.now()) {
  const delLocal = new Set();
  const r = await db.execute({ sql: 'SELECT nombre, centro FROM empleados' });
  for (const e of r.rows) if (mismo(e.centro, centro)) delLocal.add(String(e.nombre).trim().toLowerCase());
  return (await turnosSinCerrar(db, ahora))
    .filter((t) => esTurnoOlvidado(t.timestamp, ahora))
    .filter((t) => !t.centro || mismo(t.centro, centro) || delLocal.has(String(t.empleado).trim().toLowerCase()))
    .map((t) => ({ empleado: t.empleado, centro: t.centro, fecha: t.fecha, hora: t.hora, desde: t.timestamp }));
}
