/**
 * El reloj de los avisos: cada pocos minutos compara el horario (quién debería
 * estar) con los fichajes (quién está).
 *
 *  - No ha fichado: pasados `sin_entrada_min` (15 por defecto) de la hora de
 *    entrada de su turno, sin entrada desde 90 min antes. Aviso al momento a
 *    gerencia y push a la persona. Pasadas 3 h ya no se avisa (el resumen de la
 *    mañana lo recoge).
 *  - Sin salida: turno abierto (último fichaje de las últimas 20 h es entrada o
 *    descanso). 30 min después de su hora de salida, push a la persona; pasados
 *    `sin_salida_min` (60 por defecto), a gerencia. Sin horario ese día, a
 *    gerencia a 1,5 veces su jornada media (contrato / 5), entre 4 y 14 h; sin ficha, 14 h.
 *  - Recordatorio: `recordatorio_min` (30) antes de su turno publicado, push a
 *    la persona si aún no ha fichado.
 *  Los umbrales se ajustan en «Hoy» (api/_puntualidad.js).
 *
 * Cada aviso lleva clave: el reloj puede pasar cada 5 min sin repetir nada.
 */
import { avisarGerencia, avisarPersona } from './_avisos.js';
import { umbralesAvisos } from './_puntualidad.js';

const MIN = 60_000;
const HORA = 60 * MIN;

const partesMadrid = (ms) => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Madrid', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
}).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));

const desfaseMadrid = (ms) => {
  const v = partesMadrid(ms);
  return Date.UTC(+v.year, +v.month - 1, +v.day, +v.hour, +v.minute, +v.second) - Math.floor(ms / 1000) * 1000;
};

/** Milisegundos UTC de una fecha y hora de Madrid ('2026-12-08', '10:00'). */
export function msDeMadrid(fecha, hhmm) {
  const [y, m, d] = String(fecha).split('-').map(Number);
  const [h, mi] = String(hhmm).slice(0, 5).split(':').map(Number);
  const aprox = Date.UTC(y, m - 1, d, h, mi);
  // Dos pasadas: en el día del cambio de hora el desfase de la hora buscada
  // puede no ser el de la aproximación.
  return aprox - desfaseMadrid(aprox - desfaseMadrid(aprox));
}

export function fechaMadrid(ms) {
  const v = partesMadrid(ms);
  return `${v.year}-${v.month}-${v.day}`;
}

const horaValida = (h) => /^\d{1,2}:\d{2}/.test(String(h || ''));

/** Inicio y fin (ms) de un turno; si la salida es menor o igual que la entrada, acaba al día siguiente. */
function tramo(h) {
  const ini = msDeMadrid(h.fecha, h.hora_entrada);
  let fin = msDeMadrid(h.fecha, h.hora_salida);
  if (fin <= ini) fin += 24 * HORA;
  return { ini, fin };
}

