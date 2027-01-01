/**
 * Rutas del creador de horarios automático: `/api/horarios?modulo=…`.
 *
 * Van dentro de api/horarios.js porque el plan gratuito de Vercel admite 12 funciones y la app ya
 * usa las 12. Módulos:
 *   mis-dias      (empleado)  ver la semana abierta, pedir o quitar un día libre / mañana / tarde
 *   preferencias  (empleado)  lo que le va mejor cada día de la semana, para siempre
 *   horas-mas     (empleado)  ofrecerse para hacer horas de más esa semana: días, horas y cuántas como mucho
 *   push          (empleado)  activar o quitar los avisos del móvil
 *   gestion       (encargado o gerencia; contratos y ausencias, solo gerencia)
 *   avisos        (el motor, con su clave)  avisar al equipo o a gerencia
 */
import {
  validarSesionEmpleado, nivelDesdeReq, esEncargadoOSuperior, telegramChatDeEmpleado,
  prepararSesion, cuentaDesdeReq, pinNuevoParaCuenta, auditar, initSchema,
} from './_tareas-lib.js';
import { comprobarPublicacion } from './_reglas-semana.js';
import { prepararTablaCuentas, filaACuenta } from './_cuentas.js';
import { prepararEsquemaHorarios } from './_horarios-esquema.js';
import { areaDePlaza, comprobarPeticion, sumarDiasIso, esFinDeSemana, pideSinLibrar, sinLibrar, TEXTO_SIN_LIBRAR } from './_horarios-reglas.js';
import { enviarPush as enviarPushReal, guardarSuscripcion, borrarSuscripcion, llavesVapid } from './_push.js';
import { atenderMotor, esDelMotor, llaveDeLaApp } from './_horarios-motor.js';
import { avisarEmpleado as avisarEmpleadoReal } from './_telegram-empleados.js';
import { avisarTelegram as avisarTelegramReal, conEnlacePanel, escTelegram } from './_telegram.js';
import { GERENCIA, avisarGerencia } from './_avisos.js';
import { revisarReloj, fechaMadrid, msDeMadrid } from './_reloj.js';
import { quienPide } from './_acceso.js';
import { verHoy, marcarVisto } from './_hoy.js';
import { horasDelMes, aCsv, revisarNominas, horasDeMasSemana } from './_nominas.js';
import { misHoras } from './_mis-horas.js';
import { cuadranteSemana, lunesValido, incumpleRestriccion, horaTxt, tiposDeDia } from './_cuadrante.js';
import { bolsaPorRestricciones, preguntasDeLaSemana, repasarPreguntas, responderPregunta } from './_restricciones-bolsa.js';
import { coma, horasQueFaltan, motivosDe, motivosDeLaSemana, textoMotivo } from './_motivos-horas.js';
import { pdfCuadrante } from './_cuadrante-pdf.js';
import { pdfVacaciones } from './_vacaciones-pdf.js';
import { umbralesAvisos, guardarUmbrales } from './_puntualidad.js';
import { verReparto, cerrarReparto, reabrirReparto, proponerReparto, propinasCsv } from './_propinas.js';
import { bolsaDe, bolsasDelCentro, guardarInicio, apuntarMovimiento, borrarMovimiento, avisoSaldoCompensacion, cargarFestivosOficiales, prepararBolsa, declararFestivos, retirarDeclaracion, elegirOrigen, revisarDeclaracion, VERSION_FESTIVOS } from './_festivos.js';
import { diasPorRevisar, decidirDia, quitarDecision } from './_horas-contadas.js';
import { fichaPersona, equipoDe } from './_equipo.js';
import { saldosDelAnio, guardarSaldo, coincidenciasCon } from './_vacaciones.js';
import { verMisVacaciones, pedirVacaciones, anularPedida, resolverPedida, vacacionesPorAprobar, pedidasQuePisan } from './_vacaciones-equipo.js';
import { equipoDelLocal, sinElegirVacaciones } from './_vacaciones-avisos.js';
import { cambiarProceso, guardarContrato, loMioPendiente, sinFestivosPendientes, verPersonal } from './_personal.js';
import { avisarEquipo, avisarGerenciaPersonal } from './_personal-avisos.js';
import { pedirCambio, responderCambio, resolverCambio, cancelarCambio, verCambios } from './_cambios.js';
import { registroDeJornada, pdfRegistro, repararHorasCorregidas, prepararRegistro, borrarAusencia, MAX_DIAS_REGISTRO } from './_registro.js';

// El reloj lo pueden pedir varios a la vez (GitHub, el iPad, cualquier móvil): como mucho una pasada cada 4 min.
const RELOJ_CADA_MS = 4 * 60_000;

const PREFERENCIAS = ['manana', 'tarde', 'librar', 'igual'];
// Horas de más (Coran, 22 dic 2026). Jornada completa: extraordinarias; con 9 h al día como mucho y 2 días
// libres seguidos, no caben más de 45 h a la semana. Media jornada: complementarias; contrato y
// complementarias tienen que quedar por debajo de la jornada completa (ET art. 12.5.c): como mucho 39,5 h.
const JORNADA_COMPLETA = 40;
const TOPE_SEMANA_CON_EXTRAS = 45;
const TOPE_SEMANA_PARCIAL = JORNADA_COMPLETA - 0.5;
const horasTxt = (h) => String(h).replace('.', ',');
const tipoHorasMas = (contrato) => (Number(contrato) >= JORNADA_COMPLETA ? 'extraordinarias' : 'complementarias');
const AREAS = ['sala', 'cocina'];

function dependencias(deps = {}) {
  return {
    enviarPush: deps.enviarPush || enviarPushReal,
    avisarEmpleado: deps.avisarEmpleado || avisarEmpleadoReal,
    avisarTelegram: deps.avisarTelegram || avisarTelegramReal,
    fetch: deps.fetch || globalThis.fetch,
    ahora: deps.ahora || Date.now,
    obtenerClaves: deps.obtenerClaves,
  };
}

const ddmm = (fecha) => `${fecha.slice(8, 10)}/${fecha.slice(5, 7)}`;

/** '2027-W02' → '2027-01-11' (lunes de esa semana ISO). */
export function lunesDeSemanaIso(semana) {
  const m = /^(\d{4})-W(\d{2})$/.exec(String(semana || ''));
  if (!m) return '';
  const enero4 = new Date(Date.UTC(Number(m[1]), 0, 4));
  const dia = (enero4.getUTCDay() + 6) % 7; // 0 = lunes
  enero4.setUTCDate(enero4.getUTCDate() - dia + (Number(m[2]) - 1) * 7);
  return enero4.toISOString().slice(0, 10);
}

