/**
 * Bolsa de horas de festivos.
 *
 * Norma de la casa: cada festivo trabajado genera descanso por las mismas horas
 * que se trabajaron (el turno entero que empieza ese día, aunque acabe pasada la
 * medianoche). Se devuelve en descanso, no se paga. Las horas por encima del
 * contrato son otra cosa: se pagan y no entran aquí (Coran, 22 dic 2026).
 *  - Suma sola: festivos del local de cada uno en que trabajó, con las horas que ponía el
 *    horario ese día, no los minutos fichados (api/_horas-contadas.js; antes del 1 de diciembre
 *    de 2026, igual). Lo fichado solo cuenta para quien no tiene horario.
 *  - Resta: días de «compensación de festivo» (las horas de su turno ese día; si
 *    no tiene turno, su contrato ÷ 5; o las que se pongan a mano) y compensaciones
 *    de unas horas sueltas (salir antes).
 *  - Saldo de partida: lo que traía de antes, a una fecha; desde ahí se cuenta solo.
 * Cada hora recuperada sale de un festivo concreto: el que diga la persona al
 * declararla, el que elija gerencia o, si no, el más antiguo al que le quede.
 * Cada movimiento queda en una lista: la ve gerencia y cada persona la suya.
 *
 * Los festivos son de cada local: «centros» vacío es de todos; si no, solo de
 * los locales que lista (Barcelona y Madrid no comparten los locales ni algunos
 * autonómicos). El generador de horarios lee la misma columna.
 */
import { fechaMadrid, msDeMadrid } from './_reloj.js';
import { diasDeJornada } from './_registro.js';
import { auditar } from './_tareas-lib.js';
import { avisarGerencia, avisarPersona } from './_avisos.js';
import { ausenciaPorDia, lunesDeFecha, DIAS_COMPENSACION_SEMANA } from './_horas-ausencia.js';
import { diasContados, CUENTA_HORARIO_DESDE } from './_horas-contadas.js';

