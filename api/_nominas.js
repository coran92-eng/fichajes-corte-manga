/**
 * Horas para nóminas (fase 3 de gerencia).
 *
 * Por persona y mes: las horas de contrato, las que tocaban según el horario
 * validado, las que se han fichado de verdad y la diferencia. Las ausencias
 * (vacaciones, bajas, permisos) no cuentan como horas que faltan: se descuentan
 * de lo esperado. El mes en curso se cuenta hasta ayer, para no comparar un día
 * a medias.
 *
 * Lo trabajado sale de emparejar entrada → salida (menos descansos). Un turno
 * cuenta en el día en que se entró, aunque acabe pasada la medianoche. Una
 * entrada sin salida no suma nada: sale como «turno sin cerrar» para que se
 * arregle antes de mandar las horas al gestor.
 */
import { estaPorAprobar } from './_tareas-lib.js';
import { msDeMadrid, fechaMadrid } from './_reloj.js';
import { avisarGerencia, prepararAvisos } from './_avisos.js';
import { horasQueTocan, horasDeCompensacion, esCompensacion, ausenciaPorDia, ausenciasContadas, lunesDeFecha } from './_horas-ausencia.js';
import { avisarFestivosSinCargar } from './_festivos.js';

const HORA = 3600_000;
const DIA = 24 * HORA;
/** Un turno no dura más de esto: una salida más tarde es de otro turno (falta la salida del primero). */
const TURNO_MAX_MS = 16 * HORA;
/** A partir de este día del mes se avisa a gerencia de que toca revisar las horas. */
export const DIA_AVISO_NOMINAS = 25;
/** «Hasta» de una ausencia sin fecha de vuelta. */
const HASTA_ABIERTA = '9999-12-31';

/**
 * Fichajes sin conexión sin probar (columna por_aprobar, 22 dic 2026): no cuentan hasta que gerencia
 * los aprueba. Una corrección aprobada o un arreglo a mano (corregido) ya es esa aprobación.
 */
export { estaPorAprobar };
export const SQL_POR_APROBAR = 'por_aprobar = 1 AND COALESCE(corregido, 0) = 0';

const norm = (s) => String(s || '').trim().toLowerCase();
const r1 = (x) => Math.round(x * 10) / 10;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
  'septiembre', 'octubre', 'noviembre', 'diciembre'];

