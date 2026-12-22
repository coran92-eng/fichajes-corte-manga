import { getDbClient } from "./_db.js";
import {
  initSchema, getCentroCfg, fechaOperativaDe, epochDesdeLocal, minutosDeHora, minutosTrabajados,
} from "./_tareas-lib.js";
import { avisarTelegram, escTelegram, hayTelegramConfigurado, conEnlacePanel, TECLADO_DUENO } from "./_telegram.js";
import { avisarEmpleado, hayBotEmpleadosConfigurado } from "./_telegram-empleados.js";
import { GERENCIA, pendientesDeResumen, marcarResumidos, avisarGerencia } from "./_avisos.js";
import { enviarPush } from "./_push.js";
import { lineasSemana } from "./_nominas.js";
import { diasPorRevisar } from "./_horas-contadas.js";
import { msDeMadrid } from "./_reloj.js";
import { claveIgual, registrarFallo, apuntarLatido, leerLatido } from "./_vigilancia.js";

const DIA_MS = 24 * 60 * 60 * 1000;
const norm = s => String(s || '').trim().toLowerCase();

// Mismo margen que fichajes.js usa para decidir si una entrada es puntual.
const MARGEN_ENTRADA_MIN = 5;

// Vercel corta a los 30 s: a partir de aquí no se empieza otro envío (se reintenta en la siguiente pasada).
const TIEMPO_MAX_MS = 22_000;

/**
 * Cada aviso se reclama antes de mandarlo: dos pasadas no lo repiten y el que se quedó a medias
 * ('fallido', o 'enviando' de una función que murió) se puede volver a intentar.
 */
async function prepararEnvios(db) {
  await db.execute(`CREATE TABLE IF NOT EXISTS avisos_diarios (clave TEXT PRIMARY KEY, estado TEXT NOT NULL,
    reclamado_en INTEGER NOT NULL)`);
}

const estadoEnvio = async (db, clave) =>
  (await db.execute({ sql: 'SELECT estado FROM avisos_diarios WHERE clave = ?', args: [clave] })).rows[0]?.estado || '';

/** Devuelve 'enviado' (ahora), 'ya' (antes, o lo está mandando otra pasada) o 'fallido'. */
async function unaVez(db, inicio, clave, enviar) {
  if (Date.now() - inicio > TIEMPO_MAX_MS) return 'fallido';
  const nuevo = await db.execute({
    sql: "INSERT OR IGNORE INTO avisos_diarios (clave, estado, reclamado_en) VALUES (?, 'enviando', ?)",
    args: [clave, Date.now()],
  });
  if (!nuevo.rowsAffected) {
    const otra = await db.execute({
      sql: `UPDATE avisos_diarios SET estado = 'enviando', reclamado_en = ? WHERE clave = ?
            AND (estado = 'fallido' OR (estado = 'enviando' AND reclamado_en < ?))`,
      args: [Date.now(), clave, Date.now() - 60_000],
    });
    if (!otra.rowsAffected) return 'ya';
  }
  let ok = false;
  try {
    ok = await enviar();
  } finally {
    await db.execute({ sql: 'UPDATE avisos_diarios SET estado = ? WHERE clave = ?', args: [ok ? 'hecho' : 'fallido', clave] });
  }
  return ok ? 'enviado' : 'fallido';
}

