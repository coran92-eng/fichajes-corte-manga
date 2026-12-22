/**
 * Qué horas cuentan como trabajadas (Coran, 22 dic 2026): las del horario publicado, no las fichadas. «Si el
 * horario ponía de 8 a 4, las horas son de 8 a 4, no de 8 a 4 y cuarto»; ni se pierden si se olvida fichar.
 *
 * Desde CUENTA_HORARIO_DESDE, cada día de una persona:
 *  1. Si gerencia lo ha decidido a mano (horas_ajustes: «no vino», «cuenta lo fichado»…), eso.
 *  2. Si tenía turno validado y no estaba de baja, vacaciones o compensación, las horas del turno.
 *  3. Si fichó sin turno, nada hasta que gerencia lo decida.
 * Quien no trabaja con horario (limpieza, un local que no lo publica) y todo lo anterior a esa fecha se
 * cuenta por lo fichado, como siempre. Los días que no cuadran salen aparte para que gerencia los mire.
 *
 * El registro de jornada (api/_registro.js) NO pasa por aquí: enseña lo fichado de verdad (art. 34.9 ET).
 */
import { msDeMadrid, fechaMadrid } from './_reloj.js';
import { estaPorAprobar, auditar } from './_tareas-lib.js';
import { avisarPersona } from './_avisos.js';

export const CUENTA_HORARIO_DESDE = '2026-12-01';
/** Desde esta diferencia entre lo fichado y el turno, se avisa. */
export const MARGEN_DIFERENCIA_MIN = 30;

const HORA = 3600_000;
const DIA = 24 * HORA;
/** Un turno no dura más de esto: una salida más tarde es de otro turno (falta la salida del primero). */
export const TURNO_MAX_MS = 16 * HORA;
/** Tras acabar el turno, este rato para fichar la salida antes de dar el día por raro. */
const ESPERA_MS = 2 * HORA;
/** Un fichaje suelto más corto que esto (una prueba) no es un día trabajado. */
const MINIMO_SIN_TURNO_MIN = 15;
const ABIERTA = '9999-12-31';
/** Días hacia atrás en que haber tenido turnos dice que esa persona trabaja con horario. */
const SEMANAS_ATRAS = 34;

const norm = (s) => String(s || '').trim().toLowerCase();
const utc = (f) => Date.parse(`${f}T00:00:00Z`);
const sumar = (f, n) => new Date(utc(f) + n * DIA).toISOString().slice(0, 10);
const lunesDe = (f) => sumar(f, -((new Date(utc(f)).getUTCDay() + 6) % 7));
const hhmm = (x) => String(x || '').slice(0, 5);
const horaMadrid = (ms) => new Date(ms).toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', hour12: false });
const sinTabla = (e) => { if (/no such (table|column)/i.test(String(e?.message))) return { rows: [] }; throw e; };

export function minutosDeTurno(h) {
  const [he, me] = hhmm(h.hora_entrada).split(':').map(Number);
  const [hs, ms] = hhmm(h.hora_salida).split(':').map(Number);
  let m = hs * 60 + ms - (he * 60 + me);
  if (m <= 0) m += 24 * 60;
  return m;
}

const preparadas = new WeakSet();
export async function prepararAjustes(db) {
  if (preparadas.has(db)) return;
  await db.execute(`CREATE TABLE IF NOT EXISTS horas_ajustes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, fecha TEXT NOT NULL, centro TEXT NOT NULL DEFAULT '',
    minutos INTEGER, nota TEXT NOT NULL DEFAULT '', creado_en INTEGER NOT NULL, creado_por TEXT NOT NULL DEFAULT '',
    UNIQUE (empleado, fecha))`);
  preparadas.add(db);
}

/**
 * Turnos fichados que empiezan en [desde, hasta), emparejados por PERSONA aunque entre en un local y salga
 * en otro (quien cubre un turno fuera, o una salida corregida que lleva el local de casa). Cada turno es del
 * local donde se entró; si la entrada se añadió a mano y la salida no, del de la salida.
 * `min` descuenta los descansos; `bruto` no. Con la entrada, la salida o un descanso por aprobar, `pendiente`.
 * @returns {Promise<Map<string, {nombre, turnos: {ini, fin, min, bruto, centro, pendiente}[]}>>}
 */