const utc = (fecha) => { const [y, m, d] = fecha.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const sumarDias = (fecha, n) => new Date(utc(fecha) + n * DIA).toISOString().slice(0, 10);
const diasEntre = (a, b) => Math.round((utc(b) - utc(a)) / DIA);

/**
 * Turnos que empiezan en [desde, hasta), emparejados por PERSONA aunque entre en un local y salga en
 * otro (quien cubre un turno fuera, o una salida corregida que lleva el local de casa). Cada turno es
 * del local donde se entró; si la entrada se añadió a mano y la salida no, del de la salida.
 * Un turno con la entrada, la salida o un descanso por aprobar no suma en trabajadoMin: va aparte.
 * @returns {Promise<Map<string, {nombre, porCentro: Map<string, {centro, trabajadoMin, turnos, turnosAbiertos,
 *   porAprobarMin, porAprobarTurnos}>, porAprobar: {ts, min}[]}>>}
 */
async function turnosPorPersona(db, { desde, hasta }) {
  // SELECT *: `corregido` es una columna añadida después; puede no estar.
  const r = await db.execute({
    sql: 'SELECT * FROM fichajes WHERE timestamp >= ? AND timestamp < ? ORDER BY timestamp ASC',
    args: [desde, hasta + TURNO_MAX_MS],
  });
  const porPersona = new Map();
  for (const f of r.rows) {
    const k = norm(f.empleado);
    if (!porPersona.has(k)) porPersona.set(k, { nombre: f.empleado, eventos: [] });
    porPersona.get(k).eventos.push({ tipo: f.tipo, ts: Number(f.timestamp), centro: String(f.centro || '').trim(), corregido: Number(f.corregido) === 1, dudoso: estaPorAprobar(f) });
  }
  const salida = new Map();
  for (const [k, { nombre, eventos }] of porPersona) {
    const porCentro = new Map();
    const porAprobar = [];
    let entrada = null, descanso = null, descansoMin = 0, dudoso = false;
    const cerrar = (fin) => {
      if (entrada == null) return;
      if (entrada.ts >= desde && entrada.ts < hasta) {
        const centro = fin && entrada.corregido && !fin.corregido ? fin.centro : entrada.centro;
        const c = norm(centro);
        if (!porCentro.has(c)) porCentro.set(c, { centro, ...sinHoras() });
        const res = porCentro.get(c);
        const pendiente = dudoso || entrada.dudoso || !!fin?.dudoso;
        const min = fin == null ? 0 : Math.max(0, (fin.ts - entrada.ts) / 60000 - descansoMin);
        if (fin == null) res.turnosAbiertos++;
        else res.turnos++;
        if (pendiente) {
          res.porAprobarMin += min;
          res.porAprobarTurnos++;
          porAprobar.push({ ts: entrada.ts, min });
        } else res.trabajadoMin += min;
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
    if (porCentro.size) salida.set(k, { nombre, porCentro, porAprobar });
  }
  return salida;
}

const sinHoras = () => ({ trabajadoMin: 0, turnos: 0, turnosAbiertos: 0, porAprobarMin: 0, porAprobarTurnos: 0 });

/** Suma de varios locales, redondeando los minutos al final. */
function sumaTurnos(partes) {
  const t = sinHoras();
  for (const p of partes) for (const k in t) t[k] += p[k];
  t.trabajadoMin = Math.round(t.trabajadoMin);
  t.porAprobarMin = Math.round(t.porAprobarMin);
  return t;
}

/** Lo que una persona tiene por aprobar en los turnos que empiezan en [desde, hasta): [{ts, min}]. */
export async function turnosPorAprobar(db, { nombre, desde, hasta }) {
  return (await turnosPorPersona(db, { desde, hasta })).get(norm(nombre))?.porAprobar || [];
}

/** Lo trabajado por una persona en cualquier local, en los turnos que empiezan en [desde, hasta): minutos, como en «Mis horas». */
export async function minutosTrabajadosDe(db, { nombre, desde, hasta }) {
  const t = (await turnosPorPersona(db, { desde, hasta })).get(norm(nombre));
  return sumaTurnos(t ? [...t.porCentro.values()] : []).trabajadoMin;
}

/** Las horas apartadas de una fila; solo si hay algo. */
const apartadas = (t) => (t.porAprobarTurnos ? { por_aprobar_h: r1(t.porAprobarMin / 60), por_aprobar_turnos: t.porAprobarTurnos } : {});

/**
 * Horas trabajadas en un local, por persona, de los turnos que empiezan en [desde, hasta).
 * @returns {Promise<Map<string, {nombre, trabajadoMin, turnos, turnosAbiertos}>>}
 */
export async function horasDeRango(db, { desde, hasta, centro }) {
  const salida = new Map();
  for (const [k, { nombre, porCentro }] of await turnosPorPersona(db, { desde, hasta })) {
    const aqui = porCentro.get(norm(centro));
    if (aqui) salida.set(k, { nombre, ...sumaTurnos([aqui]) });
  }
  return salida;
}

/**
 * El local de cada persona: el de su alta como empleado (como equipo, vacaciones y «Mis horas»); si ya
 * no está dada de alta, el de su ficha de horarios. Solo ahí van su contrato y lo que se le espera.
 */
async function localesDeCasa(db) {
  const casa = new Map();
  for (const f of (await db.execute('SELECT empleado AS nombre, centro FROM horario_fichas')).rows) casa.set(norm(f.nombre), String(f.centro || '').trim());
  for (const e of (await db.execute('SELECT nombre, centro FROM empleados')).rows) {
    if (String(e.centro || '').trim()) casa.set(norm(e.nombre), String(e.centro).trim());
  }
  return casa;
}

function minutosDeHorario(h) {
  const [he, me] = String(h.hora_entrada).slice(0, 5).split(':').map(Number);
  const [hs, ms] = String(h.hora_salida).slice(0, 5).split(':').map(Number);
  let m = (hs * 60 + ms) - (he * 60 + me);
  if (m <= 0) m += 24 * 60;
  return m;
}

/** Días de [a, b] (inclusive) que caen dentro de [desde, hasta] (inclusive). */
function diasSolapados(a, b, desde, hasta) {
  const ini = a > desde ? a : desde;
  const fin = b < hasta ? b : hasta;
  return ini > fin ? 0 : diasEntre(ini, fin) + 1;
}

const lunesDe = (f) => sumarDias(f, -((new Date(utc(f)).getUTCDay() + 6) % 7));
const mediaHora = (x) => Math.floor(x * 2 + 0.5) / 2;

/**
 * Horas que tocan en la semana con `semanal`, día a día y redondeando a media hora: la misma cuenta que
 * horas_objetivo (motor/src/horarios/validador.py), para que el cierre no enseñe décimas que no existen.
 * La compensación resta su jornada según el contrato, aunque `semanal` sea el máximo.
 */
function objetivoSemana(semanal, ficha, lunes, ausencias) {
  const porDia = ausenciaPorDia(ausencias, lunes, sumarDias(lunes, 6));
  let naturales = 0;
  let compensadas = 0;
  for (let i = 0; i < 7; i++) {
    const f = sumarDias(lunes, i);
    if (f < (ficha.alta || '2000-01-01') || f > (ficha.baja || HASTA_ABIERTA)) { naturales++; continue; }
    const a = porDia.get(f);
    if (a && esCompensacion(a)) compensadas += horasDeCompensacion(a, ficha.horas_contrato);
    else if (a) naturales++;
  }
  return mediaHora(Math.max(0, semanal * (7 - naturales) / 7 - compensadas));
}

/**
 * Horas por encima del contrato en el horario validado (horas de más, 22 dic 2026), por semanas de lunes
 * a domingo: cuenta cada semana en el mes de su jueves, en cuanto pasa su domingo (aunque caiga en el mes
 * siguiente). `pendiente`: el lunes de la semana empezada que aún no ha terminado y falta por contar.
 */
async function porEncimaDelContrato(db, { primero, ultimo, ayer, fichas }) {
  const semanas = [];
  let pendiente = '';
  for (let l = lunesDe(sumarDias(primero, -3)); l <= ultimo; l = sumarDias(l, 7)) {
    const jueves = sumarDias(l, 3);
    if (jueves < primero || jueves > ultimo) continue;
    if (sumarDias(l, 6) <= ayer) semanas.push(l);
    else if (!pendiente && l <= ayer) pendiente = l;
  }
  const res = new Map();
  if (!semanas.length) return { porPersona: res, pendiente };
  const desde = semanas[0];
  const fin = sumarDias(semanas[semanas.length - 1], 6);
  // De todos los locales: el contrato es de la persona.
  const h = await db.execute({
    sql: "SELECT empleado, fecha, hora_entrada, hora_salida FROM horarios WHERE fecha >= ? AND fecha <= ? AND LOWER(TRIM(estado)) = 'validado'",
    args: [desde, fin],
  });
  const porSemana = new Map();
  for (const x of h.rows) {
    const k = `${norm(x.empleado)}|${lunesDe(x.fecha)}`;
    porSemana.set(k, (porSemana.get(k) || 0) + minutosDeHorario(x) / 60);
  }
  // Las ausencias de todas esas semanas, no solo las del mes natural.
  const ausencias = (await db.execute({
    sql: "SELECT * FROM horario_ausencias WHERE desde <= ? AND (hasta = '' OR hasta >= ?)", args: [fin, desde],
  })).rows;
  for (const [k, ficha] of fichas) {
    const semanal = Number(ficha.horas_contrato || 0);
    if (!semanal) continue;
    const suyas = ausencias.filter((a) => norm(a.empleado) === k);
    let total = 0;
    for (const l of semanas) {
      const hechas = porSemana.get(`${k}|${l}`) || 0;
      if (hechas) total += Math.max(0, hechas - objetivoSemana(semanal, ficha, l, suyas));
    }
    res.set(k, { horas: r1(total), tipo: semanal >= 40 ? 'extraordinarias' : 'complementarias' });
  }
  return { porPersona: res, pendiente };
}

/**
 * Horas de más de una persona en una semana publicada: lo que pasa de su máximo de horas (el de su ficha
 * si tiene horas ajustables; si no, su contrato), descontando vacaciones, bajas y compensaciones. Solo si
 * tiene tope de horas de más y se ofreció esa semana.
 */
export async function horasDeMasSemana(db, { centro, lunes, empleado }) {
  const dom = sumarDias(lunes, 6);
  const ficha = (await db.execute({
    sql: 'SELECT horas_contrato, horas_max, horas_mas_max, alta, baja FROM horario_fichas WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', args: [empleado],
  })).rows[0];
  const base = Math.min(40, Number(ficha?.horas_max || ficha?.horas_contrato || 0));
  if (!base || !(Number(ficha.horas_mas_max) > 0)) return 0;
  const oferta = await db.execute({
    sql: 'SELECT 1 FROM horario_disponibilidad WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND lunes = ? LIMIT 1', args: [empleado, lunes],
  });
  if (!oferta.rows.length) return 0;
  const h = await db.execute({
    sql: `SELECT hora_entrada, hora_salida FROM horarios WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha <= ?
          AND LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND LOWER(TRIM(estado)) = 'validado'`,
    args: [centro, lunes, dom, empleado],
  });
  const hechas = h.rows.reduce((n, x) => n + minutosDeHorario(x) / 60, 0);
  const aus = (await db.execute({
    sql: "SELECT * FROM horario_ausencias WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND desde <= ? AND (hasta = '' OR hasta >= ?)",
    args: [empleado, dom, lunes],
  })).rows;
  return Math.max(0, mediaHora(hechas - objetivoSemana(base, ficha, lunes, aus)));
}

/**
 * Informe de un mes ('2026-12') y un centro.
 * Si el mes no ha terminado, todo se cuenta hasta ayer.
 */
export async function horasDelMes(db, { mes, centro, ahora = Date.now() }) {
  if (!/^\d{4}-\d{2}$/.test(String(mes || ''))) throw new Error('Mes no válido (AAAA-MM)');
  const primero = `${mes}-01`;
  const [y, m] = mes.split('-').map(Number);
  const ultimo = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const dias_mes = diasEntre(primero, ultimo) + 1;
  const ayer = fechaMadrid(ahora - DIA);
  const hasta = ayer < ultimo ? ayer : ultimo;
  const dias_contados = hasta < primero ? 0 : diasEntre(primero, hasta) + 1;

  const turnos = dias_contados
    ? await turnosPorPersona(db, { desde: msDeMadrid(primero, '00:00'), hasta: msDeMadrid(sumarDias(hasta, 1), '00:00') })
    : new Map();
  const casa = await localesDeCasa(db);
  const c = norm(centro);
  const esDeFuera = (k) => !!casa.get(k) && norm(casa.get(k)) !== c;

  const empleados = (await db.execute({
    sql: 'SELECT nombre, rol FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))', args: [centro],
  })).rows;
  const fichas = new Map((await db.execute('SELECT empleado, horas_contrato, alta, baja FROM horario_fichas')).rows
    .map((f) => [norm(f.empleado), f]));
  const horario = new Map();
  if (dias_contados) {
    const h = await db.execute({
      sql: `SELECT empleado, centro, hora_entrada, hora_salida FROM horarios
            WHERE fecha >= ? AND fecha <= ? AND LOWER(TRIM(estado)) = 'validado'`,
      args: [primero, hasta],
    });
    for (const x of h.rows) {
      const k = norm(x.empleado);
      // En su local, todo su horario; sin local conocido, solo el de este.
      if (casa.get(k) || norm(x.centro) === c) horario.set(k, (horario.get(k) || 0) + minutosDeHorario(x));
    }
  }
  const ausencias = new Map();
  for (const a of (await db.execute({
    // SELECT *: horas_dia (compensación con horas a mano) la añade la bolsa de festivos; puede no estar.
    sql: "SELECT * FROM horario_ausencias WHERE desde <= ? AND (hasta = '' OR hasta >= ?) ORDER BY desde",
    // Desde el lunes de la primera semana: hace falta para contar 5 días de compensación por semana.
    args: [ultimo, lunesDeFecha(primero)],
  })).rows) {
    const k = norm(a.empleado);
    if (!ausencias.has(k)) ausencias.set(k, []);
    // Una baja sin fecha de vuelta se guarda con «hasta» vacío: sigue abierta.
    ausencias.get(k).push({ ...a, hasta: a.hasta || HASTA_ABIERTA });
  }

  const encima = dias_contados ? await porEncimaDelContrato(db, { primero, ultimo, ayer, fichas }) : { porPersona: new Map(), pendiente: '' };
  const porEncima = encima.porPersona;
  const nombres = new Map(empleados.map((e) => [norm(e.nombre), { nombre: e.nombre, rol: e.rol || '' }]));
  // Quien ha fichado aquí, y quien es de aquí aunque solo haya fichado fuera.
  for (const [k, t] of turnos) {
    if (!nombres.has(k) && (t.porCentro.has(c) || norm(casa.get(k)) === c)) nombres.set(k, { nombre: t.nombre, rol: '' });
  }

  const filas = [];
  for (const [k, { nombre, rol }] of nombres) {
    const suyos = turnos.get(k)?.porCentro || new Map();
    if (esDeFuera(k)) {
      // Visita: solo lo fichado aquí. Ya está en la fila de su local, que es la que se paga.
      if (!suyos.has(c)) continue;
      const t = sumaTurnos([suyos.get(c)]);
      filas.push({
        nombre, rol, centro, contrato_semanal_h: 0, contrato_mes_h: 0, esperado_h: 0, horario_h: 0,
        trabajado_h: r1(t.trabajadoMin / 60), diferencia_h: 0, turnos: t.turnos, turnos_abiertos: t.turnosAbiertos,
        ausencias_dias: 0, ausencias: [], sin_ficha: false, por_encima_h: 0, por_encima_tipo: '',
        visitante: true, local_origen: casa.get(k), ...apartadas(t),
      });
      continue;
    }
    const ficha = fichas.get(k);
    const semanal = Number(ficha?.horas_contrato || 0);
    const alta = ficha?.alta || '2000-01-01';
    const baja = ficha?.baja || '9999-12-31';
    const activos = dias_contados ? diasSolapados(alta, baja, primero, hasta) : 0;
    const todas = ausencias.get(k) || [];
    const suyas = todas.filter((a) => a.hasta >= primero);
    // Días de ausencia del mes entero (para el gestor) y los ya contados (para lo esperado). Sin repetir.
    let ausencias_dias = 0;
    for (let d = primero; d <= ultimo; d = sumarDias(d, 1)) if (suyas.some((a) => a.desde <= d && d <= a.hasta)) ausencias_dias++;
    const contadas = dias_contados ? ausenciasContadas(todas, primero, hasta) : [];
    const aqui = casa.get(k) ? [...suyos.values()] : suyos.has(c) ? [suyos.get(c)] : [];
    const t = sumaTurnos(aqui);
    const fuera = casa.get(k) ? aqui.filter((p) => p.centro && norm(p.centro) !== c && p.trabajadoMin > 0) : [];
    const trabajado_h = r1(t.trabajadoMin / 60);
    // Vacaciones y bajas por días naturales; un día de compensación, su jornada (api/_horas-ausencia.js).
    const esperado_h = r1(horasQueTocan(semanal, activos, contadas));
    filas.push({
      nombre, rol, centro,
      contrato_semanal_h: semanal,
      contrato_mes_h: r1(semanal * dias_mes / 7),
      esperado_h,
      horario_h: r1((horario.get(k) || 0) / 60),
      trabajado_h,
      diferencia_h: r1(trabajado_h - esperado_h),
      turnos: t.turnos,
      turnos_abiertos: t.turnosAbiertos,
      ausencias_dias,
      ausencias: suyas.map((a) => ({ tipo: a.tipo, desde: a.desde, hasta: a.hasta === HASTA_ABIERTA ? '' : a.hasta })),
      sin_ficha: !ficha,
      por_encima_h: porEncima.get(k)?.horas || 0,
      por_encima_tipo: porEncima.get(k)?.tipo || '',
      ...apartadas(t),
      // Ya incluidas en trabajado_h: el desglose de lo que hizo en otros locales.
      ...(fuera.length ? { otros_locales: fuera.map((p) => ({ centro: p.centro, trabajado_h: r1(p.trabajadoMin / 60) })) } : {}),
    });
  }
  filas.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  return { mes, centro, desde: primero, hasta, dias_mes, dias_contados, cerrado: hasta === ultimo, semana_pendiente: encima.pendiente, filas };
}

const coma = (x) => String(x).replace('.', ',');
const celda = (v) => {
  const s = String(v ?? '');
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const desglose = (f) => (f.otros_locales || []).map((o) => `de ellas, ${coma(o.trabajado_h)} h en ${o.centro}`).join(', ');

/** CSV que Excel abre bien en español: BOM, punto y coma y coma decimal. */
export function aCsv(informe) {
  const cab = ['Persona', 'Centro', 'Contrato h/semana', 'Horas esperadas', 'Horas en horario', 'Horas trabajadas',
    'Diferencia', 'Días de ausencia', 'Ausencias', 'Turnos sin cerrar', 'Por encima del contrato (horario)', 'Tipo', 'Local de origen'];
  const lineas = [cab.join(';')];
  for (const f of informe.filas) {
    // Sin contrato no hay con qué comparar: se deja la diferencia en blanco.
    const sinContrato = !f.contrato_semanal_h;
    const origen = f.visitante ? `${f.local_origen} (visita: estas horas ya están en su fila de allí, no pagar aquí)` : desglose(f);
    lineas.push([f.nombre, f.centro, sinContrato ? '' : coma(f.contrato_semanal_h), f.visitante ? '' : coma(f.esperado_h), coma(f.horario_h),
      coma(f.trabajado_h), sinContrato ? '' : coma(f.diferencia_h), f.ausencias_dias,
      f.ausencias.map((a) => `${a.tipo} ${a.desde}–${a.hasta}`).join(', '), f.turnos_abiertos,
      f.por_encima_h ? coma(f.por_encima_h) : '', f.por_encima_h ? f.por_encima_tipo : '', origen].map(celda).join(';'));
  }
  lineas.push('', celda(`Del ${informe.desde} al ${informe.hasta}${informe.cerrado ? '' : ' (mes sin cerrar)'}`));
  // Las visitas ya están en la fila de su local (salvo que solo se vean aquí).
  const pendientes = informe.filas.filter((f) => f.por_aprobar_turnos);
  if (pendientes.length) {
    const total = r1(pendientes.filter((f) => !f.visitante).reduce((n, f) => n + f.por_aprobar_h, 0));
    lineas.push(celda(`Por aprobar (no sumadas): ${coma(total)} h — ${pendientes.map((f) => `${f.nombre} ${coma(f.por_aprobar_h)} h${f.visitante ? ' (visita)' : ''}`).join(', ')}. Apruébalas en «Hoy».`));
  }
  if (informe.semana_pendiente) {
    const [, m, d] = informe.semana_pendiente.split('-');
    lineas.push(celda(`Falta la semana del ${d}/${m}: aún no ha terminado.`));
  }
  return '﻿' + lineas.join('\r\n') + '\r\n';
}

const horasTexto = (x) => `${x > 0 ? '+' : ''}${coma(x)} h`;

/**
 * Del día 25 en adelante, una vez al mes: aviso a gerencia con quién se va del
 * contrato (hasta ayer) y cuántos turnos quedan sin cerrar.
 */
export async function revisarNominas(db, ahora = Date.now(), deps = {}) {
  try { await avisarFestivosSinCargar(db, ahora, deps); } catch (e) { console.error('Aviso de festivos:', e); }
  const hoy = fechaMadrid(ahora);
  if (Number(hoy.slice(8, 10)) < DIA_AVISO_NOMINAS) return { avisado: false };
  const mes = hoy.slice(0, 7);
  const clave = `nominas-${mes}`;
  await prepararAvisos(db);
  const ya = await db.execute({ sql: 'SELECT 1 FROM avisos_gerencia WHERE clave = ?', args: [clave] });
  if (ya.rows.length) return { avisado: false };

  const centros = (await db.execute("SELECT DISTINCT centro FROM empleados WHERE TRIM(centro) <> ''")).rows.map((r) => r.centro);
  const fuera = [];
  let abiertos = 0, porAprobar = 0;
  for (const centro of centros) {
    const inf = await horasDelMes(db, { mes, centro, ahora });
    for (const f of inf.filas) {
      if (f.visitante) continue; // ya cuenta en la fila de su local
      abiertos += f.turnos_abiertos;
      porAprobar += f.por_aprobar_h || 0;
      if ((f.contrato_semanal_h > 0 || f.trabajado_h > 0) && Math.abs(f.diferencia_h) >= 1) fuera.push(f);
    }
  }
  fuera.sort((a, b) => Math.abs(b.diferencia_h) - Math.abs(a.diferencia_h));
  const nombres = fuera.slice(0, 4).map((f) => `${f.nombre} ${horasTexto(f.diferencia_h)}`).join(', ');
  const partes = [];
  if (fuera.length) partes.push(`Fuera de contrato: ${nombres}${fuera.length > 4 ? ` y ${fuera.length - 4} más` : ''}.`);
  else partes.push('Todos dentro de su contrato.');
  if (porAprobar) partes.push(`${coma(r1(porAprobar))} h por aprobar (no sumadas): decídelo en «Hoy» antes de mandarlo.`);
  if (abiertos) partes.push(`${abiertos} ${abiertos === 1 ? 'turno sin cerrar' : 'turnos sin cerrar'}: arréglalos antes de mandarlo.`);
  const r = await avisarGerencia(db, {
    nivel: 'momento', tipo: 'nominas', centro: '', clave, url: '/nominas.html',
    titulo: `Horas de ${MESES[Number(mes.slice(5, 7)) - 1]} para el gestor`,
    texto: partes.join(' '),
  }, deps);
  return { avisado: !!r.guardado, fuera: fuera.length, abiertos };
}

/**
 * Líneas para el resumen de los lunes: horas fichadas de cada uno en la semana
 * frente a lo que le toca por contrato (sin contar los días de ausencia).
 */
export async function lineasSemana(db, { desde, hasta, centro }) {
  const trabajado = await turnosPorPersona(db, { desde, hasta });
  const casa = await localesDeCasa(db);
  const c = norm(centro);
  const primero = fechaMadrid(desde);
  const ultimo = fechaMadrid(hasta - 1);
  const dias = diasEntre(primero, ultimo) + 1;
  const fichas = (await db.execute('SELECT empleado, horas_contrato FROM horario_fichas WHERE activo = 1')).rows
    .filter((f) => norm(casa.get(norm(f.empleado))) === c);
  const ausentes = new Map();
  for (const a of (await db.execute({
    sql: "SELECT * FROM horario_ausencias WHERE desde <= ? AND (hasta = '' OR hasta >= ?)", args: [ultimo, lunesDeFecha(primero)],
  })).rows) {
    const k = norm(a.empleado);
    if (!ausentes.has(k)) ausentes.set(k, []);
    ausentes.get(k).push(a);
  }

  const gente = new Map(fichas.map((f) => [norm(f.empleado), { nombre: f.empleado, semanal: Number(f.horas_contrato || 0) }]));
  for (const [k, t] of trabajado) {
    if (!gente.has(k) && (t.porCentro.has(c) || norm(casa.get(k)) === c)) gente.set(k, { nombre: t.nombre, semanal: 0 });
  }
  const lineas = [];
  let total = 0;
  for (const [k, { nombre, semanal }] of [...gente].sort((a, b) => a[1].nombre.localeCompare(b[1].nombre, 'es'))) {
    const suyos = trabajado.get(k)?.porCentro || new Map();
    const deFuera = !!casa.get(k) && norm(casa.get(k)) !== c;
    const partes = casa.get(k) && !deFuera ? [...suyos.values()] : suyos.has(c) ? [suyos.get(c)] : [];
    const t = sumaTurnos(partes);
    const hechas = r1(t.trabajadoMin / 60);
    const toca = deFuera ? 0 : r1(horasQueTocan(semanal, dias, ausenciasContadas(ausentes.get(k) || [], primero, ultimo)));
    if (!hechas && !toca && !t.porAprobarTurnos) continue;
    let l;
    if (deFuera) l = `${nombre}: ${coma(hechas)} h de visita (su local es ${casa.get(k)})`;
    else {
      const dif = r1(hechas - toca);
      l = `${nombre}: ${coma(hechas)} h de ${coma(toca)}`;
      if (Math.abs(dif) >= 0.5) l += ` (${horasTexto(dif)})`;
      for (const p of partes) if (casa.get(k) && p.centro && norm(p.centro) !== c && p.trabajadoMin > 0) l += ` · ${coma(r1(p.trabajadoMin / 60))} h en ${p.centro}`;
    }
    if (t.porAprobarTurnos) l += ` · ${coma(r1(t.porAprobarMin / 60))} h por aprobar`;
    if (t.turnosAbiertos) l += ` · ${t.turnosAbiertos} sin cerrar`;
    lineas.push(l);
    total += hechas;
  }
  // La suma de lo que dicen las líneas, para el total del resumen del local.
  return Object.defineProperty(lineas, 'total_h', { value: r1(total) });
}
