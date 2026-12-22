/**
 * Las reglas de las personas, comprobadas otra vez al publicar: entre que el motor genera la semana y se
 * publica, gerencia y encargado cambian turnos a mano. Son las mismas que motor/src/horarios/validador.py
 * (el validador es Python y no puede correr en Vercel): si cambias una, cambia las dos; las dos pasan los
 * casos de motor/tests/casos_reglas.json. Cobertura, apertura y cierre solo las mira el motor.
 */
import { horasQueTocan, esCompensacion, horasDeCompensacion } from './_horas-ausencia.js';
import { sumarDiasIso } from './_horarios-reglas.js';

export const MAX_DIAS_SEGUIDOS = 6;
const MAX_SEMANA = 40;
const MAX_HORAS_MAS_ANIO = 80;
const MAX_DIA = 9;
const DESCANSO = 24;   // franjas de media hora (12 h)
const FRANJAS = 36;    // de 07:30 a 01:30
const POR_DIA = 48;

// Igual que bd.py: clave de nombre, y franjas redondeando la entrada hacia abajo y la salida hacia arriba.
const clave = (n) => String(n ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const minutos = (h) => { const [a, b] = String(h).slice(0, 5).split(':').map(Number); return a * 60 + b; };
function franja(hhmm, haciaArriba) {
  let m = minutos(hhmm) - (7 * 60 + 30);
  if (m < 0) m += 24 * 60;
  return Math.max(0, Math.min(FRANJAS, (haciaArriba ? Math.ceil : Math.floor)(m / 30)));
}
const entradaEn = (h) => (minutos(h) >= 90 && minutos(h) < 450 ? 0 : franja(h, false));
function rango(f) {
  const ini = entradaEn(f.hora_entrada);
  const s = String(f.hora_salida).slice(0, 5);
  if (ini === 0 && String(f.hora_entrada).slice(0, 5) < s && s <= '07:30') return [0, 0];
  return [ini, franja(f.hora_salida, true)];
}

const diasEntre = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
const mediaHora = (x) => Math.floor(x * 2 + 0.5) / 2;
const hTxt = (h) => `${String(h).replace('.', ',')} h`;
const ddmm = (f) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;

const cubre = (a, f) => String(a.desde) <= f && (!a.hasta || f <= String(a.hasta));
const fueraDeAlta = (t, f) => f < (t.alta || '2000-01-01') || (!!t.baja && f > t.baja);
const ausente = (t, ausencias, f) => fueraDeAlta(t, f) || ausencias.some((a) => cubre(a, f));

/** [mínimo, máximo] de horas de la semana: validador.py, horas_objetivo. */
function horasObjetivo(t, ausencias, lunes) {
  let naturales = 0;
  const comp = [];
  for (let i = 0; i < 7; i++) {
    const f = sumarDiasIso(lunes, i);
    if (!ausente(t, ausencias, f)) continue;
    const c = fueraDeAlta(t, f) ? null : ausencias.find((a) => cubre(a, f) && esCompensacion(a));
    if (c) comp.push(c); else naturales += 1;
  }
  const contrato = Number(t.horas_contrato);
  const restar = comp.reduce((n, c) => n + horasDeCompensacion(c, contrato), 0);
  const minimo = mediaHora(Math.max(0, horasQueTocan(contrato, 7, [{ tipo: 'vacaciones', dias: naturales }]) - restar));
  const tope = Math.min(Number(t.horas_max) || contrato, MAX_SEMANA);
  return [minimo, mediaHora(Math.max(0, tope * (7 - naturales) / 7 - restar))];
}

const filasDe = async (db, sql, args) => (await db.execute({ sql, args })).rows;

/** Horas por encima de su máximo que lleva en el año (semanas ya validadas), para no pasar de 80. */
async function extraordinariasDelAnio(db, t, ausencias, centro, lunes) {
  const enero = `${lunes.slice(0, 4)}-01-01`;
  const primerLunes = sumarDiasIso(enero, (8 - new Date(`${enero}T12:00:00Z`).getUTCDay()) % 7);
  if (primerLunes >= lunes) return 0;
  const filas = await filasDe(db, `SELECT empleado, fecha, hora_entrada, hora_salida FROM horarios WHERE estado = 'validado'
    AND LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha < ?`, [centro, primerLunes, lunes]);
  const semanas = new Map();
  for (const f of filas) {
    if (clave(f.empleado) !== clave(t.empleado)) continue;
    const [ini, fin] = rango(f);
    if (fin <= ini) continue;
    const semana = sumarDiasIso(f.fecha, -((new Date(`${f.fecha}T12:00:00Z`).getUTCDay() + 6) % 7));
    semanas.set(semana, (semanas.get(semana) || 0) + (fin - ini) / 2);
  }
  let total = 0;
  for (const [semana, h] of semanas) total += Math.max(0, h - horasObjetivo(t, ausencias, semana)[1]);
  return total;
}

/**
 * Lo que incumple la semana tal como quedaría al publicar. `publicando(fila)` dice qué filas se van a
 * validar (aunque estuvieran rechazadas); las demás rechazadas no cuentan. Con `soloDe` (claves de
 * nombre), solo esas personas. → [{ codigo, empleado, fecha, detalle, texto }]
 */
export async function comprobarSemana(db, { centro, lunes, publicando = () => false, soloDe = null }) {
  const fin = sumarDiasIso(lunes, 6);
  const siguiente = sumarDiasIso(lunes, 7);
  const [fichas, ausencias, filas, peticiones, disponibles, pedidas] = await Promise.all([
    filasDe(db, 'SELECT * FROM horario_fichas WHERE activo = 1 AND LOWER(TRIM(centro)) = LOWER(TRIM(?))', [centro]),
    filasDe(db, 'SELECT * FROM horario_ausencias', []),
    filasDe(db, `SELECT id, empleado, centro, semana, fecha, hora_entrada, hora_salida, estado, notas FROM horarios
      WHERE LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?)) AND fecha BETWEEN ? AND ?`, [centro, sumarDiasIso(lunes, -7), siguiente]),
    filasDe(db, `SELECT empleado, fecha FROM horario_peticiones WHERE tipo = 'libre' AND LOWER(TRIM(centro)) = LOWER(TRIM(?))
      AND fecha BETWEEN ? AND ?`, [centro, lunes, fin]),
    filasDe(db, `SELECT empleado, fecha, desde, hasta FROM horario_disponibilidad WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))
      AND fecha BETWEEN ? AND ?`, [centro, lunes, fin]),
    filasDe(db, 'SELECT empleado, max_horas FROM horario_disponibilidad_semana WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?',
      [centro, lunes]),
  ]);

  // De la semana siguiente solo su lunes ya decidido (un borrador del motor se rehará).
  const vale = (f) => {
    if (publicando(f)) return true;
    if (f.estado === 'rechazado') return false;
    return f.fecha !== siguiente || f.estado === 'validado' || f.notas !== 'auto';
  };
  const turnos = filas.filter(vale).map((f) => {
    const [ini, hasta] = rango(f);
    return { quien: clave(f.empleado), fecha: String(f.fecha), ini, fin: hasta };
  }).filter((x) => x.fin > x.ini);

  const res = [];
  for (const t of fichas) {
    const quien = clave(t.empleado);
    if ((t.alta || '2000-01-01') > fin || (t.baja && t.baja < lunes) || (soloDe && !soloDe.has(quien))) continue;
    const nombre = String(t.empleado).trim();
    const mal = (codigo, fecha, detalle) => res.push({ codigo, empleado: t.empleado, fecha, detalle,
      texto: `${nombre}${fecha ? ` (${ddmm(fecha)})` : ''}: ${detalle}` });
    const suyas = ausencias.filter((a) => clave(a.empleado) === quien);
    const todos = turnos.filter((x) => x.quien === quien);
    const propios = todos.filter((x) => x.fecha >= lunes && x.fecha <= fin);
    const total = propios.reduce((n, x) => n + (x.fin - x.ini) / 2, 0);
    const [, maximo] = horasObjetivo(t, suyas, lunes);

    // Horas de más: solo si tiene tope en la ficha y se ha ofrecido algún día de esta semana.
    const ofrecido = disponibles.filter((d) => clave(d.empleado) === quien && d.desde && d.hasta)
      .map((d) => ({ fecha: d.fecha, desde: franja(d.desde, true), hasta: franja(d.hasta, false) }))
      .filter((d) => d.desde < d.hasta);
    const seOfrecio = Number(t.horas_mas_max) > 0 && ofrecido.length > 0;
    let deMas = 0;
    if (seOfrecio) {
      let tope = Number(t.horas_mas_max);
      const pidio = pedidas.find((p) => clave(p.empleado) === quien && p.max_horas != null && p.max_horas !== '');
      if (pidio) tope = Math.min(tope, Number(pidio.max_horas));
      tope = Number(t.horas_contrato) >= MAX_SEMANA
        ? Math.min(tope, MAX_HORAS_MAS_ANIO - await extraordinariasDelAnio(db, t, suyas, centro, lunes))
        : Math.min(tope, MAX_SEMANA - 0.5 - maximo);
      deMas = Math.floor(Math.max(0, tope) * 2) / 2;
    }
    if (total > maximo + deMas) {
      if (total > MAX_SEMANA) mal('MAS_DE_40', null, `${hTxt(total)} en la semana, más de ${MAX_SEMANA} h`);
      mal('HORAS_EXCEDE', null, `${hTxt(total)} en la semana, su máximo son ${hTxt(maximo)}${deMas ? ` y ${hTxt(deMas)} de más` : ''}`);
    }
    if (total > maximo && seOfrecio) {
      let fuera = 0;
      for (const x of propios) {
        for (let s = x.ini; s < x.fin; s++) {
          if (!ofrecido.some((d) => d.fecha === x.fecha && d.desde <= s && s < d.hasta)) fuera += 0.5;
        }
      }
      if (fuera > maximo) mal('HORAS_DE_MAS_FUERA', null, `${hTxt(fuera - maximo)} de más fuera de los días y horas que ofreció`);
    }

    const porDia = new Map();
    for (const x of propios) porDia.set(x.fecha, [...(porDia.get(x.fecha) || []), x]);
    for (const [fecha, lista] of [...porDia].sort()) {
      lista.sort((a, b) => a.ini - b.ini);
      if (lista.some((x, i) => lista.slice(0, i).some((y) => x.ini < y.fin))) mal('TURNO_SOLAPADO', fecha, 'dos turnos a la misma hora');
      const suma = lista.reduce((n, x) => n + (x.fin - x.ini) / 2, 0);
      if (suma > MAX_DIA) mal('JORNADA_MAS_9H', fecha, `${hTxt(suma)} en un día (máximo ${MAX_DIA} h)`);
      if (ausente(t, suyas, fecha)) mal('AUSENCIA_TRABAJADA', fecha, 'tiene turno un día de vacaciones, baja o ausencia');
      if (peticiones.some((p) => clave(p.empleado) === quien && p.fecha === fecha)) {
        mal('LIBRE_RESERVADO_TRABAJADO', fecha, 'tiene turno un día que pidió librar');
      }
      if (t.preferencia === 'solo_tarde' && lista.some((x) => x.ini < 16)) mal('FUERA_DE_FRANJA', fecha, 'solo puede ir de tarde (desde las 15:30)');
      if (t.preferencia === 'solo_manana' && lista.some((x) => x.fin > 23)) mal('FUERA_DE_FRANJA', fecha, 'solo puede ir de mañana (hasta las 19:00)');
    }

    // 12 h entre jornadas de días seguidos, desde el domingo anterior hasta el lunes siguiente.
    const jornadas = new Map();
    for (const x of todos) {
      const base = diasEntre(lunes, x.fecha) * POR_DIA;
      const j = jornadas.get(x.fecha) || [Infinity, -Infinity];
      jornadas.set(x.fecha, [Math.min(j[0], base + x.ini), Math.max(j[1], base + x.fin)]);
    }
    const fechas = [...jornadas.keys()].sort();
    for (let i = 1; i < fechas.length; i++) {
      const [a, b] = [fechas[i - 1], fechas[i]];
      if (diasEntre(a, b) !== 1 || b < lunes || a > fin) continue;
      const horas = (jornadas.get(b)[0] - jornadas.get(a)[1]) / 2;
      if (horas < DESCANSO / 2) mal('DESCANSO_12H', b, `solo ${hTxt(horas)} de descanso desde el turno anterior (mínimo 12 h)`);
    }

    let seguidos = 0;
    for (let i = -MAX_DIAS_SEGUIDOS; i < 7; i++) {
      seguidos = jornadas.has(sumarDiasIso(lunes, i)) ? seguidos + 1 : 0;
      if (i >= 0 && seguidos > MAX_DIAS_SEGUIDOS) {
        mal('DIAS_SEGUIDOS', sumarDiasIso(lunes, i), `más de ${MAX_DIAS_SEGUIDOS} días seguidos contando la semana anterior`);
        break;
      }
    }

    const libre = Array.from({ length: 7 }, (_, i) => sumarDiasIso(lunes, i)).map((f) => !porDia.has(f) || ausente(t, suyas, f));
    if (!libre.some((l, i) => l && libre[i + 1])) mal('SIN_2_DIAS_SEGUIDOS', null, 'no tiene 2 días libres seguidos');
  }
  return res;
}

const lunesDe = (f) => sumarDiasIso(f, -((new Date(`${f}T12:00:00Z`).getUTCDay() + 6) % 7));

/** Lo que incumple lo que se va a validar: una semana entera (`semana`, `centro`) o turnos sueltos (`ids`). */
export async function comprobarPublicacion(db, { ids, semana, centro = '' }) {
  if (Array.isArray(ids)) {
    const elegidas = new Set(ids.map(Number));
    const grupos = new Map();   // una comprobación por local y semana
    for (const id of elegidas) {
      const h = (await filasDe(db, 'SELECT empleado, centro, fecha FROM horarios WHERE id = ?', [id]))[0];
      if (!h) continue;
      const lunes = lunesDe(String(h.fecha));
      const k = `${clave(h.centro)}|${lunes}`;
      if (!grupos.has(k)) grupos.set(k, { centro: String(h.centro || ''), lunes, soloDe: new Set() });
      grupos.get(k).soloDe.add(clave(h.empleado));
    }
    const res = [];
    for (const g of grupos.values()) res.push(...await comprobarSemana(db, { ...g, publicando: (f) => elegidas.has(Number(f.id)) }));
    return res;
  }
  const fila = (await filasDe(db, `SELECT fecha FROM horarios WHERE semana = ? AND LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))
    LIMIT 1`, [semana, centro]))[0];
  if (!fila) return [];
  return comprobarSemana(db, { centro, lunes: lunesDe(String(fila.fecha)), publicando: (f) => f.semana === semana });
}