async function turnosFichados(db, { desde, hasta, nombre }) {
  const r = await db.execute({
    // SELECT *: `corregido` y `por_aprobar` son columnas añadidas después; pueden no estar.
    sql: `SELECT * FROM fichajes WHERE timestamp >= ? AND timestamp < ?${nombre ? ' AND LOWER(TRIM(empleado)) = LOWER(TRIM(?))' : ''} ORDER BY timestamp ASC`,
    args: [desde, hasta + TURNO_MAX_MS, ...(nombre ? [nombre] : [])],
  }).catch(sinTabla);
  const personas = new Map();
  for (const f of r.rows) {
    const k = norm(f.empleado);
    if (!personas.has(k)) personas.set(k, { nombre: f.empleado, eventos: [] });
    personas.get(k).eventos.push({ tipo: f.tipo, ts: Number(f.timestamp), centro: String(f.centro || '').trim(), corregido: Number(f.corregido) === 1, dudoso: estaPorAprobar(f) });
  }
  const salida = new Map();
  for (const [k, { nombre: quien, eventos }] of personas) {
    const turnos = [];
    let entrada = null, descanso = null, descansoMin = 0, dudoso = false;
    const cerrar = (fin) => {
      if (entrada == null) return;
      if (entrada.ts >= desde && entrada.ts < hasta) {
        const bruto = fin == null ? 0 : (fin.ts - entrada.ts) / 60000;
        turnos.push({
          ini: entrada.ts, fin: fin?.ts ?? null, bruto, min: Math.max(0, bruto - descansoMin),
          centro: fin && entrada.corregido && !fin.corregido ? fin.centro : entrada.centro,
          pendiente: dudoso || entrada.dudoso || !!fin?.dudoso,
        });
      }
      entrada = null; descanso = null; descansoMin = 0; dudoso = false;
    };
    for (const e of eventos) {
      if (entrada != null && e.ts - entrada.ts > TURNO_MAX_MS) cerrar(null);
      // Un descanso por aprobar deja pendiente el turno entero (la entrada y la salida se miran al cerrar).
      if (entrada != null && (e.tipo === 'inicio_descanso' || e.tipo === 'fin_descanso')) dudoso ||= e.dudoso;
      if (e.tipo === 'entrada') { cerrar(null); entrada = e; }
      else if (e.tipo === 'salida') {
        if (descanso != null) { descansoMin += (e.ts - descanso) / 60000; descanso = null; }
        cerrar(e);
      } else if (e.tipo === 'inicio_descanso' && entrada != null) descanso = e.ts;
      else if (e.tipo === 'fin_descanso' && descanso != null) { descansoMin += (e.ts - descanso) / 60000; descanso = null; }
    }
    cerrar(null);
    if (turnos.length) salida.set(k, { nombre: quien, turnos });
  }
  return salida;
}

/** El local de cada persona: el de su alta; si ya no está dada de alta, el de su ficha de horarios. */
export async function localesDeCasa(db) {
  const casa = new Map();
  for (const f of (await db.execute('SELECT empleado AS nombre, centro FROM horario_fichas').catch(sinTabla)).rows) casa.set(norm(f.nombre), String(f.centro || '').trim());
  for (const e of (await db.execute('SELECT nombre, centro FROM empleados').catch(sinTabla)).rows) {
    if (String(e.centro || '').trim()) casa.set(norm(e.nombre), String(e.centro).trim());
  }
  return casa;
}

export const sinHoras = () => ({ trabajadoMin: 0, fichadoMin: 0, turnos: 0, turnosAbiertos: 0, porAprobarMin: 0, porAprobarTurnos: 0 });

/**
 * Lo que cuenta cada persona en los días o turnos que empiezan en [desde, hasta) (milisegundos). Un turno en
 * marcha no cuenta hasta que acaba.
 * @returns {Promise<Map<string, {nombre, porCentro: Map<string, {centro, ...sinHoras}>, porAprobar: {ts, min}[],
 *   dias: Map<string, Dia>}>>}
 * Dia: { fecha, por: 'horario'|'fichado'|'gerencia', min, horario_min, horario, fichado_min, fichado, centro,
 *        tipo: ''|'sin_fichar'|'diferencia'|'sin_turno', bruto_min, ajuste, ausencia, en_marcha }
 */