function fechaHora(ms) {
  return new Date(Number(ms)).toLocaleString('es-ES', {
    timeZone: 'Europe/Madrid', weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

async function empleadoDe(db, req) {
  const testigo = req.headers?.['x-sesion-empleado'] || req.body?.sesion || '';
  return testigo ? validarSesionEmpleado(db, testigo) : null;
}

async function fichaDe(db, nombre) {
  const r = await db.execute({
    sql: 'SELECT * FROM horario_fichas WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND activo = 1', args: [nombre],
  });
  return r.rows[0] || null;
}

async function semanaAbierta(db, centro) {
  const r = await db.execute({
    sql: `SELECT * FROM horario_semanas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND estado = 'abierta'
          ORDER BY lunes LIMIT 1`, args: [centro],
  });
  return r.rows[0] || null;
}

// ── mis-dias ───────────────────────────────────────────────────────────────────────────────
async function verMisDias(db, emp, ficha, d) {
  const centro = ficha?.centro || emp.centro;
  const semana = await semanaAbierta(db, centro);
  const prefs = { 1: 'igual', 2: 'igual', 3: 'igual', 4: 'igual', 5: 'igual', 6: 'igual', 7: 'igual' };
  for (const p of (await db.execute({
    sql: 'SELECT dia, valor FROM horario_preferencias WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', args: [emp.nombre],
  })).rows) prefs[p.dia] = p.valor;
  const base = { empleado: emp.nombre, tieneFicha: !!ficha, preferencias: prefs, clavePush: (await llavesVapid(db)).publica };
  if (!semana) {
    const prox = await db.execute({
      sql: `SELECT lunes, abre_en FROM horario_semanas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))
            AND estado = 'programada' ORDER BY lunes LIMIT 1`, args: [centro],
    });
    return { ...base, semana: null, proxima: prox.rows[0] || null };
  }
  const area = areaDePlaza(ficha);
  const dias = [];
  for (let i = 0; i < 7; i++) {
    const fecha = sumarDiasIso(semana.lunes, i);
    const pl = await db.execute({
      sql: 'SELECT plazas FROM horario_plazas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha = ? AND area = ?',
      args: [semana.centro, fecha, area],
    });
    const oc = await db.execute({
      sql: `SELECT COUNT(*) AS n FROM horario_peticiones WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha = ?
            AND tipo = 'libre' AND area = ?`, args: [semana.centro, fecha, area],
    });
    const plazas = Number(pl.rows[0]?.plazas || 0);
    const ocupadas = Number(oc.rows[0]?.n || 0);
    const cerrado = sinLibrar(fecha);
    dias.push({ fecha, plazas, ocupadas, quedan: cerrado ? 0 : Math.max(0, plazas - ocupadas), ...(cerrado ? { cerrado } : {}) });
  }
  const mias = (await db.execute({
    sql: `SELECT id, fecha, tipo FROM horario_peticiones WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))
          AND lunes = ? ORDER BY fecha`, args: [emp.nombre, semana.lunes],
  })).rows.map((p) => ({ id: Number(p.id), fecha: p.fecha, tipo: p.tipo }));
  return {
    ...base, area, dias, mias, horasMas: await horasMasDe(db, emp.nombre, ficha, semana),
    semana: { lunes: semana.lunes, cierra_en: Number(semana.cierra_en), cierra_texto: fechaHora(semana.cierra_en) },
  };
}

// ── horas de más ───────────────────────────────────────────────────────────────────────────
/** 'HH:MM' → minutos desde las 07:30 (la madrugada, hasta la 01:30, cuenta en el mismo día); null si no vale. */
function minutosDeLaJornada(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  let min = Number(m[1]) * 60 + Number(m[2]) - (7 * 60 + 30);
  if (min < 0) min += 24 * 60;
  return min;
}

async function horasMasDe(db, nombre, ficha, semana) {
  const tope = Number(ficha?.horas_mas_max || 0);
  const base = { puede: tope > 0, tope, tipo: tipoHorasMas(ficha?.horas_contrato) };
  if (!semana) return { ...base, max: null, dias: [] };
  const where = 'LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND lunes = ?';
  const [dias, max] = await Promise.all([
    db.execute({ sql: `SELECT fecha, desde, hasta FROM horario_disponibilidad WHERE ${where} ORDER BY fecha`, args: [nombre, semana.lunes] }),
    db.execute({ sql: `SELECT max_horas FROM horario_disponibilidad_semana WHERE ${where}`, args: [nombre, semana.lunes] }),
  ]);
  const m = max.rows[0]?.max_horas;
  return { ...base, max: m == null ? null : Number(m), dias: dias.rows.map((x) => ({ fecha: x.fecha, desde: x.desde, hasta: x.hasta })) };
}

/** Guarda lo que ofrece esa semana (sustituye lo anterior). Sin días: no se ofrece. */
async function ofrecerHorasMas(db, emp, ficha, body, d) {
  if (!ficha) return [400, { error: 'Gerencia aún no te ha dado de alta en los horarios.' }];
  const tope = Number(ficha.horas_mas_max || 0);
  if (!(tope > 0)) return [403, { error: 'Para ofrecerte a hacer horas de más, gerencia tiene que activarlo en tu ficha.' }];
  const semana = await semanaAbierta(db, ficha.centro || emp.centro);
  if (!semana || d.ahora() >= Number(semana.cierra_en)) return [409, { error: 'El plazo para pedir ya está cerrado.' }];
  const dias = Array.isArray(body?.dias) ? body.dias : [];
  const fechas = new Set(Array.from({ length: 7 }, (_, i) => sumarDiasIso(semana.lunes, i)));
  const vistos = new Set();
  for (const x of dias) {
    if (!fechas.has(x?.fecha)) return [400, { error: 'Ese día no es de esta semana.' }];
    if (vistos.has(x.fecha)) return [400, { error: 'Has puesto el mismo día dos veces.' }];
    vistos.add(x.fecha);
    const a = minutosDeLaJornada(x.desde);
    const b = minutosDeLaJornada(x.hasta);
    if (a === null || b === null) return [400, { error: 'Hora no válida: van como HH:MM.' }];
    // El generador va por medias horas: un tramo como 17:10–17:50 se quedaría en nada.
    if (a % 30 || b % 30) return [400, { error: 'Las horas van en punto o y media (por ejemplo 17:00 o 17:30).' }];
    if (a >= 18 * 60) return [400, { error: 'Como pronto desde las 07:30.' }];
    if ((b === 0 ? 24 * 60 : b) > 18 * 60) return [400, { error: 'Como tarde hasta la 01:30.' }];
    if (b <= a) return [400, { error: '«Desde» tiene que ir antes que «hasta».' }];
  }
  let max = null;
  if (dias.length) {
    // Sin valor por defecto: si no lo dice, no se le apunta el tope entero.
    max = body?.max;
    if (typeof max !== 'number' || !(max > 0) || !Number.isInteger(max * 2)) return [400, { error: 'Di cuántas horas de más puedes hacer como mucho.' }];
    if (max > tope) return [400, { error: `Como mucho ${tope} h esta semana.` }];
  }
  const libres = (await db.execute({
    sql: "SELECT fecha FROM horario_peticiones WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND lunes = ? AND tipo = 'libre'",
    args: [emp.nombre, semana.lunes],
  })).rows.map((p) => p.fecha);
  const choca = dias.find((x) => libres.includes(x.fecha));
  if (choca) return [409, { error: `El ${ddmm(choca.fecha)} lo has pedido libre: quítalo antes si quieres ofrecerte ese día.` }];
  const where = 'LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND lunes = ?';
  const nombre = ficha.empleado;
  await db.batch([
    { sql: `DELETE FROM horario_disponibilidad WHERE ${where}`, args: [nombre, semana.lunes] },
    { sql: `DELETE FROM horario_disponibilidad_semana WHERE ${where}`, args: [nombre, semana.lunes] },
    ...dias.map((x) => ({
      sql: 'INSERT INTO horario_disponibilidad (centro, lunes, empleado, fecha, desde, hasta, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [semana.centro, semana.lunes, nombre, x.fecha, x.desde, x.hasta, d.ahora()],
    })),
    ...(dias.length ? [{
      sql: 'INSERT INTO horario_disponibilidad_semana (centro, lunes, empleado, max_horas) VALUES (?, ?, ?, ?)',
      args: [semana.centro, semana.lunes, nombre, max],
    }] : []),
  ], 'write');
  return [200, { ok: true }];
}

async function pedirDia(db, emp, ficha, body, d) {
  if (!ficha) return [400, { error: 'Gerencia aún no te ha dado de alta en los horarios.' }];
  const { fecha, tipo } = body || {};
  const area = areaDePlaza(ficha);
  const q = async (sql, args) => (await db.execute({ sql, args })).rows;
  const semana = (await q(`SELECT * FROM horario_semanas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND estado = 'abierta'
    ORDER BY lunes LIMIT 1`, [ficha.centro]))[0];
  const misPeticiones = semana ? await q(`SELECT fecha, tipo FROM horario_peticiones
    WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND lunes = ?`, [emp.nombre, semana.lunes]) : [];
  const contar = `SELECT COUNT(*) FROM horario_peticiones WHERE centro = ? AND fecha = ? AND tipo = 'libre' AND area = ?`;
  const cupo = `SELECT plazas FROM horario_plazas WHERE centro = ? AND fecha = ? AND area = ?`;
  const centro = semana?.centro || ficha.centro;
  const ocupadas = await q(contar.replace('COUNT(*)', 'COUNT(*) AS n'), [centro, fecha || '', area]);
  const plazas = await q(cupo, [centro, fecha || '', area]);
  const ok = comprobarPeticion({
    tipo, fecha, ficha, semana: semana && { ...semana, abre_en: Number(semana.abre_en), cierra_en: Number(semana.cierra_en) },
    ahora: d.ahora(), misPeticiones, ocupadasDia: Number(ocupadas[0]?.n || 0), plazasDia: Number(plazas[0]?.plazas || 0),
    festivos: (await q('SELECT fecha FROM horario_festivos', [])).map((f) => f.fecha),
    ausencias: await q('SELECT desde, hasta FROM horario_ausencias WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', [emp.nombre]),
    peticionesMes: await q(`SELECT fecha, tipo FROM horario_peticiones WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))
      AND substr(fecha, 1, 7) = ?`, [emp.nombre, String(fecha || '').slice(0, 7)]),
  });
  if (!ok.ok) return [409, { error: ok.motivo }];
  // Las reglas de «libre» se comprueban otra vez dentro del mismo INSERT: una sola sentencia es
  // atómica (sin transacciones interactivas). Así, si dos piden a la vez la última plaza, solo
  // entra una; y si alguien toca «Librar» en dos días antes de que la pantalla bloquee el resto
  // (pasó: dos libres en la misma semana), solo entra el primero.
  const valores = [centro, semana.lunes, ficha.empleado, fecha, tipo, tipo === 'libre' ? area : '', d.ahora()];
  const esMio = 'LOWER(TRIM(empleado)) = LOWER(TRIM(?))';
  const yaLibreSemana = `EXISTS (SELECT 1 FROM horario_peticiones WHERE ${esMio} AND lunes = ? AND tipo = 'libre')`;
  // Sábado, domingo o festivo: uno al mes (solo si el día pedido es uno de esos).
  const cuentaFinde = esFinDeSemana(fecha) || (await q('SELECT 1 FROM horario_festivos WHERE fecha = ?', [fecha])).length > 0;
  const yaFindeMes = `EXISTS (SELECT 1 FROM horario_peticiones p WHERE ${esMio.replace('empleado', 'p.empleado')} AND p.tipo = 'libre'
    AND substr(p.fecha, 1, 7) = ? AND (strftime('%w', p.fecha) IN ('0', '6') OR p.fecha IN (SELECT fecha FROM horario_festivos)))`;
  try {
    const r = tipo === 'libre'
      ? await db.execute({
        sql: `INSERT INTO horario_peticiones (centro, lunes, empleado, fecha, tipo, area, creado_en)
              SELECT ?, ?, ?, ?, ?, ?, ? WHERE (${contar}) < COALESCE((${cupo}), 0)
                AND NOT ${yaLibreSemana}${cuentaFinde ? ` AND NOT ${yaFindeMes}` : ''}`,
        args: [...valores, centro, fecha, area, centro, fecha, area, ficha.empleado, semana.lunes,
          ...(cuentaFinde ? [ficha.empleado, String(fecha).slice(0, 7)] : [])],
      })
      : await db.execute({
        sql: `INSERT INTO horario_peticiones (centro, lunes, empleado, fecha, tipo, area, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        args: valores,
      });
    if (!Number(r.rowsAffected)) {
      // Se repite la comprobación para decir el motivo exacto.
      const libre = (await q(`SELECT 1 FROM horario_peticiones WHERE ${esMio} AND lunes = ? AND tipo = 'libre'`, [ficha.empleado, semana.lunes])).length;
      if (libre) return [409, { error: 'Ya tienes un día libre pedido esta semana. El segundo lo pone el horario pegado a ese.' }];
      const finde = cuentaFinde && (await q(yaFindeMes.replace(/^EXISTS /, 'SELECT EXISTS ') + ' AS n', [ficha.empleado, String(fecha).slice(0, 7)]))[0]?.n;
      if (Number(finde)) return [409, { error: 'Ya has pedido un sábado, domingo o festivo este mes.' }];
      return [409, { error: 'No quedan plazas ese día.' }];
    }
    // Un día libre no se ofrece para horas de más: si lo había ofrecido, se quita.
    if (tipo === 'libre') {
      await db.execute({ sql: 'DELETE FROM horario_disponibilidad WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND fecha = ?', args: [ficha.empleado, fecha] });
    }
    return [201, { ok: true, id: Number(r.lastInsertRowid) }];
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message))) return [409, { error: 'Ya tienes una petición ese día. Quítala antes.' }];
    throw e;
  }
}

async function quitarDia(db, emp, id, d) {
  const r = await db.execute({
    sql: `SELECT p.*, s.estado, s.cierra_en FROM horario_peticiones p JOIN horario_semanas s
          ON s.centro = p.centro AND s.lunes = p.lunes WHERE p.id = ? AND LOWER(TRIM(p.empleado)) = LOWER(TRIM(?))`,
    args: [Number(id) || 0, emp.nombre],
  });
  const p = r.rows[0];
  if (!p) return [404, { error: 'No encuentro esa petición.' }];
  if (p.estado !== 'abierta' || d.ahora() >= Number(p.cierra_en)) return [409, { error: 'El plazo ya está cerrado.' }];
  await db.execute({ sql: 'DELETE FROM horario_peticiones WHERE id = ?', args: [p.id] });
  return [200, { ok: true }];
}

async function guardarPreferencias(db, emp, body) {
  const sentencias = [];
  for (let dia = 1; dia <= 7; dia++) {
    const v = body?.[dia] ?? body?.[String(dia)];
    if (v === undefined) continue;
    sentencias.push({
      sql: `INSERT INTO horario_preferencias (empleado, dia, valor) VALUES (?, ?, ?)
            ON CONFLICT(empleado, dia) DO UPDATE SET valor = excluded.valor`,
      args: [emp.nombre, dia, PREFERENCIAS.includes(v) ? v : 'igual'],
    });
  }
  if (sentencias.length) await db.batch(sentencias, 'write');
  return [200, { ok: true }];
}

// ── gestión ────────────────────────────────────────────────────────────────────────────────
const jsonSeguro = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };

async function verGestion(db, q) {
  const centro = q.centro || 'Corte de Manga';
  if (q.que === 'semanas') {
    const r = await db.execute({
      sql: `SELECT s.*, (SELECT COUNT(*) FROM horario_peticiones p WHERE p.centro = s.centro AND p.lunes = s.lunes) AS peticiones
            FROM horario_semanas s WHERE LOWER(TRIM(s.centro)) = LOWER(TRIM(?)) ORDER BY s.lunes DESC LIMIT 20`, args: [centro],
    });
    const cola = (await db.execute({
      sql: 'SELECT lunes, accion, creado_en FROM horario_solicitudes WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) ORDER BY creado_en', args: [centro],
    })).rows.map((f) => ({ lunes: String(f.lunes), accion: String(f.accion), creado_en: Number(f.creado_en) }));
    return [200, { inmediato: !!process.env.GITHUB_DISPATCH_TOKEN, cola,
      semanas: r.rows.map((s) => ({ ...s, abre_en: Number(s.abre_en), cierra_en: Number(s.cierra_en),
        peticiones: Number(s.peticiones), resumen: jsonSeguro(s.resumen) })) }];
  }
  if (q.que === 'semana') {
    const args = [centro, q.lunes || ''];
    const where = 'LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?';
    const [s, p, h, disp, maximos, fichas] = await Promise.all([
      db.execute({ sql: `SELECT * FROM horario_semanas WHERE ${where}`, args }),
      db.execute({ sql: `SELECT * FROM horario_peticiones WHERE ${where} ORDER BY fecha, creado_en`, args }),
      db.execute({ sql: `SELECT * FROM horario_huecos WHERE ${where} ORDER BY fecha, inicio`, args }),
      db.execute({ sql: `SELECT empleado, fecha, desde, hasta FROM horario_disponibilidad WHERE ${where} ORDER BY empleado, fecha`, args }),
      db.execute({ sql: `SELECT empleado, max_horas FROM horario_disponibilidad_semana WHERE ${where}`, args }),
      db.execute('SELECT empleado, horas_contrato, horas_mas_max FROM horario_fichas'),
    ]);
    // Quién se ofrece para hacer horas de más esa semana (Coran, 22 dic 2026).
    const clave = (n) => String(n).trim().toLowerCase();
    const contrato = new Map(fichas.rows.map((f) => [clave(f.empleado), f.horas_contrato]));
    const maxDe = new Map(maximos.rows.map((m) => [clave(m.empleado), m.max_horas == null ? null : Number(m.max_horas)]));
    const horasMas = [];
    // Si le han bajado el tope a 0, lo que ofreció ya no vale.
    const conTope = new Set(fichas.rows.filter((f) => Number(f.horas_mas_max) > 0).map((f) => clave(f.empleado)));
    for (const x of disp.rows.filter((r) => conTope.has(clave(r.empleado)))) {
      let fila = horasMas.find((o) => clave(o.empleado) === clave(x.empleado));
      if (!fila) {
        fila = { empleado: x.empleado, max: maxDe.get(clave(x.empleado)) ?? null, tipo: tipoHorasMas(contrato.get(clave(x.empleado))), dias: [] };
        horasMas.push(fila);
      }
      fila.dias.push({ fecha: x.fecha, desde: x.desde, hasta: x.hasta });
    }
    const semana = s.rows[0] ? { ...s.rows[0], resumen: jsonSeguro(s.rows[0].resumen) } : null;
    // Cómo va a cubrir el generador cada día (festivos, vísperas, días especiales).
    const dias = lunesValido(q.lunes) ? await tiposDeDia(db, centro, q.lunes) : [];
    const sinPublicar = lunesValido(q.lunes) ? (await db.execute({
      sql: `SELECT semana, COUNT(*) AS n FROM horarios WHERE LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))
            AND fecha BETWEEN ? AND ? AND estado = 'pendiente' GROUP BY semana ORDER BY n DESC`,
      args: [centro, q.lunes, sumarDiasIso(q.lunes, 6)],
    })).rows[0] : null;
    // A quién le faltan horas de contrato con los turnos de ahora, por qué, y qué ha contestado si se le ha preguntado.
    let faltanHoras = [];
    if (semana && lunesValido(q.lunes) && ['generada', 'publicada'].includes(String(semana.estado))) {
      try {
        const motivos = motivosDe(semana.resumen);
        const preguntas = new Map((await preguntasDeLaSemana(db, { centro, lunes: q.lunes })).map((x) => [clave(x.empleado), x.estado]));
        faltanHoras = (await horasQueFaltan(db, { centro, lunes: q.lunes })).map((x) => ({ ...x, motivo: textoMotivo(motivos.get(clave(x.empleado))), pregunta: preguntas.get(clave(x.empleado)) || '' }));
      } catch (e) { console.error('Horas que faltan:', e); }
    }
    return [200, { semana, peticiones: p.rows, huecos: h.rows, dias, horasMas, faltanHoras,
      sinPublicar: sinPublicar ? { turnos: Number(sinPublicar.n), semana: String(sinPublicar.semana) } : null }];
  }
  if (q.que === 'fichas') {
    const f = await db.execute({ sql: 'SELECT * FROM horario_fichas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) ORDER BY activo DESC, empleado', args: [centro] });
    const e = await db.execute({ sql: 'SELECT nombre FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) ORDER BY nombre', args: [centro] });
    const con = new Set(f.rows.map((x) => String(x.empleado).trim().toLowerCase()));
    return [200, { fichas: f.rows, sinFicha: e.rows.map((x) => x.nombre).filter((n) => !con.has(String(n).trim().toLowerCase())) }];
  }
  if (q.que === 'calendario') {
    const [f, e] = await Promise.all([
      db.execute('SELECT * FROM horario_festivos ORDER BY fecha'),
      db.execute('SELECT * FROM horario_especiales ORDER BY fecha'),
    ]);
    return [200, { festivos: f.rows, especiales: e.rows }];
  }
  if (q.que === 'ausencias') {
    const r = await db.execute('SELECT * FROM horario_ausencias ORDER BY desde DESC');
    return [200, { ausencias: r.rows }];
  }
  if (q.que === 'restricciones') {
    const r = await db.execute({
      sql: `SELECT id, empleado, fecha, tipo, hora, nota, de_su_parte FROM horario_restricciones
            WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? ORDER BY fecha, empleado, id`,
      args: [centro, /^\d{4}-\d{2}-\d{2}$/.test(q.desde || '') ? q.desde : '0000-00-00'],
    });
    return [200, { restricciones: r.rows.map((x) => ({ ...x, id: Number(x.id) })) }];
  }
  return [400, { error: 'Falta qué consultar' }];
}

/**
 * Restricción de gerencia (Coran, 9 dic 2026): obligatoria para el motor, que no la rompe nunca.
 * Si la semana ya está generada no cambia sola: se avisa, y de si su turno de ahora choca.
 */
async function guardarRestriccion(db, req, d) {
  const q = req.query || {};
  const b = req.body || {};
  const lunesDe = (f) => sumarDiasIso(f, -((new Date(`${f}T12:00:00Z`).getUTCDay() + 6) % 7));
  if (req.method === 'DELETE') {
    const vieja = (await db.execute({ sql: 'SELECT centro, fecha FROM horario_restricciones WHERE id = ?', args: [Number(q.id) || 0] })).rows[0];
    await db.execute({ sql: 'DELETE FROM horario_restricciones WHERE id = ?', args: [Number(q.id) || 0] });
    // Si iba a su bolsa y la semana ya está publicada, el descuento se quita.
    if (vieja) await bolsaPorRestricciones(db, { centro: String(vieja.centro), lunes: lunesDe(String(vieja.fecha)) }, d);
    return [200, { ok: true }];
  }
  const textoCambios = (cambios) => cambios.map((c) => (c.pregunta === 'pendiente'
    ? `La semana ya está publicada: se le pregunta si las ${coma(c.faltan)} h que le faltan salen de su bolsa.`
    : c.pregunta === 'sin_horas' ? `Le faltan ${coma(c.faltan)} h, pero en la bolsa tiene ${coma(c.tiene)}: no se le pregunta ni se le resta nada.`
      : c.horas < 0 ? `Se le descuentan ${coma(-c.horas)} h de su bolsa: ya dijo que sí.` : 'Se quita el descuento de su bolsa.'));
  if (req.method === 'PUT') {
    // Cambiar «la ha pedido él» en una restricción ya puesta.
    const r = (await db.execute({ sql: 'SELECT centro, fecha FROM horario_restricciones WHERE id = ?', args: [Number(q.id) || 0] })).rows[0];
    if (!r) return [404, { error: 'Esa restricción ya no existe.' }];
    await db.execute({ sql: 'UPDATE horario_restricciones SET de_su_parte = ? WHERE id = ?', args: [b.de_su_parte ? 1 : 0, Number(q.id)] });
    const cambios = await bolsaPorRestricciones(db, { centro: String(r.centro), lunes: lunesDe(String(r.fecha)) }, d);
    return [200, { ok: true, avisos: textoCambios(cambios) }];
  }
  if (req.method !== 'POST') return [405, { error: 'Method not allowed' }];
  const centro = q.centro || b.centro || 'Corte de Manga';
  const fecha = String(b.fecha || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || Number.isNaN(Date.parse(`${fecha}T00:00:00Z`))) return [400, { error: 'Fecha no válida.' }];
  const tipo = String(b.tipo || '');
  if (!['dia', 'desde', 'antes'].includes(tipo)) return [400, { error: 'Elige qué no puede: todo el día, a partir de una hora o antes de una hora.' }];
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(b.hora || '').trim());
  if (tipo !== 'dia' && !m) return [400, { error: 'Pon la hora (HH:MM).' }];
  const hora = tipo === 'dia' ? '' : `${m[1]}:${m[2]}`;
  const ficha = (await db.execute({
    sql: `SELECT empleado FROM horario_fichas WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))
          AND LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND activo = 1`,
    args: [String(b.empleado || ''), centro],
  })).rows[0];
  if (!ficha) return [400, { error: 'Esa persona no tiene ficha en este local (Horarios → Plantilla).' }];
  const empleado = String(ficha.empleado).trim();
  const r = await db.execute({
    sql: `INSERT INTO horario_restricciones (centro, empleado, fecha, tipo, hora, nota, creado_por, creado_en, de_su_parte)
          VALUES (?, ?, ?, ?, ?, ?, 'ADMIN', ?, ?)`,
    args: [centro, empleado, fecha, tipo, hora, String(b.nota || '').trim().slice(0, 200), d.ahora(), b.de_su_parte ? 1 : 0],
  });

  const avisos = [];
  const lunes = lunesDe(fecha);
  // «La ha pedido él» con la semana ya publicada: el descuento en su bolsa se apunta ya.
  avisos.push(...textoCambios(await bolsaPorRestricciones(db, { centro, lunes }, d)));
  const semana = (await db.execute({
    sql: 'SELECT estado FROM horario_semanas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?', args: [centro, lunes],
  })).rows[0];
  const ddmm = `${lunes.slice(8, 10)}/${lunes.slice(5, 7)}`;
  if (['cerrada', 'generada'].includes(String(semana?.estado))) {
    avisos.push(`La semana del ${ddmm} ya está generada: esto cuenta cuando se vuelva a generar. Para que cuente ya, cambia su turno a mano o reabre el plazo.`);
  } else if (String(semana?.estado) === 'publicada') {
    avisos.push(`La semana del ${ddmm} ya está publicada: el motor no la vuelve a hacer. Si hace falta, cambia su turno a mano o reabre la semana.`);
  }
  const turnos = (await db.execute({
    sql: `SELECT hora_entrada, hora_salida, estado FROM horarios WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))
          AND LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha = ? ORDER BY hora_entrada`,
    args: [empleado, centro, fecha],
  })).rows.filter((h) => String(h.estado).trim().toLowerCase() !== 'rechazado');
  const choca = turnos.filter((h) => incumpleRestriccion({ tipo, hora }, h));
  if (choca.length) avisos.push(`Ahora mismo ese día tiene ${choca.map(horaTxt).join(' y ')}: choca con lo que acabas de marcar.`);
  return [200, { ok: true, id: Number(r.lastInsertRowid ?? 0), avisos }];
}

/**
 * Un refuerzo de la app ({ area, desde: 'HH:MM', hasta: 'HH:MM', personas }) en las franjas de media
 * hora del motor (la 0 empieza a las 7:30; la 36 es la 1:30). Redondea hacia fuera: cubre todo lo pedido.
 */
function refuerzoEnFranjas(r = {}) {
  const area = String(r.area || '');
  if (!AREAS.includes(area)) return { error: 'El refuerzo es de sala o cocina.' };
  const personas = Math.round(Number(r.personas));
  if (!(personas >= 1 && personas <= 5)) return { error: 'Refuerzo: de 1 a 5 personas.' };
  const min = (h) => {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(h || '').trim());
    return m ? (Number(m[1]) * 60 + Number(m[2]) - (7 * 60 + 30) + 24 * 60) % (24 * 60) : null;
  };
  const a = min(r.desde), b = min(r.hasta);
  if (a === null || b === null) return { error: 'Refuerzo: las horas van como HH:MM.' };
  const desde = Math.floor(a / 30), hasta = Math.ceil((b === 0 ? 24 * 60 : b) / 30);
  if (desde >= 36) return { error: 'Refuerzo: como pronto desde las 07:30.' };
  if (hasta > 36) return { error: 'Refuerzo: como tarde hasta la 01:30.' };
  if (hasta <= desde) return { error: 'Refuerzo: «desde» tiene que ir antes que «hasta».' };
  return { desde, hasta, area, personas };
}

const NOMBRE_AUSENCIA = {
  vacaciones: { apuntada: 'vacaciones apuntadas', suya: 'sus vacaciones' },
  baja: { apuntada: 'una baja apuntada', suya: 'su baja' },
  compensacion: { apuntada: 'una compensación apuntada', suya: 'su compensación' },
};
const fechaCortaEs = (f) => new Date(`${f}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
const tramoAusencia = (a) => (a.hasta ? `del ${fechaCortaEs(a.desde)} al ${fechaCortaEs(a.hasta)}` : `desde el ${fechaCortaEs(a.desde)}, sin fecha de vuelta`);

async function cambiarGestion(db, req, esAdmin, d = { ahora: Date.now }) {
  const q = req.query || {};
  const b = req.body || {};
  const soloAdmin = ['ficha', 'ausencia'].includes(q.que);
  if (soloAdmin && !esAdmin) return [403, { error: 'Solo gerencia puede cambiar contratos y ausencias.' }];
  if (q.que === 'ficha' && req.method === 'PUT') {
    const areas = String(b.areas || 'sala').split(',').map((a) => a.trim()).filter((a) => AREAS.includes(a));
    const horas = Number(b.horas_contrato);
    if (!b.empleado || !areas.length || !(horas >= 0 && horas <= 40)) return [400, { error: 'Ficha incompleta (nombre, área y horas de 0 a 40).' }];
    const max = b.horas_max === '' || b.horas_max == null ? null : Math.min(40, Number(b.horas_max));
    // Tope de horas de más por semana (22 dic 2026). Sin el campo (app sin actualizar), se queda como estaba.
    let deMas = null;
    if (b.horas_mas_max !== undefined) {
      deMas = b.horas_mas_max === '' || b.horas_mas_max == null ? 0 : Number(b.horas_mas_max);
      if (!(deMas >= 0)) return [400, { error: 'Horas de más: pon un número de horas (0 si no puede).' }];
      if (horas < JORNADA_COMPLETA && horas + deMas > TOPE_SEMANA_PARCIAL) {
        return [400, { error: `Media jornada: contrato y horas de más tienen que quedar por debajo de ${JORNADA_COMPLETA} h (como mucho ${horasTxt(Math.max(0, TOPE_SEMANA_PARCIAL - horas))} h de más).` }];
      }
      if (horas >= JORNADA_COMPLETA && horas + deMas > TOPE_SEMANA_CON_EXTRAS) {
        return [400, { error: `Jornada completa: como mucho ${TOPE_SEMANA_CON_EXTRAS - horas} h de más a la semana (9 h al día, 5 días).` }];
      }
    }
    await db.execute({
      sql: `INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, horas_max, produccion, puede_abrir, puede_cerrar,
              turno_fijo, preferencia, alta, baja, activo, actualizado_en, horas_mas_max) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,COALESCE(?, 0))
            ON CONFLICT(empleado) DO UPDATE SET centro = excluded.centro, areas = excluded.areas,
              horas_contrato = excluded.horas_contrato, horas_max = excluded.horas_max, produccion = excluded.produccion,
              puede_abrir = excluded.puede_abrir, puede_cerrar = excluded.puede_cerrar, turno_fijo = excluded.turno_fijo,
              preferencia = excluded.preferencia, alta = excluded.alta, baja = excluded.baja, activo = 1,
              actualizado_en = excluded.actualizado_en,
              horas_mas_max = CASE WHEN ? IS NULL THEN horario_fichas.horas_mas_max ELSE excluded.horas_mas_max END`,
      args: [String(b.empleado).trim(), b.centro || 'Corte de Manga', areas.join(','), horas, max, b.produccion ? 1 : 0,
        b.puede_abrir === false ? 0 : 1, b.puede_cerrar === false ? 0 : 1, /^\d{2}:\d{2}-\d{2}:\d{2}$/.test(b.turno_fijo || '') ? b.turno_fijo : '',
        ['manana', 'tarde', 'solo_manana', 'solo_tarde'].includes(b.preferencia) ? b.preferencia : '', b.alta || '2000-01-01', b.baja || '', Date.now(),
        deMas, deMas],
    });
    // Tipo de contrato y fechas (api/_personal.js). Sin el campo (app sin actualizar), se quedan como estaban.
    return b.contrato === undefined ? [200, { ok: true }] : guardarContrato(db, b.empleado, b.contrato || {});
  }
  if (q.que === 'ficha' && req.method === 'DELETE') {
    await db.execute({ sql: 'UPDATE horario_fichas SET activo = 0 WHERE empleado = ?', args: [q.empleado || ''] });
    return [200, { ok: true }];
  }
  if (q.que === 'festivo') {
    if (req.method === 'DELETE') { await db.execute({ sql: 'DELETE FROM horario_festivos WHERE fecha = ?', args: [q.fecha || ''] }); return [200, { ok: true }]; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '')) return [400, { error: 'Fecha no válida' }];
    await prepararBolsa(db);
    // «centros»: vacío = de todos los locales; si no, solo de esos. Si no se manda, se deja como estaba.
    const centros = typeof b.centros === 'string' ? b.centros.split(',').map((c) => c.trim()).filter(Boolean).join(',') : null;
    await db.execute({
      sql: `INSERT INTO horario_festivos (fecha, nombre, modo, centros) VALUES (?, ?, ?, ?)
            ON CONFLICT(fecha) DO UPDATE SET nombre = excluded.nombre, modo = excluded.modo,
              centros = CASE WHEN ? IS NULL THEN horario_festivos.centros ELSE excluded.centros END`,
      args: [b.fecha, b.nombre || '', b.modo === 'normal' ? 'normal' : 'fuerte', centros ?? '', centros],
    });
    return [200, { ok: true }];
  }
  if (q.que === 'especial') {
    if (req.method === 'DELETE') { await db.execute({ sql: 'DELETE FROM horario_especiales WHERE fecha = ?', args: [q.fecha || ''] }); return [200, { ok: true }]; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '')) return [400, { error: 'Fecha no válida' }];
    const plantilla = ['L', 'M', 'X', 'J', 'V', 'S', 'D'].includes(b.plantilla) ? b.plantilla : '';
    // Refuerzos (gente de más en unas horas): si no se mandan, se quedan los que había.
    let refuerzos = null;
    if (Array.isArray(b.refuerzos)) {
      refuerzos = [];
      for (const r of b.refuerzos) {
        const x = refuerzoEnFranjas(r);
        if (x.error) return [400, { error: x.error }];
        refuerzos.push(x);
      }
    }
    await db.execute({
      sql: `INSERT INTO horario_especiales (fecha, plantilla, refuerzos, notas) VALUES (?, ?, ?, ?)
            ON CONFLICT(fecha) DO UPDATE SET plantilla = excluded.plantilla, notas = excluded.notas,
              refuerzos = CASE WHEN ? IS NULL THEN horario_especiales.refuerzos ELSE excluded.refuerzos END`,
      args: [b.fecha, plantilla, JSON.stringify(refuerzos || []), b.notas || '', refuerzos && JSON.stringify(refuerzos)],
    });
    return [200, { ok: true }];
  }
  if (q.que === 'restriccion') return guardarRestriccion(db, req, d);
  if (q.que === 'ausencia') {
    if (req.method === 'DELETE') { await borrarAusencia(db, req, q.id); return [200, { ok: true }]; }
    if (!b.empleado || !/^\d{4}-\d{2}-\d{2}$/.test(b.desde || '')) return [400, { error: 'Falta la persona o la fecha de inicio.' }];
    if (b.hasta && (!/^\d{4}-\d{2}-\d{2}$/.test(b.hasta) || b.hasta < b.desde)) return [400, { error: '«Hasta» no puede ser antes que «Desde».' }];
    const tipo = ['vacaciones', 'baja', 'compensacion'].includes(b.tipo) ? b.tipo : 'vacaciones';
    // Compensación de festivo: horas que gasta cada día (vacío = las de su turno ese día, o su contrato ÷ 5).
    const horasDia = tipo === 'compensacion' && b.horas_dia !== '' && b.horas_dia != null && Number(b.horas_dia) > 0 ? Number(b.horas_dia) : null;
    await prepararBolsa(db);
    const pisadas = (await db.execute({
      sql: `SELECT tipo, desde, hasta FROM horario_ausencias WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))
            AND desde <= ? AND (hasta = '' OR hasta >= ?) ORDER BY desde`,
      args: [b.empleado, b.hasta || '9999-12-31', b.desde],
    })).rows;
    const repetida = pisadas.find((a) => a.tipo === tipo);
    if (repetida) return [409, { error: `${String(b.empleado).trim()} ya tiene ${NOMBRE_AUSENCIA[tipo].apuntada} ${tramoAusencia(repetida)}. Quítala antes si quieres cambiar las fechas.` }];
    // La norma es que no libren dos a la vez: antes de apuntarlo se dice con quién coincide y hay que confirmarlo
    // (Coran, 26 dic 2026).
    let avisos = [];
    try { avisos = await coincidenciasCon(db, { empleado: b.empleado, desde: b.desde, hasta: b.hasta || '', tipo }); } catch { /* sin datos */ }
    try { avisos.push(...await pedidasQuePisan(db, { empleado: b.empleado, desde: b.desde, hasta: b.hasta || '', tipo })); } catch { /* sin datos */ }
    if (avisos.length) avisos.push('La norma es que no libren dos a la vez.');
    // Una ausencia sin fecha de fin (una baja) no se mira día a día.
    if (tipo !== 'baja' && b.hasta && pideSinLibrar({ tipo, desde: b.desde, hasta: b.hasta })) avisos.push(`${TEXTO_SIN_LIBRAR} Tú sí puedes apuntarlos.`);
    if (avisos.length && tipo !== 'baja' && b.confirmar !== true) {
      return [409, { requiere_confirmacion: true, avisos, error: `Sin apuntar todavía. ${avisos.join(' ')}` }];
    }
    await db.execute({ sql: 'INSERT INTO horario_ausencias (empleado, desde, hasta, tipo, horas_dia) VALUES (?, ?, ?, ?, ?)', args: [b.empleado, b.desde, b.hasta || '', tipo, horasDia] });
    // Encima de otra de distinto tipo: vale, pero cada día cuenta una sola vez (baja, luego compensación, luego vacaciones).
    for (const a of pisadas) {
      const gana = [tipo, a.tipo].includes('baja') ? 'baja' : 'compensación';
      avisos.push(`Se pisa con ${NOMBRE_AUSENCIA[a.tipo]?.suya || 'otra ausencia'} ${tramoAusencia(a)}: esos días cuentan como ${gana}.`);
    }
    if (tipo === 'compensacion') {
      try { avisos.push(...await avisoSaldoCompensacion(db, { empleado: b.empleado }, d.ahora())); } catch { /* sin datos */ }
    }
    return [200, { ok: true, avisos }];
  }
  if (q.que === 'hueco' && req.method === 'PUT') {
    await db.execute({ sql: 'UPDATE horario_huecos SET quien = ? WHERE id = ?', args: [String(b.quien || '').slice(0, 80), Number(b.id) || 0] });
    return [200, { ok: true }];
  }
  return [400, { error: 'Cambio no reconocido' }];
}

