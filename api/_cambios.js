/**
 * Cambios de turno entre compañeros.
 *
 * Antes se hacía por WhatsApp y el horario no se enteraba: el reloj avisaba de
 * un «no ha fichado» falso y las horas del mes no cuadraban. Ahora:
 *  1. Uno pide ceder su turno, o cambiarlo por uno del compañero.
 *  2. El compañero acepta o no.
 *  3. Gerencia (o el encargado) lo aprueba en «Hoy», y solo entonces cambia el
 *     horario y se avisa a los dos.
 *
 * Se bloquea lo que es imposible (que a alguien se le pisen dos turnos) y se
 * avisa a quien aprueba de lo que conviene mirar: menos de 12 h de descanso
 * entre jornadas (art. 34.3 ET) o pasarse de su máximo semanal.
 */
import { msDeMadrid, fechaMadrid } from './_reloj.js';
import { avisarGerencia, avisarPersona } from './_avisos.js';
import { auditar } from './_tareas-lib.js';

const HORA = 3600_000;
const DESCANSO_MIN_H = 12;
const DIAS_VISTA = 21;
const PENDIENTES = ['espera_companero', 'espera_gerencia'];
const norm = (s) => String(s || '').trim().toLowerCase();
const hhmm = (h) => String(h || '').slice(0, 5);
const diaBonito = (f) => new Date(`${f}T12:00:00Z`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const textoTurno = (t) => `${diaBonito(t.fecha)} de ${hhmm(t.hora_entrada)} a ${hhmm(t.hora_salida)}`;

export async function prepararCambios(db) {
  await db.execute(`CREATE TABLE IF NOT EXISTS horario_cambios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    centro TEXT NOT NULL DEFAULT '',
    solicitante TEXT NOT NULL,
    companero TEXT NOT NULL,
    horario_id INTEGER NOT NULL,
    horario_id_companero INTEGER,
    mensaje TEXT NOT NULL DEFAULT '',
    estado TEXT NOT NULL DEFAULT 'espera_companero',
    avisos TEXT NOT NULL DEFAULT '[]',
    creado_en INTEGER NOT NULL,
    respondido_en INTEGER,
    resuelto_en INTEGER,
    resuelto_por TEXT NOT NULL DEFAULT '',
    nota TEXT NOT NULL DEFAULT ''
  )`);
}

const tramo = (t) => {
  const ini = msDeMadrid(t.fecha, t.hora_entrada);
  let fin = msDeMadrid(t.fecha, t.hora_salida);
  if (fin <= ini) fin += 24 * HORA;
  return { ini, fin };
};

async function turno(db, id) {
  if (id == null || id === '') return null;
  return (await db.execute({
    sql: "SELECT id, empleado, centro, fecha, hora_entrada, hora_salida, estado FROM horarios WHERE id = ?", args: [Number(id)],
  })).rows[0] || null;
}

async function empleado(db, nombre) {
  return (await db.execute({ sql: 'SELECT nombre, centro FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', args: [nombre] })).rows[0] || null;
}

/**
 * Qué pasaría con el turno que recibe una persona: si se le pisa con otro (error),
 * y si le quedan menos de 12 h de descanso o se pasa de su máximo (avisos).
 * `sale` es el turno que esa persona entrega a cambio, si lo hay.
 */
async function comprobarQuienRecibe(db, nombre, recibe, sale) {
  const ficha = (await db.execute({ sql: 'SELECT horas_max, alta, baja FROM horario_fichas WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', args: [nombre] })).rows[0];
  if ((ficha?.alta && recibe.fecha < ficha.alta) || (ficha?.baja && recibe.fecha > ficha.baja)) {
    return { error: `${nombre} no está de alta el ${diaBonito(recibe.fecha)}.` };
  }
  const ausencia = (await db.execute({
    sql: "SELECT tipo FROM horario_ausencias WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND desde <= ? AND (hasta = '' OR hasta >= ?)",
    args: [nombre, recibe.fecha, recibe.fecha],
  })).rows[0];
  // El mensaje lo ve el compañero: solo se nombran las vacaciones, nunca una baja.
  if (ausencia) {
    const que = norm(ausencia.tipo) === 'vacaciones' ? 'está de vacaciones' : 'no está disponible';
    return { error: `${nombre} ${que} el ${diaBonito(recibe.fecha)}.` };
  }
  const r = tramo(recibe);
  const suyos = (await db.execute({
    sql: `SELECT id, fecha, hora_entrada, hora_salida FROM horarios
          WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND LOWER(TRIM(estado)) = 'validado' AND fecha >= ? AND fecha <= ?`,
    args: [nombre, fechaMadrid(r.ini - 2 * 24 * HORA), fechaMadrid(r.ini + 8 * 24 * HORA)],
  })).rows.filter((t) => Number(t.id) !== Number(sale?.id));
  for (const t of suyos) {
    const o = tramo(t);
    if (o.ini < r.fin && r.ini < o.fin) return { error: `${nombre} ya trabaja ese día (${hhmm(t.hora_entrada)}–${hhmm(t.hora_salida)}).` };
  }
  const avisos = [];
  for (const t of suyos) {
    const o = tramo(t);
    const hueco = o.fin <= r.ini ? r.ini - o.fin : r.fin <= o.ini ? o.ini - r.fin : null;
    if (hueco != null && hueco < DESCANSO_MIN_H * HORA) {
      avisos.push(`${nombre} tendría un descanso de ${Math.round(hueco / HORA)} h entre jornadas (el mínimo son 12 h).`);
    }
  }
  const max = Number(ficha?.horas_max || 0);
  if (max) {
    // Semana (lunes a domingo) del turno que recibe.
    const d = new Date(`${recibe.fecha}T12:00:00Z`);
    const lunes = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 24 * HORA).toISOString().slice(0, 10);
    const domingo = new Date(Date.parse(`${lunes}T12:00:00Z`) + 6 * 24 * HORA).toISOString().slice(0, 10);
    const horas = [...suyos.filter((t) => t.fecha >= lunes && t.fecha <= domingo), recibe]
      .reduce((n, t) => { const x = tramo(t); return n + (x.fin - x.ini) / HORA; }, 0);
    if (horas > max) avisos.push(`${nombre} haría ${Math.round(horas * 10) / 10} h esa semana (su máximo son ${max} h).`);
  }
  return { avisos };
}

