/**
 * Vacaciones y festivos con saldo.
 *
 * Por persona y año:
 *  - Vacaciones: las que tocan (30 días naturales si no se dice otra cosa),
 *    las ya cogidas, las planificadas y las que quedan; y cuántas son semanas
 *    completas de lunes a domingo y cuántas días sueltos (la norma de la casa
 *    es 4 semanas completas y 2 días sueltos).
 *  - Festivos: los trabajados (con fichaje ese día), los previstos (en el
 *    horario), los compensados con días libres, los pagados y los pendientes,
 *    sumando los que venían de años anteriores.
 * Y los días en que coinciden de vacaciones dos personas del mismo local: la
 * norma es que no coincidan, y la compensación de festivos cuenta igual.
 */
import { fechaMadrid } from './_reloj.js';
import { auditar, estaPorAprobar } from './_tareas-lib.js';
import { ausenciaPorDia, lunesDeFecha } from './_horas-ausencia.js';
import { avisoSinFestivos, delCentro, prepararBolsa } from './_festivos.js';

const DIA = 86400_000;
const HASTA_ABIERTA = '9999-12-31';
const VACACIONES_POR_DEFECTO = 30;
/** El primer año de la app: antes no hay saldos que arrastrar. */
const ANIO_INICIO = 2026;
const LIBRA = ['vacaciones', 'compensacion'];
const norm = (s) => String(s || '').trim().toLowerCase();
const utc = (f) => { const [y, m, d] = f.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const sumar = (f, n) => new Date(utc(f) + n * DIA).toISOString().slice(0, 10);
const entre = (a, b) => Math.round((utc(b) - utc(a)) / DIA);
const solape = (a, b, desde, hasta) => { const i = a > desde ? a : desde; const f = b < hasta ? b : hasta; return i > f ? 0 : entre(i, f) + 1; };
const corta = (f) => new Date(`${f}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');

export async function prepararSaldos(db) {
  await db.execute(`CREATE TABLE IF NOT EXISTS horario_saldos (
    empleado TEXT NOT NULL,
    anio INTEGER NOT NULL,
    vacaciones_dias REAL NOT NULL DEFAULT ${VACACIONES_POR_DEFECTO},
    festivos_previos REAL NOT NULL DEFAULT 0,
    festivos_pagados REAL NOT NULL DEFAULT 0,
    actualizado_en INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (empleado, anio)
  )`);
  // 1 = los festivos de años anteriores los ha puesto gerencia: sustituyen al arrastre automático.
  try { await db.execute('ALTER TABLE horario_saldos ADD COLUMN previos_a_mano INTEGER NOT NULL DEFAULT 0'); } catch { /* ya está */ }
  // Días de vacaciones que pasan del año anterior, puestos por gerencia. NULL = no puesto.
  try { await db.execute('ALTER TABLE horario_saldos ADD COLUMN arrastre_vacaciones REAL'); } catch { /* ya está */ }
  // 1 = gerencia tecleó los días que tocan ese año; si no, van en proporción al alta. Lo guardado antes, tecleado.
  try { await db.execute('ALTER TABLE horario_saldos ADD COLUMN vacaciones_a_mano INTEGER NOT NULL DEFAULT 1'); } catch { /* ya está */ }
  // Lo que decía la app al confirmar lo que pasa de año: si cambia, se vuelve a preguntar.
  for (const c of ['arrastre_propuesta', 'festivos_propuesta']) {
    try { await db.execute(`ALTER TABLE horario_saldos ADD COLUMN ${c} REAL`); } catch { /* ya está */ }
  }
}

export async function guardarSaldo(db, b, ahora = Date.now(), req = null) {
  await prepararSaldos(db);
  const anio = Number(b.anio);
  if (!b.empleado || !(anio >= 2020 && anio <= 2100)) return [400, { error: 'Falta la persona o el año.' }];
  const n = (x, def) => (x === undefined || x === null || x === '' ? def : Number(x));
  // Lo que no se manda se queda como estaba. Festivos de antes: vacío = automático; un número (0 también) = a mano.
  const ya = (await db.execute({
    sql: 'SELECT * FROM horario_saldos WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND anio = ?', args: [String(b.empleado), anio],
  })).rows[0];
  const vac = n(b.vacaciones_dias, Number(ya?.vacaciones_dias ?? VACACIONES_POR_DEFECTO));
  const vacAMano = n(b.vacaciones_dias, null) === null ? Number(ya?.vacaciones_a_mano || 0) : 1;
  const sinPrevios = b.festivos_previos === undefined;
  const previos = sinPrevios ? Number(ya?.festivos_previos || 0) : n(b.festivos_previos, 0);
  const aMano = sinPrevios ? Number(ya?.previos_a_mano || 0) : (b.festivos_previos === null || b.festivos_previos === '' ? 0 : 1);
  const pagados = n(b.festivos_pagados, Number(ya?.festivos_pagados || 0));
  const antes = ya?.arrastre_vacaciones ?? null;
  const arrastre = b.arrastre_vacaciones === undefined ? antes : n(b.arrastre_vacaciones, null);
  // Lo que viene de otro año puede ser negativo (se debe).
  const desde = anio > ANIO_INICIO ? -400 : 0;
  if (![vac, pagados].every((x) => Number.isFinite(x) && x >= 0 && x <= 400)
    || !(previos >= desde && previos <= 400) || !(arrastre === null || (arrastre >= -400 && arrastre <= 400))) return [400, { error: 'Números no válidos.' }];
  const empleado = String(ya?.empleado || b.empleado).trim();
  // Con la confirmación se guarda lo que proponía la app en ese momento.
  let arrastreApp = ya?.arrastre_propuesta ?? null;
  let festivosApp = ya?.festivos_propuesta ?? null;
  if (anio === ANIO_INICIO + 1 && (b.arrastre_vacaciones !== undefined || !sinPrevios)) {
    const app = (await saldosConArrastre(db, anio, [empleado], fechaMadrid(ahora))).propuestas.get(empleado);
    if (b.arrastre_vacaciones !== undefined) arrastreApp = arrastre === null ? null : app?.vacaciones ?? null;
    if (!sinPrevios) festivosApp = aMano ? app?.festivos ?? null : null;
  }
  await db.execute({
    sql: `INSERT INTO horario_saldos (empleado, anio, vacaciones_dias, festivos_previos, festivos_pagados, actualizado_en, previos_a_mano, arrastre_vacaciones, vacaciones_a_mano, arrastre_propuesta, festivos_propuesta)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(empleado, anio) DO UPDATE SET vacaciones_dias = excluded.vacaciones_dias, festivos_previos = excluded.festivos_previos,
            festivos_pagados = excluded.festivos_pagados, actualizado_en = excluded.actualizado_en, previos_a_mano = excluded.previos_a_mano,
            arrastre_vacaciones = excluded.arrastre_vacaciones, vacaciones_a_mano = excluded.vacaciones_a_mano,
            arrastre_propuesta = excluded.arrastre_propuesta, festivos_propuesta = excluded.festivos_propuesta`,
    args: [empleado, anio, vac, previos, pagados, ahora, aMano, arrastre, vacAMano, arrastreApp, festivosApp],
  });
  // Cada vez que gerencia fija o cambia lo que pasa de un año a otro: quién, cuándo, antes y después.
  const viejo = { arrastre_vacaciones: antes, festivos: Number(ya?.previos_a_mano) === 1 ? Number(ya.festivos_previos) : null };
  const nuevo = { arrastre_vacaciones: arrastre, festivos: aMano ? previos : null };
  const reconfirmado = arrastreApp !== (ya?.arrastre_propuesta ?? null) || festivosApp !== (ya?.festivos_propuesta ?? null);
  if (anio > ANIO_INICIO && (JSON.stringify(viejo) !== JSON.stringify(nuevo) || reconfirmado)) {
    await auditar(db, req || { headers: {} }, {
      tipo_evento: 'SALDO_ARRASTRE', entidad: 'saldos', empleado, payload: { anio, por: 'gerencia', antes: viejo, despues: nuevo },
    });
  }
  return [200, { ok: true }];
}

async function datosDelAnio(db, anio, nombres, cambio = null) {
  await prepararSaldos(db);
  await prepararBolsa(db);
  const ini = `${anio}-01-01`;
  const fin = `${anio}-12-31`;
  // Con los días de alrededor: una semana de lunes a domingo puede empezar o acabar en otro año.
  let ausencias = (await db.execute({
    sql: "SELECT id, empleado, desde, hasta, tipo FROM horario_ausencias WHERE desde <= ? AND (hasta = '' OR hasta >= ?) ORDER BY desde",
    args: [sumar(fin, 6), lunesDeFecha(ini)],
  })).rows.filter((a) => !nombres || nombres.has(norm(a.empleado)));
  // Cómo quedaría con un cambio que aún no está hecho (api/_vacaciones-equipo.js).
  if (cambio) ausencias = cambio(ausencias);
  const festivos = (await db.execute({ sql: 'SELECT fecha, nombre, centros FROM horario_festivos WHERE fecha >= ? AND fecha <= ? ORDER BY fecha', args: [ini, fin] }))
    .rows.map((f) => ({ fecha: f.fecha, nombre: f.nombre || '', centros: f.centros }));
  // El local de cada persona (el de empleados; si no, el de su ficha) y sus fechas de alta y baja.
  const fichas = new Map();
  try {
    for (const f of (await db.execute('SELECT empleado, centro, alta, baja FROM horario_fichas')).rows) fichas.set(norm(f.empleado), { ...f });
  } catch { /* sin fichas */ }
  for (const e of (await db.execute('SELECT nombre, centro FROM empleados')).rows) {
    const k = norm(e.nombre);
    if (String(e.centro || '').trim()) fichas.set(k, { ...fichas.get(k), centro: e.centro });
  }
  const saldos = new Map((await db.execute({ sql: 'SELECT * FROM horario_saldos WHERE anio = ?', args: [anio] })).rows.map((s) => [norm(s.empleado), s]));
  let fichados = new Set();
  let enHorario = new Set();
  if (festivos.length) {
    const marcas = festivos.map(() => '?').join(',');
    const fs = festivos.map((f) => f.fecha);
    try {
      fichados = new Set((await db.execute({ sql: `SELECT * FROM fichajes WHERE tipo = 'entrada' AND fecha IN (${marcas})`, args: fs }))
        .rows.filter((r) => !estaPorAprobar(r)).map((r) => `${norm(r.empleado)}|${r.fecha}`));
    } catch { /* sin fichajes todavía */ }
    enHorario = new Set((await db.execute({ sql: `SELECT DISTINCT empleado, fecha FROM horarios WHERE LOWER(TRIM(estado)) = 'validado' AND fecha IN (${marcas})`, args: fs }))
      .rows.map((r) => `${norm(r.empleado)}|${r.fecha}`));
  }
  return { ini, fin, ausencias, festivos, saldos, fichados, enHorario, fichas };
}

/** Los festivos del local de esa persona. */
const susFestivos = (d, centro) => d.festivos.filter((f) => delCentro(f.centros, centro || ''));

/** Los días que tocan si gerencia no ha dicho otra cosa: en proporción a lo que está de alta ese año, al medio día por arriba. */
function vacacionesPorAlta(ficha, d) {
  const alta = ficha?.alta && ficha.alta !== '2000-01-01' ? ficha.alta : '';
  const dias = solape(alta || d.ini, ficha?.baja || d.fin, d.ini, d.fin);
  return { tocan: Math.ceil((VACACIONES_POR_DEFECTO * dias * 2) / (entre(d.ini, d.fin) + 1) - 1e-9) / 2, sinAlta: !alta };
}

function saldoDePersona(nombre, d, hoy, arrastre = null) {
  const k = norm(nombre);
  const s = d.saldos.get(k);
  const suyas = d.ausencias.filter((a) => norm(a.empleado) === k);
  const hastaHoy = hoy < d.fin ? hoy : d.fin;
  // Cada día una vez, y los de baja no gastan vacaciones ni compensación.
  const porDia = ausenciaPorDia(suyas, lunesDeFecha(d.ini), sumar(d.fin, 6));
  const de = (tipo) => [...porDia].filter(([f, a]) => a.tipo === tipo && f >= d.ini && f <= d.fin).map(([f]) => f);
  const vacaciones = de('vacaciones');
  const total = vacaciones.length;
  const cogidas = vacaciones.filter((f) => f <= hastaHoy).length;
  // Semanas completas de lunes a domingo: enteras aunque crucen el año, y son del año de su jueves.
  const completa = (lunes) => [0, 1, 2, 3, 4, 5, 6].every((i) => porDia.get(sumar(lunes, i))?.tipo === 'vacaciones');
  let semanas = 0;
  for (let l = lunesDeFecha(d.ini); l <= d.fin; l = sumar(l, 7)) {
    const jueves = sumar(l, 3);
    if (jueves >= d.ini && jueves <= d.fin && completa(l)) semanas++;
  }
  const sueltos = vacaciones.filter((f) => !completa(lunesDeFecha(f))).length;
  const ficha = d.fichas.get(k);
  const porAlta = vacacionesPorAlta(ficha, d);
  const tocan = s && Number(s.vacaciones_a_mano) === 1 ? Number(s.vacaciones_dias) : porAlta.tocan;
  const festivos = susFestivos(d, ficha?.centro);
  const compensados = de('compensacion').length;
  const trabajados = festivos.filter((f) => f.fecha <= hoy && d.fichados.has(`${k}|${f.fecha}`)).length;
  const previstos = festivos.filter((f) => f.fecha > hoy && d.enHorario.has(`${k}|${f.fecha}`)).length;
  // El arrastre. De 2026 a 2027 no es automático para las vacaciones (la app empezó a apuntarlas a final
  // de 2026), ni para un saldo de festivos negativo sin saldo de partida (falta el dato, no es una deuda):
  // se propone y no cuenta hasta que gerencia lo confirme.
  const primero = !!arrastre?.primero && arrastre.hay;
  const puesto = s?.arrastre_vacaciones ?? null;
  const vacSin = !!arrastre && puesto === null && primero;
  const vacArrastre = !arrastre ? 0 : puesto !== null ? Number(puesto) : arrastre.primero ? 0 : arrastre.vacaciones;
  const aMano = !!arrastre && registrado(s);
  const festSin = !aMano && primero && arrastre.festivos < 0 && !arrastre.previosRegistrados;
  const previos = !arrastre || aMano ? Number(s?.festivos_previos || 0) : festSin ? 0 : arrastre.festivos;
  const sinConfirmar = (propuesto) => ({ arrastre_sin_confirmar: true, arrastre_propuesto: propuesto });
  const pagados = Number(s?.festivos_pagados || 0);
  return {
    ...(porAlta.sinAlta ? { sin_fecha_alta: true } : {}),
    vacaciones: {
      tocan, cogidas, planificadas: total - cogidas, quedan: tocan + vacArrastre - total, semanas_completas: semanas, sueltos,
      ...(arrastre ? { arrastre: vacArrastre, ...(puesto !== null ? { arrastre_a_mano: true } : {}) } : {}),
      ...(primero ? { dias_registrados_2026: arrastre.dias } : {}),
      ...(vacSin ? sinConfirmar(arrastre.vacaciones) : {}),
    },
    festivos: {
      previos, trabajados, previstos, compensados, pagados, pendientes: previos + trabajados - compensados - pagados,
      ...(arrastre ? { arrastre: previos, origen: aMano ? 'a mano' : 'automático' } : {}),
      ...(festSin ? sinConfirmar(arrastre.festivos) : {}),
    },
  };
}

/** ¿Gerencia ha apuntado los festivos de antes en ese saldo? */
const registrado = (s) => Number(s?.previos_a_mano) === 1 || Number(s?.festivos_previos || 0) !== 0;

/** Primer año en que consta cada persona: el de su alta si está puesta; si no, el de su primer dato. */
async function primerAnio(db) {
  const res = new Map();
  for (const [tabla, expr] of [['fichajes', 'fecha'], ['horarios', 'fecha'], ['horario_ausencias', 'desde'], ['horario_saldos', 'anio']]) {
    try {
      // Un saldo de un año posterior (lo confirmado para 2027) no dice desde cuándo está.
      const filtro = tabla === 'horario_saldos' ? `WHERE anio <= ${ANIO_INICIO}` : '';
      for (const r of (await db.execute(`SELECT empleado, MIN(${expr}) AS f FROM ${tabla} ${filtro} GROUP BY empleado`)).rows) {
        const k = norm(r.empleado);
        const y = Number(String(r.f).slice(0, 4));
        if (y && !(res.get(k) <= y)) res.set(k, y);
      }
    } catch { /* sin la tabla todavía */ }
  }
  try {
    for (const f of (await db.execute("SELECT empleado, alta FROM horario_fichas WHERE alta <> '' AND alta <> '2000-01-01'")).rows) {
      res.set(norm(f.empleado), Number(String(f.alta).slice(0, 4)));
    }
  } catch { /* sin fichas */ }
  return res;
}

/**
 * El saldo de cada persona en `anio`, con lo que arrastra: lo que le quedaba al acabar el año anterior
 * (vacaciones y festivos, también en negativo), año a año desde el primero. Se calcula siempre: un
 * cambio en un año pasado se nota solo en los siguientes.
 */
async function saldosConArrastre(db, anio, gente, hoy, cambio = null) {
  const nombres = new Set(gente.map(norm));
  const actual = await datosDelAnio(db, anio, nombres, cambio);
  const res = new Map();
  /** Lo que la app propone que pase de 2026, y lo que gerencia confirmó si ya no coincide. */
  const propuestas = new Map();
  if (anio <= ANIO_INICIO) {
    for (const n of gente) res.set(n, saldoDePersona(n, actual, hoy));
    return { datos: actual, saldos: res, propuestas };
  }
  const desde = await primerAnio(db);
  // Más allá del año que viene no se arrastra: se irían sumando vacaciones de años que no han llegado.
  const arrastra = anio <= Number(hoy.slice(0, 4)) + 1;
  const anteriores = [];
  for (let y = ANIO_INICIO; arrastra && y < anio; y++) anteriores.push([y, await datosDelAnio(db, y, nombres, cambio)]);
  for (const n of gente) {
    // Quien no tiene ni alta ni datos se supone que ya estaba en 2026: en 2027 se pregunta por él.
    const entro = desde.get(norm(n)) ?? (anio === ANIO_INICIO + 1 ? ANIO_INICIO : Infinity);
    let resto = { vacaciones: 0, festivos: 0, hay: false };
    for (const [y, d] of anteriores) {
      if (entro > y) continue;
      const saldo = saldoDePersona(n, d, hoy, y === ANIO_INICIO ? null : { ...resto, primero: y === ANIO_INICIO + 1 });
      resto = {
        vacaciones: saldo.vacaciones.quedan, festivos: saldo.festivos.pendientes, hay: true,
        dias: saldo.vacaciones.cogidas + saldo.vacaciones.planificadas, previosRegistrados: registrado(d.saldos.get(norm(n))),
      };
    }
    const saldo = saldoDePersona(n, actual, hoy, { ...resto, primero: anio === ANIO_INICIO + 1 });
    res.set(n, saldo);
    if (anio === ANIO_INICIO + 1 && resto.hay) {
      const s = actual.saldos.get(norm(n));
      // Confirmado, pero los datos de 2026 han cambiado desde entonces.
      const cambiado = (confirmado, antes, ahora) => (confirmado !== null && antes != null && ahora !== Number(antes) && ahora !== Number(confirmado) ? Number(confirmado) : null);
      propuestas.set(n, {
        vacaciones: resto.vacaciones, festivos: resto.festivos,
        sinDato: !(resto.dias > 0) || !!saldo.sin_fecha_alta,
        vacCambiado: cambiado(s?.arrastre_vacaciones ?? null, s?.arrastre_propuesta, resto.vacaciones),
        festCambiado: cambiado(Number(s?.previos_a_mano) === 1 ? Number(s.festivos_previos) : null, s?.festivos_propuesta, resto.festivos),
        dias: resto.dias,
      });
    }
  }
  return { datos: actual, saldos: res, propuestas };
}

/** Días en que libran a la vez dos o más personas (vacaciones o compensación), agrupados en tramos. */
function coincidencias(ausencias, ini, fin) {
  const libres = ausencias.filter((a) => LIBRA.includes(a.tipo)).map((a) => ({ ...a, hasta: a.hasta || HASTA_ABIERTA }));
  const tramos = [];
  let actual = null;
  for (let f = ini; f <= fin; f = sumar(f, 1)) {
    const quien = [...new Set(libres.filter((a) => a.desde <= f && a.hasta >= f).map((a) => a.empleado))].sort((a, b) => a.localeCompare(b, 'es'));
    const clave = quien.length >= 2 ? quien.join('|') : '';
    if (clave && actual && actual.clave === clave && sumar(actual.hasta, 1) === f) actual.hasta = f;
    else if (clave) { actual = { clave, desde: f, hasta: f, personas: quien }; tramos.push(actual); }
    else actual = null;
  }
  return tramos.map(({ desde, hasta, personas }) => ({ desde, hasta, personas }));
}

/**
 * La gente en activo a la que hay que preguntar por lo que pasa de 2026 a 2027 (desde diciembre de 2026):
 * lo que no se ha confirmado y lo confirmado cuyos datos han cambiado. `vac` y `fest`: null si no hay nada
 * que preguntar; `propuesta` null = la app no tiene dato con el que proponer.
 */
async function porConfirmar(db, gente, hoy) {
  if (hoy < `${ANIO_INICIO}-12-01`) return [];
  const bajas = new Set();
  try {
    for (const f of (await db.execute('SELECT empleado, activo, baja FROM horario_fichas')).rows) {
      if (Number(f.activo) === 0 || (f.baja && f.baja < hoy)) bajas.add(norm(f.empleado));
    }
  } catch { /* sin fichas */ }
  const activos = gente.filter((n) => !bajas.has(norm(n)));
  const { saldos, propuestas } = await saldosConArrastre(db, ANIO_INICIO + 1, activos, hoy);
  return activos.map((nombre) => {
    const { vacaciones: v, festivos: f } = saldos.get(nombre);
    const p = propuestas.get(nombre);
    if (!p) return null;
    const vac = v.arrastre_sin_confirmar || p.vacCambiado !== null
      ? { propuesta: p.vacCambiado === null && p.sinDato ? null : p.vacaciones, confirmado: p.vacCambiado } : null;
    const fest = f.arrastre_sin_confirmar || p.festCambiado !== null ? { propuesta: p.festivos, confirmado: p.festCambiado } : null;
    return vac || fest ? { nombre, dias_2026: p.dias, vac, fest, vacaciones: v.arrastre, festivos: f.arrastre } : null;
  }).filter(Boolean);
}

export async function saldosDelAnio(db, { anio, centro, ahora = Date.now() }) {
  const gente = (await db.execute({ sql: 'SELECT nombre, rol FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) ORDER BY nombre', args: [centro] })).rows;
  const hoy = fechaMadrid(ahora);
  const { datos: d, saldos } = await saldosConArrastre(db, anio, gente.map((e) => e.nombre), hoy);
  const delAnio = d.ausencias.filter((a) => a.desde <= d.fin && (a.hasta || HASTA_ABIERTA) >= d.ini);
  return {
    anio, centro, hoy, por_confirmar: await porConfirmar(db, gente.map((e) => e.nombre), hoy),
    festivos: susFestivos(d, centro).map(({ fecha, nombre }) => ({ fecha, nombre })), aviso_festivos: await avisoSinFestivos(db, anio),
    personas: gente.map((e) => ({ nombre: e.nombre, rol: e.rol || '', ...saldos.get(e.nombre) }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')),
    ausencias: delAnio.map((a) => ({ id: Number(a.id), empleado: a.empleado, desde: a.desde, hasta: a.hasta, tipo: a.tipo })),
    coincidencias: coincidencias(delAnio, d.ini, d.fin),
  };
}

/** El saldo de una persona (para «Mis horas»). `cambio(ausencias)`: cómo quedaría con otras ausencias. */
export async function saldoDe(db, { nombre, anio, ahora = Date.now(), cambio = null }) {
  return (await saldosConArrastre(db, anio, [nombre], fechaMadrid(ahora), cambio)).saldos.get(nombre);
}

/** El saldo de vacaciones de varias personas en `anio`: Map nombre → saldo. `cambio`, como en saldoDe. */
export async function vacacionesDe(db, { nombres, anio, ahora = Date.now(), cambio = null }) {
  const { saldos } = await saldosConArrastre(db, anio, nombres, fechaMadrid(ahora), cambio);
  return new Map(nombres.map((n) => [n, saldos.get(n).vacaciones]));
}

/** Al apuntar una ausencia: con quién del mismo local coincide libre esos días. */
export async function coincidenciasCon(db, { empleado, desde, hasta, tipo }) {
  if (!LIBRA.includes(tipo)) return [];
  const yo = (await db.execute({ sql: 'SELECT centro FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', args: [empleado] })).rows[0];
  const companeros = new Set((await db.execute({
    sql: 'SELECT nombre FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND LOWER(TRIM(nombre)) <> LOWER(TRIM(?))', args: [yo?.centro || '', empleado],
  })).rows.map((e) => norm(e.nombre)));
  const fin = hasta || HASTA_ABIERTA;
  const otros = (await db.execute({
    sql: "SELECT empleado, desde, hasta, tipo FROM horario_ausencias WHERE desde <= ? AND (hasta = '' OR hasta >= ?)", args: [fin, desde],
  })).rows.filter((a) => LIBRA.includes(a.tipo) && companeros.has(norm(a.empleado)));
  return otros.map((a) => {
    const i = a.desde > desde ? a.desde : desde;
    const f = (a.hasta || HASTA_ABIERTA) < fin ? (a.hasta || HASTA_ABIERTA) : fin;
    const tramo = f === HASTA_ABIERTA ? `desde el ${corta(i)}` : i === f ? `el ${corta(i)}` : `del ${corta(i)} al ${corta(f)}`;
    return `Coincide con ${a.empleado} ${tramo}.`;
  });
}