// ── despertar al motor (GitHub Actions) ─────────────────────────────────────────────────────
// Con GITHUB_DISPATCH_TOKEN (llave «fine-grained» de este repositorio con permiso Actions: lectura y
// escritura) la app lanza una pasada del motor al momento. Lo pedido se apunta SIEMPRE en
// horario_solicitudes y la pasada lo recoge: si GitHub pierde o cancela la orden, la siguiente lo hace.
const MOTOR_CADA_MS = 10 * 60_000;      // el reloj no despierta al motor más de una vez cada 10 min por local
const SOLICITUD_OLVIDADA_MS = 2 * 60_000;
// Sin noticias del motor en 1 hora (GitHub se salta sus pasadas programadas), se le despierta: así también
// se programan las semanas nuevas. Si se le acaba de despertar y aún no ha dado señales, no se insiste.
const MOTOR_PASADA_MAX_MS = 60 * 60_000;

const leerConfig = async (db, clave) => Number((await db.execute({ sql: 'SELECT valor FROM horario_config WHERE clave = ?', args: [clave] })).rows[0]?.valor || 0);
const guardarConfig = (db, clave, valor) => db.execute({
  sql: 'INSERT INTO horario_config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor', args: [clave, String(valor)],
});

/** Locales que lleva el motor (los que ya tienen semanas): nunca se empieza uno nuevo desde aquí. */
async function localesDelMotor(db) {
  const r = (await db.execute('SELECT DISTINCT centro FROM horario_semanas')).rows.map((f) => String(f.centro));
  return r.length ? r : ['Corte de Manga'];
}