async function validarCambio(db, { solicitante, companero, horarioId, horarioIdCompanero, ahora }) {
  const mio = await turno(db, horarioId);
  if (!mio) return { status: 404, error: 'Ese turno ya no existe.' };
  if (norm(mio.empleado) !== norm(solicitante)) return { status: 403, error: 'Ese turno no es tuyo.' };
  if (norm(mio.estado) !== 'validado') return { status: 400, error: 'Solo se cambian turnos del horario ya publicado.' };
  if (tramo(mio).ini <= ahora) return { status: 400, error: 'Ese turno ya ha empezado.' };
  if (norm(companero) === norm(solicitante)) return { status: 400, error: 'Elige a un compañero.' };
  const yo = await empleado(db, solicitante);
  const otro = await empleado(db, companero);
  if (!otro || norm(otro.centro) !== norm(yo?.centro)) return { status: 400, error: 'Solo con compañeros de tu local.' };
  let suyo = null;
  if (horarioIdCompanero != null && horarioIdCompanero !== '') {
    suyo = await turno(db, horarioIdCompanero);
    if (!suyo || norm(suyo.empleado) !== norm(otro.nombre)) return { status: 400, error: 'Ese turno no es de tu compañero.' };
    if (norm(suyo.estado) !== 'validado' || tramo(suyo).ini <= ahora) return { status: 400, error: 'Ese turno de tu compañero ya no se puede cambiar.' };
  }
  const paraEl = await comprobarQuienRecibe(db, otro.nombre, mio, suyo);
  if (paraEl.error) return { status: 409, error: paraEl.error };
  const avisos = [...paraEl.avisos];
  if (suyo) {
    const paraMi = await comprobarQuienRecibe(db, yo.nombre, suyo, mio);
    if (paraMi.error) return { status: 409, error: paraMi.error };
    avisos.push(...paraMi.avisos);
  }
  return { mio, suyo, yo, otro, avisos };
}