export async function horasContadas(db, { desde, hasta, nombre, ahora = Date.now() }) {
  const corte = msDeMadrid(CUENTA_HORARIO_DESDE, '00:00');
  const porHorario = hasta > corte;
  // Con un turno de margen al final: una entrada fichada pasada la medianoche puede ser del último día.
  const fichado = await turnosFichados(db, { desde, hasta: porHorario ? hasta + TURNO_MAX_MS : hasta, nombre });
  const salida = new Map();
  const persona = (k, quien) => {
    if (!salida.has(k)) salida.set(k, { nombre: quien, porCentro: new Map(), porAprobar: [], dias: new Map() });
    return salida.get(k);
  };
  const local = (p, centro) => {
    const c = norm(centro);
    if (!p.porCentro.has(c)) p.porCentro.set(c, { centro, ...sinHoras() });
    return p.porCentro.get(c);
  };
  const dia = (p, fecha) => {
    if (!p.dias.has(fecha)) {
      p.dias.set(fecha, { fecha, por: 'fichado', min: 0, horario_min: 0, horario: '', fichado_min: 0, fichado: '', bruto_min: 0, centro: '', tipo: '', ajuste: null, ausencia: '', en_marcha: false });
    }
    return p.dias.get(fecha);
  };
  const apuntarFichado = (p, d, t) => {
    d.fichado_min += t.min;
    d.bruto_min += t.bruto;
    d.fichado += `${d.fichado ? ', ' : ''}${horaMadrid(t.ini)}–${t.fin == null ? '¿?' : horaMadrid(t.fin)}`;
    d.centro ||= t.centro;
    const l = local(p, t.centro);
    if (!t.pendiente) l.fichadoMin += t.min;
    if (t.fin == null) l.turnosAbiertos++;
  };
  const contarFichado = (p, d, t) => {
    const l = local(p, t.centro);
    if (t.fin != null) l.turnos++;
    if (t.pendiente) {
      l.porAprobarMin += t.min;
      l.porAprobarTurnos++;
      p.porAprobar.push({ ts: t.ini, min: t.min });
    } else { l.trabajadoMin += t.min; d.min += t.min; }
  };

  const primero = porHorario ? fechaMadrid(Math.max(desde, corte)) : '';
  const ultimo = porHorario ? fechaMadrid(hasta - 1) : '';
  const turnosDe = new Map(), publicada = new Set(), ausencias = new Map(), ajustes = new Map(), nombres = new Map();
  let casa = new Map();
  if (porHorario) {
    casa = await localesDeCasa(db);
    // Desde cinco semanas antes: para saber quién trabaja con horario aunque esa semana no tenga turnos.
    const h = await db.execute({
      sql: "SELECT empleado, centro, fecha, hora_entrada, hora_salida FROM horarios WHERE fecha >= ? AND fecha <= ? AND LOWER(TRIM(estado)) = 'validado' ORDER BY fecha, hora_entrada",
      args: [sumar(lunesDe(primero), -SEMANAS_ATRAS), sumar(lunesDe(ultimo), 6)],
    }).catch(sinTabla);
    for (const x of h.rows) {
      const k = norm(x.empleado);
      publicada.add(`${norm(x.centro)}|${lunesDe(x.fecha)}`);
      if (nombre && k !== norm(nombre)) continue;
      if (!turnosDe.has(k)) turnosDe.set(k, []);
      nombres.set(k, x.empleado);
      const ini = msDeMadrid(x.fecha, hhmm(x.hora_entrada));
      const min = minutosDeTurno(x);
      turnosDe.get(k).push({ fecha: x.fecha, centro: String(x.centro || '').trim(), ini, min, fin: ini + min * 60000, texto: `${hhmm(x.hora_entrada)}–${hhmm(x.hora_salida)}` });
    }
    const aus = await db.execute({
      sql: "SELECT empleado, desde, hasta, tipo FROM horario_ausencias WHERE desde <= ? AND (hasta = '' OR hasta >= ?)", args: [ultimo, primero],
    }).catch(sinTabla);
    for (const a of aus.rows) {
      const k = norm(a.empleado);
      if (!ausencias.has(k)) ausencias.set(k, []);
      ausencias.get(k).push(a);
    }
    await prepararAjustes(db);
    for (const a of (await db.execute({ sql: 'SELECT * FROM horas_ajustes WHERE fecha >= ? AND fecha <= ?', args: [sumar(primero, -1), ultimo] })).rows) {
      if (nombre && norm(a.empleado) !== norm(nombre)) continue;
      ajustes.set(`${norm(a.empleado)}|${a.fecha}`, a);
      if (!nombres.has(norm(a.empleado))) nombres.set(norm(a.empleado), a.empleado);
    }
  }
  const conHorario = (k, fecha) => {
    const suyos = turnosDe.get(k);
    if (fecha < CUENTA_HORARIO_DESDE || !suyos) return false;
    const l = lunesDe(fecha);
    if (suyos.some((t) => lunesDe(t.fecha) === l)) return true;
    // Esta semana no tiene turnos: con horario si su local la ha publicado y él venía saliendo en las de antes.
    // Las de después no valen: su primer horario no puede cambiar lo que ya trabajó sin él.
    return publicada.has(`${norm(casa.get(k))}|${l}`) && suyos.some((t) => t.fecha < l && utc(l) - utc(t.fecha) <= SEMANAS_ATRAS * DIA);
  };

  for (const k of new Set([...fichado.keys(), ...turnosDe.keys(), ...[...ajustes.keys()].map((x) => x.split('|')[0])])) {
    const suyos = turnosDe.get(k) || [];
    // Fichó la entrada pasada la medianoche de un turno que empezó la víspera (se le olvidó al llegar): es de ese turno.
    const deLaVispera = (t) => {
      const fecha = fechaMadrid(t.ini);
      const x = suyos.find((s) => s.fecha === sumar(fecha, -1) && s.fecha >= CUENTA_HORARIO_DESDE && t.ini > s.ini && t.ini < s.fin);
      return x && !suyos.some((s) => s.fecha === fecha && Math.abs(s.ini - t.ini) < 2 * HORA) ? x : null;
    };
    const f = fichado.get(k);
    const fichados = (f?.turnos || []).map((t) => ({ t, vispera: deLaVispera(t) }))
      .filter(({ t, vispera }) => { const ini = vispera ? vispera.ini : t.ini; return ini >= desde && ini < hasta; });
    const dentro = suyos.filter((t) => t.fecha >= CUENTA_HORARIO_DESDE && t.ini >= desde && t.ini < hasta);
    const suyosAjustes = [...ajustes.values()].filter((a) => norm(a.empleado) === k && msDeMadrid(a.fecha, '12:00') >= desde && msDeMadrid(a.fecha, '12:00') < hasta);
    if (!fichados.length && !dentro.length && !suyosAjustes.length) continue;
    const p = persona(k, f?.nombre || nombres.get(k));
    const porDia = new Map();   // los días que van por horario o por decisión de gerencia
    const de = (fecha) => { if (!porDia.has(fecha)) porDia.set(fecha, { turnos: [], fichados: [] }); return porDia.get(fecha); };
    for (const t of dentro) de(t.fecha).turnos.push(t);
    for (const a of suyosAjustes) de(a.fecha);
    for (const { t, vispera } of fichados) {
      const fecha = vispera ? vispera.fecha : fechaMadrid(t.ini);
      if (porDia.has(fecha) || conHorario(k, fecha)) { de(fecha).fichados.push(t); continue; }
      const d = dia(p, fecha);
      apuntarFichado(p, d, t);
      contarFichado(p, d, t);
    }
    for (const [fecha, { turnos, fichados: marcas }] of porDia) {
      const d = dia(p, fecha);
      const a = ajustes.get(`${k}|${fecha}`);
      const aus = (ausencias.get(k) || []).find((x) => x.desde <= fecha && fecha <= (x.hasta || ABIERTA));
      for (const t of marcas) apuntarFichado(p, d, t);
      d.ausencia = aus?.tipo || '';
      d.horario = turnos.map((t) => t.texto).join(', ');
      d.horario_min = turnos.reduce((n, t) => n + t.min, 0);
      d.centro = turnos[0]?.centro || d.centro || a?.centro || casa.get(k) || '';
      d.en_marcha = turnos.some((t) => t.fin > ahora);
      const toca = turnos.length > 0 && !aus;
      if (a) d.ajuste = { minutos: a.minutos == null ? null : Number(a.minutos), nota: a.nota, por: a.creado_por, en: Number(a.creado_en) };
      if (a && a.minutos != null) {
        d.por = 'gerencia';
        d.min = Number(a.minutos);
        const l = local(p, d.centro);
        l.trabajadoMin += d.min;
        if (d.min) l.turnos++;
        continue;
      }
      if (!toca && !marcas.length) { if (!turnos.length) p.dias.delete(fecha); else d.por = 'horario'; continue; }
      d.por = 'horario';
      if (toca) {
        for (const t of turnos) {
          if (t.fin > ahora) continue;
          const l = local(p, t.centro);
          l.trabajadoMin += t.min;
          l.turnos++;
          d.min += t.min;
        }
      }
      // Sin conexión y por aprobar: si había turno, ya cuenta el turno; si no, sigue apartado.
      const cerrados = marcas.filter((t) => t.fin != null && !t.pendiente);
      if (!toca) for (const t of marcas.filter((x) => x.pendiente)) contarFichado(p, d, t);
      if (d.en_marcha || (toca && ahora < Math.max(...turnos.map((t) => t.fin)) + ESPERA_MS)) continue;
      const bruto = cerrados.reduce((n, t) => n + t.bruto, 0);
      if (toca && !marcas.length) d.tipo = 'sin_fichar';
      else if (cerrados.length !== marcas.length) d.tipo = '';   // lo primero, cerrar o aprobar ese fichaje
      else if (toca && Math.abs(bruto - d.horario_min) >= MARGEN_DIFERENCIA_MIN) d.tipo = 'diferencia';
      else if (!toca && bruto >= MINIMO_SIN_TURNO_MIN) d.tipo = 'sin_turno';
    }
  }
  for (const [k, p] of salida) if (!p.porCentro.size && !p.dias.size) salida.delete(k);
  return salida;
}