const DIA = 86400_000;
const norm = (s) => String(s || '').trim().toLowerCase();
const r2 = (x) => Math.round(x * 100) / 100;
const utc = (f) => { const [y, m, d] = f.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const sumar = (f, n) => new Date(utc(f) + n * DIA).toISOString().slice(0, 10);
const INICIO_POR_DEFECTO = '2026-01-01';
const HASTA_ABIERTA = '9999-12-31';

/**
 * Festivos oficiales comprobados (cuestioneslaborales.es y diainternacionalde.com, 8 dic 2026). Locales de
 * 2027: Madrid, diario.madrid.es (10 oct 2026); Barcelona, beteve.cat / Gaseta Municipal. De 2028 no hay
 * nada: la app avisa (avisoSinFestivos).
 */
export const VERSION_FESTIVOS = '2026-12-22';
/** Desde cuándo se pueden declarar horas de festivos de antes de la app. */
export const DESDE_DECLARAR = '2025-01-01';
const OFICIALES = {
  BCN: [
    ['2025-01-01', 'Año Nuevo'], ['2025-01-06', 'Reyes'], ['2025-04-18', 'Viernes Santo'], ['2025-04-21', 'Lunes de Pascua'],
    ['2025-05-01', 'Fiesta del Trabajo'], ['2025-06-09', 'Segunda Pascua (local)'], ['2025-06-24', 'Sant Joan'],
    ['2025-08-15', 'Asunción'], ['2025-09-11', 'Diada'], ['2025-09-24', 'La Mercè (local)'], ['2025-11-01', 'Todos los Santos'],
    ['2025-12-06', 'Constitución'], ['2025-12-08', 'Inmaculada'], ['2025-12-25', 'Navidad'], ['2025-12-26', 'Sant Esteve'],
    ['2026-01-01', 'Año Nuevo'], ['2026-01-06', 'Reyes'], ['2026-04-03', 'Viernes Santo'], ['2026-04-06', 'Lunes de Pascua'],
    ['2026-05-01', 'Fiesta del Trabajo'], ['2026-05-25', 'Segunda Pascua (local)'], ['2026-06-24', 'Sant Joan'],
    ['2026-08-15', 'Asunción'], ['2026-09-11', 'Diada'], ['2026-09-24', 'La Mercè (local)'], ['2026-10-12', 'Fiesta Nacional'],
    ['2026-12-08', 'Inmaculada'], ['2026-12-25', 'Navidad'], ['2026-12-26', 'Sant Esteve'],
    ['2027-01-01', 'Año Nuevo'], ['2027-01-06', 'Reyes'], ['2027-03-26', 'Viernes Santo'], ['2027-03-29', 'Lunes de Pascua'],
    ['2027-05-01', 'Fiesta del Trabajo'], ['2027-05-17', 'Segunda Pascua (local)'], ['2027-06-24', 'Sant Joan'],
    ['2027-09-11', 'Diada'], ['2027-09-24', 'La Mercè (local)'], ['2027-10-12', 'Fiesta Nacional'],
    ['2027-11-01', 'Todos los Santos'], ['2027-12-06', 'Constitución'], ['2027-12-08', 'Inmaculada'], ['2027-12-25', 'Navidad'],
  ],
  MAD: [
    ['2025-01-01', 'Año Nuevo'], ['2025-01-06', 'Reyes'], ['2025-04-17', 'Jueves Santo'], ['2025-04-18', 'Viernes Santo'],
    ['2025-05-01', 'Fiesta del Trabajo'], ['2025-05-02', 'Comunidad de Madrid'], ['2025-05-15', 'San Isidro (local)'],
    ['2025-07-25', 'Santiago Apóstol'], ['2025-08-15', 'Asunción'], ['2025-11-01', 'Todos los Santos'],
    ['2025-11-10', 'La Almudena (local)'], ['2025-12-06', 'Constitución'], ['2025-12-08', 'Inmaculada'], ['2025-12-25', 'Navidad'],
    ['2026-01-01', 'Año Nuevo'], ['2026-01-06', 'Reyes'], ['2026-04-02', 'Jueves Santo'], ['2026-04-03', 'Viernes Santo'],
    ['2026-05-01', 'Fiesta del Trabajo'], ['2026-05-02', 'Comunidad de Madrid'], ['2026-05-15', 'San Isidro (local)'],
    ['2026-08-15', 'Asunción'], ['2026-10-12', 'Fiesta Nacional'], ['2026-11-02', 'Lunes tras Todos los Santos'],
    ['2026-11-09', 'La Almudena (local)'], ['2026-12-07', 'Lunes tras la Constitución'], ['2026-12-08', 'Inmaculada'], ['2026-12-25', 'Navidad'],
    ['2027-01-01', 'Año Nuevo'], ['2027-01-06', 'Reyes'], ['2027-03-19', 'San José'], ['2027-03-25', 'Jueves Santo'],
    ['2027-03-26', 'Viernes Santo'], ['2027-05-01', 'Fiesta del Trabajo'], ['2027-05-15', 'San Isidro (local)'],
    ['2027-08-16', 'Lunes tras la Asunción'],
    ['2027-10-12', 'Fiesta Nacional'], ['2027-11-01', 'Todos los Santos'], ['2027-11-09', 'La Almudena (local)'], ['2027-12-06', 'Constitución'],
    ['2027-12-08', 'Inmaculada'], ['2027-12-25', 'Navidad'],
  ],
};
const ciudadDe = (centro) => (/madrid|mdr/i.test(centro) ? 'MAD' : 'BCN');

export async function prepararBolsa(db) {
  for (const sql of [
    "ALTER TABLE horario_festivos ADD COLUMN centros TEXT NOT NULL DEFAULT ''",
    'ALTER TABLE horario_ausencias ADD COLUMN horas_dia REAL',
  ]) { try { await db.execute(sql); } catch { /* ya existe */ } }
  await prepararDeclaraciones(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS festivos_bolsa_inicio (
    empleado TEXT PRIMARY KEY, inicio TEXT NOT NULL, saldo_inicial_h REAL NOT NULL DEFAULT 0,
    nota TEXT NOT NULL DEFAULT '', actualizado_en INTEGER NOT NULL DEFAULT 0)`);
  await db.execute(`CREATE TABLE IF NOT EXISTS festivos_movimientos (
    id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, fecha TEXT NOT NULL, horas REAL NOT NULL,
    tipo TEXT NOT NULL, nota TEXT NOT NULL DEFAULT '', creado_en INTEGER NOT NULL, creado_por TEXT NOT NULL DEFAULT '')`);
}

async function prepararDeclaraciones(db) {
  // Un solo viaje a la base cuando ya está todo, que es casi siempre: cada petición abre su conexión.
  const hay = (await db.execute("SELECT name, sql FROM sqlite_master WHERE name IN ('festivos_declaraciones', 'festivos_origen')")).rows;
  if (hay.length === 2 && /\borigen\b/.test(hay.find((t) => t.name === 'festivos_declaraciones').sql)) return;
  await db.execute(`CREATE TABLE IF NOT EXISTS festivos_declaraciones (
    id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, fecha TEXT NOT NULL, tipo TEXT NOT NULL, horas REAL NOT NULL,
    nota TEXT NOT NULL DEFAULT '', estado TEXT NOT NULL DEFAULT 'pendiente', horas_aprobadas REAL, nota_gerencia TEXT NOT NULL DEFAULT '',
    creado_en INTEGER NOT NULL, revisado_en INTEGER, revisado_por TEXT NOT NULL DEFAULT '')`);
  // De qué hora a qué hora trabajó y, en lo devuelto, de qué festivo sale (22 dic 2026).
  for (const c of ['hora_desde', 'hora_hasta', 'origen']) {
    try { await db.execute(`ALTER TABLE festivos_declaraciones ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`); } catch { /* ya está */ }
  }
  // El festivo que gerencia elige para un día de compensación concreto.
  await db.execute(`CREATE TABLE IF NOT EXISTS festivos_origen (
    empleado TEXT NOT NULL, fecha TEXT NOT NULL, origen TEXT NOT NULL, creado_en INTEGER NOT NULL DEFAULT 0, UNIQUE (empleado, fecha))`);
}

/** Los locales que hay: de los empleados y de la configuración de centros. */
async function centrosConocidos(db) {
  const nombres = new Set();
  for (const sql of ["SELECT DISTINCT centro FROM empleados WHERE TRIM(centro) <> ''", 'SELECT centro FROM centros_cfg']) {
    try { for (const r of (await db.execute(sql)).rows) nombres.add(r.centro); } catch { /* sin tabla */ }
  }
  return [...nombres];
}

/**
 * Carga los festivos oficiales de cada ciudad. No pisa el nombre ni el modo de
 * lo que ya estuviera apuntado; solo fija de qué locales es cada día.
 */
export async function cargarFestivosOficiales(db) {
  await prepararBolsa(db);
  const centros = await centrosConocidos(db);
  const porCiudad = { BCN: centros.filter((c) => ciudadDe(c) === 'BCN'), MAD: centros.filter((c) => ciudadDe(c) === 'MAD') };
  const dias = new Map();
  for (const [ciudad, lista] of Object.entries(OFICIALES)) {
    for (const [fecha, nombre] of lista) {
      if (!dias.has(fecha)) dias.set(fecha, { nombre, ciudades: new Set() });
      dias.get(fecha).ciudades.add(ciudad);
    }
  }
  let n = 0;
  for (const [fecha, { nombre, ciudades }] of dias) {
    const deTodas = ciudades.size === Object.keys(OFICIALES).length;
    const lista = deTodas ? '' : [...ciudades].flatMap((c) => porCiudad[c]).join(',');
    if (!deTodas && !lista) continue; // festivo de una ciudad sin locales
    await db.execute({
      sql: `INSERT INTO horario_festivos (fecha, nombre, modo, centros) VALUES (?, ?, 'fuerte', ?)
            ON CONFLICT(fecha) DO UPDATE SET centros = excluded.centros,
              nombre = CASE WHEN horario_festivos.nombre = '' THEN excluded.nombre ELSE horario_festivos.nombre END`,
      args: [fecha, nombre, lista],
    });
    n++;
  }
  return { cargados: n };
}

/** '' o el aviso de que ese año (de 2028 en adelante) no tiene ningún festivo apuntado. */
export async function avisoSinFestivos(db, anio) {
  if (!(anio >= 2028)) return '';
  const r = await db.execute({ sql: 'SELECT 1 FROM horario_festivos WHERE fecha >= ? AND fecha <= ? LIMIT 1', args: [`${anio}-01-01`, `${anio}-12-31`] });
  return r.rows.length ? '' : `No hay festivos cargados para ${anio}: todos los días cuentan como normales. Apúntalos en Horarios → Calendario.`;
}

/** Aviso a gerencia, una vez por año: el que corre y, desde diciembre, el siguiente. */
export async function avisarFestivosSinCargar(db, ahora = Date.now(), deps = {}) {
  const hoy = fechaMadrid(ahora);
  const anio = Number(hoy.slice(0, 4));
  await prepararBolsa(db);
  for (const a of hoy.slice(5, 7) === '12' ? [anio, anio + 1] : [anio]) {
    const texto = await avisoSinFestivos(db, a);
    if (!texto) continue;
    await avisarGerencia(db, {
      nivel: 'momento', tipo: 'festivos_sin_cargar', centro: '', clave: `festivos-sin-cargar-${a}`, url: '/horarios-gestion.html',
      titulo: `Faltan los festivos de ${a}`, texto,
    }, deps);
  }
}

/** ¿Ese festivo (columna `centros`: vacía = todos) es de ese local? */
export const delCentro = (centros, centro) => {
  const lista = String(centros || '').split(',').map(norm).filter(Boolean);
  return !lista.length || lista.includes(norm(centro));
};

export async function festivosDelCentro(db, centro, desde, hasta) {
  await prepararBolsa(db);
  return (await db.execute({ sql: 'SELECT fecha, nombre, centros FROM horario_festivos WHERE fecha >= ? AND fecha <= ? ORDER BY fecha', args: [desde, hasta] }))
    .rows.filter((f) => delCentro(f.centros, centro)).map((f) => ({ fecha: f.fecha, nombre: f.nombre || '' }));
}

const minutosTurno = (e, s) => {
  const [he, me] = String(e).slice(0, 5).split(':').map(Number);
  const [hs, ms] = String(s).slice(0, 5).split(':').map(Number);
  let m = hs * 60 + ms - (he * 60 + me);
  if (m <= 0) m += 24 * 60;
  return m;
};

/**
 * Todo lo que hace falta para las bolsas de `nombres`, leído de una vez: el resto se calcula en memoria
 * (persona a persona eran cientos de consultas para un local).
 */
async function datosDeBolsas(db, nombres, ahora) {
  await prepararBolsa(db);
  const filas = async (sql, args = []) => (await db.execute({ sql, args })).rows;
  const porPersona = (lista) => {
    const m = new Map();
    for (const x of lista) {
      const k = norm(x.empleado ?? x.nombre);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(x);
    }
    return m;
  };
  const inicios = porPersona(await filas('SELECT * FROM festivos_bolsa_inicio'));
  // Desde lo primero que se puede contar o declarar, con el margen de un turno.
  const desde = [DESDE_DECLARAR, ...[...inicios.values()].map((x) => x[0].inicio).filter(Boolean)].sort()[0];
  const hoy = fechaMadrid(ahora);
  const suyos = `LOWER(TRIM(empleado)) IN (${nombres.map(() => 'LOWER(TRIM(?))').join(',')})`;
  const sinTabla = (e) => { if (/no such table/i.test(String(e?.message))) return []; throw e; };
  return {
    inicios,
    empleados: porPersona(await filas('SELECT nombre, centro FROM empleados')),
    fichas: porPersona(await filas('SELECT empleado, horas_contrato FROM horario_fichas')),
    festivos: await filas('SELECT fecha, nombre, centros FROM horario_festivos ORDER BY fecha'),
    movimientos: porPersona(await filas('SELECT id, empleado, fecha, horas, tipo, nota FROM festivos_movimientos ORDER BY id')),
    declaraciones: porPersona(await filas('SELECT * FROM festivos_declaraciones ORDER BY fecha, id')),
    origenes: porPersona(await filas('SELECT empleado, fecha, origen FROM festivos_origen')),
    contados: hoy < CUENTA_HORARIO_DESDE ? new Map()
      : await diasContados(db, { desde: CUENTA_HORARIO_DESDE, hasta: hoy, ahora, ...(nombres.length === 1 ? { nombre: nombres[0] } : {}) }),
    ausencias: porPersona(await filas('SELECT id, empleado, desde, hasta, tipo, horas_dia FROM horario_ausencias ORDER BY desde')),
    horarios: porPersona(await filas(`SELECT empleado, fecha, hora_entrada, hora_salida FROM horarios WHERE ${suyos} AND LOWER(TRIM(estado)) = 'validado' AND fecha >= ?`, [...nombres, desde])),
    fichajes: porPersona(await filas(`SELECT * FROM fichajes WHERE ${suyos} AND timestamp >= ? ORDER BY timestamp`, [...nombres, msDeMadrid(sumar(desde, -1), '00:00')]).catch(sinTabla)),
  };
}

/** La bolsa de una persona: movimientos con fecha y horas, saldo hasta hoy y lo ya planificado. */
export async function bolsaDe(db, { nombre, ahora = Date.now() }) {
  return calcularBolsa(await datosDeBolsas(db, [nombre], ahora), nombre, fechaMadrid(ahora));
}

function calcularBolsa(datos, nombre, hoy) {
  const k = norm(nombre);
  const emp = datos.empleados.get(k)?.[0];
  const quien = emp?.nombre || nombre;
  const ini = datos.inicios.get(k)?.[0];
  const inicio = ini?.inicio || INICIO_POR_DEFECTO;
  const ficha = datos.fichas.get(k)?.[0];
  const movimientos = [];
  if (ini && Number(ini.saldo_inicial_h)) {
    movimientos.push({ fecha: inicio, tipo: 'inicial', horas: Number(ini.saldo_inicial_h), detalle: ini.nota || 'Saldo de partida' });
  }
  const delLocal = (desde) => (emp?.centro ? datos.festivos.filter((f) => f.fecha >= desde && f.fecha <= hoy && delCentro(f.centros, emp.centro))
    .map((f) => ({ fecha: f.fecha, nombre: f.nombre || '' })) : []);
  const fichajes = datos.fichajes.get(k) || [];
  const turnos = datos.horarios.get(k) || [];
  const minutosHorario = (fecha) => turnos.filter((t) => t.fecha === fecha).reduce((n, t) => n + minutosTurno(t.hora_entrada, t.hora_salida), 0);
  /** Horas que consume un día de compensación: las puestas a mano, las de su turno ese día o su contrato ÷ 5. */
  const horasDeUnDia = (fecha, horasDia, contratoSemanal) => {
    if (horasDia != null && horasDia !== '') return Number(horasDia);
    const min = minutosHorario(fecha);
    return r2(min ? min / 60 : (contratoSemanal || 40) / 5);
  };

  // Festivos trabajados: el turno entero que empieza ese día. Si gerencia ya aprobó lo que declaró, vale eso.
  const festivos = delLocal(inicio);
  const aprobados = new Set((datos.declaraciones.get(k) || []).filter((d) => d.tipo === 'trabajado' && d.estado === 'aprobada').map((d) => d.fecha));
  const antes = festivos.filter((f) => f.fecha < CUENTA_HORARIO_DESDE);
  const dias = antes.length ? diasDeJornada(fichajes, antes[0].fecha, antes.at(-1).fecha) : [];
  const contados = datos.contados.get(k)?.dias;
  for (const f of festivos) {
    if (aprobados.has(f.fecha)) continue;
    const ojo = (texto) => movimientos.push({ fecha: f.fecha, tipo: 'aviso', horas: 0, detalle: `${f.nombre}: ${texto}` });
    if (f.fecha >= CUENTA_HORARIO_DESDE) {
      const c = contados?.get(f.fecha);
      if (!c) continue;
      const cuando = c.por === 'fichado' ? c.fichado : c.por === 'gerencia' ? 'horas puestas por gerencia' : c.horario;
      if (c.min) movimientos.push({ fecha: f.fecha, tipo: 'festivo', horas: r2(c.min / 60), nombre: f.nombre, detalle: `${f.nombre}: ${cuando}` });
      if (c.tipo === 'sin_turno' && !c.ajuste) ojo('fichó sin tener turno en el horario. No suma hasta que gerencia lo decida en «Hoy».');
      if (!c.min && c.por === 'fichado' && c.fichado) ojo('hay un turno sin cerrar o por aprobar que no suma. Arréglalo y se sumará solo.');
      continue;
    }
    const d = dias.find((x) => x.fecha === f.fecha);
    if (!d) continue;
    // También antes de diciembre valen las horas del horario, no los minutos fichados (Coran, 26 dic 2026).
    const delHorario = minutosHorario(f.fecha);
    if (delHorario) {
      const cuando = turnos.filter((t) => t.fecha === f.fecha).map((t) => `${String(t.hora_entrada).slice(0, 5)}–${String(t.hora_salida).slice(0, 5)}`).sort().join(', ');
      movimientos.push({ fecha: f.fecha, tipo: 'festivo', horas: r2(delHorario / 60), nombre: f.nombre, detalle: `${f.nombre}: ${cuando}` });
      continue;
    }
    if (d.minutos && turnos.length) ojo('ese día no hay horario en la app, así que cuenta lo fichado. Pon el que tenía en «Horario de turno», valídalo y se corrige solo.');
    if (d.minutos) movimientos.push({ fecha: f.fecha, tipo: 'festivo', horas: r2(d.minutos / 60), nombre: f.nombre, detalle: `${f.nombre}: ${d.tramos.map((t) => `${t.entrada}–${t.salida}`).join(', ')}` });
    if (d.minutos_por_aprobar) ojo('hay un turno sin conexión por aprobar que no suma. Apruébalo en «Hoy» y se sumará solo.');
    if (d.sin_cerrar) ojo('hay un turno sin cerrar que no suma. Arréglalo y se sumará solo.');
  }

  // A mano: compensaciones de unas horas y ajustes.
  for (const m of datos.movimientos.get(k) || []) {
    movimientos.push({ id: Number(m.id), fecha: m.fecha, tipo: m.tipo, horas: Number(m.horas), detalle: m.nota || (m.tipo === 'parcial' ? 'Compensación de unas horas' : 'Ajuste') });
  }

  // Declarado por la persona (horas de antes de la app), ya revisado por gerencia.
  const declaraciones = (datos.declaraciones.get(k) || []).map((x) => ({
    id: Number(x.id), fecha: x.fecha, tipo: x.tipo, horas: Number(x.horas), nota: x.nota, estado: x.estado,
    horas_aprobadas: x.horas_aprobadas == null ? null : Number(x.horas_aprobadas), nota_gerencia: x.nota_gerencia,
    desde: x.hora_desde || '', hasta: x.hora_hasta || '', origen: x.origen || '',
  }));
  const nombresFestivo = new Map(delLocal(DESDE_DECLARAR).map((f) => [f.fecha, f.nombre]));
  for (const x of declaraciones.filter((d) => d.estado === 'aprobada')) {
    const trabajado = x.tipo === 'trabajado';
    movimientos.push({
      fecha: x.fecha, tipo: trabajado ? 'declarado' : 'declarado_devuelto', horas: trabajado ? x.horas_aprobadas : -x.horas_aprobadas,
      ...(trabajado ? { nombre: nombresFestivo.get(x.fecha) || 'Festivo' } : { origen: x.origen }),
      detalle: (trabajado ? `Declarado: ${nombresFestivo.get(x.fecha) || 'festivo'}${x.desde ? `, ${x.desde}–${x.hasta}` : ''}` : 'Devuelto antes de la app (declarado)') + (x.nota ? ` · ${x.nota}` : ''),
    });
  }
  // Lo que dicen los fichajes y el horario de cada día declarado sin revisar, para comprobarlo.
  const pendientes = declaraciones.filter((d) => d.estado === 'pendiente');
  if (pendientes.length) {
    const fechas = pendientes.map((d) => d.fecha).sort();
    const dias = diasDeJornada(fichajes, fechas[0], fechas.at(-1));
    for (const d of pendientes) {
      d.fichado_h = r2((dias.find((x) => x.fecha === d.fecha)?.minutos || 0) / 60);
      d.horario_h = r2(minutosHorario(d.fecha) / 60);
      d.festivo = nombresFestivo.get(d.fecha) || '';
      d.cubierto_por_saldo = !!(ini && Number(ini.saldo_inicial_h) && d.fecha < inicio);
    }
  }

  // Días de compensación (ausencias): los que ya han pasado gastan; los que vienen, están planificados.
  // Cada día una vez, como mucho 5 por semana y no si está de baja (ausenciaPorDia).
  const primerLunes = lunesDeFecha(inicio);
  const suyas = (datos.ausencias.get(k) || []).filter((a) => !a.hasta || a.hasta >= primerLunes);
  const compensados = [...ausenciaPorDia(suyas, primerLunes, sumar(hoy, 400))].filter(([, a]) => a.tipo === 'compensacion');
  const porSemana = new Map();
  for (const [f] of compensados) porSemana.set(lunesDeFecha(f), (porSemana.get(lunesDeFecha(f)) || 0) + 1);
  const contrato = Number(ficha?.horas_contrato || 0);
  const gastado = new Map();
  for (const [f, a] of compensados) {
    const l = lunesDeFecha(f);
    let horas = horasDeUnDia(f, a.horas_dia, contrato);
    // La semana entera no gasta más que su contrato, aunque los turnos que tenía puestos sumen más.
    if ((a.horas_dia == null || a.horas_dia === '') && porSemana.get(l) >= DIAS_COMPENSACION_SEMANA) {
      horas = r2(Math.max(0, Math.min(horas, (contrato || 40) - (gastado.get(l) || 0))));
    }
    gastado.set(l, (gastado.get(l) || 0) + horas);
    if (f >= inicio) movimientos.push({ fecha: f, tipo: 'compensacion', horas: -horas, detalle: 'Día de compensación', ausencia: Number(a.id), planificado: f > hoy });
  }

  movimientos.sort((x, y) => x.fecha.localeCompare(y.fecha));
  const elegidos = new Map((datos.origenes.get(k) || []).map((o) => [o.fecha, o.origen]));
  const festivos_generados = enlazar(movimientos, elegidos);
  // Lo ya comprometido de cada festivo por lo declarado sin revisar, para no gastarlo dos veces.
  for (const g of festivos_generados) {
    g.por_revisar_h = r2(declaraciones.filter((d) => d.estado === 'pendiente' && d.tipo === 'devuelto' && d.origen === g.fecha).reduce((n, d) => n + d.horas, 0));
  }
  // Festivos que aún puede declarar: de su local, sin contar ya por fichajes, sin declarar y no cubiertos por el saldo de partida.
  const yaContados = new Set(movimientos.filter((m) => m.tipo === 'festivo').map((m) => m.fecha));
  const yaDeclarados = new Set(declaraciones.filter((d) => d.tipo === 'trabajado' && d.estado !== 'rechazada').map((d) => d.fecha));
  const desdeDeclarar = ini && Number(ini.saldo_inicial_h) && inicio > DESDE_DECLARAR ? inicio : DESDE_DECLARAR;
  const festivos_declarables = [...nombresFestivo].filter(([f]) => f >= desdeDeclarar && f < hoy && !yaContados.has(f) && !yaDeclarados.has(f))
    .map(([fecha, nombre]) => ({ fecha, nombre }));
  const hechos = movimientos.filter((m) => m.fecha <= hoy);
  const saldo = r2(hechos.reduce((n, m) => n + m.horas, 0));
  const planificado = r2(-movimientos.filter((m) => m.fecha > hoy).reduce((n, m) => n + m.horas, 0));
  return {
    nombre: quien, centro: emp?.centro || '', inicio, saldo_inicial_h: Number(ini?.saldo_inicial_h || 0),
    generado_h: r2(movimientos.filter((m) => m.tipo === 'festivo').reduce((n, m) => n + m.horas, 0)),
    consumido_h: r2(-hechos.filter((m) => m.horas < 0).reduce((n, m) => n + m.horas, 0)),
    saldo_h: saldo, planificado_h: planificado, saldo_tras_planificado_h: r2(saldo - planificado),
    horas_dia_contrato: r2((Number(ficha?.horas_contrato) || 40) / 5),
    movimientos, declaraciones, festivos_declarables, festivos_generados,
    sin_origen_h: r2(movimientos.reduce((n, m) => n + (m.sin_origen_h || 0), 0)),
  };
}

/**
 * Reparte cada hora gastada entre los festivos que la generaron. Primero lo que tiene un festivo elegido
 * (por la persona al declararlo o por gerencia); el resto sale del más antiguo al que le quede, antes de los
 * posteriores a ese día. Apunta `origenes` y `sin_origen_h` en cada gasto y devuelve los festivos con lo
 * que les queda y en qué se ha ido.
 */
export function enlazar(movimientos, elegidos = new Map()) {
  const cent = (h) => Math.round(h * 100);
  const lotes = movimientos.filter((m) => m.horas > 0).map((m) => ({
    fecha: m.fecha, tipo: m.tipo, nombre: m.nombre || (m.tipo === 'inicial' ? 'Saldo de partida' : m.detalle || 'Ajuste'), detalle: m.detalle,
    horas: m.horas, queda: cent(m.horas), usos: [], elegidas_h: 0,
  }));
  for (const m of movimientos) if (m.horas < 0 && elegidos.has(m.fecha)) m.elegido = elegidos.get(m.fecha);
  const gastos = movimientos.filter((m) => m.horas < 0).map((m) => ({ m, falta: cent(-m.horas), origen: m.origen || elegidos.get(m.fecha) || '' }));
  const sacar = (g, l) => {
    const x = Math.min(g.falta, l.queda);
    if (x <= 0) return;
    l.queda -= x; g.falta -= x;
    l.usos.push({ fecha: g.m.fecha, horas: x / 100, tipo: g.m.tipo, planificado: !!g.m.planificado });
    (g.m.origenes ||= []).push({ fecha: l.fecha, nombre: l.nombre, horas: x / 100 });
  };
  for (const g of gastos) if (g.origen) for (const l of lotes) if (l.fecha === g.origen) sacar(g, l);
  for (const l of lotes) l.elegidas_h = (cent(l.horas) - l.queda) / 100;
  for (const g of gastos) {
    for (const l of lotes) if (l.fecha <= g.m.fecha) sacar(g, l);
    for (const l of lotes) sacar(g, l);
    if (g.falta) g.m.sin_origen_h = g.falta / 100;
  }
  return lotes.map(({ queda, ...l }) => ({ ...l, queda_h: queda / 100, usos: l.usos.sort((a, b) => a.fecha.localeCompare(b.fecha)) }));
}

/** Lista del local: la bolsa de cada uno, resumida. */
export async function bolsasDelCentro(db, centro, ahora = Date.now()) {
  const gente = (await db.execute({ sql: 'SELECT nombre FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) ORDER BY nombre', args: [centro] })).rows;
  const personas = [];
  const datos = gente.length ? await datosDeBolsas(db, gente.map((e) => e.nombre), ahora) : null;
  for (const e of gente) {
    const b = calcularBolsa(datos, e.nombre, fechaMadrid(ahora));
    const { movimientos, ...resto } = b;
    delete resto.declaraciones; delete resto.festivos_declarables; delete resto.festivos_generados;
    resto.por_revisar = b.declaraciones.filter((d) => d.estado === 'pendiente').length;
    personas.push({ ...resto, festivos_trabajados: movimientos.filter((m) => m.tipo === 'festivo').length, avisos: movimientos.filter((m) => m.tipo === 'aviso').length });
  }
  return { centro, personas: personas.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')) };
}

export async function guardarInicio(db, b, req, ahora = Date.now()) {
  await prepararBolsa(db);
  if (!b.empleado || !/^\d{4}-\d{2}-\d{2}$/.test(b.inicio || '')) return [400, { error: 'Falta la persona o la fecha de inicio.' }];
  const saldo = Number(b.saldo_inicial_h || 0);
  if (!Number.isFinite(saldo) || Math.abs(saldo) > 2000) return [400, { error: 'Saldo no válido.' }];
  await db.execute({
    sql: `INSERT INTO festivos_bolsa_inicio (empleado, inicio, saldo_inicial_h, nota, actualizado_en) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(empleado) DO UPDATE SET inicio = excluded.inicio, saldo_inicial_h = excluded.saldo_inicial_h,
            nota = excluded.nota, actualizado_en = excluded.actualizado_en`,
    args: [String(b.empleado).trim(), b.inicio, saldo, String(b.nota || '').slice(0, 200), ahora],
  });
  await auditar(db, req || { headers: {} }, { tipo_evento: 'BOLSA_FESTIVOS_INICIO', entidad: 'festivos', empleado: String(b.empleado).trim(), payload: { inicio: b.inicio, saldo_inicial_h: saldo, nota: b.nota || '' } });
  return [200, { ok: true }];
}

export async function apuntarMovimiento(db, b, por, req, ahora = Date.now()) {
  await prepararBolsa(db);
  const horas = Number(b.horas);
  if (!b.empleado || !/^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '') || !Number.isFinite(horas) || !horas || Math.abs(horas) > 200) {
    return [400, { error: 'Falta la persona, la fecha o las horas.' }];
  }
  const tipo = b.tipo === 'parcial' ? 'parcial' : 'ajuste';
  // Una compensación de unas horas siempre resta.
  const valor = tipo === 'parcial' ? -Math.abs(horas) : horas;
  const r = await db.execute({
    sql: 'INSERT INTO festivos_movimientos (empleado, fecha, horas, tipo, nota, creado_en, creado_por) VALUES (?, ?, ?, ?, ?, ?, ?)',
    args: [String(b.empleado).trim(), b.fecha, valor, tipo, String(b.nota || '').slice(0, 200), ahora, por || ''],
  });
  await auditar(db, req || { headers: {} }, { tipo_evento: 'BOLSA_FESTIVOS_MOVIMIENTO', entidad: 'festivos', entidad_id: String(r.lastInsertRowid), empleado: String(b.empleado).trim(), payload: { fecha: b.fecha, horas: valor, tipo, nota: b.nota || '', por } });
  return [201, { id: Number(r.lastInsertRowid) }];
}

export async function borrarMovimiento(db, id, req) {
  await prepararBolsa(db);
  const m = (await db.execute({ sql: 'SELECT * FROM festivos_movimientos WHERE id = ?', args: [Number(id) || 0] })).rows[0];
  if (!m) return [404, { error: 'Ese movimiento no existe.' }];
  await db.execute({ sql: 'DELETE FROM festivos_movimientos WHERE id = ?', args: [m.id] });
  await auditar(db, req || { headers: {} }, { tipo_evento: 'BOLSA_FESTIVOS_BORRADO', entidad: 'festivos', entidad_id: String(m.id), empleado: m.empleado, payload: { ...m } });
  return [200, { ok: true }];
}

/** Al apuntar días de compensación: ¿le llega el saldo? */
export async function avisoSaldoCompensacion(db, { empleado }, ahora = Date.now()) {
  const b = await bolsaDe(db, { nombre: empleado, ahora });
  // La ausencia ya está guardada: su consumo ya está en la bolsa.
  if (b.saldo_tras_planificado_h >= 0) return [];
  return [`Con esto no le llega la bolsa de festivos: se queda en ${String(b.saldo_tras_planificado_h).replace('.', ',')} h.`];
}

const corta = (f) => new Date(`${f}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const HORA_VALIDA = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Lo mínimo para que una explicación diga algo. */
const NOTA_MIN = 10;

/**
 * Cada persona declara, con su PIN, las horas de festivos de antes de la app:
 *  - los festivos que trabajó: de qué hora a qué hora y explicando qué turno fue;
 *  - los días que ya se le devolvieron: cuántas horas y de qué festivo salen.
 * Se comprueba cada línea; las que valen quedan pendientes de que gerencia las revise.
 */
export async function declararFestivos(db, nombre, lineas, deps = {}, ahora = Date.now()) {
  await prepararBolsa(db);
  if (!Array.isArray(lineas) || !lineas.length || lineas.length > 60) return [400, { error: 'Añade al menos una línea (como mucho 60).' }];
  const hoy = fechaMadrid(ahora);
  const b = await bolsaDe(db, { nombre, ahora });
  const festivos = new Map((b.centro ? await festivosDelCentro(db, b.centro, DESDE_DECLARAR, hoy) : []).map((f) => [f.fecha, f.nombre]));
  const contados = new Set(b.movimientos.filter((m) => m.tipo === 'festivo').map((m) => m.fecha));
  const compensados = new Set(b.movimientos.filter((m) => m.tipo === 'compensacion').map((m) => m.fecha));
  const vivas = b.declaraciones.filter((d) => d.estado !== 'rechazada');
  const claveDe = (tipo, fecha, origen) => (tipo === 'trabajado' ? `trabajado|${fecha}` : `devuelto|${fecha}|${origen}`);
  const ya = new Set(vivas.map((d) => claveDe(d.tipo, d.fecha, d.origen)));
  // Horas de cada festivo que aún se pueden señalar como origen: las suyas menos lo que ya sale de él por elección.
  const libres = new Map();
  for (const g of b.festivos_generados) libres.set(g.fecha, (libres.get(g.fecha) || 0) + g.horas - g.elegidas_h);
  for (const d of vivas.filter((x) => x.estado === 'pendiente')) {
    if (d.tipo === 'trabajado') libres.set(d.fecha, (libres.get(d.fecha) || 0) + d.horas);
    else if (d.origen) libres.set(d.origen, (libres.get(d.origen) || 0) - d.horas);
  }
  const delDia = new Map();   // horas ya declaradas como recuperadas en cada día
  for (const d of vivas) if (d.tipo === 'devuelto') delDia.set(d.fecha, (delDia.get(d.fecha) || 0) + (d.horas_aprobadas ?? d.horas));
  const conSaldo = b.saldo_inicial_h !== 0;
  const errores = [];
  let aceptadas = 0;
  // Primero lo trabajado: un día devuelto puede salir de un festivo de este mismo envío.
  const orden = lineas.map((l, i) => [l, i]).sort(([x], [y]) => (x?.tipo === 'devuelto') - (y?.tipo === 'devuelto'));
  for (const [l, i] of orden) {
    const fecha = String(l?.fecha || '');
    const tipo = l?.tipo === 'devuelto' ? 'devuelto' : 'trabajado';
    const nota = String(l?.nota || '').trim().slice(0, 300);
    const desde = String(l?.desde || ''), hasta = String(l?.hasta || ''), origen = tipo === 'devuelto' ? String(l?.origen || '') : '';
    const mal = (motivo) => errores.push({ linea: i, fecha, tipo, motivo });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) { mal('Fecha no válida.'); continue; }
    if (fecha < DESDE_DECLARAR) { mal('Solo se declara desde el 1 de enero de 2025. Lo anterior, háblalo con gerencia.'); continue; }
    if (fecha >= hoy) { mal('Solo días que ya han pasado.'); continue; }
    if (conSaldo && fecha < b.inicio) { mal(`Ese día ya está en tu saldo de partida (hasta el ${corta(b.inicio)}): no se declara aparte.`); continue; }
    if (tipo === 'trabajado' && !festivos.has(fecha)) { mal(`El ${corta(fecha)} no es festivo en tu local.`); continue; }
    if (tipo === 'trabajado' && contados.has(fecha)) { mal('Ese festivo ya lo cuenta la app.'); continue; }
    if (ya.has(claveDe(tipo, fecha, origen))) { mal('Ese día ya lo has declarado.'); continue; }
    if (tipo === 'devuelto' && compensados.has(fecha)) { mal('Ese día ya está apuntado como compensación en la app.'); continue; }
    if (tipo === 'trabajado' && !(HORA_VALIDA.test(desde) && HORA_VALIDA.test(hasta) && desde !== hasta)) { mal('Pon de qué hora a qué hora trabajaste.'); continue; }
    const horas = r2(tipo === 'trabajado' ? minutosTurno(desde, hasta) / 60 : Number(l?.horas));
    if (!(horas >= 0.5 && horas <= 16)) { mal('Las horas tienen que ser entre 0,5 y 16.'); continue; }
    if (tipo === 'trabajado' && nota.length < NOTA_MIN) { mal('Explica qué turno hiciste y en qué puesto: sin eso no se puede comprobar.'); continue; }
    if (tipo === 'devuelto') {
      if (!origen) { mal('Elige de qué festivo salen esas horas.'); continue; }
      if (fecha <= origen) { mal('Ese día es anterior al festivo del que dices que sale.'); continue; }
      if (r2((delDia.get(fecha) || 0) + horas) > 16) { mal('Entre todo, ese día pasa de 16 h.'); continue; }
      if (!libres.has(origen)) { mal(`Declara antes el festivo del que salen${/^\d{4}-\d{2}-\d{2}$/.test(origen) ? ` (${corta(origen)})` : ''}.`); continue; }
      const quedan = r2(libres.get(origen));
      if (horas > quedan) { mal(`Del festivo del ${corta(origen)} solo te quedan ${String(Math.max(0, quedan)).replace('.', ',')} h.`); continue; }
    }
    // Comprobar y guardar en la misma orden: con un doble toque, la segunda no entra.
    const puesta = await db.execute({
      sql: `INSERT INTO festivos_declaraciones (empleado, fecha, tipo, horas, nota, creado_en, hora_desde, hora_hasta, origen)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM festivos_declaraciones
              WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND tipo = ? AND fecha = ? AND origen = ? AND estado <> 'rechazada')`,
      args: [b.nombre, fecha, tipo, horas, nota, ahora, tipo === 'trabajado' ? desde : '', tipo === 'trabajado' ? hasta : '', origen, b.nombre, tipo, fecha, origen],
    });
    if (!puesta.rowsAffected) { mal('Ese día ya lo has declarado.'); continue; }
    if (tipo === 'devuelto') delDia.set(fecha, (delDia.get(fecha) || 0) + horas);
    ya.add(claveDe(tipo, fecha, origen));
    if (tipo === 'trabajado') libres.set(fecha, (libres.get(fecha) || 0) + horas);
    else libres.set(origen, libres.get(origen) - horas);
    aceptadas++;
  }
  if (aceptadas) {
    await avisarGerencia(db, {
      nivel: 'resumen', tipo: 'festivos_declarados', centro: b.centro, url: `/persona.html?nombre=${encodeURIComponent(b.nombre)}`,
      titulo: `${b.nombre} ha declarado horas de festivos`, texto: `${aceptadas} ${aceptadas === 1 ? 'día' : 'días'} para revisar en su ficha.`,
    }, deps);
  }
  return [200, { aceptadas, errores }];
}

/** Quitar una línea propia que gerencia aún no ha revisado (se equivocó al ponerla). */
export async function retirarDeclaracion(db, nombre, id, req) {
  await prepararBolsa(db);
  const d = (await db.execute({ sql: 'SELECT * FROM festivos_declaraciones WHERE id = ? AND LOWER(TRIM(empleado)) = LOWER(TRIM(?))', args: [Number(id) || 0, nombre] })).rows[0];
  if (!d) return [404, { error: 'Esa línea no existe.' }];
  if (d.estado !== 'pendiente') return [409, { error: 'Gerencia ya la ha revisado: habla con ellos.' }];
  if (d.tipo === 'trabajado') {
    const cuelga = await db.execute({
      sql: "SELECT 1 FROM festivos_declaraciones WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND tipo = 'devuelto' AND origen = ? AND estado <> 'rechazada' LIMIT 1", args: [nombre, d.fecha],
    });
    if (cuelga.rows.length) return [409, { error: 'Has puesto un día recuperado que sale de este festivo: quita antes ese.' }];
  }
  await db.execute({ sql: "DELETE FROM festivos_declaraciones WHERE id = ? AND estado = 'pendiente'", args: [d.id] });
  await auditar(db, req || { headers: {} }, { tipo_evento: 'BOLSA_FESTIVOS_RETIRADA', entidad: 'festivos', entidad_id: String(d.id), empleado: d.empleado, payload: { ...d } });
  return [200, { ok: true }];
}

/** Gerencia elige de qué festivo sale un día de compensación ('' = que lo elija la app). */
export async function elegirOrigen(db, { empleado, fecha, origen = '' }, por, req, ahora = Date.now()) {
  const b = await bolsaDe(db, { nombre: String(empleado || ''), ahora });
  const gasto = b.movimientos.find((m) => m.fecha === fecha && m.horas < 0 && m.tipo !== 'declarado_devuelto');
  if (!gasto) return [404, { error: 'Ese día no gasta horas de la bolsa.' }];
  if (origen && !b.festivos_generados.some((g) => g.fecha === origen)) return [400, { error: 'Ese festivo no está en su bolsa.' }];
  if (!origen) await db.execute({ sql: 'DELETE FROM festivos_origen WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND fecha = ?', args: [b.nombre, fecha] });
  else {
    await db.execute({
      sql: 'INSERT INTO festivos_origen (empleado, fecha, origen, creado_en) VALUES (?, ?, ?, ?) ON CONFLICT (empleado, fecha) DO UPDATE SET origen = excluded.origen, creado_en = excluded.creado_en',
      args: [b.nombre, fecha, origen, ahora],
    });
  }
  await auditar(db, req || { headers: {} }, { tipo_evento: 'BOLSA_FESTIVOS_ORIGEN', entidad: 'festivos', entidad_id: fecha, empleado: b.nombre, payload: { fecha, origen, por } });
  return [200, { ok: true }];
}

/** Gerencia aprueba (pudiendo cambiar las horas) o rechaza una línea declarada. */
export async function revisarDeclaracion(db, { id, aprobar, horas, nota = '' }, por, req, deps = {}, ahora = Date.now()) {
  await prepararBolsa(db);
  const d = (await db.execute({ sql: 'SELECT * FROM festivos_declaraciones WHERE id = ?', args: [Number(id) || 0] })).rows[0];
  if (!d) return [404, { error: 'Esa línea no existe.' }];
  if (d.estado !== 'pendiente') return [409, { error: 'Esa línea ya está revisada.' }];
  const h = horas === undefined || horas === null || horas === '' ? Number(d.horas) : Number(horas);
  if (aprobar && !(h >= 0.5 && h <= 16)) return [400, { error: 'Las horas tienen que ser entre 0,5 y 16.' }];
  // Lo que se comprueba al leer se vuelve a comprobar en la propia orden: dos a la vez no gastan lo mismo.
  let tope = null;
  if (aprobar) {
    const b = await bolsaDe(db, { nombre: d.empleado, ahora });
    const enHoras = (x) => `${String(r2(x)).replace('.', ',')} h`;
    if (d.tipo === 'trabajado') {
      const suma = b.movimientos.find((m) => m.fecha === d.fecha && m.tipo === 'festivo');
      if (suma) return [409, { error: `La app ya cuenta ${enHoras(suma.horas)} de ese festivo por su horario o sus fichajes. Rechaza esta línea para no contarlo dos veces.` }];
    } else {
      if (b.movimientos.some((m) => m.fecha === d.fecha && m.tipo === 'compensacion')) return [409, { error: 'Ese día ya está apuntado como compensación en la app. Rechaza esta línea para no gastarlo dos veces.' }];
      if (d.origen) {
        // Un día recuperado no puede gastar más de lo que generó su festivo, ni salir de uno sin aprobar.
        const suyos = b.festivos_generados.filter((g) => g.fecha === d.origen);
        if (!suyos.length) return [409, { error: `Sale del festivo del ${corta(d.origen)}, que no está aprobado. Revisa antes ese o rechaza este día.` }];
        const quedan = r2(suyos.reduce((n, g) => n + g.horas - g.elegidas_h, 0));
        if (h > quedan) return [409, { error: `Del festivo del ${corta(d.origen)} solo quedan ${enHoras(quedan)}.` }];
        tope = quedan + b.declaraciones.filter((x) => x.tipo === 'devuelto' && x.estado === 'aprobada' && x.origen === d.origen).reduce((n, x) => n + x.horas_aprobadas, 0);
      }
    }
  }
  const otras = "FROM festivos_declaraciones x WHERE LOWER(TRIM(x.empleado)) = LOWER(TRIM(?)) AND x.estado = 'aprobada'";
  const cambio = await db.execute({
    sql: `UPDATE festivos_declaraciones SET estado = ?, horas_aprobadas = ?, nota_gerencia = ?, revisado_en = ?, revisado_por = ?
          WHERE id = ? AND estado = 'pendiente'`
      + (aprobar && d.tipo === 'trabajado' ? ` AND NOT EXISTS (SELECT 1 ${otras} AND x.tipo = 'trabajado' AND x.fecha = ?)` : '')
      + (tope !== null ? ` AND (SELECT COALESCE(SUM(x.horas_aprobadas), 0) ${otras} AND x.tipo = 'devuelto' AND x.origen = ?) + ? <= ? + 0.001` : ''),
    args: [aprobar ? 'aprobada' : 'rechazada', aprobar ? h : null, String(nota || '').slice(0, 200), ahora, por || '', d.id,
      ...(aprobar && d.tipo === 'trabajado' ? [d.empleado, d.fecha] : []), ...(tope !== null ? [d.empleado, d.origen, h, tope] : [])],
  });
  if (!cambio.rowsAffected) return [409, { error: 'Esa línea ya está revisada, o ese festivo ya no tiene horas. Vuelve a cargar la página.' }];
  await auditar(db, req || { headers: {} }, {
    tipo_evento: 'BOLSA_FESTIVOS_DECLARACION', entidad: 'festivos', entidad_id: String(d.id), empleado: d.empleado,
    payload: { fecha: d.fecha, tipo: d.tipo, declaradas: Number(d.horas), aprobadas: aprobar ? h : 0, nota, por },
  });
  const quedan = Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM festivos_declaraciones WHERE empleado = ? AND estado = 'pendiente'", args: [d.empleado] })).rows[0].n);
  if (!quedan) {
    await avisarPersona(db, d.empleado, { titulo: 'Revisadas tus horas de festivos', cuerpo: 'Mira tu bolsa de festivos en «Mis horas».', url: '/mis-horas.html' },
      `declaracion|${d.empleado}|${ahora}`, deps);
  }
  return [200, { ok: true }];
}

/** Para «Hoy»: quién tiene horas de festivos declaradas sin revisar. */
export async function declaracionesPorRevisar(db) {
  try { await prepararBolsa(db); } catch { return []; }
  return (await db.execute("SELECT empleado, COUNT(*) AS lineas FROM festivos_declaraciones WHERE estado = 'pendiente' GROUP BY empleado ORDER BY MIN(creado_en)"))
    .rows.map((r) => ({ empleado: r.empleado, lineas: Number(r.lineas) }));
}