async function abiertoCon(db, horarioIds) {
  const lista = horarioIds.filter((x) => x != null).map(Number);
  if (!lista.length) return null;
  const marcas = lista.map(() => '?').join(',');
  return (await db.execute({
    sql: `SELECT id FROM horario_cambios WHERE estado IN ('espera_companero', 'espera_gerencia')
          AND (horario_id IN (${marcas}) OR horario_id_companero IN (${marcas})) LIMIT 1`,
    args: [...lista, ...lista],
  })).rows[0] || null;
}

export async function pedirCambio(db, solicitante, cuerpo, deps = {}, ahora = Date.now()) {
  await prepararCambios(db);
  const companero = String(cuerpo.companero || '').trim();
  const v = await validarCambio(db, { solicitante, companero, horarioId: cuerpo.horario_id, horarioIdCompanero: cuerpo.horario_id_companero, ahora });
  if (v.error) return [v.status, { error: v.error }];
  if (await abiertoCon(db, [v.mio.id, v.suyo?.id])) return [409, { error: 'Ya hay un cambio pedido de ese turno.' }];
  const r = await db.execute({
    sql: `INSERT INTO horario_cambios (centro, solicitante, companero, horario_id, horario_id_companero, mensaje, avisos, creado_en)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [v.yo.centro || '', v.yo.nombre, v.otro.nombre, Number(v.mio.id), v.suyo ? Number(v.suyo.id) : null,
      String(cuerpo.mensaje || '').trim().slice(0, 200), JSON.stringify(v.avisos), ahora],
  });
  const id = Number(r.lastInsertRowid);
  const que = v.suyo ? `cambiar su turno del ${textoTurno(v.mio)} por tu ${textoTurno(v.suyo)}` : `que hagas su turno del ${textoTurno(v.mio)}`;
  await avisarPersona(db, v.otro.nombre, {
    titulo: `${v.yo.nombre} te pide un cambio de turno`, cuerpo: `Quiere ${que}.`, url: '/cambios-turno.html',
  }, `cambio|${id}|pedido`, deps);
  return [201, { id, avisos: v.avisos }];
}

export async function responderCambio(db, nombre, { id, acepta }, deps = {}, ahora = Date.now()) {
  await prepararCambios(db);
  const c = (await db.execute({ sql: 'SELECT * FROM horario_cambios WHERE id = ?', args: [Number(id)] })).rows[0];
  if (!c) return [404, { error: 'Ese cambio ya no existe.' }];
  if (norm(c.companero) !== norm(nombre)) return [403, { error: 'Este cambio no te lo han pedido a ti.' }];
  if (c.estado !== 'espera_companero') return [409, { error: 'Este cambio ya está respondido.' }];
  if (!acepta) {
    await db.execute({ sql: "UPDATE horario_cambios SET estado = 'rechazado_companero', respondido_en = ? WHERE id = ?", args: [ahora, c.id] });
    await avisarPersona(db, c.solicitante, { titulo: 'Cambio de turno', cuerpo: `${c.companero} no puede hacer el cambio.`, url: '/cambios-turno.html' }, `cambio|${c.id}|no`, deps);
    return [200, { estado: 'rechazado_companero' }];
  }
  // Se vuelve a comprobar: el horario puede haber cambiado desde que se pidió.
  const v = await validarCambio(db, { solicitante: c.solicitante, companero: c.companero, horarioId: c.horario_id, horarioIdCompanero: c.horario_id_companero, ahora });
  if (v.error) return [409, { error: v.error }];
  await db.execute({
    sql: "UPDATE horario_cambios SET estado = 'espera_gerencia', respondido_en = ?, avisos = ? WHERE id = ?",
    args: [ahora, JSON.stringify(v.avisos), c.id],
  });
  const que = v.suyo ? `${c.solicitante} y ${c.companero} quieren cambiarse el ${textoTurno(v.mio)} y el ${textoTurno(v.suyo)}`
    : `${c.companero} hará el turno de ${c.solicitante} del ${textoTurno(v.mio)}`;
  await avisarGerencia(db, {
    nivel: 'momento', tipo: 'cambio_turno', centro: c.centro, clave: `cambio|${c.id}`, url: '/hoy.html',
    titulo: 'Cambio de turno para aprobar', texto: `${que}.${v.avisos.length ? ' Ojo: ' + v.avisos.join(' ') : ''}`,
  }, deps);
  return [200, { estado: 'espera_gerencia', avisos: v.avisos }];
}

export async function resolverCambio(db, { id, aprobar, nota = '' }, por, req, deps = {}, ahora = Date.now()) {
  await prepararCambios(db);
  const c = (await db.execute({ sql: 'SELECT * FROM horario_cambios WHERE id = ?', args: [Number(id)] })).rows[0];
  if (!c) return [404, { error: 'Ese cambio ya no existe.' }];
  if (c.estado !== 'espera_gerencia') return [409, { error: 'Este cambio no está esperando aprobación.' }];
  const notaLimpia = String(nota || '').trim().slice(0, 200);
  const avisarALos2 = async (cuerpo) => {
    for (const quien of [c.solicitante, c.companero]) {
      await avisarPersona(db, quien, { titulo: 'Cambio de turno', cuerpo, url: '/mi-semana.html' }, `cambio|${c.id}|${quien}|fin`, deps);
    }
  };
  if (!aprobar) {
    await db.execute({ sql: "UPDATE horario_cambios SET estado = 'rechazado', resuelto_en = ?, resuelto_por = ?, nota = ? WHERE id = ?", args: [ahora, por, notaLimpia, c.id] });
    await avisarALos2(`No se ha aprobado el cambio${notaLimpia ? `: ${notaLimpia}` : '.'} Tu horario sigue igual.`);
    return [200, { estado: 'rechazado' }];
  }
  const v = await validarCambio(db, { solicitante: c.solicitante, companero: c.companero, horarioId: c.horario_id, horarioIdCompanero: c.horario_id_companero, ahora });
  if (v.error) return [409, { error: `Ya no se puede: ${v.error}` }];
  await db.execute({ sql: 'UPDATE horarios SET empleado = ? WHERE id = ?', args: [v.otro.nombre, v.mio.id] });
  if (v.suyo) await db.execute({ sql: 'UPDATE horarios SET empleado = ? WHERE id = ?', args: [v.yo.nombre, v.suyo.id] });
  await db.execute({ sql: "UPDATE horario_cambios SET estado = 'aprobado', resuelto_en = ?, resuelto_por = ?, nota = ? WHERE id = ?", args: [ahora, por, notaLimpia, c.id] });
  await auditar(db, req || { headers: {} }, {
    tipo_evento: 'CAMBIO_TURNO', entidad: 'horarios', entidad_id: String(v.mio.id), empleado: c.solicitante, centro: c.centro,
    payload: { cambio: Number(c.id), cede: v.yo.nombre, recibe: v.otro.nombre, turno: v.mio, a_cambio: v.suyo, por, avisos: v.avisos },
  });
  await avisarALos2(v.suyo
    ? `Aprobado: ${c.companero} hace el ${textoTurno(v.mio)} y ${c.solicitante} el ${textoTurno(v.suyo)}.`
    : `Aprobado: ${c.companero} hace el turno del ${textoTurno(v.mio)}.`);
  return [200, { estado: 'aprobado' }];
}

export async function cancelarCambio(db, nombre, { id }, ahora = Date.now()) {
  await prepararCambios(db);
  const c = (await db.execute({ sql: 'SELECT * FROM horario_cambios WHERE id = ?', args: [Number(id)] })).rows[0];
  if (!c || norm(c.solicitante) !== norm(nombre)) return [404, { error: 'Ese cambio no es tuyo.' }];
  if (!PENDIENTES.includes(c.estado)) return [409, { error: 'Ese cambio ya está resuelto.' }];
  await db.execute({ sql: "UPDATE horario_cambios SET estado = 'cancelado', resuelto_en = ? WHERE id = ?", args: [ahora, c.id] });
  return [200, { estado: 'cancelado' }];
}

const conTurnos = async (db, c) => ({
  ...c, id: Number(c.id), avisos: JSON.parse(c.avisos || '[]'),
  turno: await turno(db, c.horario_id), turno_companero: await turno(db, c.horario_id_companero),
});

/** Lo que ve cada persona: sus próximos turnos, los de sus compañeros y los cambios. */
export async function verCambios(db, nombre, ahora = Date.now()) {
  await prepararCambios(db);
  const yo = await empleado(db, nombre);
  const hoy = fechaMadrid(ahora);
  const hasta = fechaMadrid(ahora + DIAS_VISTA * 24 * HORA);
  const proximos = (await db.execute({
    sql: `SELECT h.id, h.empleado, h.fecha, h.hora_entrada, h.hora_salida FROM horarios h
          JOIN empleados e ON LOWER(TRIM(e.nombre)) = LOWER(TRIM(h.empleado))
          WHERE LOWER(TRIM(e.centro)) = LOWER(TRIM(?)) AND LOWER(TRIM(h.estado)) = 'validado' AND h.fecha >= ? AND h.fecha <= ?
          ORDER BY h.fecha, h.hora_entrada`,
    args: [yo?.centro || '', hoy, hasta],
  })).rows.filter((t) => tramo(t).ini > ahora).map((t) => ({ id: Number(t.id), empleado: t.empleado, fecha: t.fecha, entrada: hhmm(t.hora_entrada), salida: hhmm(t.hora_salida) }));
  const mios = proximos.filter((t) => norm(t.empleado) === norm(nombre));
  const porCompanero = new Map();
  for (const t of proximos) {
    if (norm(t.empleado) === norm(nombre)) continue;
    if (!porCompanero.has(t.empleado)) porCompanero.set(t.empleado, []);
    porCompanero.get(t.empleado).push(t);
  }
  const companerosSinTurno = (await db.execute({
    sql: 'SELECT nombre FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND LOWER(TRIM(nombre)) <> LOWER(TRIM(?)) ORDER BY nombre',
    args: [yo?.centro || '', nombre],
  })).rows.map((e) => e.nombre);
  const companeros = companerosSinTurno.map((n) => ({ nombre: n, turnos: porCompanero.get(n) || [] }));
  const recibidas = await Promise.all((await db.execute({
    sql: "SELECT * FROM horario_cambios WHERE LOWER(TRIM(companero)) = LOWER(TRIM(?)) AND estado = 'espera_companero' ORDER BY creado_en DESC",
    args: [nombre],
  })).rows.map((c) => conTurnos(db, c)));
  const enviadas = await Promise.all((await db.execute({
    sql: 'SELECT * FROM horario_cambios WHERE LOWER(TRIM(solicitante)) = LOWER(TRIM(?)) AND creado_en >= ? ORDER BY creado_en DESC LIMIT 20',
    args: [nombre, ahora - 30 * 24 * HORA],
  })).rows.map((c) => conTurnos(db, c)));
  return { nombre: yo?.nombre || nombre, centro: yo?.centro || '', mios, companeros, recibidas, enviadas };
}

/** Para «Hoy»: los cambios que esperan aprobación. */
export async function cambiosPorAprobar(db) {
  try { await prepararCambios(db); } catch { return []; }
  const filas = (await db.execute("SELECT * FROM horario_cambios WHERE estado = 'espera_gerencia' ORDER BY respondido_en")).rows;
  return Promise.all(filas.map((c) => conTurnos(db, c)));
}
