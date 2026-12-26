/**
 * A quién le faltan horas de contrato una semana y por qué (Coran, 26 dic 2026).
 * El porqué lo calcula el generador (motor/src/horarios/motivos.py) y viene en el informe de la semana;
 * las horas se cuentan aquí con los turnos de ahora, que se retocan a mano después de generar.
 */
import { esCompensacion, horasDeCompensacion } from './_horas-ausencia.js';

const DIA = 86400_000;
const DIAS = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];
const norm = (s) => String(s || '').trim().toLowerCase();
const r2 = (x) => Math.round(x * 100) / 100;
const sumar = (f, n) => new Date(Date.parse(`${f}T00:00:00Z`) + n * DIA).toISOString().slice(0, 10);
const minutos = (x) => { const [h, m] = String(x || '').slice(0, 5).split(':').map(Number); return h * 60 + m; };
const duracion = (e, s) => { let m = minutos(s) - minutos(e); if (m <= 0) m += 24 * 60; return m; };
export const coma = (x) => String(r2(x)).replace('.', ',');
export const lista = (xs, y = 'y') => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${y} ${xs[xs.length - 1]}`);
export const diaCorto = (f) => `${DIAS[(new Date(`${f}T12:00:00Z`).getUTCDay() + 6) % 7]} ${Number(f.slice(8, 10))}`;

/** Lo que le toca hacer esa semana: vacaciones y bajas por días naturales; compensación, su jornada (como el motor). */
export function objetivoDeLaSemana({ contrato, alta = '', baja = '', ausencias = [], lunes }) {
  let ausentes = 0;
  let compensadas = 0;
  for (let i = 0; i < 7; i++) {
    const f = sumar(lunes, i);
    const fuera = (alta && f < alta) || (baja && f > baja);
    const deEseDia = ausencias.filter((a) => a.desde <= f && f <= (a.hasta || '9999-12-31'));
    const comp = !fuera && deEseDia.find(esCompensacion);
    if (comp) compensadas += horasDeCompensacion(comp, contrato);
    else if (fuera || deEseDia.length) ausentes++;
  }
  return Math.max(0, Math.floor((contrato * ((7 - ausentes) / 7) - compensadas) * 2 + 0.5) / 2);
}

/**
 * Quién se queda por debajo de su contrato esa semana: [{ empleado, objetivo, hechas, falta, sin_validar }].
 * `solo`: solo esa persona. Los turnos rechazados no cuentan.
 */
export async function horasQueFaltan(db, { centro, lunes, solo = '' }) {
  const domingo = sumar(lunes, 6);
  const [fichas, turnos, ausencias] = await Promise.all([
    db.execute({ sql: `SELECT empleado, horas_contrato, alta, baja FROM horario_fichas WHERE activo = 1 AND ${solo ? 'LOWER(TRIM(empleado)) = LOWER(TRIM(?))' : 'LOWER(TRIM(centro)) = LOWER(TRIM(?))'}`, args: [solo || centro] }),
    db.execute({ sql: `SELECT empleado, hora_entrada, hora_salida, estado FROM horarios WHERE LOWER(TRIM(COALESCE(centro, ''))) = LOWER(TRIM(?))
      AND fecha >= ? AND fecha <= ?`, args: [centro, lunes, domingo] }),
    db.execute({ sql: "SELECT * FROM horario_ausencias WHERE desde <= ? AND (hasta = '' OR hasta >= ?)", args: [domingo, lunes] }),
  ]);
  return fichas.rows.flatMap((f) => {
    const contrato = Number(f.horas_contrato || 0);
    if (!contrato) return [];
    const suyo = (x) => norm(x.empleado) === norm(f.empleado);
    const objetivo = objetivoDeLaSemana({ contrato, alta: f.alta, baja: f.baja, ausencias: ausencias.rows.filter(suyo), lunes });
    const suyos = turnos.rows.filter((t) => suyo(t) && norm(t.estado) !== 'rechazado');
    const hechas = r2(suyos.reduce((n, h) => n + duracion(h.hora_entrada, h.hora_salida), 0) / 60);
    const falta = r2(objetivo - hechas);
    return falta > 0 ? [{ empleado: String(f.empleado).trim(), objetivo, hechas, falta, sin_validar: suyos.some((h) => norm(h.estado) !== 'validado') }] : [];
  });
}

/** El porqué de cada uno tal como lo dejó el generador: Map(nombre en minúsculas → motivo). */
export function motivosDe(resumen) {
  return new Map(Object.entries(resumen?.horas_motivo || {}).map(([n, m]) => [norm(n), m]));
}

export async function motivosDeLaSemana(db, { centro, lunes }) {
  try {
    const s = (await db.execute({ sql: 'SELECT resumen FROM horario_semanas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?', args: [centro, lunes] })).rows[0];
    return motivosDe(JSON.parse(s?.resumen || '{}'));
  } catch { return new Map(); }
}

const dias = (fs) => lista((fs || []).map((f) => `el ${diaCorto(f)}`));

/** Por qué y qué lo arregla, para gerencia. */
export function textoMotivo(m) {
  if (!m) return '';
  const arreglo = m.abrir?.length
    ? ` Se arregla si ${lista(m.abrir, 'o')} ${m.abrir.length > 1 ? 'pueden' : 'puede'} abrir: márcalo en su ficha y vuelve a generar.` : '';
  const nada = 'No se le resta nada.';
  switch (m.causa) {
    case 'cabe': return `Sus horas caben: vuelve a generar la semana o ponle a mano el turno que falta. ${nada}`;
    case 'suya': return `Es por lo que pidió: no trabaja ${dias(m.dias)}. Al publicar se le pregunta si salen de su bolsa.${arreglo}`;
    case 'marcado': return `Es porque está marcado que no puede ${dias(m.dias)}. Si lo pidió, marca «La pidió él» en Restricciones y se le preguntará si salen de su bolsa.${arreglo}`;
    case 'otro': return `No es cosa suya: ${lista(m.otros.map((o) => `${o.empleado} no trabaja ${dias(o.dias)}`))}. ${nada}${arreglo}`;
    case 'reglas': return `No es cosa suya: no caben con los descansos, las ausencias y los turnos de esa semana. ${nada}${arreglo}`;
    default: return `No se ha podido comprobar por qué. ${nada}`;
  }
}

/** Las que el generador dice que no son por lo que pidió esa persona: ni se le pregunta ni se le resta. */
export const noEsPorEl = (m) => ['cabe', 'otro', 'reglas'].includes(m?.causa);
