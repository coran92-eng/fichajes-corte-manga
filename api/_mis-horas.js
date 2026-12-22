/**
 * «Mis horas»: el mes de una persona, visto por ella misma.
 *
 * Cada día que tocaba trabajar o en que fichó: su horario, lo fichado y las
 * horas que cuentan (api/_horas-contadas.js: las del horario publicado), con lo que no cuadra marcado (sin fichar, sin cerrar, corregido o
 * con una corrección pedida). El registro de jornada tiene que estar a
 * disposición de cada trabajador (art. 34.9 ET), y es mejor que vea y pida
 * corregir un error antes del día 25 que cuando le llega la nómina.
 */
import { fechaMadrid, msDeMadrid } from './_reloj.js';
import { registroDeJornada } from './_registro.js';
import { horasDelMes, turnosPorAprobar, estaPorAprobar } from './_nominas.js';
import { saldoDe } from './_vacaciones.js';
import { bolsaDe } from './_festivos.js';
import { propinasDe } from './_propinas.js';
import { diasContados, CUENTA_HORARIO_DESDE } from './_horas-contadas.js';

const minutosHorario = (e, s) => {
  const [he, me] = String(e).slice(0, 5).split(':').map(Number);
  const [hs, ms] = String(s).slice(0, 5).split(':').map(Number);
  let m = hs * 60 + ms - (he * 60 + me);
  if (m <= 0) m += 24 * 60;
  return m;
};