/** Lanza una pasada (`ciclo`) del motor para ese local. → {estado: 'lanzado'|'sin_llave'|'reciente'|'rechazado'|'error'} */
async function despertarMotor(db, centro, d, { forzar = false } = {}) {
  const token = process.env.GITHUB_DISPATCH_TOKEN;
  if (!token) return { estado: 'sin_llave' };
  const clave = `motor_lanzado:${centro}`;
  const ahora = d.ahora();
  if (!forzar) {
    const ultima = await leerConfig(db, clave);
    if (ultima && ahora - ultima < MOTOR_CADA_MS) return { estado: 'reciente' };
  }
  const repo = process.env.GITHUB_REPO || 'coran92-eng/fichajes-corte-manga';
  let r;
  try {
    r = await d.fetch(`https://api.github.com/repos/${repo}/actions/workflows/horarios.yml/dispatches`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      body: JSON.stringify({ ref: process.env.GITHUB_REF_HORARIOS || 'main', inputs: { accion: 'ciclo', centro } }),
    });
  } catch (e) {
    console.error('Despertar al motor:', e);
    return { estado: 'error' };
  }
  if (r.status === 204) {
    await guardarConfig(db, clave, ahora);
    return { estado: 'lanzado' };
  }
  console.error(`Despertar al motor: GitHub respondió ${r.status}`);
  return { estado: [401, 403, 404].includes(r.status) ? 'rechazado' : 'error', status: r.status };
}

/** Locales con algo atrasado: plazo por abrir o por cerrar, semana cerrada sin generar o petición sin recoger. */
async function localesAtrasados(db, ahora) {
  const semanas = (await db.execute({
    sql: `SELECT centro, estado, resumen FROM horario_semanas
          WHERE (estado = 'programada' AND abre_en <= ?) OR (estado = 'abierta' AND cierra_en <= ?) OR estado = 'cerrada'`,
    args: [ahora, ahora],
  })).rows.filter((f) => f.estado !== 'cerrada' || !jsonSeguro(f.resumen)?.error);
  const olvidadas = (await db.execute({
    sql: 'SELECT centro FROM horario_solicitudes WHERE creado_en <= ?', args: [ahora - SOLICITUD_OLVIDADA_MS],
  })).rows;
  return [...new Set([...semanas, ...olvidadas].map((f) => String(f.centro)))];
}

/** Desde el reloj: si algo va atrasado (GitHub no garantiza su hora), despierta al motor. */
async function motorAlDia(db, d) {
  if (!process.env.GITHUB_DISPATCH_TOKEN) return [];
  const ahora = d.ahora();
  const centros = new Set(await localesAtrasados(db, ahora));
  if (ahora - await leerConfig(db, 'motor_ultima_pasada') > MOTOR_PASADA_MAX_MS) {
    for (const c of await localesDelMotor(db)) {
      if (ahora - await leerConfig(db, `motor_lanzado:${c}`) > MOTOR_PASADA_MAX_MS) centros.add(c);
    }
  }
  const lanzados = [];
  for (const centro of centros) {
    if ((await despertarMotor(db, centro, d)).estado === 'lanzado') lanzados.push(centro);
  }
  return lanzados;
}

