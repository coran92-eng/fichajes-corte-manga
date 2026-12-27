/**
 * «Hoy»: la pantalla de inicio de gerencia. Solo lo que espera una decisión,
 * cada cosa con lo necesario para resolverla desde ahí mismo:
 *  - fichajes sin conexión por aprobar (de cualquier día),
 *  - correcciones de fichaje pendientes,
 *  - días en que lo fichado no cuadra con el horario (última semana; el mes entero, en Nóminas),
 *  - vacaciones que el equipo ha pedido desde su móvil,
 *  - semanas de horario generadas sin validar,
 *  - turnos sin cerrar (más de 12 h desde la última marca, sin salida),
 *  - cajas en naranja o rojo de los últimos 7 días,
 *  - incidencias y faltas sin resolver,
 *  - tareas bloqueantes vencidas de hoy y ayer,
 *  - lo que durante el día fue al resumen («Para revisar»),
 * y además quién está dentro ahora en cada centro y qué le falta al equipo
 * (PIN, ficha de horario, avisos de gerencia activados).
 * Cada consulta va por separado: si falta una tabla, esa tarjeta sale vacía
 * y el resto sigue.
 */
import { turnosSinCerrar } from "./_turnos-sin-cerrar.js";
import { prepararAvisos, GERENCIA } from './_avisos.js';
import { cambiosPorAprobar } from './_cambios.js';
import { preguntasParaGerencia } from './_restricciones-bolsa.js';
import { vacacionesPorAprobar } from './_vacaciones-equipo.js';
import { declaracionesPorRevisar } from './_festivos.js';
import { propinasPorValidar } from './_propinas.js';
import { fechaMadrid } from './_reloj.js';
import { SQL_POR_APROBAR } from './_nominas.js';
import { diasPorRevisar } from './_horas-contadas.js';

const HORA = 3600_000;
const DIA = 24 * HORA;

async function filas(db, sql, args = []) {
  try { return (await db.execute({ sql, args })).rows; } catch { return []; }
}

async function prepararVistos(db) {
  await db.execute(`CREATE TABLE IF NOT EXISTS hoy_vistos (
    tipo TEXT NOT NULL, ref TEXT NOT NULL, visto_en INTEGER NOT NULL, PRIMARY KEY (tipo, ref))`);
}

export async function marcarVisto(db, tipo, ref, ahora = Date.now()) {
  if (tipo === 'revisar') {
    await prepararAvisos(db);
    await db.execute({ sql: 'UPDATE avisos_gerencia SET resumido_en = ? WHERE id = ?', args: [ahora, Number(ref)] });
    return;
  }
  await prepararVistos(db);
  await db.execute({ sql: 'INSERT OR IGNORE INTO hoy_vistos (tipo, ref, visto_en) VALUES (?, ?, ?)', args: [tipo, String(ref), ahora] });
}

