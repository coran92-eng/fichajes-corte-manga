/**
 * Equipo: la ficha de cada persona en una sola pantalla (datos, PIN, contrato,
 * horas del mes, vacaciones y festivos, ausencias y próximos turnos), y la
 * lista del local con lo que le falta a cada uno. Antes esto estaba repartido
 * entre el panel antiguo, Horarios y Horas.
 */
import { fechaMadrid } from './_reloj.js';
import { horasDelMes } from './_nominas.js';
import { saldoDe, saldosDelAnio } from './_vacaciones.js';
import { bolsasDelCentro } from './_festivos.js';
import { contratoDe } from './_personal.js';

const DIA = 86400_000;
const norm = (s) => String(s || '').trim().toLowerCase();

export async function fichaPersona(db, nombre, ahora = Date.now()) {
  const e = (await db.execute({
    sql: 'SELECT nombre, centro, rol, pin_hash, telegram_chat_id FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', args: [nombre],
  })).rows[0];
  if (!e) return null;
  const hoy = fechaMadrid(ahora);
  const mes = hoy.slice(0, 7);
  const ficha = (await db.execute({ sql: 'SELECT * FROM horario_fichas WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', args: [e.nombre] })).rows[0] || null;
  const filaMes = e.centro ? (await horasDelMes(db, { mes, centro: e.centro, ahora })).filas.find((f) => norm(f.nombre) === norm(e.nombre)) || null : null;
  let saldo = null;
  try { saldo = await saldoDe(db, { nombre: e.nombre, anio: Number(hoy.slice(0, 4)), ahora }); } catch { /* sin datos */ }
  const ausencias = (await db.execute({
    sql: "SELECT id, desde, hasta, tipo FROM horario_ausencias WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND (hasta = '' OR hasta >= ?) ORDER BY desde",
    args: [e.nombre, `${hoy.slice(0, 4)}-01-01`],
  })).rows.map((a) => ({ id: Number(a.id), desde: a.desde, hasta: a.hasta, tipo: a.tipo }));
  const proximos = (await db.execute({
    sql: `SELECT fecha, hora_entrada, hora_salida FROM horarios WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))
          AND LOWER(TRIM(estado)) = 'validado' AND fecha >= ? AND fecha <= ? ORDER BY fecha, hora_entrada`,
    args: [e.nombre, hoy, fechaMadrid(ahora + 14 * DIA)],
  })).rows.map((t) => ({ fecha: t.fecha, entrada: String(t.hora_entrada).slice(0, 5), salida: String(t.hora_salida).slice(0, 5) }));
  let correcciones = 0;
  try {
    correcciones = Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM solicitudes WHERE estado = 'pendiente' AND LOWER(TRIM(empleado)) = LOWER(TRIM(?))", args: [e.nombre] })).rows[0]?.n || 0);
  } catch { /* sin tabla */ }
  return {
    nombre: e.nombre, centro: e.centro || '', rol: e.rol || '',
    tiene_pin: !!e.pin_hash, telegram: !!e.telegram_chat_id,
    ficha: ficha ? {
      areas: ficha.areas, horas_contrato: Number(ficha.horas_contrato), horas_max: ficha.horas_max == null ? null : Number(ficha.horas_max),
      produccion: !!Number(ficha.produccion), puede_abrir: !!Number(ficha.puede_abrir), puede_cerrar: !!Number(ficha.puede_cerrar),
      turno_fijo: ficha.turno_fijo, preferencia: ficha.preferencia, alta: ficha.alta, baja: ficha.baja, activo: !!Number(ficha.activo),
    } : null,
    contrato: await contratoDe(db, e.nombre),
    mes: filaMes ? { mes, ...filaMes } : null,
    saldo, ausencias, proximos, correcciones_pendientes: correcciones,
  };
}

export async function equipoDe(db, centro, ahora = Date.now()) {
  const hoy = fechaMadrid(ahora);
  const gente = (await db.execute({
    sql: 'SELECT nombre, rol, pin_hash, telegram_chat_id FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) ORDER BY nombre', args: [centro],
  })).rows;
  const fichas = new Map((await db.execute('SELECT empleado, horas_contrato, activo FROM horario_fichas')).rows.map((f) => [norm(f.empleado), f]));
  const horas = new Map((await horasDelMes(db, { mes: hoy.slice(0, 7), centro, ahora })).filas.map((f) => [norm(f.nombre), f]));
  let saldos = new Map();
  try {
    saldos = new Map((await saldosDelAnio(db, { anio: Number(hoy.slice(0, 4)), centro, ahora })).personas.map((p) => [norm(p.nombre), p]));
  } catch { /* sin datos */ }
  let bolsas = new Map();
  try {
    bolsas = new Map((await bolsasDelCentro(db, centro, ahora)).personas.map((b) => [norm(b.nombre), b.saldo_h]));
  } catch { /* sin datos */ }
  return {
    centro, mes: hoy.slice(0, 7),
    personas: gente.map((e) => {
      const k = norm(e.nombre);
      const f = fichas.get(k);
      const h = horas.get(k);
      const s = saldos.get(k);
      return {
        nombre: e.nombre, rol: e.rol || '', tiene_pin: !!e.pin_hash, telegram: !!e.telegram_chat_id,
        ficha: !!(f && Number(f.activo)), contrato_semanal_h: f ? Number(f.horas_contrato) : 0,
        trabajado_h: h?.trabajado_h || 0, esperado_h: h?.esperado_h || 0, diferencia_h: h?.diferencia_h || 0, turnos_abiertos: h?.turnos_abiertos || 0,
        vacaciones_quedan: s?.vacaciones.quedan ?? null, bolsa_h: bolsas.get(k) ?? null,
      };
    }).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')),
  };
}