/** Alta, cambios y PIN de las cuentas de gerencia propias (api/_cuentas.js). */
async function gestionarCuentas(db, req, d) {
  await prepararTablaCuentas(db);
  const b = req.body || {};
  const texto = (x, max) => String(x ?? '').trim().slice(0, max);
  const listaDe = (x, max) => (Array.isArray(x) ? [...new Set(x.map((v) => texto(v, 60)).filter(Boolean))].slice(0, max) : null);
  const ver = (f) => { const c = filaACuenta(f); delete c.pin_hash; return c; };
  if (req.method === 'GET') {
    return [200, { cuentas: (await db.execute('SELECT * FROM cuentas_gerencia ORDER BY nombre')).rows.map(ver) }];
  }
  if (req.method === 'POST') {
    const nombre = texto(b.nombre, 40);
    if (!nombre) return [400, { error: 'Pon el nombre de la persona.' }];
    const ya = (await db.execute({ sql: 'SELECT 1 FROM cuentas_gerencia WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', args: [nombre] })).rows[0];
    if (ya) return [409, { error: 'Ya hay una cuenta con ese nombre.' }];
    const nuevo = await pinNuevoParaCuenta(db);
    if (!nuevo) return [503, { error: 'No se ha podido generar un PIN. Prueba otra vez.' }];
    const r = await db.execute({
      sql: 'INSERT INTO cuentas_gerencia (nombre, pin_hash, activa, locales, personas, creado_en) VALUES (?, ?, 1, ?, ?, ?)',
      args: [nombre, nuevo.pin_hash, JSON.stringify(listaDe(b.locales, 10) || []), JSON.stringify(listaDe(b.personas, 30) || []), d.ahora()],
    });
    const id = Number(r.lastInsertRowid);
    await auditar(db, req, { tipo_evento: 'CUENTA_GERENCIA_CREADA', entidad: 'cuentas_gerencia', entidad_id: String(id), payload: { nombre } }).catch(() => {});
    return [200, { ok: true, id, pin: nuevo.pin }];
  }
  if (req.method === 'PUT') {
    const id = Number(b.id) || 0;
    const f = (await db.execute({ sql: 'SELECT * FROM cuentas_gerencia WHERE id = ?', args: [id] })).rows[0];
    if (!f) return [404, { error: 'Esa cuenta no existe.' }];
    const cambios = [], args = [];
    const locales = listaDe(b.locales, 10), personas = listaDe(b.personas, 30);
    if (locales) { cambios.push('locales = ?'); args.push(JSON.stringify(locales)); }
    if (personas) { cambios.push('personas = ?'); args.push(JSON.stringify(personas)); }
    if (typeof b.activa === 'boolean') { cambios.push('activa = ?'); args.push(b.activa ? 1 : 0); }
    let pin = null;
    if (b.nuevo_pin) {
      const nuevo = await pinNuevoParaCuenta(db);
      if (!nuevo) return [503, { error: 'No se ha podido generar un PIN. Prueba otra vez.' }];
      cambios.push('pin_hash = ?'); args.push(nuevo.pin_hash); pin = nuevo.pin;
    }
    if (!cambios.length) return [400, { error: 'Nada que cambiar.' }];
    await db.execute({ sql: `UPDATE cuentas_gerencia SET ${cambios.join(', ')} WHERE id = ?`, args: [...args, id] });
    await auditar(db, req, {
      tipo_evento: 'CUENTA_GERENCIA_CAMBIADA', entidad: 'cuentas_gerencia', entidad_id: String(id),
      payload: { nombre: f.nombre, locales, personas, activa: b.activa, nuevo_pin: !!pin },
    }).catch(() => {});
    return [200, pin ? { ok: true, pin } : { ok: true }];
  }
  return [405, { error: 'Method not allowed' }];
}

/**
 * Reabrir el plazo de una semana ya generada (y sin publicar) mientras no haya vencido: se descarta
 * la propuesta del motor (turnos 'auto' pendientes y huecos); lo puesto a mano y lo validado se
 * quedan. El equipo vuelve a poder pedir y, al cerrarse el plazo, el motor la genera de nuevo.
 */
async function reabrirPlazo(db, q, d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.lunes || '')) return [400, { error: 'Falta el lunes de la semana.' }];
  const centro = q.centro || 'Corte de Manga';
  const donde = 'LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?';
  const s = (await db.execute({ sql: `SELECT estado, cierra_en FROM horario_semanas WHERE ${donde}`, args: [centro, q.lunes] })).rows[0];
  if (!s) return [404, { error: 'Esa semana no está programada.' }];
  if (!['generada', 'cerrada'].includes(String(s.estado))) return [409, { error: 'Solo se reabre una semana generada o cerrada y sin publicar.' }];
  // Hasta cuándo pueden pedir. Si su plazo ya pasó (p. ej., se generó «al momento» sin abrirlo; Coran,
  // 9 dic 2026, semana del 21/12), se elige un día: al menos 2 días desde hoy (como el motor, PLAZO_MINIMO)
  // y antes de que empiece la semana, para que dé tiempo a generar y validar.
  const hoy = fechaMadrid(d.ahora());
  let cierra = Number(s.cierra_en);
  if (q.hasta || cierra <= d.ahora()) {
    if (q.lunes <= hoy) return [409, { error: 'Esa semana ya ha empezado: no se puede reabrir el plazo.' }];
    const minimo = sumarDiasIso(hoy, 2);
    const hasta = /^\d{4}-\d{2}-\d{2}$/.test(q.hasta || '') ? q.hasta : minimo;
    if (hasta < minimo) return [409, { error: `Deja al menos 2 días para pedir: elige el ${ddmm(minimo)} o más tarde.` }];
    if (hasta >= q.lunes) return [409, { error: `El plazo tiene que cerrarse antes de que empiece la semana (el ${ddmm(q.lunes)}).` }];
    cierra = msDeMadrid(hasta, '23:59');
  }
  const domingo = new Date(Date.parse(`${q.lunes}T00:00:00Z`) + 6 * 86400000).toISOString().slice(0, 10);
  await db.execute({
    sql: `DELETE FROM horarios WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha BETWEEN ? AND ?
          AND estado = 'pendiente' AND notas = 'auto'`,
    args: [centro, q.lunes, domingo],
  });
  await db.execute({ sql: `DELETE FROM horario_huecos WHERE ${donde}`, args: [centro, q.lunes] });
  await db.execute({ sql: `UPDATE horario_semanas SET estado = 'abierta', resumen = '{}', cierra_en = ?, actualizado_en = ? WHERE ${donde}`,
    args: [cierra, d.ahora(), centro, q.lunes] });
  // El motor reparte los cupos de días libres de la semana y avisa al equipo («Ya puedes pedir tus días»).
  await db.execute({ sql: 'INSERT OR REPLACE INTO horario_solicitudes (centro, lunes, accion, creado_en) VALUES (?, ?, ?, ?)',
    args: [centro, q.lunes, 'abrir', d.ahora()] });
  try { await despertarMotor(db, centro, d, { forzar: true }); } catch { /* lo recoge la próxima pasada */ }
  return [200, { ok: true, mensaje: `Plazo reabierto hasta el ${fechaHora(cierra)}. Al equipo le llega el aviso para pedir sus días; al cerrarse, se genera de nuevo con todas las peticiones.` }];
}

/**
 * Reabrir una semana YA publicada (Coran, 26 dic 2026: publicó la del 18/01 y necesitaba rehacerla).
 * Vuelve a borrador: no se borra ningún turno, pero deja de estar publicada y el equipo deja de verla.
 * Desde ahí se retoca, se vuelve a generar o se reabre el plazo, como con cualquier semana generada.
 * Solo antes de que empiece: con la semana en marcha, los fichajes ya se miran contra ese horario.
 */
async function volverABorrador(db, req, d) {
  const q = req.query || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.lunes || '')) return [400, { error: 'Falta el lunes de la semana.' }];
  const centro = q.centro || 'Corte de Manga';
  const donde = 'LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?';
  const s = (await db.execute({ sql: `SELECT estado FROM horario_semanas WHERE ${donde}`, args: [centro, q.lunes] })).rows[0];
  if (!s) return [404, { error: 'Esa semana no está programada.' }];
  if (String(s.estado) !== 'publicada') return [409, { error: 'Esa semana no está publicada: ya puedes retocarla o volver a generarla.' }];
  if (q.lunes <= fechaMadrid(d.ahora())) return [409, { error: 'Esa semana ya ha empezado: los cambios se hacen a mano, turno a turno.' }];
  const domingo = sumarDiasIso(q.lunes, 6);
  const turnos = (await db.execute({
    sql: `SELECT id, TRIM(empleado) AS empleado FROM horarios WHERE LOWER(TRIM(COALESCE(centro, ''))) = LOWER(TRIM(?))
          AND fecha BETWEEN ? AND ? AND LOWER(TRIM(estado)) = 'validado'`,
    args: [centro, q.lunes, domingo],
  })).rows;
  // Las dos cosas a la vez: a medias, el equipo vería un horario que gerencia ya no da por bueno (o al revés).
  await db.batch([
    { sql: `UPDATE horarios SET estado = 'pendiente' WHERE LOWER(TRIM(COALESCE(centro, ''))) = LOWER(TRIM(?))
            AND fecha BETWEEN ? AND ? AND LOWER(TRIM(estado)) = 'validado'`, args: [centro, q.lunes, domingo] },
    { sql: `UPDATE horario_semanas SET estado = 'generada', actualizado_en = ? WHERE ${donde}`, args: [d.ahora(), centro, q.lunes] },
  ], 'write');
  // Los cambios de turno que estaban a medias se hacían sobre un horario que ya no vale.
  const ids = turnos.map((t) => Number(t.id));
  if (ids.length) {
    const marcas = ids.map(() => '?').join(',');
    try {
      await db.execute({
        sql: `UPDATE horario_cambios SET estado = 'cancelado', resuelto_en = ? WHERE estado IN ('espera_companero', 'espera_gerencia')
              AND (horario_id IN (${marcas}) OR horario_id_companero IN (${marcas}))`, args: [d.ahora(), ...ids, ...ids],
      });
    } catch (e) { if (!/no such table/i.test(String(e?.message))) console.error('Cambios de turno al reabrir:', e); }
  }
  // Lo que se hubiera descontado de la bolsa por esa semana se quita: se vuelve a calcular al publicarla.
  try { await bolsaPorRestricciones(db, { centro, lunes: q.lunes }, d); } catch (e) { console.error('Bolsa por restricciones:', e); }
  const nombres = [...new Map(turnos.map((t) => [String(t.empleado).toLowerCase(), t.empleado])).values()];
  if (nombres.length) {
    try {
      await d.enviarPush(db, nombres, {
        titulo: 'Se está rehaciendo tu horario',
        cuerpo: `Semana del ${ddmm(q.lunes)}: el que viste ya no vale. Te avisamos cuando esté el nuevo.`,
        url: `/mi-semana.html?lunes=${q.lunes}`,
      });
    } catch (e) { console.error('Aviso de semana reabierta:', e); }
  }
  try {
    await auditar(db, req, { tipo_evento: 'SEMANA_REABIERTA', entidad: 'horarios', entidad_id: q.lunes, centro, payload: { lunes: q.lunes, turnos: turnos.length } });
  } catch { /* sin tabla de auditoría (pruebas) */ }
  return [200, { ok: true, turnos: turnos.length, avisados: nombres.length,
    mensaje: `La semana del ${ddmm(q.lunes)} vuelve a ser un borrador con sus ${turnos.length} turnos. Al equipo le llega el aviso de que se está rehaciendo.` }];
}

async function lanzarMotor(db, q, d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.lunes || '')) return [400, { error: 'Falta el lunes de la semana.' }];
  const centro = q.centro || 'Corte de Manga';
  // Revisión del 22 dic 2026: rehacer una semana publicada pondría turnos nuevos encima de los que el equipo
  // ya tiene, y una que ya ha pasado no tiene sentido. El motor también lo rechaza; aquí se dice al momento.
  const sem = (await db.execute({
    sql: 'SELECT estado FROM horario_semanas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?', args: [centro, q.lunes],
  })).rows[0];
  if (String(sem?.estado) === 'publicada') {
    return [409, { error: 'Esa semana ya está publicada: no se vuelve a generar. Cambia los turnos a mano o reábrela antes en Horarios.' }];
  }
  if (sumarDiasIso(q.lunes, 6) < fechaMadrid(d.ahora())) return [409, { error: 'Esa semana ya ha pasado.' }];
  await db.execute({
    sql: 'INSERT OR REPLACE INTO horario_solicitudes (centro, lunes, accion, creado_en) VALUES (?, ?, ?, ?)',
    args: [centro, q.lunes, q.accion, d.ahora()],
  });
  const generar = q.accion === 'generar';
  const r = await despertarMotor(db, centro, d, { forzar: true });
  if (r.estado === 'lanzado') {
    return [202, { ok: true, inmediato: true, mensaje: generar
      ? 'Generando: en 1 o 2 minutos lo tienes aquí (la pantalla se actualiza sola) y te llega el aviso.'
      : 'Abriendo el plazo: en 1 o 2 minutos le llega el aviso al equipo.' }];
  }
  const que = generar ? 'Se generará' : 'Se abrirá el plazo';
  const mensaje = {
    rechazado: `Apuntado, pero la llave de GitHub no vale (¿ha caducado?). ${que} en la próxima pasada del motor. Renueva GITHUB_DISPATCH_TOKEN en Vercel.`,
    error: `Apuntado. GitHub no ha respondido: ${que.toLowerCase()} en cuanto responda (lo reintenta el reloj).`,
    sin_llave: `Apuntado. ${que} en la próxima pasada del motor, que no tiene hora fija. Para que sea al momento falta conectar la llave de GitHub.`,
  }[r.estado];
  return [202, { ok: true, inmediato: false, mensaje }];
}

// ── avisos del motor ───────────────────────────────────────────────────────────────────────
function textoResumen(r = {}) {
  const lineas = [];
  const faltan = Object.entries(r.horas_que_faltan || {}).filter(([, h]) => h > 0);
  lineas.push(faltan.length ? `Faltan ${faltan.map(([a, h]) => `${h} h de ${a}`).join(' y ')} (van a extras).` : 'No hacen falta extras.');
  const sobran = Object.entries(r.horas_sobrantes || {});
  if (sobran.length) lineas.push(`Les sobran horas: ${sobran.map(([n, h]) => `${escTelegram(String(n).trim())} ${h} h`).join(', ')}.`);
  const podrian = r.podrian_hacerlas || [];
  if (faltan.length && podrian.length) {
    lineas.push(`Podrían hacer más horas en vez de extras: ${podrian.map((p) => `${escTelegram(String(p.empleado).trim())} (hasta ${p.horas_hasta_40} h)`).join(', ')}.`);
  }
  if ((r.incidencias || []).length) lineas.push(`⚠️ ${r.incidencias.length} reglas sin cumplir: revísalo antes de validar.`);
  return lineas.join('\n');
}

