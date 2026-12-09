/**
 * Puntualidad: cuándo avisar a gerencia de que alguien llega tarde, no ficha o no cierra el turno.
 *
 *  - Llega tarde: al fichar la entrada, si pasa de `tarde_min` minutos de su hora, aviso al
 *    momento a gerencia (antes solo iba al resumen de la mañana). Una vez por turno.
 *  - No ha fichado: el reloj (api/_reloj.js) avisa a los `sin_entrada_min` minutos.
 *  - No ha cerrado el turno: a la persona a los 30 min; a gerencia a los `sin_salida_min`.
 *  - Recordatorio a la persona `recordatorio_min` antes de su turno publicado (0 = no).
 *
 * Los tres se ajustan en «Hoy» (gerencia) y se guardan en horario_config.
 */
import { avisarGerencia } from './_avisos.js';
import { msDeMadrid, fechaMadrid } from './_reloj.js';

const MIN = 60_000;
const HORA = 60 * MIN;
export const UMBRALES = { tarde_min: 5, sin_entrada_min: 15, sin_salida_min: 60, recordatorio_min: 30 };
// recordatorio_min = 0: sin recordatorio antes del turno.
const RANGOS = { tarde_min: [1, 120], sin_entrada_min: [5, 180], sin_salida_min: [15, 600], recordatorio_min: [0, 120] };
const CLAVE = (k) => `aviso_${k}`;

export async function umbralesAvisos(db) {
  const r = await db.execute("SELECT clave, valor FROM horario_config WHERE clave LIKE 'aviso_%'").catch(() => ({ rows: [] }));
  const guardado = Object.fromEntries(r.rows.map((f) => [String(f.clave), Number(f.valor)]));
  return Object.fromEntries(Object.entries(UMBRALES).map(([k, def]) => {
    const v = guardado[CLAVE(k)];
    const [a, b] = RANGOS[k];
    return [k, Number.isFinite(v) && v >= a && v <= b ? v : def];
  }));
}

export async function guardarUmbrales(db, cuerpo = {}) {
  const actuales = await umbralesAvisos(db);
  const nuevos = {};
  for (const [k, [a, b]] of Object.entries(RANGOS)) {
    // Lo que no se manda se queda como estaba.
    const v = Math.round(Number(cuerpo[k] ?? actuales[k]));
    if (!Number.isFinite(v) || v < a || v > b) throw new Error(`${k} debe estar entre ${a} y ${b} minutos`);
    nuevos[k] = v;
  }
  for (const [k, v] of Object.entries(nuevos)) {
    await db.execute({
      sql: 'INSERT INTO horario_config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor',
      args: [CLAVE(k), String(v)],
    });
  }
  return nuevos;
}

const horaMadrid = (ms) => new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));

/**
 * Al fichar la entrada: si llega tarde a su turno (el que empieza más cerca, de 3 h antes a 90 min
 * después del fichaje), aviso al momento a gerencia. Devuelve { retraso } o null.
 */
export async function avisarLlegadaTarde(db, { empleado, centro = '', timestamp }, deps = {}) {
  const ts = Number(timestamp);
  const turnos = (await db.execute({
    sql: `SELECT empleado, centro, fecha, hora_entrada FROM horarios
          WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND fecha IN (?, ?)
            AND LOWER(TRIM(COALESCE(estado,''))) <> 'rechazado'`,
    args: [empleado, fechaMadrid(ts - 24 * HORA), fechaMadrid(ts)],
  })).rows.filter((h) => /^\d{1,2}:\d{2}/.test(String(h.hora_entrada || '')));
  const candidatos = turnos
    .map((h) => ({ h, ini: msDeMadrid(h.fecha, h.hora_entrada) }))
    .filter(({ ini }) => ini >= ts - 3 * HORA && ini <= ts + 90 * MIN)
    .sort((a, b) => Math.abs(a.ini - ts) - Math.abs(b.ini - ts));
  if (!candidatos.length) return null;
  const { h, ini } = candidatos[0];
  const retraso = Math.round((ts - ini) / MIN);
  const { tarde_min: umbral } = await umbralesAvisos(db);
  if (retraso <= umbral) return null;
  const hora = String(h.hora_entrada).slice(0, 5);
  const nombre = String(empleado).trim();
  await avisarGerencia(db, {
    nivel: 'momento', tipo: 'llegada_tarde', centro: centro || h.centro,
    titulo: `${nombre} ha llegado ${retraso} min tarde`,
    texto: `Ha fichado a las ${horaMadrid(ts)}; su turno empezaba a las ${hora}.`,
    url: '/hoy.html', clave: `tarde|${nombre}|${h.fecha}|${hora}`,
  }, deps);
  return { retraso };
}