/** Suma (o resta) días a una fecha YYYY-MM-DD, en aritmética de calendario pura. */
function sumarDiasLocal(fecha, dias) {
  const [Y, M, D] = String(fecha).split('-').map(Number);
  const d = new Date(Date.UTC(Y, M - 1, D));
  d.setUTCDate(d.getUTCDate() + dias);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/**
 * ¿Es lunes el día de hoy (fecha real, no la operativa) en la zona del centro?
 * `ts` es inyectable para poder probar la lógica sin mockear el reloj global.
 */
function esLunes(tz, ts = Date.now()) {
  const dow = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(new Date(ts));
  return dow === 'Mon';
}

/** Fecha de hoy (YYYY-MM-DD) en una zona horaria concreta. */
function fechaHoyLocal(tz, ts = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
}

/**
 * Recuerda a cada empleado con el bot vinculado el turno que tiene hoy.
 * Va en este mismo cron, la primera hora del día, porque el plan Hobby de
 * Vercel no deja un segundo cron para mandarlo la tarde antes: no llega tan
 * pronto como se querría, pero llega antes de que empiece el turno.
 */
async function avisarTurnosDeHoy(db, inicio, centro, cfg) {
  const hoy = fechaHoyLocal(cfg.zona_horaria);
  const r = await db.execute({
    sql: `SELECT h.hora_entrada, h.hora_salida, h.rol_segunda, h.hora_cambio, emp.telegram_chat_id AS chat_id
          FROM horarios h
          JOIN empleados emp ON LOWER(TRIM(emp.nombre)) = LOWER(TRIM(h.empleado))
          WHERE LOWER(TRIM(COALESCE(h.centro,''))) = LOWER(TRIM(?))
            AND h.fecha = ? AND h.estado <> 'rechazado'
            AND emp.telegram_chat_id <> ''`,
    args: [centro, hoy],
  });

  // A la vez: en fila, con Telegram lento, no daba tiempo a todos.
  const hechos = await Promise.all(r.rows.map((t) => unaVez(db, inicio, `turno|${hoy}|${centro}|${t.chat_id}|${t.hora_entrada}`, async () => {
    let texto = `⏰ Hoy tienes turno: ${String(t.hora_entrada).slice(0, 5)}–${String(t.hora_salida).slice(0, 5)}`;
    if (t.rol_segunda) texto += ` (partido, vuelves a las ${String(t.hora_cambio).slice(0, 5)})`;
    const res = await avisarEmpleado(t.chat_id, texto);
    // Un 4xx (bloqueó el bot) no se arregla reintentando.
    return !!res?.ok || (res?.error_code >= 400 && res.error_code < 500 && res.error_code !== 429);
  })));
  return !hechos.includes('fallido');
}

const VERBO_TIPO = {
  entrada: 'entró',
  inicio_descanso: 'inició descanso',
  fin_descanso: 'volvió de descanso',
};

/**
 * Turnos que se quedaron abiertos: la última marca de esa persona no fue una
 * salida.
 *
 * Solo cuentan los que se abrieron AYER. Sin ese suelo, la última marca de
 * quien se fue del bar hace meses sigue siendo una entrada para siempre, y
 * saldría en el resumen todos los días — lo mismo con quien olvida fichar la
 * salida antes de dos semanas de vacaciones. Cada despiste se avisa una vez,
 * el día siguiente, que es de lo que va este resumen; lo viejo se limpia desde
 * el panel, no machacando el chat.
 */
async function turnosSinCerrar(db, centro, inicioTs, finTs) {
  const r = await db.execute({
    sql: `SELECT f.empleado, f.tipo, f.fecha, f.hora
          FROM fichajes f
          WHERE LOWER(TRIM(COALESCE(f.centro,''))) = LOWER(TRIM(?))
            AND f.timestamp >= ? AND f.timestamp < ?
            AND f.timestamp = (
              SELECT MAX(f2.timestamp) FROM fichajes f2
              WHERE f2.empleado = f.empleado
                AND LOWER(TRIM(COALESCE(f2.centro,''))) = LOWER(TRIM(?))
                AND f2.timestamp < ?
            )`,
    args: [centro, inicioTs, finTs, centro, finTs],
  });
  return r.rows.filter(f => f.tipo !== 'salida');
}

/** Quién tenía horario asignado ayer y no fichó ni una entrada. */
async function sinFicharTeniendoHorario(db, centro, ayer, inicioTs, finTs) {
  const horarios = await db.execute({
    sql: `SELECT empleado, hora_entrada, hora_salida FROM horarios
          WHERE LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))
            AND fecha = ?
            AND LOWER(TRIM(COALESCE(estado,''))) <> 'rechazado'`,
    args: [centro, ayer],
  });
  if (!horarios.rows.length) return [];

  const entradas = await db.execute({
    sql: `SELECT DISTINCT empleado FROM fichajes
          WHERE LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))
            AND tipo = 'entrada'
            AND timestamp >= ? AND timestamp < ?`,
    args: [centro, inicioTs, finTs],
  });
  const fichados = new Set(entradas.rows.map(f => norm(f.empleado)));

  return horarios.rows.filter(h => !fichados.has(norm(h.empleado)));
}

/** Resumen de ayer para un centro: tareas + turnos abiertos + ausencias con horario. */
async function enviarResumenDiario(db, centro, cfg, ayer, inicioAyerTs, finAyerTs, paraRevisar = [], faltoAyer = false) {
  const r = await db.execute({
    sql: `SELECT i.estado, p.nombre, p.criticidad
          FROM tarea_instancias i
          JOIN tarea_plantillas p ON p.id = i.plantilla_version_id
          WHERE LOWER(TRIM(COALESCE(i.centro,''))) = LOWER(TRIM(?))
            AND i.fecha_operativa = ?`,
    args: [centro, ayer],
  });

  const abiertos = await turnosSinCerrar(db, centro, inicioAyerTs, finAyerTs);
  const sinFichar = await sinFicharTeniendoHorario(db, centro, ayer, inicioAyerTs, finAyerTs);
  // Fichó 30 min más o menos que su turno, o vino sin tener turno: lo decide gerencia en «Hoy».
  let raros = [];
  try { raros = (await diasPorRevisar(db, { desde: ayer, hasta: ayer, centro })).filter((d) => d.tipo !== 'sin_fichar'); }
  catch (e) { console.error('Días que no cuadran en el resumen diario:', e); }

  // Nada que contar ese día: ni tareas dadas de alta, ni incidencias de
  // fichaje. No vale la pena avisar de un centro sin nada que resumir.
  if (!r.rows.length && !abiertos.length && !sinFichar.length && !raros.length && !paraRevisar.length && !faltoAyer) return true;

  const lineas = [`📋 <b>Resumen de ayer</b> (${ayer}) — ${escTelegram(centro)}`];
  if (faltoAyer) lineas.push('⚠️ El envío diario de ayer no se completó.');

  if (r.rows.length) {
    const total = r.rows.length;
    const completadas = r.rows.filter(t => t.estado === 'COMPLETADA' || t.estado === 'COMPLETADA_TARDIA').length;
    const tardias = r.rows.filter(t => t.estado === 'COMPLETADA_TARDIA').length;
    const sinHacer = r.rows.filter(t => t.estado === 'PENDIENTE' || t.estado === 'VENCIDA');
    const bloqueantesSinHacer = sinHacer.filter(t => t.criticidad === 'BLOQUEANTE');
    const normalesSinHacer = sinHacer.filter(t => t.criticidad !== 'BLOQUEANTE');

    lineas.push(`${completadas}/${total} tareas hechas${tardias ? `, ${tardias} tarde` : ''}`);
    if (bloqueantesSinHacer.length) {
      lineas.push(`🔴 Sin hacer, bloqueante: ${bloqueantesSinHacer.map(t => escTelegram(t.nombre)).join(', ')}`);
    }
    if (normalesSinHacer.length) {
      lineas.push(`⚠️ Sin hacer: ${normalesSinHacer.map(t => escTelegram(t.nombre)).join(', ')}`);
    }
    if (!sinHacer.length && !tardias) lineas.push('✅ Todo en orden.');
  }

  for (const f of abiertos) {
    const verbo = VERBO_TIPO[f.tipo] || 'última marca';
    lineas.push(`⚠️ Turno sin cerrar: ${escTelegram(f.empleado)} (${verbo} el ${f.fecha} a las ${String(f.hora).slice(0, 5)})`);
  }

  for (const h of sinFichar) {
    lineas.push(`🚫 No fichó entrada aunque tenía horario: ${escTelegram(h.empleado)} (previsto ${String(h.hora_entrada).slice(0, 5)}–${String(h.hora_salida).slice(0, 5)}). Cuentan las horas de su turno: si no vino, dilo en «Hoy».`);
  }

  const hm = (m) => `${String(Math.round(m / 6) / 10).replace('.', ',')} h`;
  for (const d of raros) {
    lineas.push(d.tipo === 'diferencia'
      ? `⏱️ ${escTelegram(d.empleado)} fichó ${hm(d.fichado_min)} y su turno era de ${hm(d.horario_min)}. Cuenta el turno, salvo que digas otra cosa en «Hoy».`
      : `⏱️ ${escTelegram(d.empleado)} fichó ${hm(d.fichado_min)} sin tener turno. No cuentan hasta que lo decidas en «Hoy».`);
  }

  // Lo que durante el día no merecía un aviso al momento (retrasos, móviles
  // compartidos, fichajes fuera del local, incidencias normales…) sale aquí.
  if (paraRevisar.length) {
    lineas.push('', `🗂️ <b>Para revisar</b> (${paraRevisar.length})`);
    for (const a of paraRevisar.slice(0, 15)) {
      lineas.push(`• ${escTelegram(a.titulo)}${a.texto ? ` — ${escTelegram(String(a.texto).slice(0, 120))}` : ''}`);
    }
    if (paraRevisar.length > 15) lineas.push(`…y ${paraRevisar.length - 15} más en la app.`);
  }

  // El teclado de comandos va también aquí: es el mensaje que llega solo cada
  // mañana, así que es donde el dueño lo ve aparecer sin tener que escribir
  // nada primero (a diferencia del bot de empleados, aquí no hay un paso de
  // "vincular" del que colgarlo).
  const enviado = await avisarTelegram(conEnlacePanel(lineas.join('\n'), centro), { reply_markup: TECLADO_DUENO });
  return !!enviado?.ok;
}

/** Resumen de los últimos 7 días (horas + tareas + puntualidad), solo los lunes. */
async function enviarResumenSemanal(db, centro, cfg, ayer, finSemanaTs) {
  const inicioSemana = sumarDiasLocal(ayer, -6); // 7 días: inicioSemana..ayer inclusive
  const inicioSemanaTs = epochDesdeLocal(inicioSemana, cfg.inicio_jornada, cfg.zona_horaria);

  const fichajes = await db.execute({
    sql: `SELECT * FROM fichajes
          WHERE LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))
            AND timestamp >= ? AND timestamp < ?
          ORDER BY timestamp ASC`,
    args: [centro, inicioSemanaTs, finSemanaTs],
  });

  const porEmpleado = new Map();
  for (const f of fichajes.rows) {
    const k = norm(f.empleado);
    if (!porEmpleado.has(k)) porEmpleado.set(k, []);
    porEmpleado.get(k).push(f);
  }
  let minutosTotales = 0;
  for (const eventos of porEmpleado.values()) minutosTotales += minutosTrabajados(eventos);

  const tareas = await db.execute({
    sql: `SELECT i.estado FROM tarea_instancias i
          WHERE LOWER(TRIM(COALESCE(i.centro,''))) = LOWER(TRIM(?))
            AND i.fecha_operativa >= ? AND i.fecha_operativa <= ?`,
    args: [centro, inicioSemana, ayer],
  });
  const totalTareas = tareas.rows.length;
  const hechasTareas = tareas.rows.filter(t => t.estado === 'COMPLETADA' || t.estado === 'COMPLETADA_TARDIA').length;
  const tardiasTareas = tareas.rows.filter(t => t.estado === 'COMPLETADA_TARDIA').length;

  // Nada que resumir esta semana: ni fichajes ni tareas dadas de alta.
  if (!fichajes.rows.length && !totalTareas) return true;

  // Puntualidad de las entradas: se compara cada fichaje de entrada con el
  // horario de ese día, si lo había. Es aproximado a propósito —no hace falta
  // más para un resumen informativo— así que se omite en silencio cuando no
  // hay con qué comparar en absoluto.
  const horarios = await db.execute({
    sql: `SELECT empleado, fecha, hora_entrada FROM horarios
          WHERE LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))
            AND fecha >= ? AND fecha <= ?
            AND LOWER(TRIM(COALESCE(estado,''))) <> 'rechazado'`,
    args: [centro, inicioSemana, ayer],
  });
  const previstoDe = new Map();
  for (const h of horarios.rows) previstoDe.set(`${h.fecha}|${norm(h.empleado)}`, h.hora_entrada);

  let puntuales = 0, tardePuntualidad = 0;
  for (const f of fichajes.rows) {
    if (f.tipo !== 'entrada') continue;
    const fechaOp = fechaOperativaDe(Number(f.timestamp), cfg);
    const prevista = previstoDe.get(`${fechaOp}|${norm(f.empleado)}`);
    if (!prevista) continue;
    const diff = minutosDeHora(String(f.hora).slice(0, 5)) - minutosDeHora(prevista);
    if (diff <= MARGEN_ENTRADA_MIN) puntuales++; else tardePuntualidad++;
  }

  const lineas = [
    `📊 <b>Resumen de la semana</b> (${inicioSemana} a ${ayer}) — ${escTelegram(centro)}`,
  ];
  if (totalTareas) {
    lineas.push(`✅ ${hechasTareas}/${totalTareas} tareas hechas${tardiasTareas ? ` (${tardiasTareas} tarde)` : ''}`);
  }
  if (puntuales + tardePuntualidad > 0) {
    lineas.push(`🎯 ${puntuales} entradas puntuales, ${tardePuntualidad} tarde`);
  }

  // Horas de cada uno frente a su contrato: lo que luego va a la nómina. El total es su suma.
  let total = minutosTotales / 60;
  try {
    // Días de calendario (lunes a domingo): con el corte de las 07:00 salían 8 días de horas esperadas.
    const porPersona = await lineasSemana(db, {
      desde: msDeMadrid(inicioSemana, '00:00'), hasta: msDeMadrid(sumarDiasLocal(ayer, 1), '00:00'), centro,
    });
    if (porPersona.length) total = porPersona.total_h;
    if (porPersona.length) lineas.push('', '👥 <b>Horas por persona</b>', ...porPersona.map(escTelegram));
  } catch (e) {
    console.error('Horas por persona en el resumen semanal:', e);
    await registrarFallo(db, 'el resumen semanal', e);
  }
  lineas.splice(1, 0, `🕐 ${total.toFixed(1).replace('.', ',')} horas trabajadas`);

  const enviado = await avisarTelegram(conEnlacePanel(lineas.join('\n'), centro), { reply_markup: TECLADO_DUENO });
  return !!enviado?.ok;
}

/**
 * Los lunes, la semana anterior. Otro día solo si la del lunes falló o no hubo pasada: un resumen
 * semanal sigue sirviendo tarde (lo de «hoy tienes turno», no, y por eso no se recupera).
 */
async function semanalPendiente(db, inicio, centro, cfg, anterior) {
  const hoy = fechaHoyLocal(cfg.zona_horaria);
  const dia = new Date(`${hoy}T12:00:00Z`).getUTCDay();
  const lunes = sumarDiasLocal(hoy, -((dia + 6) % 7));
  const clave = `semanal|${centro}|${lunes}`;
  const estado = await estadoEnvio(db, clave);
  const perdido = !estado && anterior && fechaHoyLocal(cfg.zona_horaria, anterior) < lunes;
  if (!(esLunes(cfg.zona_horaria) || estado || perdido)) return true;
  const fin = epochDesdeLocal(lunes, cfg.inicio_jornada, cfg.zona_horaria);
  return await unaVez(db, inicio, clave, () => enviarResumenSemanal(db, centro, cfg, sumarDiasLocal(lunes, -1), fin)) !== 'fallido';
}

/** Semanas con el plazo vencido sin generar, o colgadas en «generando», más de 3 h: se dice una vez. */
async function vigilarHorarios(db, ahora) {
  const hay = await db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'horario_semanas'");
  if (!hay.rows.length) return;
  const limite = ahora - 3 * 3600_000;
  const r = await db.execute({
    sql: `SELECT centro, lunes FROM horario_semanas WHERE lunes >= ? AND (
            (estado IN ('programada','abierta','cerrada') AND cierra_en > 0 AND cierra_en <= ?)
            OR (estado = 'generando' AND actualizado_en <= ?))`,
    args: [sumarDiasLocal(fechaHoyLocal('Europe/Madrid', ahora), -6), limite, limite],
  });
  for (const s of r.rows) {
    const [, mes, dia] = String(s.lunes).split('-');
    await avisarGerencia(db, {
      nivel: 'momento', tipo: 'motor_parado', centro: s.centro,
      titulo: `La semana del ${dia}/${mes} sigue sin generar`,
      texto: `El plazo de ${s.centro} ya pasó y el horario no está hecho. Revísalo en Administración → Horarios.`,
      url: '/horarios-gestion.html', clave: `motor_parado|${s.centro}|${s.lunes}`,
    });
  }
}

/**
 * Resumen de ayer, una vez al día. Lo dispara el cron de Vercel (vercel.json), que manda solo
 * CRON_SECRET. Sin él configurado no se hace nada: si no, cualquiera podía dispararlo.
 */
export default async function handler(req, res) {
  const secreto = process.env.CRON_SECRET;
  if (!secreto) {
    console.error('aviso-diario: falta CRON_SECRET en Vercel; no se envía ningún resumen.');
    return res.status(503).json({ error: "Sin configurar" });
  }
  if (!claveIgual(req.headers.authorization, `Bearer ${secreto}`)) {
    return res.status(401).json({ error: "No autorizado" });
  }

  // Dos bots independientes (gerencia y empleados): que falte uno no debe
  // impedir que el otro mande lo suyo.
  // Sin Telegram sigue habiendo resumen: el push corto a gerencia.
  const avisosGerencia = hayTelegramConfigurado();
  const avisosEmpleados = hayBotEmpleadosConfigurado();

  let db = null;
  try {
    const inicio = Date.now();
    db = getDbClient();
    await initSchema(db);
    await prepararEnvios(db);
    const anterior = await leerLatido(db, 'aviso-diario');
    const faltoAyer = !!anterior && inicio - anterior > 30 * 3600_000;
    // Si se saltó una pasada, lo que quedó para revisar no se pierde (hasta una semana).
    const desde = Math.max(inicio - 7 * DIA_MS, Math.min(inicio - 36 * 3600_000, anterior || inicio));
    const paraRevisar = await pendientesDeResumen(db, desde);
    const mismo = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

    // Un resumen por centro: cada uno tiene su propia jornada operativa.
    const centros = await db.execute("SELECT centro FROM centros_cfg");

    // Cada centro va en su propio try: este resumen es la red de seguridad de
    // todo lo demás (lo que no se vio en el momento aparece aquí al día
    // siguiente), así que un centro con datos raros no puede dejar sin resumen
    // a los demás.
    const fallos = [];
    const sinContar = new Set(); // centros cuyo resumen no ha salido en esta pasada
    const turnos = [];
    for (const { centro } of centros.rows) {
      try {
        const cfg = await getCentroCfg(db, centro);
        const ayer = fechaOperativaDe(Date.now() - DIA_MS, cfg);
        const hoyOperativo = fechaOperativaDe(Date.now(), cfg);
        const inicioAyerTs = epochDesdeLocal(ayer, cfg.inicio_jornada, cfg.zona_horaria);
        const finAyerTs = epochDesdeLocal(hoyOperativo, cfg.inicio_jornada, cfg.zona_horaria);

        if (avisosGerencia) {
          const diario = await unaVez(db, inicio, `diario|${centro}|${ayer}`, () => enviarResumenDiario(db, centro, cfg, ayer,
            inicioAyerTs, finAyerTs, paraRevisar.filter((a) => mismo(a.centro, centro)), faltoAyer));
          if (diario !== 'enviado') sinContar.add(String(centro).trim().toLowerCase());
          const semanal = await semanalPendiente(db, inicio, centro, cfg, anterior);
          if (diario === 'fallido' || !semanal) fallos.push(centro);
        }
        turnos.push({ centro, cfg });
      } catch (error) {
        console.error(`Resumen diario falló en ${centro}:`, error);
        await registrarFallo(db, 'el resumen diario', error);
        sinContar.add(String(centro).trim().toLowerCase());
        fallos.push(centro);
      }
    }

    // Después de los resúmenes de todos: son lo que no puede quedarse fuera por tiempo.
    if (avisosEmpleados) {
      for (const { centro, cfg } of turnos) {
        try {
          if (!await avisarTurnosDeHoy(db, inicio, centro, cfg)) fallos.push(centro);
        } catch (error) {
          console.error(`Aviso de turnos falló en ${centro}:`, error);
          await registrarFallo(db, 'el aviso de turnos', error);
          fallos.push(centro);
        }
      }
    }

    // Push corto a gerencia con lo que hay para revisar, y se da por resumido lo que ha salido.
    if (paraRevisar.length) {
      let push = '';
      try {
        push = await unaVez(db, inicio, `push|${fechaHoyLocal('Europe/Madrid')}`, async () => {
          await enviarPush(db, [GERENCIA], {
            titulo: 'Resumen de ayer',
            cuerpo: `${paraRevisar.length} ${paraRevisar.length === 1 ? 'cosa' : 'cosas'} para revisar.`,
            url: '/hoy.html',
          });
          return true;
        });
      } catch (e) {
        console.error('Push del resumen:', e);
        await registrarFallo(db, 'el resumen diario', e);
      }
      const contados = paraRevisar.filter((a) => {
        const suyo = centros.rows.some((c) => mismo(c.centro, a.centro));
        return avisosGerencia && suyo ? !sinContar.has(String(a.centro).trim().toLowerCase()) : push === 'enviado';
      });
      await marcarResumidos(db, contados.map((a) => a.id));
    }

    try { await vigilarHorarios(db, inicio); } catch (e) {
      console.error('Vigilar horarios:', e);
      await registrarFallo(db, 'la vigilancia de horarios', e);
    }

    if (!fallos.length) await apuntarLatido(db, 'aviso-diario', inicio);
    else await registrarFallo(db, 'el envío del resumen diario', new Error('No se pudo enviar algún aviso'));

    return res.status(200).json({ ok: true, fallos: [...new Set(fallos)], para_revisar: paraRevisar.length });
  } catch (error) {
    console.error("API Error:", error);
    await registrarFallo(db, 'el resumen diario', error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
}