async function atenderAviso(db, body, d) {
  const centro = body.centro || 'Corte de Manga';
  const lunes = body.lunes || '';
  if (body.tipo === 'plazo_abierto') {
    const nombres = (await db.execute({
      sql: 'SELECT empleado FROM horario_fichas WHERE activo = 1 AND LOWER(TRIM(centro)) = LOWER(TRIM(?))', args: [centro],
    })).rows.map((f) => String(f.empleado).trim());
    const cierre = body.cierra_en ? fechaHora(body.cierra_en) : '';
    const cuerpo = `Semana del ${ddmm(lunes)}. ${cierre ? `Tienes hasta el ${cierre}.` : ''}`.trim();
    await d.enviarPush(db, nombres, { titulo: 'Ya puedes pedir tus días', cuerpo, url: '/pedir-dias.html' });
    for (const n of nombres) {
      const chat = await telegramChatDeEmpleado(db, n);
      if (chat) await d.avisarEmpleado(chat, `📅 <b>Ya puedes pedir tus días</b> para la semana del ${ddmm(lunes)}. ${escTelegram(cierre ? `Tienes hasta el ${cierre}.` : '')}`);
    }
    return [200, { ok: true, avisados: nombres.length }];
  }
  if (body.tipo === 'horario_generado') {
    const resumen = textoResumen(body.resumen);
    await avisarGerencia(db, {
      nivel: 'momento', tipo: 'horario_generado', centro,
      titulo: `Horario de la semana del ${ddmm(lunes)} listo para revisar`,
      texto: resumen.replace(/<[^>]+>/g, '').slice(0, 300) || 'Revísalo y valídalo.',
      url: '/horarios-gestion.html',
      telegram: { html: conEnlacePanel(`🗓️ <b>Horario generado</b> — semana del ${ddmm(lunes)} (${escTelegram(centro)}).\n${resumen}\nRevísalo en Horario de turno y valídalo en Administración → Horarios.`, centro) },
    }, d);
    return [200, { ok: true }];
  }
  if (body.tipo === 'error') {
    let motivo = String(body.error || '').slice(0, 300);
    let semanas = lunes ? [lunes] : [];
    let clave;
    if (body.pasada) {
      // El workflow entero ha fallado o se ha cortado: las semanas a medias se quedaron en «generando».
      if (!semanas.length) {
        semanas = (await db.execute({
          sql: "SELECT lunes FROM horario_semanas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND estado = 'generando' ORDER BY lunes",
          args: [centro],
        })).rows.map((f) => String(f.lunes));
      }
      motivo = 'La pasada del motor ha fallado o se ha cortado. Se reintenta sola; si se repite, revisa la pestaña Actions de GitHub.';
      // Una vez al día por local y semanas: el motor pasa cada 15 minutos.
      clave = `motor_pasada:${centro}:${semanas.join(',')}:${fechaMadrid(d.ahora())}`;
    }
    const deQue = semanas.map(ddmm).join(' y ');
    const titulo = deQue ? `No se pudo generar el horario del ${deQue}` : 'El motor de horarios ha fallado';
    await avisarGerencia(db, {
      nivel: 'momento', tipo: 'motor_error', centro, clave,
      titulo, texto: motivo, url: '/horarios-gestion.html',
      telegram: { html: `⚠️ <b>${titulo}</b> (${escTelegram(centro)}): ${escTelegram(motivo)}` },
    }, d);
    return [200, { ok: true }];
  }
  return [400, { error: 'Aviso desconocido' }];
}

// ── publicar ───────────────────────────────────────────────────────────────────────────────
/**
 * Las reglas de las personas sobre lo que se va a publicar. → { error, requiere_confirmacion, incidencias }.
 * `error` se entiende solo: las pantallas que no saben confirmar enseñan eso.
 */
/** Al publicar la semana entera de un local con horario automático: a quién le faltan horas y por qué (Coran, 26 dic 2026). */
async function porDebajoDeContrato(db, { ids, semana, centro = '' }) {
  const lunes = !ids && semana ? lunesDeSemanaIso(semana) : null;
  if (!lunes) return [];
  const usa = (await db.execute({ sql: 'SELECT 1 FROM horario_semanas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?', args: [centro, lunes] })).rows.length;
  if (!usa) return [];
  const motivos = await motivosDeLaSemana(db, { centro, lunes });
  return (await horasQueFaltan(db, { centro, lunes })).map((x) => {
    const motivo = textoMotivo(motivos.get(x.empleado.toLowerCase()));
    const detalle = `${coma(x.hechas)} h de ${coma(x.objetivo)}`;
    return { codigo: 'HORAS_POR_DEBAJO', empleado: x.empleado, fecha: null, detalle, texto: `${x.empleado}: ${detalle}, le faltan ${coma(x.falta)}.${motivo ? ` ${motivo}` : ''}` };
  });
}

export async function revisarAntesDePublicar(db, que) {
  let incidencias;
  try {
    await prepararEsquemaHorarios(db);
    incidencias = [...await comprobarPublicacion(db, que), ...await porDebajoDeContrato(db, que)];
  } catch (e) {
    console.error('Reglas al publicar:', e);
    incidencias = [{ codigo: 'SIN_COMPROBAR', empleado: '', fecha: null, detalle: String(e.message || e),
      texto: 'No se han podido comprobar las reglas de la semana.' }];
  }
  if (!incidencias.length) return { incidencias };
  const primeras = incidencias.slice(0, 4).map((i) => i.texto).join(' · ');
  const resto = incidencias.length > 4 ? ` · y ${incidencias.length - 4} más` : '';
  return {
    requiere_confirmacion: true, incidencias,
    error: `Sin publicar: ${incidencias.length === 1 ? 'una regla sin cumplir' : `${incidencias.length} reglas sin cumplir`}. ${primeras}${resto}. `
      + 'Corrígelo, o publícalo igualmente desde Horarios automáticos (abre la semana y «Validar y publicar»).',
  };
}

/** Quién ha publicado a sabiendas, y con qué reglas sin cumplir. */
export async function apuntarPublicacion(db, req, { ids, semana, centro }, incidencias) {
  const evento = {
    tipo_evento: 'HORARIO_PUBLICADO_CON_AVISOS', entidad: 'horarios', entidad_id: semana || (ids || []).join(','), centro,
    payload: {
      semana: semana || '', ids: ids || null, confirmado_por: nivelDesdeReq(req) === 'ADMIN' ? 'Gerencia' : 'Encargado',
      reglas: incidencias.map(({ codigo, empleado, fecha, detalle }) => ({ codigo, empleado, fecha, detalle })),
    },
  };
  try {
    await auditar(db, req, evento);
  } catch (e) {
    if (!/no such table/i.test(String(e?.message))) throw e;
    await initSchema(db);
    await auditar(db, req, evento);
  }
}

/** Al validar una semana en la pantalla de horarios: aviso a cada uno y la semana queda publicada. */
export async function alValidarSemana(db, semana, centro, deps = {}) {
  const d = dependencias(deps);
  await prepararEsquemaHorarios(db);
  const lunes = lunesDeSemanaIso(semana);
  const r = await db.execute({
    sql: `SELECT DISTINCT TRIM(empleado) AS empleado FROM horarios WHERE semana = ? AND estado = 'validado'
          AND LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))`, args: [semana, centro || ''],
  });
  const nombres = r.rows.map((f) => f.empleado);
  // Si la semana ya estaba publicada, esto es un cambio: que se note en el aviso.
  const yaPublicada = lunes ? (await db.execute({
    sql: `SELECT 1 FROM horario_semanas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ? AND estado = 'publicada'`,
    args: [centro || '', lunes],
  })).rows.length > 0 : false;
  if (nombres.length) {
    await d.enviarPush(db, nombres, {
      titulo: yaPublicada ? 'Ha cambiado tu horario' : 'Ya está tu horario',
      cuerpo: lunes ? `Semana del ${ddmm(lunes)}${yaPublicada ? '. Míralo por si te afecta.' : ''}` : '',
      url: lunes ? `/mi-semana.html?lunes=${lunes}` : '/mi-semana.html',
    });
  }
  if (lunes) {
    await db.execute({
      sql: `UPDATE horario_semanas SET estado = 'publicada', actualizado_en = ? WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?`,
      args: [Date.now(), centro || '', lunes],
    });
    // Restricciones «la ha pedido él»: lo que le falte de contrato, a su bolsa.
    try { await bolsaPorRestricciones(db, { centro: centro || '', lunes }, d); } catch (e) { console.error('Bolsa por restricciones:', e); }
  }
  return nombres.length;
}

/** Al validar turnos sueltos: pone al día la bolsa por restricciones de las semanas que tocan. */
export async function alValidarTurnos(db, ids, deps = {}) {
  const d = dependencias(deps);
  await prepararEsquemaHorarios(db);
  const vistas = new Set();
  for (const id of ids) {
    const h = (await db.execute({ sql: 'SELECT centro, fecha FROM horarios WHERE id = ?', args: [Number(id) || 0] })).rows[0];
    if (!h) continue;
    const f = String(h.fecha);
    const lunes = sumarDiasIso(f, -((new Date(`${f}T12:00:00Z`).getUTCDay() + 6) % 7));
    const k = `${String(h.centro || '').trim().toLowerCase()}|${lunes}`;
    if (vistas.has(k)) continue;
    vistas.add(k);
    await bolsaPorRestricciones(db, { centro: String(h.centro || ''), lunes }, d);
  }
}