/** Los días de una persona (o de todas) entre dos fechas, inclusive. */
export async function diasContados(db, { desde, hasta, nombre, ahora = Date.now() }) {
  return horasContadas(db, { desde: msDeMadrid(desde, '00:00'), hasta: msDeMadrid(sumar(hasta, 1), '00:00'), nombre, ahora });
}

/**
 * Días que no cuadran entre dos fechas, los más recientes primero: sin fichar, con 30 min o más de
 * diferencia o fichados sin turno. `decididos`: también los que gerencia ya resolvió.
 */
export async function diasPorRevisar(db, { desde, hasta, centro = '', ahora = Date.now(), decididos = false }) {
  const ini = desde > CUENTA_HORARIO_DESDE ? desde : CUENTA_HORARIO_DESDE;
  if (hasta < ini) return [];
  const lista = [];
  for (const { nombre, dias } of (await diasContados(db, { desde: ini, hasta, ahora })).values()) {
    for (const d of dias.values()) {
      if (!d.ajuste ? !d.tipo : !decididos) continue;
      if (centro && d.centro && norm(d.centro) !== norm(centro)) continue;
      lista.push({
        empleado: nombre, centro: d.centro, fecha: d.fecha, tipo: d.tipo, horario: d.horario, horario_min: d.horario_min,
        fichado: d.fichado, fichado_min: Math.round(d.bruto_min), cuenta_min: Math.round(d.min), ausencia: d.ausencia, ajuste: d.ajuste,
      });
    }
  }
  return lista.sort((a, b) => b.fecha.localeCompare(a.fecha) || a.empleado.localeCompare(b.empleado, 'es'));
}