export async function revisarReloj(db, ahora = Date.now(), deps = {}) {
  const fechas = [fechaMadrid(ahora - 24 * HORA), fechaMadrid(ahora)];
  const turnos = (await db.execute({
    sql: `SELECT empleado, centro, fecha, hora_entrada, hora_salida, estado FROM horarios
          WHERE fecha IN (?, ?) AND LOWER(TRIM(COALESCE(estado,''))) <> 'rechazado'`,
    args: fechas,
  })).rows.filter((h) => horaValida(h.hora_entrada) && horaValida(h.hora_salida));

  const salida = { noFichados: 0, sinSalidaPersona: 0, sinSalidaGerencia: 0, recordatorios: 0 };
  const umbral = await umbralesAvisos(db);

  // ── Recordatorio antes del turno (solo lo publicado, y si aún no ha fichado) ──
  if (umbral.recordatorio_min > 0) {
    for (const h of turnos) {
      if (String(h.estado || '').trim().toLowerCase() !== 'validado') continue;
      const { ini } = tramo(h);
      if (ahora < ini - umbral.recordatorio_min * MIN || ahora >= ini - 5 * MIN) continue;
      const ya = await db.execute({
        sql: `SELECT 1 FROM fichajes WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND tipo = 'entrada'
              AND timestamp BETWEEN ? AND ? LIMIT 1`,
        args: [h.empleado, ini - 3 * HORA, ahora],
      });
      if (ya.rows.length) continue;
      const hora = String(h.hora_entrada).slice(0, 5);
      const r = await avisarPersona(db, h.empleado, {
        titulo: `Hoy entras a las ${hora}`,
        cuerpo: `Tu turno: ${hora} → ${String(h.hora_salida).slice(0, 5)}. Al llegar, ficha con el código del iPad.`,
        url: '/mi-semana.html',
      }, `recordatorio|${h.empleado}|${h.fecha}|${hora}`, deps);
      if (!r?.repetido) salida.recordatorios++;
    }
  }

  // ── No ha fichado ─────────────────────────────────────────────────────────
  for (const h of turnos) {
    const { ini } = tramo(h);
    if (ahora < ini + umbral.sin_entrada_min * MIN || ahora > ini + 3 * HORA) continue;
    const entrada = await db.execute({
      sql: `SELECT 1 FROM fichajes WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND tipo = 'entrada'
            AND timestamp BETWEEN ? AND ? LIMIT 1`,
      args: [h.empleado, ini - 90 * MIN, ahora],
    });
    if (entrada.rows.length) continue;
    const hora = String(h.hora_entrada).slice(0, 5);
    const r = await avisarGerencia(db, {
      nivel: 'momento', tipo: 'no_ha_fichado', centro: h.centro,
      titulo: `${h.empleado} no ha fichado`,
      texto: `Tenía turno a las ${hora}${h.centro ? ` en ${h.centro}` : ''} y no ha fichado la entrada.`,
      url: '/hoy.html', clave: `nofichado|${h.empleado}|${h.fecha}|${hora}`,
    }, deps);
    if (r.repetido) continue;
    salida.noFichados++;
    await avisarPersona(db, h.empleado, {
      titulo: 'No has fichado la entrada', cuerpo: `Tu turno empezaba a las ${hora}. Si ya estás, ficha ahora.`, url: '/',
    }, `nofichado-p|${h.empleado}|${h.fecha}|${hora}`, deps);
  }

  // ── Sin salida ────────────────────────────────────────────────────────────
  const abiertos = (await db.execute({
    sql: `SELECT f.empleado, f.centro, f.tipo, f.timestamp FROM fichajes f
          WHERE f.timestamp >= ? AND f.timestamp = (
            SELECT MAX(g.timestamp) FROM fichajes g WHERE LOWER(TRIM(g.empleado)) = LOWER(TRIM(f.empleado)))`,
    args: [ahora - 20 * HORA],
  })).rows.filter((f) => f.tipo !== 'salida');

  for (const f of abiertos) {
    const entrada = (await db.execute({
      sql: `SELECT timestamp FROM fichajes WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND tipo = 'entrada'
            AND timestamp <= ? ORDER BY timestamp DESC LIMIT 1`,
      args: [f.empleado, Number(f.timestamp)],
    })).rows[0];
    const E = Number(entrada?.timestamp ?? f.timestamp);
    const suyo = turnos
      .filter((h) => String(h.empleado).trim().toLowerCase() === String(f.empleado).trim().toLowerCase())
      .map(tramo)
      .find((t) => Math.abs(t.ini - E) <= 4 * HORA);

    if (suyo) {
      if (ahora >= suyo.fin + 30 * MIN) {
        const r = await avisarPersona(db, f.empleado, {
          titulo: 'No has fichado la salida', cuerpo: 'Si ya has acabado, ficha la salida ahora.', url: '/',
        }, `sinsalida-p|${f.empleado}|${E}`, deps);
        if (!r.repetido) salida.sinSalidaPersona++;
      }
      if (ahora >= suyo.fin + umbral.sin_salida_min * MIN) {
        const pasado = umbral.sin_salida_min % 60 ? `${umbral.sin_salida_min} min` : `${umbral.sin_salida_min / 60} h`;
        const r = await avisarGerencia(db, {
          nivel: 'momento', tipo: 'sin_salida', centro: f.centro,
          titulo: `${f.empleado} no ha cerrado el turno`,
          texto: `Lleva ${pasado} pasada su hora de salida sin fichar la salida.`, url: '/hoy.html',
          clave: `sinsalida|${f.empleado}|${E}`,
        }, deps);
        if (!r.repetido) salida.sinSalidaGerencia++;
      }
    } else {
      // Sin horario ese día: a 1,5 veces su jornada media (contrato / 5 días), entre 4 y 14 h.
      // Sin ficha, 14 h. Paola R. (limpieza, 20 h): 6 h.
      const contrato = Number((await db.execute({
        sql: 'SELECT MAX(horas_contrato) AS h FROM horario_fichas WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', args: [f.empleado],
      }).catch(() => ({ rows: [] }))).rows[0]?.h || 0);
      const limite = contrato > 0 ? Math.min(14, Math.max(4, Math.round((contrato / 5) * 1.5 * 2) / 2)) : 14;
      if (ahora >= E + limite * HORA) {
        const r = await avisarGerencia(db, {
          nivel: 'momento', tipo: 'sin_salida', centro: f.centro, empleado: f.empleado,
          titulo: `${f.empleado} no ha cerrado el turno`,
          texto: `Lleva más de ${String(limite).replace('.', ',')} h desde su entrada y no tiene horario ese día.`, url: '/hoy.html',
          clave: `sinsalida|${f.empleado}|${E}`,
        }, deps);
        if (!r.repetido) salida.sinSalidaGerencia++;
      }
    }
  }
  return salida;
}