// ── entrada ────────────────────────────────────────────────────────────────────────────────
/** Responde con un PDF. `modo` inline: el navegador lo abre en vez de bajarlo. */
function enviarPdf(res, pdf, titulo, modo = 'attachment') {
  const nombre = titulo.replace(/[^\p{L}\p{N} ._-]/gu, '');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${modo}; filename="${nombre}"; filename*=UTF-8''${encodeURIComponent(nombre)}`);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).send(Buffer.from(pdf));
}

export async function atenderModulo(db, req, res, deps = {}) {
  const d = dependencias(deps);
  await prepararEsquemaHorarios(db);
  await prepararSesion(db, req);
  const q = req.query || {};
  const responder = ([status, cuerpo]) => {
    res.setHeader?.('Cache-Control', 'no-store');
    return res.status(status).json(cuerpo);
  };

  if (q.modulo === 'cuentas') {
    // Cuentas de gerencia propias: solo las gestiona la gerencia principal (no otra cuenta).
    if (nivelDesdeReq(req) !== 'ADMIN' || cuentaDesdeReq(req)) return responder([403, { error: 'Solo la gerencia principal gestiona las cuentas.' }]);
    return responder(await gestionarCuentas(db, req, d));
  }

  if (q.modulo === 'motor-clave') {
    // Llave pública de la app: con ella se cifran los datos de la plantilla que van en el repositorio.
    return responder([200, { clave_publica: (await llaveDeLaApp(db)).publica }]);
  }

  if (q.modulo === 'motor') {
    if (req.method !== 'POST') return responder([405, { error: 'Method not allowed' }]);
    return responder(await atenderMotor(db, req, { obtenerClaves: d.obtenerClaves }));
  }

  if (q.modulo === 'avisos') {
    if (!(await esDelMotor(req, { obtenerClaves: d.obtenerClaves }))) return responder([403, { error: 'No autorizado' }]);
    if (req.method !== 'POST') return responder([405, { error: 'Method not allowed' }]);
    return responder(await atenderAviso(db, req.body || {}, d));
  }

  if (q.modulo === 'hoy') {
    // La pantalla de inicio de gerencia: lo que espera una decisión.
    if (!esEncargadoOSuperior(req)) return responder([403, { error: 'No autorizado' }]);
    if (req.method === 'GET') {
      // Con una cuenta de unos locales (Dani), lo de sus locales; con ?todos=1, todo.
      const cuenta = cuentaDesdeReq(req);
      const locales = cuenta && q.todos !== '1' ? cuenta.locales : [];
      const h = await verHoy(db, d.ahora(), { locales, gerencia: nivelDesdeReq(req) === 'ADMIN', destinoPush: cuenta ? `${GERENCIA}:${cuenta.id}` : GERENCIA });
      return responder([200, cuenta ? { ...h, cuenta: { nombre: cuenta.nombre, locales: cuenta.locales } } : h]);
    }
    if (req.method === 'POST' && q.accion === 'visto') {
      const { tipo, ref } = req.body || {};
      if (!['caja', 'tarea', 'revisar', 'bolsa'].includes(tipo) || !ref) return responder([400, { error: 'Falta qué marcar como visto' }]);
      await marcarVisto(db, tipo, ref, d.ahora());
      return responder([200, { ok: true }]);
    }
    return responder([405, { error: 'Method not allowed' }]);
  }

  if (q.modulo === 'ajustes-avisos') {
    // Cuándo avisar de llegar tarde, no fichar y no cerrar el turno: lo ve el encargado, lo cambia gerencia.
    if (!esEncargadoOSuperior(req)) return responder([403, { error: 'No autorizado' }]);
    if (req.method === 'GET') return responder([200, await umbralesAvisos(db)]);
    if (req.method !== 'PUT') return responder([405, { error: 'Method not allowed' }]);
    if (nivelDesdeReq(req) !== 'ADMIN') return responder([403, { error: 'Solo gerencia cambia los avisos.' }]);
    try { return responder([200, await guardarUmbrales(db, req.body || {})]); }
    catch (e) { return responder([400, { error: e.message }]); }
  }

  if (q.modulo === 'cuadrante') {
    // La semana con el estilo del Excel. Gerencia y encargado ven también la propuesta;
    // el equipo, solo la semana publicada de su local.
    if (req.method !== 'GET') return responder([405, { error: 'Method not allowed' }]);
    if (!q.centro) return responder([400, { error: 'Falta el local' }]);
    if (!lunesValido(q.lunes)) return responder([400, { error: 'Hace falta el lunes de la semana (AAAA-MM-DD).' }]);
    const quien = await quienPide(db, req);
    if (!quien) return responder([401, { error: 'Entra con tu PIN.' }]);
    // ?formato=pdf: la misma semana en PDF, generado aquí (en el móvil, imprimir desde la app no siempre va).
    const enviar = async (c, gerencia) => {
      if (q.formato !== 'pdf') return responder([200, c]);
      const pdf = await pdfCuadrante(c, { gerencia });
      return enviarPdf(res, pdf, `Cuadrante ${c.centro} ${c.lunes}.pdf`, 'inline');
    };
    if (quien.rol === 'responsable') {
      // Las peticiones y si se han cumplido: solo gerencia.
      return enviar(await cuadranteSemana(db, { centro: q.centro, lunes: q.lunes, conPeticiones: quien.nivel === 'ADMIN' }), true);
    }
    if (quien.rol !== 'empleado') return responder([403, { error: 'No tienes acceso a esto.' }]);
    if (String(quien.centro || '').trim().toLowerCase() !== String(q.centro).trim().toLowerCase()) {
      return responder([403, { error: 'Ese horario es de otro local.' }]);
    }
    const c = await cuadranteSemana(db, { centro: q.centro, lunes: q.lunes, soloValidado: true });
    if (!c.publicado) return responder([404, { error: 'El horario de esa semana aún no está publicado.' }]);
    // Sus horas de más de esa semana, para que las vea en «Mi semana» (22 dic 2026).
    if (q.formato !== 'pdf') c.mis_horas_de_mas = await horasDeMasSemana(db, { centro: q.centro, lunes: q.lunes, empleado: quien.nombre });
    return enviar(c, false);
  }

  if (q.modulo === 'propinas') {
    // Reparto de propinas de 25 a 24 por horas de horario. El encargado mete los importes y lo
    // envía; gerencia lo valida (cierra) o lo reabre. Cada uno ve lo suyo en «Mis horas».
    const nivel = nivelDesdeReq(req);
    if (nivel !== 'ADMIN' && !esEncargadoOSuperior(req)) return responder([403, { error: 'Solo gerencia o el encargado.' }]);
    const gerencia = nivel === 'ADMIN';
    if (req.method === 'POST' && q.accion === 'proponer') {
      return responder(await proponerReparto(db, req.body || {}, gerencia ? 'gerencia' : 'encargado', req, d, d.ahora()));
    }
    if (req.method === 'POST' && (q.accion === 'cerrar' || q.accion === 'reabrir') && !gerencia) {
      return responder([403, { error: 'Lo valida gerencia.' }]);
    }
    if (req.method === 'POST' && q.accion === 'cerrar') return responder(await cerrarReparto(db, req.body || {}, 'gerencia', req, d, d.ahora()));
    if (req.method === 'POST' && q.accion === 'reabrir') return responder(await reabrirReparto(db, req.body || {}, 'gerencia', req));
    if (req.method !== 'GET') return responder([405, { error: 'Method not allowed' }]);
    if (!q.centro) return responder([400, { error: 'Falta el local' }]);
    let r;
    try { r = await verReparto(db, { centro: q.centro, periodo: q.periodo, tarjeta: q.tarjeta, efectivo: q.efectivo, ahora: d.ahora() }); }
    catch (e) { return responder([400, { error: e.message }]); }
    if (q.formato === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="propinas-${r.periodo}-${String(q.centro).toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv"`);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(propinasCsv(r));
    }
    return responder([200, r]);
  }

  if (q.modulo === 'nominas') {
    // Horas para nóminas: contrato, horario y trabajado por persona. El encargado solo recibe lo que ya
    // veía en «Horas del mes» (lo previsto y lo trabajado), sin contratos, saldos ni el CSV.
    const gerencia = nivelDesdeReq(req) === 'ADMIN';
    if (!gerencia && (!esEncargadoOSuperior(req) || q.formato === 'csv')) return responder([403, { error: 'Solo gerencia.' }]);
    if (req.method !== 'GET') return responder([405, { error: 'Method not allowed' }]);
    if (!q.centro) return responder([400, { error: 'Falta el centro' }]);
    let informe;
    try { informe = await horasDelMes(db, { mes: q.mes, centro: q.centro, ahora: d.ahora() }); }
    catch (e) { return responder([400, { error: e.message }]); }
    if (!gerencia) {
      const ver = ['nombre', 'rol', 'horario_h', 'trabajado_h', 'fichado_h', 'turnos_abiertos', 'por_aprobar_h', 'visitante', 'local_origen'];
      return responder([200, {
        mes: informe.mes, centro: informe.centro, desde: informe.desde, hasta: informe.hasta, cerrado: informe.cerrado, por_horario: informe.por_horario,
        filas: informe.filas.map((f) => Object.fromEntries(ver.filter((k) => k in f).map((k) => [k, f[k]]))),
      }]);
    }
    if (q.formato === 'csv') {
      const nombre = `horas-${informe.mes}-${String(q.centro).toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(aCsv(informe));
    }
    return responder([200, informe]);
  }

  if (q.modulo === 'horas') {
    // Días en que lo fichado no cuadra con el horario: los decide gerencia (afecta a lo que se paga).
    if (nivelDesdeReq(req) !== 'ADMIN') return responder([403, { error: 'Solo gerencia.' }]);
    const por = cuentaDesdeReq(req)?.nombre || 'gerencia';
    if (req.method === 'POST') return responder(await decidirDia(db, req.body || {}, por, req, d, d.ahora()));
    if (req.method === 'DELETE') return responder(await quitarDecision(db, { empleado: q.empleado, fecha: q.fecha }, por, req, d, d.ahora()));
    if (req.method !== 'GET') return responder([405, { error: 'Method not allowed' }]);
    if (!/^\d{4}-\d{2}$/.test(String(q.mes || ''))) return responder([400, { error: 'Mes no válido (AAAA-MM)' }]);
    const [y, m] = q.mes.split('-').map(Number);
    const ultimo = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const hoy = fechaMadrid(d.ahora());
    return responder([200, { dias: await diasPorRevisar(db, { desde: `${q.mes}-01`, hasta: hoy < ultimo ? hoy : ultimo, centro: String(q.centro || ''), ahora: d.ahora(), decididos: true }) }]);
  }

  if (q.modulo === 'festivos') {
    // Bolsa de horas de festivos: la ven encargado, gerencia y cada uno la suya; la toca gerencia.
    const quien = await quienPide(db, req);
    if (!quien) return responder([401, { error: 'Entra con tu PIN.' }]);
    const gerencia = quien.rol === 'responsable' && quien.nivel === 'ADMIN';
    if (req.method === 'POST' && q.accion === 'declarar') {
      // Se declara con el PIN de cada uno, y solo lo suyo.
      if (quien.rol !== 'empleado') return responder([403, { error: 'Cada persona declara lo suyo, con su PIN.' }]);
      return responder(await declararFestivos(db, quien.nombre, req.body?.lineas, d, d.ahora()));
    }
    if (req.method === 'DELETE' && q.accion === 'declaracion') {
      if (quien.rol !== 'empleado') return responder([403, { error: 'Cada persona quita lo suyo; gerencia lo rechaza.' }]);
      return responder(await retirarDeclaracion(db, quien.nombre, q.id, req));
    }
    if (req.method !== 'GET') {
      if (!gerencia) return responder([403, { error: 'Solo gerencia cambia la bolsa de festivos.' }]);
      if (req.method === 'PUT' && q.accion === 'inicio') return responder(await guardarInicio(db, req.body || {}, req, d.ahora()));
      if (req.method === 'POST' && q.accion === 'movimiento') return responder(await apuntarMovimiento(db, req.body || {}, quien.nivel, req, d.ahora()));
      if (req.method === 'DELETE' && q.accion === 'movimiento') return responder(await borrarMovimiento(db, q.id, req));
      if (req.method === 'POST' && q.accion === 'origen') return responder(await elegirOrigen(db, req.body || {}, quien.nivel, req, d.ahora()));
      if (req.method === 'POST' && q.accion === 'revisar') return responder(await revisarDeclaracion(db, req.body || {}, quien.nivel, req, d, d.ahora()));
      return responder([400, { error: 'Acción desconocida' }]);
    }
    if (q.nombre) {
      const suya = quien.rol === 'empleado' && quien.nombre.trim().toLowerCase() === String(q.nombre).trim().toLowerCase();
      if (!suya && quien.rol !== 'responsable') return responder([403, { error: 'Cada uno ve la suya.' }]);
      return responder([200, await bolsaDe(db, { nombre: String(q.nombre), ahora: d.ahora() })]);
    }
    if (quien.rol !== 'responsable') return responder([403, { error: 'No autorizado' }]);
    if (!q.centro) return responder([400, { error: 'Falta el centro' }]);
    return responder([200, await bolsasDelCentro(db, q.centro, d.ahora())]);
  }

  if (q.modulo === 'persona' || q.modulo === 'equipo') {
    // La ficha de cada persona y la lista del local: datos de contrato y horas, solo gerencia.
    if (nivelDesdeReq(req) !== 'ADMIN') return responder([403, { error: 'Solo gerencia.' }]);
    if (req.method !== 'GET') return responder([405, { error: 'Method not allowed' }]);
    if (q.modulo === 'equipo') {
      if (!q.centro) return responder([400, { error: 'Falta el centro' }]);
      return responder([200, await equipoDe(db, q.centro, d.ahora())]);
    }
    const ficha = await fichaPersona(db, String(q.nombre || ''), d.ahora());
    return ficha ? responder([200, ficha]) : responder([404, { error: 'No hay nadie con ese nombre.' }]);
  }

  if (q.modulo === 'vacaciones') {
    // Saldo de vacaciones y festivos: lo ven encargado y gerencia; lo cambia gerencia.
    if (!esEncargadoOSuperior(req)) return responder([403, { error: 'No autorizado' }]);
    if (req.method === 'PUT' && q.accion === 'saldo') {
      if (nivelDesdeReq(req) !== 'ADMIN') return responder([403, { error: 'Solo gerencia cambia los saldos.' }]);
      return responder(await guardarSaldo(db, req.body || {}, d.ahora(), req));
    }
    if (req.method !== 'GET') return responder([405, { error: 'Method not allowed' }]);
    if (!q.centro) return responder([400, { error: 'Falta el centro' }]);
    const anio = Number(q.anio) || Number(new Date(d.ahora()).getUTCFullYear());
    const saldos = await saldosDelAnio(db, { anio, centro: q.centro, ahora: d.ahora() });
    if (q.formato === 'pdf') {
      const { nombres, de_baja: deBaja } = await equipoDelLocal(db, q.centro, saldos.hoy);
      return enviarPdf(res, await pdfVacaciones(saldos, [...nombres, ...deBaja]), `Vacaciones ${anio} ${q.centro}.pdf`);
    }
    // Lo que ha pedido el equipo lo decide gerencia: al encargado no se le enseña.
    if (nivelDesdeReq(req) === 'ADMIN') {
      saldos.pedidas = await vacacionesPorAprobar(db, d.ahora(), q.centro);
      saldos.sin_elegir = await sinElegirVacaciones(db, q.centro, d.ahora());
    }
    return responder([200, saldos]);
  }

  if (q.modulo === 'personal') {
    // Lo que toca hacer con el equipo: gerencia lo ve entero; cada uno, lo que le falta a él.
    const quien = await quienPide(db, req);
    if (!quien) return responder([401, { error: 'Entra con tu PIN.' }]);
    if (quien.rol === 'empleado') {
      if (req.method === 'GET') return responder([200, await loMioPendiente(db, quien.nombre, d.ahora())]);
      if (req.method === 'POST' && q.accion === 'sin-festivos') return responder(await sinFestivosPendientes(db, quien.nombre, 'persona', { quitar: !!req.body?.quitar }, d.ahora()));
      if (req.method === 'POST' && q.accion === 'bolsa') return responder(await responderPregunta(db, quien.nombre, req.body || {}, d, d.ahora()));
      return responder([403, { error: 'Solo gerencia.' }]);
    }
    if (quien.nivel !== 'ADMIN') return responder([403, { error: 'Solo gerencia.' }]);
    if (req.method === 'GET') return responder([200, await verPersonal(db, d.ahora(), { locales: cuentaDesdeReq(req)?.locales || [] })]);
    if (req.method !== 'POST') return responder([405, { error: 'Method not allowed' }]);
    if (q.accion === 'sin-festivos') return responder(await sinFestivosPendientes(db, req.body?.empleado, 'gerencia', { quitar: !!req.body?.quitar }, d.ahora()));
    return responder(await cambiarProceso(db, { ...req.body, accion: q.accion }, req, d.ahora()));
  }

  if (q.modulo === 'mis-vacaciones') {
    // Cada uno coge, cambia o quita las suyas con su PIN; gerencia las aprueba (Coran, 26 dic 2026).
    const quien = await quienPide(db, req);
    if (!quien) return responder([401, { error: 'Entra con tu PIN.' }]);
    const cuerpo = req.body || {};
    if (req.method === 'POST' && q.accion === 'resolver') {
      if (quien.rol !== 'responsable' || quien.nivel !== 'ADMIN') return responder([403, { error: 'Las vacaciones las aprueba gerencia.' }]);
      return responder(await resolverPedida(db, cuerpo, quien.nivel, req, d, d.ahora()));
    }
    if (quien.rol !== 'empleado') return responder([403, { error: 'Esto es para cada persona del equipo, con su PIN.' }]);
    if (req.method === 'GET') return responder([200, await verMisVacaciones(db, quien.nombre, d.ahora())]);
    if (req.method !== 'POST') return responder([405, { error: 'Method not allowed' }]);
    if (q.accion === 'pedir') return responder(await pedirVacaciones(db, quien.nombre, cuerpo, d, d.ahora()));
    if (q.accion === 'anular') return responder(await anularPedida(db, quien.nombre, cuerpo, d.ahora()));
    return responder([400, { error: 'Acción desconocida' }]);
  }

  if (q.modulo === 'cambios') {
    // Cambios de turno: la persona pide y responde; encargado o gerencia aprueba.
    const quien = await quienPide(db, req);
    if (!quien) return responder([401, { error: 'Entra con tu PIN.' }]);
    const cuerpo = req.body || {};
    if (req.method === 'POST' && q.accion === 'resolver') {
      if (quien.rol !== 'responsable') return responder([403, { error: 'Lo aprueba el encargado o gerencia.' }]);
      return responder(await resolverCambio(db, cuerpo, quien.nivel, req, d, d.ahora()));
    }
    if (quien.rol !== 'empleado') return responder([403, { error: 'Esto es para cada persona del equipo, con su PIN.' }]);
    if (req.method === 'GET') return responder([200, await verCambios(db, quien.nombre, d.ahora())]);
    if (req.method !== 'POST') return responder([405, { error: 'Method not allowed' }]);
    if (q.accion === 'pedir') return responder(await pedirCambio(db, quien.nombre, cuerpo, d, d.ahora()));
    if (q.accion === 'responder') return responder(await responderCambio(db, quien.nombre, { id: cuerpo.id, acepta: cuerpo.acepta === true }, d, d.ahora()));
    if (q.accion === 'cancelar') return responder(await cancelarCambio(db, quien.nombre, cuerpo, d.ahora()));
    return responder([400, { error: 'Acción desconocida' }]);
  }

  if (q.modulo === 'mis-horas') {
    // El mes de cada persona, visto por ella misma (gerencia tiene Horas para nóminas).
    if (req.method !== 'GET') return responder([405, { error: 'Method not allowed' }]);
    const quien = await quienPide(db, req);
    if (!quien) return responder([401, { error: 'Entra con tu PIN.' }]);
    if (quien.rol !== 'empleado') return responder([403, { error: 'Esto es para cada persona del equipo, con su PIN.' }]);
    try { return responder([200, await misHoras(db, { nombre: quien.nombre, mes: q.mes, ahora: d.ahora() })]); }
    catch (e) { return responder([400, { error: e.message }]); }
  }

  if (q.modulo === 'registro') {
    // Registro de jornada en PDF: solo gerencia. Decisión de gerencia: el empleado no se lo descarga
    // él mismo; si lo pide, se lo da gerencia (el registro tiene que estar a su disposición, art. 34.9 ET).
    if (req.method !== 'GET') return responder([405, { error: 'Method not allowed' }]);
    const quien = await quienPide(db, req);
    if (!quien) return responder([401, { error: 'Entra con tu PIN.' }]);
    const empleado = String(q.empleado || '').trim();
    if (!(quien.rol === 'responsable' && quien.nivel === 'ADMIN')) return responder([403, { error: 'El registro en PDF lo descarga gerencia. Pídeselo si lo necesitas.' }]);
    const fecha = /^\d{4}-\d{2}-\d{2}$/;
    if (!empleado || !fecha.test(q.desde || '') || !fecha.test(q.hasta || '') || q.desde > q.hasta) {
      return responder([400, { error: 'Faltan la persona o las fechas (AAAA-MM-DD).' }]);
    }
    if ((Date.parse(q.hasta) - Date.parse(q.desde)) / 86400_000 + 1 > MAX_DIAS_REGISTRO) {
      return responder([400, { error: 'Como mucho un año por documento.' }]);
    }
    await prepararRegistro(db);
    const reg = await registroDeJornada(db, { empleado, desde: q.desde, hasta: q.hasta });
    const pdf = await pdfRegistro(reg, { generado: d.ahora() });
    return enviarPdf(res, pdf, `Registro de jornada ${reg.empleado} ${q.desde} a ${q.hasta}.pdf`);
  }

  if (q.modulo === 'push-gerencia') {
    // Los avisos urgentes de gerencia llegan al móvil de quien tenga la sesión de gerencia.
    if (nivelDesdeReq(req) !== 'ADMIN') return responder([403, { error: 'Solo gerencia.' }]);
    // Con una cuenta propia, el móvil se apunta a sus avisos (los de sus locales y personas).
    const cuentaPush = cuentaDesdeReq(req);
    const destinoPush = cuentaPush ? `${GERENCIA}:${cuentaPush.id}` : GERENCIA;
    if (req.method === 'GET') {
      const n = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM push_suscripciones WHERE empleado = ?', args: [destinoPush] });
      return responder([200, { clave: (await llavesVapid(db)).publica, activos: Number(n.rows[0]?.n || 0) }]);
    }
    if (req.method === 'POST' && q.accion === 'prueba') {
      const r = await d.enviarPush(db, [destinoPush], {
        titulo: 'Aviso de prueba', cuerpo: 'Así te llegarán los avisos urgentes de gerencia.', url: '/hoy.html',
      });
      if (!r.enviados) return responder([404, { error: 'Este móvil no tiene los avisos de gerencia activados.' }]);
      return responder([200, { enviados: r.enviados }]);
    }
    if (req.method === 'POST') {
      try { await guardarSuscripcion(db, destinoPush, req.body?.suscripcion); } catch (e) { return responder([400, { error: e.message }]); }
      return responder([200, { ok: true }]);
    }
    if (req.method === 'DELETE') {
      await db.execute({ sql: 'DELETE FROM push_suscripciones WHERE endpoint = ? AND empleado = ?', args: [String(req.body?.endpoint || ''), destinoPush] });
      return responder([200, { ok: true }]);
    }
    return responder([405, { error: 'Method not allowed' }]);
  }

  if (q.modulo === 'reloj') {
    if (req.method !== 'POST') return responder([405, { error: 'Method not allowed' }]);
    const centro = q.centro || req.body?.centro || '';
    const motor = await esDelMotor(req, { obtenerClaves: d.obtenerClaves });
    if (!motor && !(await quienPide(db, req, centro))) return responder([401, { error: 'No autorizado' }]);
    const ahora = d.ahora();
    // Cada pasada del motor llama aquí al empezar: es su señal de vida.
    if (motor) await guardarConfig(db, 'motor_ultima_pasada', ahora);
    const ultima = Number((await db.execute("SELECT valor FROM horario_config WHERE clave = 'reloj_ultima'")).rows[0]?.valor || 0);
    if (ultima && ahora - ultima < RELOJ_CADA_MS) return responder([200, { ok: true, omitido: true }]);
    await db.execute({
      sql: "INSERT INTO horario_config (clave, valor) VALUES ('reloj_ultima', ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor",
      args: [String(ahora)],
    });
    const reloj = await revisarReloj(db, ahora, d);
    try { await repararHorasCorregidas(db); } catch (e) { console.error('Reparar horas corregidas:', e); }
    // Festivos oficiales de cada ciudad (una vez por versión de la lista).
    try {
      const v = await db.execute("SELECT valor FROM horario_config WHERE clave = 'festivos_oficiales'");
      if (v.rows[0]?.valor !== VERSION_FESTIVOS) {
        await cargarFestivosOficiales(db);
        await db.execute({ sql: "INSERT INTO horario_config (clave, valor) VALUES ('festivos_oficiales', ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor", args: [VERSION_FESTIVOS] });
      }
    } catch (e) { console.error('Festivos oficiales:', e); }
    try { await avisarEquipo(db, ahora, d); } catch (e) { console.error('Avisos de Personal al equipo:', e); }
    try { await repasarPreguntas(db, ahora, d); } catch (e) { console.error('Preguntas de la bolsa:', e); }
    try { await avisarGerenciaPersonal(db, ahora, d); } catch (e) { console.error('Avisos de Personal a gerencia:', e); }
    let nominas = { avisado: false };
    try { nominas = await revisarNominas(db, ahora, d); } catch (e) { console.error('Aviso de nóminas:', e); }
    // GitHub no garantiza la hora de sus pasadas: si un plazo o un horario se ha quedado atrás, se despierta al motor.
    let despertados = [];
    // (Si quien llama es la propia pasada del motor, no: ya va a hacerlo.)
    if (!motor) {
      try { despertados = await motorAlDia(db, d); } catch (e) { console.error('Motor al día:', e); }
    }
    return responder([200, { ok: true, ...reloj, nominas: nominas.avisado, motor: despertados }]);
  }

  if (q.modulo === 'gestion') {
    if (!esEncargadoOSuperior(req)) return responder([403, { error: 'No autorizado' }]);
    const esAdmin = nivelDesdeReq(req) === 'ADMIN';
    if (q.accion) {
      if (req.method !== 'POST') return responder([405, { error: 'Method not allowed' }]);
      if (q.accion === 'reabrir') {
        if (!esAdmin) return responder([403, { error: 'Solo gerencia reabre el plazo.' }]);
        return responder(await reabrirPlazo(db, q, d));
      }
      if (q.accion === 'borrador') {
        if (!esAdmin) return responder([403, { error: 'Solo gerencia reabre una semana publicada.' }]);
        return responder(await volverABorrador(db, req, d));
      }
      if (!['generar', 'abrir'].includes(q.accion)) return responder([400, { error: 'Acción desconocida' }]);
      return responder(await lanzarMotor(db, q, d));
    }
    // Las restricciones obligatorias son solo de gerencia (también verlas).
    if (['restricciones', 'restriccion'].includes(q.que) && !esAdmin) {
      return responder([403, { error: 'Solo gerencia marca restricciones obligatorias.' }]);
    }
    if (req.method === 'GET') return responder(await verGestion(db, q));
    return responder(await cambiarGestion(db, req, esAdmin, d));
  }

  if (['mis-dias', 'preferencias', 'push', 'horas-mas'].includes(q.modulo)) {
    const emp = await empleadoDe(db, req);
    if (!emp) return responder([401, { error: 'Entra con tu PIN para ver tus horarios.' }]);
    const ficha = await fichaDe(db, emp.nombre);
    if (q.modulo === 'push') {
      if (req.method === 'GET') return responder([200, { clave: (await llavesVapid(db)).publica }]);
      if (req.method === 'POST' && q.accion === 'prueba') {
        // Para que cada uno compruebe en el momento que le llegan (en iPhone, solo con la app instalada).
        const r = await d.enviarPush(db, [emp.nombre], {
          titulo: 'Aviso de prueba', cuerpo: 'Si lees esto, los avisos te llegan bien.', url: '/pedir-dias.html',
        });
        if (!r.enviados) return responder([404, { error: 'No tienes los avisos activados en ningún móvil. Toca «Activar avisos».' }]);
        return responder([200, { enviados: r.enviados }]);
      }
      if (req.method === 'POST') {
        try { await guardarSuscripcion(db, emp.nombre, req.body?.suscripcion); } catch (e) { return responder([400, { error: e.message }]); }
        return responder([200, { ok: true }]);
      }
      if (req.method === 'DELETE') { await borrarSuscripcion(db, String(req.body?.endpoint || q.endpoint || '')); return responder([200, { ok: true }]); }
    }
    if (q.modulo === 'preferencias' && req.method === 'PUT') return responder(await guardarPreferencias(db, emp, req.body));
    if (q.modulo === 'horas-mas' && req.method === 'PUT') return responder(await ofrecerHorasMas(db, emp, ficha, req.body, d));
    if (q.modulo === 'mis-dias') {
      if (req.method === 'GET') return responder([200, await verMisDias(db, emp, ficha, d)]);
      if (req.method === 'POST') return responder(await pedirDia(db, emp, ficha, req.body, d));
      if (req.method === 'DELETE') return responder(await quitarDia(db, emp, q.id, d));
    }
    return responder([405, { error: 'Method not allowed' }]);
  }

  return responder([400, { error: 'Módulo desconocido' }]);
}