export async function verHoy(db, ahora = Date.now(), { locales = [], destinoPush = GERENCIA, gerencia = false } = {}) {
  try { await prepararVistos(db); await prepararAvisos(db); } catch { /* base sin preparar */ }
  const hoy = fechaMadrid(ahora);
  const ayer = fechaMadrid(ahora - DIA);
  const visto = (tipo) => `NOT EXISTS (SELECT 1 FROM hoy_vistos v WHERE v.tipo = '${tipo}' AND v.ref = CAST(x.id AS TEXT))`;

  // Sin límite de días y el más antiguo primero: sus horas no cuentan hasta que se decida.
  const sinConexion = [];
  for (const f of await filas(db, `SELECT id, empleado, centro, tipo, fecha, hora, timestamp FROM fichajes
      WHERE ${SQL_POR_APROBAR} ORDER BY timestamp`)) {
    // Cuándo llegó y qué faltó quedaron en la auditoría al recibirlo.
    let envio = {};
    const a = (await filas(db, `SELECT payload FROM evento_auditoria WHERE tipo_evento = 'FICHAJE_SIN_CONEXION' AND entidad_id = ?`, [String(f.id)]))[0];
    try { envio = JSON.parse(a?.payload || '{}'); } catch { /* auditoría ilegible */ }
    sinConexion.push({
      ...f, id: Number(f.id), timestamp: Number(f.timestamp), llegado_en: Number(envio.enviado) || 0,
      por_que: envio.codigo_del_bar === false ? 'Sin un código del bar válido para esa hora.'
        : 'Ni la wifi del local ni la ubicación prueban que estuviera allí.',
    });
  }

  const correcciones = await filas(db, `SELECT id, empleado, centro, tipo_solicitud, tipo_fichaje, fecha, hora_original,
      hora_propuesta, motivo, creado_en FROM solicitudes WHERE estado = 'pendiente' ORDER BY creado_en`);

  const semanas = (await filas(db, `SELECT centro, lunes, resumen, actualizado_en FROM horario_semanas
      WHERE estado = 'generada' ORDER BY lunes`)).map((s) => {
    let resumen = {};
    try { resumen = JSON.parse(s.resumen || '{}'); } catch { /* resumen viejo */ }
    return { centro: s.centro, lunes: s.lunes, resumen };
  });

  const ultimas = await filas(db, `SELECT f.empleado, f.centro, f.tipo, f.timestamp FROM fichajes f
      WHERE f.timestamp BETWEEN ? AND ? AND f.timestamp = (
        SELECT MAX(g.timestamp) FROM fichajes g WHERE LOWER(TRIM(g.empleado)) = LOWER(TRIM(f.empleado)) AND g.timestamp <= ?)`,
  [ahora - 3 * DIA, ahora, ahora]);
  const abiertas = ultimas.filter((f) => f.tipo !== 'salida');
  // Sin límite de días: un turno de hace una semana sigue bloqueando la entrada de esa persona.
  let todosAbiertos = [];
  try { todosAbiertos = await turnosSinCerrar(db, ahora); } catch { /* base sin fichajes todavía */ }
  const sinCerrar = todosAbiertos.filter((t) => ahora - t.ultimo_ts > 12 * HORA)
    .map((t) => ({ empleado: t.empleado, centro: t.centro, tipo: t.ultimo_tipo, desde: t.ultimo_ts }));
  const dentro = {};
  for (const f of abiertas.filter((x) => ahora - Number(x.timestamp) <= 16 * HORA)) {
    (dentro[f.centro || ''] ||= []).push(f.empleado);
  }
  for (const c of Object.keys(dentro)) dentro[c].sort((a, b) => String(a).localeCompare(String(b)));

  const cajas = (await filas(db, `SELECT x.id, x.centro, x.turno, x.fecha, x.empleado, x.cierre_semaforo AS semaforo,
      x.cierre_dif_efectivo AS dif_efectivo, x.cierre_dif_tarjeta AS dif_tarjeta FROM caja_turnos x
      WHERE x.cierre_semaforo IN ('naranja', 'rojo') AND x.fecha >= ? AND ${visto('caja')}
      ORDER BY x.fecha DESC`, [fechaMadrid(ahora - 7 * DIA)]));

  const incidencias = await filas(db, `SELECT id, centro, tipo, texto, autor, prioridad, estado, fecha_operativa, creado_en
      FROM turno_notas WHERE tipo IN ('incidencia', 'falta') AND estado <> 'resuelta' AND creado_en >= ?
      ORDER BY CASE prioridad WHEN 'alta' THEN 0 ELSE 1 END, creado_en DESC`, [ahora - 14 * DIA]);

  const tareas = await filas(db, `SELECT x.id, x.centro, x.fecha_operativa, p.nombre FROM tarea_instancias x
      JOIN tarea_plantillas p ON p.id = x.plantilla_version_id
      WHERE x.estado = 'VENCIDA' AND p.criticidad = 'BLOQUEANTE' AND x.fecha_operativa IN (?, ?) AND ${visto('tarea')}
      ORDER BY x.fecha_operativa DESC`, [hoy, ayer]);

  const paraRevisar = await filas(db, `SELECT id, centro, tipo, titulo, texto, url, creado_en FROM avisos_gerencia
      WHERE nivel = 'resumen' AND resumido_en IS NULL AND creado_en >= ? ORDER BY creado_en DESC LIMIT 30`, [ahora - 2 * DIA]);

  const sinPinFilas = await filas(db, `SELECT nombre, centro FROM empleados WHERE COALESCE(pin_hash, '') = '' ORDER BY nombre`);
  // Sin ficha de horario: solo en los locales que ya usan el horario automático (los que tienen
  // semanas). Una ficha suelta en otro local (Paola R., 20 h en La Sastrería) no lo convierte en uno.
  const sinFichaFilas = (await filas(db, `SELECT e.nombre, e.centro FROM empleados e
      WHERE LOWER(TRIM(COALESCE(e.centro, ''))) IN (SELECT DISTINCT LOWER(TRIM(centro)) FROM horario_semanas)
        AND NOT EXISTS (SELECT 1 FROM horario_fichas f WHERE LOWER(TRIM(f.empleado)) = LOWER(TRIM(e.nombre)) AND f.activo = 1)
      ORDER BY e.nombre`));
  // Sin local: su móvil usaría el último local que tuviera guardado y sus fichajes irían allí.
  const sinLocal = (await filas(db, `SELECT nombre FROM empleados WHERE TRIM(COALESCE(centro, '')) = '' ORDER BY nombre`)).map((e) => e.nombre);
  const avisosGerencia = Number((await filas(db, 'SELECT COUNT(*) AS n FROM push_suscripciones WHERE empleado = ?', [destinoPush]))[0]?.n || 0);

  // Horarios hechos a mano (Horario de turno) que esperan validación. Los del
  // generador automático ya salen en «Horarios por validar».
  const generadas = new Set(semanas.map((x) => `${String(x.centro).trim().toLowerCase()}|${x.lunes}`));
  const lunesDe = (f) => { const d = new Date(`${f}T12:00:00Z`); return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DIA).toISOString().slice(0, 10); };
  const horariosManuales = (await filas(db, `SELECT centro, semana, MIN(fecha) AS desde, COUNT(*) AS turnos FROM horarios
      WHERE LOWER(TRIM(estado)) = 'pendiente' AND fecha >= ? GROUP BY centro, semana ORDER BY desde`, [fechaMadrid(ahora - 7 * DIA)]))
    .map((x) => ({ centro: x.centro, semana: x.semana, lunes: lunesDe(x.desde), turnos: Number(x.turnos) }))
    .filter((x) => !generadas.has(`${String(x.centro).trim().toLowerCase()}|${x.lunes}`));

  let cambios = [];
  try { cambios = await cambiosPorAprobar(db); } catch { /* sin tabla todavía */ }
  // Decide lo que se paga: solo se le enseña a gerencia.
  let horasRaras = [];
  if (gerencia) {
    try { horasRaras = await diasPorRevisar(db, { desde: fechaMadrid(ahora - 7 * DIA), hasta: hoy, ahora }); } catch (e) { console.error('Días que no cuadran:', e); }
  }
  let vacaciones = [];
  if (gerencia) {
    try { vacaciones = await vacacionesPorAprobar(db, ahora); } catch (e) { console.error('Vacaciones por aprobar:', e); }
  }
  let declaraciones = [];
  try { declaraciones = await declaracionesPorRevisar(db); } catch { /* sin tabla todavía */ }
  // Horas que faltan por lo que pidió alguien y no salen de su bolsa: dijo que no, no contesta o no le llega.
  let bolsa = [];
  if (gerencia) {
    try { bolsa = await preguntasParaGerencia(db, ahora); } catch (e) { console.error('Preguntas de la bolsa:', e); }
  }
  let propinas = [];
  try { propinas = await propinasPorValidar(db); } catch { /* sin tabla todavía */ }

  // Una cuenta de gerencia de unos locales (Dani): solo lo de esos locales. Lo que no lleva local
  // (o el local no se sabe) se le enseña igual: mejor de más que perderlo.
  const mios = new Set(locales.map((l) => String(l).trim().toLowerCase()));
  const suyo = (x) => !mios.size || !String(x?.centro ?? '').trim() || mios.has(String(x.centro).trim().toLowerCase());
  const mio = (lista) => lista.filter(suyo);
  const sinPin = mio(sinPinFilas).map((e) => e.nombre);
  const sinFicha = mio(sinFichaFilas).map((e) => e.nombre);
  const vista = {
    sinConexion: mio(sinConexion),
    correcciones: mio(correcciones), semanas: mio(semanas), horariosManuales: mio(horariosManuales), sinCerrar: mio(sinCerrar),
    cajas: mio(cajas), incidencias: mio(incidencias), tareas: mio(tareas), paraRevisar: mio(paraRevisar),
    horasRaras: mio(horasRaras), cambios: mio(cambios), vacaciones: mio(vacaciones), declaraciones: mio(declaraciones), bolsa: mio(bolsa), propinas: mio(propinas),
  };
  const dentroVista = mios.size ? Object.fromEntries(Object.entries(dentro).filter(([c]) => mios.has(String(c).trim().toLowerCase()))) : dentro;
  const pendientes = Object.values(vista).reduce((n, l) => n + l.length, 0);
  return {
    hoy, pendientes, ...vista, dentro: dentroVista,
    equipo: { sinPin, sinFicha, sinLocal, avisosGerencia },
    ...(mios.size ? { filtro: { locales } } : {}),
  };
}