/** Decisiones a mano de esos días, por «persona|fecha» (minutos null: vale el horario). */
export async function ajustesEntre(db, desde, hasta) {
  await prepararAjustes(db);
  return (await db.execute({ sql: 'SELECT * FROM horas_ajustes WHERE fecha >= ? AND fecha <= ?', args: [desde, hasta] })).rows
    .map((a) => ({ empleado: a.empleado, fecha: a.fecha, centro: a.centro, minutos: a.minutos == null ? null : Number(a.minutos) }));
}

const enHoras = (min) => `${String(Math.round(min / 6) / 10).replace('.', ',')} h`;

/** Gerencia decide un día: `minutos` null deja el horario tal cual; un número manda sobre todo lo demás. */
export async function decidirDia(db, { empleado, fecha, minutos, nota = '' }, por, req, deps = {}, ahora = Date.now()) {
  if (!empleado || !/^\d{4}-\d{2}-\d{2}$/.test(fecha || '')) return [400, { error: 'Falta la persona o el día.' }];
  if (fecha < CUENTA_HORARIO_DESDE) return [400, { error: 'Antes del 1 de diciembre de 2026 cuentan las horas fichadas: corrige el fichaje.' }];
  if (fecha > fechaMadrid(ahora)) return [400, { error: 'Ese día aún no ha llegado.' }];
  const min = minutos === null || minutos === undefined || minutos === '' ? null : Math.round(Number(minutos));
  if (min !== null && !(min >= 0 && min <= 16 * 60)) return [400, { error: 'Las horas tienen que ser entre 0 y 16.' }];
  await prepararAjustes(db);
  const antes = [...(await diasContados(db, { desde: fecha, hasta: fecha, nombre: empleado, ahora })).values()][0];
  const d = antes?.dias.get(fecha);
  if (!d) return [404, { error: 'Ese día no tiene ni turno ni fichajes.' }];
  if (min === null && !d.horario) return [400, { error: 'Ese día no tenía turno: pon cuántas horas cuentan (0 si ninguna).' }];
  await db.execute({
    sql: `INSERT INTO horas_ajustes (empleado, fecha, centro, minutos, nota, creado_en, creado_por) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (empleado, fecha) DO UPDATE SET centro = excluded.centro, minutos = excluded.minutos, nota = excluded.nota,
            creado_en = excluded.creado_en, creado_por = excluded.creado_por`,
    args: [antes.nombre, fecha, d.centro || '', min, String(nota || '').trim().slice(0, 200), ahora, por || ''],
  });
  await auditar(db, req || { headers: {} }, {
    tipo_evento: 'HORAS_AJUSTADAS', entidad: 'horas', entidad_id: `${antes.nombre}|${fecha}`, empleado: antes.nombre, centro: d.centro || '',
    payload: { fecha, antes_min: Math.round(d.min), despues_min: min, horario: d.horario, fichado: d.fichado, nota, por },
  });
  await avisarCambio(db, { nombre: antes.nombre, fecha, antes: d.min, nota }, deps, ahora);
  return [200, { ok: true }];
}