export async function misHoras(db, { nombre, mes, ahora = Date.now() }) {
  if (!/^\d{4}-\d{2}$/.test(String(mes || ''))) throw new Error('Mes no válido (AAAA-MM)');
  const [y, m] = mes.split('-').map(Number);
  const primero = `${mes}-01`;
  const ultimo = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const hoy = fechaMadrid(ahora);
  const hasta = hoy < ultimo ? hoy : ultimo;
  const emp = (await db.execute({ sql: 'SELECT nombre, centro FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', args: [nombre] })).rows[0];
  const centro = emp?.centro || '';

  const porDia = new Map();
  const dia = (fecha) => {
    if (!porDia.has(fecha)) porDia.set(fecha, { fecha, horario: '', horario_min: 0, tramos: [], minutos: 0, corregido: false, sin_cerrar: false, sin_fichar: false, pendiente: false, por_aprobar: false });
    return porDia.get(fecha);
  };
  if (primero <= hasta) {
    const reg = await registroDeJornada(db, { empleado: nombre, desde: primero, hasta });
    for (const d of reg.dias) Object.assign(dia(d.fecha), { tramos: d.tramos, minutos: d.minutos, corregido: d.corregido, sin_cerrar: d.sin_cerrar });
    const h = await db.execute({
      sql: `SELECT fecha, hora_entrada, hora_salida FROM horarios WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))
            AND fecha >= ? AND fecha <= ? AND LOWER(TRIM(estado)) = 'validado' ORDER BY fecha, hora_entrada`,
      args: [nombre, primero, hasta],
    });
    for (const x of h.rows) {
      const d = dia(x.fecha);
      const tramo = `${String(x.hora_entrada).slice(0, 5)}–${String(x.hora_salida).slice(0, 5)}`;
      d.horario = d.horario ? `${d.horario}, ${tramo}` : tramo;
      d.horario_min += minutosHorario(x.hora_entrada, x.hora_salida);
    }
  }
  // Lo fichado sin conexión y sin aprobar no suma en el día: va aparte.
  const finMes = new Date(Date.parse(`${ultimo}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
  const apartados = await turnosPorAprobar(db, { nombre, desde: msDeMadrid(primero, '00:00'), hasta: msDeMadrid(finMes, '00:00'), ahora });
  for (const t of apartados) {
    const d = dia(fechaMadrid(t.ts));
    const min = Math.round(t.min);
    d.por_aprobar = true;
    d.por_aprobar_min = (d.por_aprobar_min || 0) + min;
    d.minutos = Math.max(0, d.minutos - min);
  }
  // Desde diciembre de 2026 cuentan las horas del horario, no las fichadas.
  if (primero <= hasta && hasta >= CUENTA_HORARIO_DESDE) {
    const contado = (await diasContados(db, { desde: primero, hasta, nombre, ahora })).get(nombre.trim().toLowerCase());
    // Lo fichado que la app ha llevado al turno de la víspera (entró pasada la medianoche) no suma dos veces.
    for (const d of porDia.values()) if (d.fecha >= CUENTA_HORARIO_DESDE && !contado?.dias.has(d.fecha)) d.minutos = 0;
    for (const c of contado?.dias.values() || []) {
      if (c.fecha < CUENTA_HORARIO_DESDE || c.por === 'fichado') continue;
      const d = dia(c.fecha);
      d.minutos = Math.round(c.min);
      d.cuenta = c.por;                       // 'horario' o 'gerencia'
      if (c.min > 0) { delete d.por_aprobar_min; }
      if (c.en_marcha) d.en_marcha = true;
      if (c.ajuste) d.ajuste = { minutos: c.ajuste.minutos, nota: c.ajuste.nota };
      if (c.tipo === 'sin_turno' && !c.ajuste) d.sin_turno = true;
    }
  }
  // Un día que tocaba trabajar sin ningún fichaje (hoy aún puede llegar).
  for (const d of porDia.values()) d.sin_fichar = d.horario_min > 0 && !d.tramos.length && d.fecha < hoy;

  const fichajes = (await db.execute({
    // SELECT *: por_aprobar es una columna añadida después; puede no estar.
    sql: `SELECT * FROM fichajes WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))
          AND fecha >= ? AND fecha <= ? ORDER BY timestamp`,
    args: [nombre, primero, ultimo],
  })).rows.map((f) => ({ id: Number(f.id), tipo: f.tipo, fecha: f.fecha, hora: String(f.hora).slice(0, 5), corregido: Number(f.corregido) === 1, por_aprobar: estaPorAprobar(f) }));
  // También el día de una marca suelta por aprobar (sin turno que apartar todavía).
  for (const f of fichajes) if (f.por_aprobar && porDia.has(f.fecha)) porDia.get(f.fecha).por_aprobar = true;

  let solicitudes = [];
  try {
    solicitudes = (await db.execute({
      sql: `SELECT id, tipo_solicitud, tipo_fichaje, fecha, hora_original, hora_propuesta, estado, nota_admin, creado_en
            FROM solicitudes WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha <= ? ORDER BY creado_en DESC`,
      args: [nombre, primero, ultimo],
    })).rows.map((s) => ({ ...s, id: Number(s.id), creado_en: Number(s.creado_en) }));
  } catch { /* aún no existe la tabla */ }
  for (const s of solicitudes) if (s.estado === 'pendiente' && porDia.has(s.fecha)) porDia.get(s.fecha).pendiente = true;
  for (const s of solicitudes) if (s.estado === 'pendiente' && !porDia.has(s.fecha) && s.fecha <= hasta) dia(s.fecha).pendiente = true;

  const fila = centro ? (await horasDelMes(db, { mes, centro, ahora })).filas.find((f) => f.nombre.trim().toLowerCase() === nombre.trim().toLowerCase()) : null;
  const resumen = {
    por_aprobar_h: Math.round(apartados.reduce((n, t) => n + t.min, 0) / 6) / 10,
    contrato_semanal_h: fila?.contrato_semanal_h || 0, esperado_h: fila?.esperado_h || 0, horario_h: fila?.horario_h || 0,
    trabajado_h: fila?.trabajado_h || 0, diferencia_h: fila?.diferencia_h || 0, ausencias_dias: fila?.ausencias_dias || 0,
    hasta: primero <= fechaMadrid(ahora - 86400_000) ? (fechaMadrid(ahora - 86400_000) < ultimo ? fechaMadrid(ahora - 86400_000) : ultimo) : '',
  };
  const dias = [...porDia.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));
  let saldo = null;
  try { saldo = await saldoDe(db, { nombre, anio: y, ahora }); } catch { /* sin datos de vacaciones */ }
  let bolsa = null;
  try { bolsa = await bolsaDe(db, { nombre, ahora }); } catch { /* sin datos */ }
  let propinas = [];
  try { propinas = await propinasDe(db, emp?.nombre || nombre); } catch { /* sin repartos */ }
  return { nombre: emp?.nombre || nombre, centro, mes, desde: primero, hasta, hoy, resumen, dias, fichajes, solicitudes, saldo, bolsa, propinas };
}