/** Si ese día cuentan otras horas que antes, que la persona lo sepa. */
async function avisarCambio(db, { nombre, fecha, antes, nota = '' }, deps, ahora) {
  try {
    const despues = [...(await diasContados(db, { desde: fecha, hasta: fecha, nombre, ahora })).values()][0]?.dias.get(fecha)?.min || 0;
    if (Math.round(despues) === Math.round(antes)) return;
    const [, m, dd] = fecha.split('-');
    await avisarPersona(db, nombre, {
      titulo: `Tus horas del ${dd}/${m}`, url: '/mis-horas.html',
      cuerpo: `Cuentan ${enHoras(despues)} en vez de ${enHoras(antes)}.${nota ? ` ${String(nota).trim().slice(0, 200)}.` : ''} Si no estás de acuerdo, díselo a gerencia.`,
    }, `horas|${nombre}|${fecha}|${ahora}`, deps);
  } catch (e) { console.error('Aviso de horas ajustadas:', e); }
}

/** Quitar la decisión: ese día vuelve a contarse solo. */
export async function quitarDecision(db, { empleado, fecha }, por, req, deps = {}, ahora = Date.now()) {
  await prepararAjustes(db);
  const a = (await db.execute({ sql: 'SELECT * FROM horas_ajustes WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND fecha = ?', args: [String(empleado || ''), String(fecha || '')] })).rows[0];
  if (!a) return [404, { error: 'Ese día no tenía ninguna decisión.' }];
  const antes = [...(await diasContados(db, { desde: a.fecha, hasta: a.fecha, nombre: a.empleado, ahora })).values()][0]?.dias.get(a.fecha)?.min || 0;
  await db.execute({ sql: 'DELETE FROM horas_ajustes WHERE id = ?', args: [a.id] });
  await auditar(db, req || { headers: {} }, { tipo_evento: 'HORAS_AJUSTE_QUITADO', entidad: 'horas', entidad_id: `${a.empleado}|${fecha}`, empleado: a.empleado, centro: a.centro, payload: { ...a, por } });
  await avisarCambio(db, { nombre: a.empleado, fecha: a.fecha, antes }, deps, ahora);
  return [200, { ok: true }];
}
