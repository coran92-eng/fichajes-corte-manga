/**
 * «Personal»: lo que toca hacer con el equipo, por orden de fecha (Coran, 26 dic 2026: «que no sea solo
 * reactiva a lo que yo le digo»). Cada proceso tiene un plazo, dice quién falta y qué pasos quedan.
 *
 * Unos los sabe la app con sus datos (vacaciones, festivos, horario, contratos, horas del mes) y se
 * cierran solos cuando no falta nada; otros son papeles que se hacen fuera y los marca gerencia. Lo que
 * gerencia marca, y las fechas que cambia, se guardan en `personal_procesos`.
 *
 * Los avisos (al equipo según el plazo, a gerencia los lunes y cuando algo vence) van en _personal-avisos.js.
 *
 * De dónde salen los plazos: convenio de hostelería de Cataluña 2025-2028, art. 30.4 (calendario de
 * vacaciones y fiestas, antes del 1 de enero), art. 31 (calendario laboral, antes del 20 de febrero),
 * art. 35 (subida del 1 de enero) y art. 43 (pagas del 10 de julio y del 22 de diciembre). ET art. 49.1.c
 * (preaviso de 15 días en los temporales de más de un año). Lo demás son fechas orientativas.
 */
import { fechaMadrid } from './_reloj.js';
import { auditar } from './_tareas-lib.js';
import { bolsasDelCentro, prepararBolsa } from './_festivos.js';
import { saldosDelAnio } from './_vacaciones.js';
import { vacacionesPorAprobar } from './_vacaciones-equipo.js';
import { equipoDelLocal, sinElegirVacaciones } from './_vacaciones-avisos.js';
import { diasPorRevisar } from './_horas-contadas.js';
import { misPreguntas } from './_restricciones-bolsa.js';

const DIA = 86400_000;
/** Desde cuándo existe este apartado: nada de antes se reclama. */
const DESDE = '2026-12-26';
/** Los festivos de 2025 y 2026 los mete cada uno a mano, con este plazo. */
export const FESTIVOS_A_MANO = { clave: 'festivos-2025-2026', desde: DESDE, limite: '2026-12-31' };
/** Con más horas que estas sin día puesto, se le recuerda que las disfrute. */
export const HORAS_POR_DISFRUTAR = 40;
export const EVENTO_AVISO = 'PERSONAL_AVISO';

const norm = (s) => String(s || '').trim().toLowerCase();
const utc = (f) => { const [y, m, d] = f.split('-').map(Number); return Date.UTC(y, m - 1, d); };
export const sumar = (f, n) => new Date(utc(f) + n * DIA).toISOString().slice(0, 10);
export const entre = (a, b) => Math.round((utc(b) - utc(a)) / DIA);
export const esFecha = (f) => /^\d{4}-\d{2}-\d{2}$/.test(String(f || '')) && sumar(f, 0) === f;
const lunesDe = (f) => sumar(f, -((new Date(utc(f)).getUTCDay() + 6) % 7));
const larga = (f) => new Date(utc(f) + DIA / 2).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const lista = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);
const cuantos = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const filas = async (db, sql, args = []) => (await db.execute({ sql, args })).rows;
const seguro = async (que, f, si = null) => { try { return await f(); } catch (e) { console.error(`Personal, ${que}:`, e); return si; } };

const preparadas = new WeakSet();
export async function prepararPersonal(db) {
  if (preparadas.has(db)) return;
  await db.execute(`CREATE TABLE IF NOT EXISTS personal_procesos (
    clave TEXT PRIMARY KEY, hecho_en INTEGER, limite TEXT NOT NULL DEFAULT '', titulo TEXT NOT NULL DEFAULT '')`);
  // Contrato de cada persona. Aparte de horario_fichas, que es del generador de horarios.
  await db.execute(`CREATE TABLE IF NOT EXISTS personal_contratos (
    empleado TEXT PRIMARY KEY, tipo TEXT NOT NULL DEFAULT '', prueba_hasta TEXT NOT NULL DEFAULT '',
    contrato_hasta TEXT NOT NULL DEFAULT '', actualizado_en INTEGER NOT NULL DEFAULT 0)`);
  // Quien ha dicho que no le queda ningún festivo por meter (si no, le faltaría siempre).
  await db.execute(`CREATE TABLE IF NOT EXISTS personal_sin_festivos (
    empleado TEXT PRIMARY KEY, creado_en INTEGER NOT NULL, por TEXT NOT NULL DEFAULT '')`);
  preparadas.add(db);
}

// ── Contratos ────────────────────────────────────────────────────────────────
export async function contratoDe(db, nombre) {
  await prepararPersonal(db);
  const c = (await filas(db, 'SELECT * FROM personal_contratos WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', [nombre]))[0];
  return { tipo: c?.tipo || '', prueba_hasta: c?.prueba_hasta || '', contrato_hasta: c?.contrato_hasta || '' };
}

export async function guardarContrato(db, nombre, b, ahora = Date.now()) {
  await prepararPersonal(db);
  const tipo = ['indefinido', 'temporal'].includes(b.tipo) ? b.tipo : '';
  for (const f of [b.prueba_hasta, b.contrato_hasta]) if (f && !esFecha(f)) return [400, { error: 'Fecha no válida.' }];
  if (tipo === 'temporal' && !b.contrato_hasta) return [400, { error: 'Contrato temporal: pon hasta qué día.' }];
  await db.execute({
    sql: `INSERT INTO personal_contratos (empleado, tipo, prueba_hasta, contrato_hasta, actualizado_en) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(empleado) DO UPDATE SET tipo = excluded.tipo, prueba_hasta = excluded.prueba_hasta,
            contrato_hasta = excluded.contrato_hasta, actualizado_en = excluded.actualizado_en`,
    args: [String(nombre).trim(), tipo, b.prueba_hasta || '', tipo === 'temporal' ? b.contrato_hasta : '', ahora],
  });
  return [200, { ok: true }];
}

// ── Festivos de 2025 y 2026: quién no los ha metido ──────────────────────────
/** Ha metido alguno, gerencia ya le puso lo que traía, o ha dicho que no le queda ninguno. */
async function conFestivosHechos(db) {
  await prepararBolsa(db);
  await prepararPersonal(db);
  const hechos = new Set();
  for (const sql of ["SELECT DISTINCT empleado FROM festivos_declaraciones WHERE tipo = 'trabajado' AND estado <> 'rechazada'",
    'SELECT empleado FROM festivos_bolsa_inicio WHERE saldo_inicial_h <> 0', 'SELECT empleado FROM personal_sin_festivos']) {
    for (const r of await filas(db, sql)) hechos.add(norm(r.empleado));
  }
  return hechos;
}

export async function sinFestivosPendientes(db, nombre, por, { quitar = false } = {}, ahora = Date.now()) {
  await prepararPersonal(db);
  const n = String(nombre || '').trim();
  if (!n) return [400, { error: 'Falta la persona.' }];
  if (quitar) await db.execute({ sql: 'DELETE FROM personal_sin_festivos WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', args: [n] });
  else await db.execute({ sql: 'INSERT OR IGNORE INTO personal_sin_festivos (empleado, creado_en, por) VALUES (?, ?, ?)', args: [n, ahora, por || ''] });
  return [200, { ok: true }];
}

/** Trimestres para disfrutar las horas de la bolsa; el último acaba en noviembre, que diciembre es temporada. */
function trimestreDeHoras(hoy) {
  const a = hoy.slice(0, 4);
  if (hoy < '2027-02-01') return null;
  const t = [[`${a}-03-01`, `${a}-03-31`], [`${a}-06-01`, `${a}-06-30`], [`${a}-09-01`, `${a}-09-30`], [`${a}-11-01`, `${a}-11-30`]].find(([, fin]) => hoy <= fin);
  return t ? { desde: t[0], limite: t[1], clave: `horas-por-disfrutar-${t[1].slice(0, 7)}` } : null;
}

/**
 * Lo que le falta a cada persona del equipo, con su plazo y cuándo se le avisa: a mitad de plazo y el día
 * antes. Es lo que ve gerencia («Faltan…»), lo que ve cada uno en su inicio y a quien se manda el aviso.
 * `solo`: mirar a una sola persona.
 */
export async function pendienteDelEquipo(db, centro, ahora = Date.now(), solo = '') {
  await prepararPersonal(db);
  const hoy = fechaMadrid(ahora);
  const equipo = await equipoDelLocal(db, centro, hoy);
  const nombres = equipo.nombres.filter((n) => !solo || norm(n) === norm(solo));
  const res = [];

  const v = await seguro('vacaciones', () => sinElegirVacaciones(db, centro, ahora, solo));
  if (v?.anio) {
    const a = v.anio;
    const limite = `${a - 1}-12-31`;
    res.push({
      tipo: 'vacaciones', clave: `vacaciones-${a}`, anio: a, limite, desde: a === 2027 ? DESDE : `${a - 1}-11-01`, equipo: equipo.nombres.length, de_baja: equipo.de_baja,
      avisos: a === 2027 ? ['2026-12-28', '2026-12-30'] : [`${a - 1}-11-02`, `${a - 1}-12-01`, `${a - 1}-12-30`],
      faltan: v.personas.map((p) => ({ nombre: p.nombre, quedan: p.quedan, detalle: cuantos(String(p.quedan).replace('.', ','), 'día', 'días'), veces: p.veces, ultimo: p.ultimo, llego: p.llego })),
      corto: (p) => `elegir ${p.detalle} de vacaciones de ${a}`, titulo: (p) => `Te ${p.quedan === 1 ? 'queda' : 'quedan'} ${p.detalle} de vacaciones de ${a} por elegir`,
      cuerpo: 'Entra en «Mi semana» → «Mis vacaciones» y coge tus semanas. Se las queda quien las pide primero.', url: '/mis-vacaciones.html',
    });
  }

  if (hoy >= FESTIVOS_A_MANO.desde && nombres.length) {
    const hechos = await seguro('festivos', () => conFestivosHechos(db), new Set());
    res.push({
      tipo: 'festivos', ...FESTIVOS_A_MANO, equipo: equipo.nombres.length, de_baja: equipo.de_baja, avisos: ['2026-12-28', '2026-12-30'],
      faltan: nombres.filter((n) => !hechos.has(norm(n))).map((n) => ({ nombre: n, detalle: '' })),
      corto: () => 'meter tus festivos de 2025 y 2026', titulo: () => 'Mete tus festivos de 2025 y 2026',
      cuerpo: 'Entra en «Mis horas» y pon los que trabajaste y aún no has recuperado. Si no te queda ninguno, dilo ahí mismo.', url: '/mis-horas.html',
    });
  }

  const t = trimestreDeHoras(hoy);
  if (t && hoy >= t.desde) {
    const bolsas = await seguro('bolsas', async () => (await bolsasDelCentro(db, centro, ahora)).personas, []);
    const activos = new Set(nombres.map(norm));
    res.push({
      tipo: 'horas', ...t, equipo: equipo.nombres.length, de_baja: equipo.de_baja, avisos: [sumar(t.desde, 14), sumar(t.limite, -1)],
      faltan: bolsas.filter((b) => activos.has(norm(b.nombre)) && b.saldo_tras_planificado_h > HORAS_POR_DISFRUTAR)
        .map((b) => ({ nombre: b.nombre, horas: b.saldo_tras_planificado_h, detalle: `${String(b.saldo_tras_planificado_h).replace('.', ',')} h` })),
      corto: (p) => `poner día a tus ${p.detalle} de festivos`, titulo: (p) => `Tienes ${p.detalle} de festivos por disfrutar`,
      cuerpo: 'Entra en «Mis vacaciones» → «Recuperar festivos» y pide tus días libres.', url: '/mis-vacaciones.html',
    });
  }

  // Cuántas veces se le ha avisado de cada cosa (las vacaciones ya lo traen de su registro).
  const avisos = new Map();
  for (const e of await seguro('avisos', () => filas(db, 'SELECT empleado, ts_servidor, payload FROM evento_auditoria WHERE tipo_evento = ? ORDER BY ts_servidor', [EVENTO_AVISO]), [])) {
    let p = {};
    try { p = JSON.parse(e.payload || '{}'); } catch { /* sin detalle */ }
    const k = `${p.proceso}|${norm(e.empleado)}`;
    avisos.set(k, { veces: (avisos.get(k)?.veces || 0) + 1, ultimo: p.dia || '', llego: !!p.llego });
  }
  for (const x of res) if (x.tipo !== 'vacaciones') x.faltan = x.faltan.map((p) => ({ ...p, veces: 0, ultimo: '', llego: false, ...avisos.get(`${x.clave}|${norm(p.nombre)}`) }));
  return res;
}

/** Lo que le falta a una persona, para su inicio. Nada si está de baja o aún no ha empezado el plazo. */
export async function loMioPendiente(db, nombre, ahora = Date.now()) {
  const hoy = fechaMadrid(ahora);
  const yo = (await filas(db, 'SELECT nombre, centro FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', [nombre]))[0];
  const preguntas = yo ? await seguro('preguntas', () => misPreguntas(db, yo.nombre, ahora), []) : [];
  if (!yo?.centro || !(await centrosConHorario(db)).some((c) => norm(c) === norm(yo.centro))) return { hoy, pendiente: [], preguntas };
  const lo = await pendienteDelEquipo(db, yo.centro, ahora, yo.nombre);
  return {
    hoy, preguntas,
    pendiente: lo.filter((x) => x.desde <= hoy).flatMap((x) => x.faltan.filter((p) => norm(p.nombre) === norm(yo.nombre))
      .map((p) => ({ tipo: x.tipo, texto: x.corto(p).replace(/^./, (c) => c.toUpperCase()), limite: x.limite, vencido: x.limite < hoy, url: x.url }))),
  };
}

export const centrosConHorario = async (db) => (await filas(db, "SELECT DISTINCT TRIM(centro) AS centro FROM horario_semanas WHERE TRIM(centro) <> '' ORDER BY 1")).map((r) => r.centro);

// ── Los procesos ─────────────────────────────────────────────────────────────
const MENSAJES = {
  vacaciones: (x) => `Hola a todos. Hay que dejar cerradas las vacaciones de ${x.anio} antes del ${larga(x.limite)}. En la app, entrad en «Mi semana» → «Mis vacaciones» y elegid entre las semanas libres. Se la queda quien la pide primero, con un mes de antelación, y os la confirmo yo. Cualquier duda, me decís.`,
  festivos: (x) => `Hola a todos. Antes del ${larga(x.limite)} necesito que metáis en la app los festivos de 2025 y 2026 que trabajasteis y aún no habéis recuperado. Está en «Mis horas» → «Meter mis festivos de 2025 y 2026», con las horas que teníais en el horario. Si no os queda ninguno, decidlo ahí mismo. Cualquier duda, me decís.`,
  horas: (x) => `Hola a todos. Quien tenga muchas horas de festivos acumuladas, que les ponga día antes del ${larga(x.limite)}. En la app, «Mi semana» → «Mis vacaciones» → «Recuperar festivos». Así descansáis y no se os juntan al final. Cualquier duda, me decís.`,
};

async function delEquipo(db, centros, ahora) {
  const juntos = new Map();
  for (const c of centros) {
    for (const x of await pendienteDelEquipo(db, c, ahora)) {
      const y = juntos.get(x.clave);
      if (!y) juntos.set(x.clave, { ...x, faltan: [...x.faltan], de_baja: [...x.de_baja] });
      else { y.equipo += x.equipo; y.faltan.push(...x.faltan); y.de_baja.push(...x.de_baja); }
    }
  }
  const conMovil = new Set((await seguro('móviles', () => filas(db, 'SELECT DISTINCT empleado FROM push_suscripciones'), [])).map((r) => norm(r.empleado)));
  return [...juntos.values()].map((x) => ({ ...x, faltan: x.faltan.map((p) => ({ ...p, sin_avisos: !conMovil.has(norm(p.nombre)) })) }));
}

async function deVacacionesYHoras(db, centros, hoy, ahora) {
  const res = [];
  for (const x of await delEquipo(db, centros, ahora)) {
    const base = {
      clave: x.clave, area: 'equipo', desde: x.desde, limite: x.limite, total: x.equipo, hechas: x.equipo - x.faltan.length,
      faltan: x.faltan, de_baja: x.de_baja, avisos: x.avisos.filter((f) => f >= hoy), mensaje: MENSAJES[x.tipo](x),
    };
    if (x.tipo === 'vacaciones') {
      let pedidas = 0;
      for (const c of centros) pedidas += (await seguro('pedidas', () => vacacionesPorAprobar(db, ahora, c), [])).length;
      res.push({
        ...base, titulo: `Cerrar las vacaciones de ${x.anio}`, texto: 'El convenio pide publicar el calendario de vacaciones y festivos antes del 1 de enero.',
        cuenta: 'han elegido', manual: true, boton: 'Ya está colgado', avisa_si: x.faltan.length ? `Aún faltan ${lista(x.faltan.map((p) => p.nombre))}.` : '',
        pasos: [
          { texto: 'Que elija todo el equipo', hecho: !x.faltan.length },
          { texto: 'Aprobar lo que han pedido', hecho: !pedidas, detalle: pedidas ? cuantos(pedidas, 'petición te espera', 'peticiones te esperan') : '', url: '/hoy.html', boton: 'Aprobar' },
          { texto: 'Colgar el calendario en el local', hecho: false, url: `/calendario-anual.html?anio=${x.anio}`, boton: 'Ver calendario' },
        ],
      });
    } else if (x.tipo === 'festivos') {
      const nombres = new Set();
      for (const c of centros) for (const e of await filas(db, 'SELECT nombre FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))', [c])) nombres.add(norm(e.nombre));
      const lineas = (await seguro('declaraciones', () => filas(db, "SELECT empleado FROM festivos_declaraciones WHERE estado = 'pendiente'"), [])).filter((d) => nombres.has(norm(d.empleado))).length;
      res.push({
        ...base, titulo: 'Festivos de 2025 y 2026', texto: 'Cada uno mete los que trabajó y aún no ha recuperado. Luego los apruebas tú.', cuenta: 'los han metido',
        sin_festivos: true, acabado: !x.faltan.length && !lineas,
        pasos: [
          { texto: 'Que los meta todo el equipo', hecho: !x.faltan.length },
          { texto: 'Aprobar lo que han metido', hecho: !lineas, detalle: lineas ? cuantos(lineas, 'día te espera', 'días te esperan') : '', url: '/hoy.html', boton: 'Aprobar' },
        ],
      });
    } else if (x.faltan.length) {
      res.push({
        ...base, total: 0, titulo: 'Horas de festivos por disfrutar', texto: `${lista(x.faltan.map((p) => `${p.nombre} (${p.detalle})`))}: más de ${HORAS_POR_DISFRUTAR} h sin día puesto. Si se juntan, luego no hay manera de darlas.`,
        url: '/vacaciones.html', url_texto: 'Ver las bolsas',
      });
    }
  }

  // Los días de vacaciones que pasan de 2026: sin ellos, a esa gente no le cuadra lo que puede elegir.
  if (hoy >= DESDE) {
    const quien = [];
    for (const c of centros) {
      const activos = await equipoDelLocal(db, c, hoy);
      const suyos = new Set([...activos.nombres, ...activos.de_baja].map(norm));
      const s = await seguro('días de 2026', () => saldosDelAnio(db, { anio: 2027, centro: c, ahora }));
      quien.push(...(s?.por_confirmar || []).filter((p) => suyos.has(norm(p.nombre))).map((p) => p.nombre));
    }
    if (quien.length) {
      res.push({
        clave: 'vacaciones-de-2026', area: 'equipo', desde: DESDE, limite: '2026-12-31', titulo: 'Vacaciones de 2026 que pasan a 2027',
        texto: `Di cuántos días le quedan a ${lista(quien)}. Si ya los hizo todos, pon 0.`, url: '/vacaciones.html#confirmarCard', url_texto: 'Ponerlos',
      });
    }
  }

  // El horario de esta semana y de la que viene, si no está publicado: el viernes de antes, como tarde.
  const lunes = lunesDe(hoy);
  for (const s of await seguro('horario', () => filas(db, "SELECT centro, lunes, estado FROM horario_semanas WHERE lunes IN (?, ?) AND estado <> 'publicada' ORDER BY lunes", [lunes, sumar(lunes, 7)]), [])) {
    if (!centros.some((c) => norm(c) === norm(s.centro))) continue;
    res.push({
      clave: `horario-${norm(s.centro)}-${s.lunes}`, area: 'equipo', desde: sumar(s.lunes, -5), limite: sumar(s.lunes, -3), titulo: `Publicar el horario del ${larga(s.lunes)}`,
      texto: `${centros.length > 1 ? `${s.centro}. ` : ''}${s.estado === 'generada' ? 'Está hecho y espera que lo valides.' : 'Todavía no está hecho.'} El equipo necesita saberlo con tiempo.`,
      url: s.estado === 'generada' ? `/cuadrante.html?centro=${encodeURIComponent(s.centro)}&lunes=${s.lunes}` : '/horarios-gestion.html', url_texto: s.estado === 'generada' ? 'Verlo y validar' : 'Ir a Horarios',
    });
  }
  return res;
}

async function deContratos(db, hoy, suyo) {
  const res = [];
  const gente = (await filas(db, `SELECT e.nombre, e.centro, f.alta, f.baja, c.tipo, c.prueba_hasta, c.contrato_hasta FROM horario_fichas f
      JOIN empleados e ON LOWER(TRIM(e.nombre)) = LOWER(TRIM(f.empleado))
      LEFT JOIN personal_contratos c ON LOWER(TRIM(c.empleado)) = LOWER(TRIM(f.empleado))
      WHERE f.activo = 1 AND f.horas_contrato > 0 ORDER BY e.nombre`)).filter((g) => suyo(g.centro));
  const ficha = (n) => `/persona.html?nombre=${encodeURIComponent(n)}`;
  const dentro = gente.filter((g) => !(g.baja && g.baja < hoy));
  const sinAlta = (g) => !g.alta || g.alta === '2000-01-01';
  const faltan = dentro.filter((g) => !g.tipo || sinAlta(g));
  if (faltan.length) {
    res.push({
      clave: 'contratos-datos', area: 'contratos', desde: DESDE, limite: hoy <= '2027-01-15' ? '2027-01-15' : sumar(hoy, 7), titulo: 'Completar los contratos en las fichas',
      texto: 'Con el tipo de contrato y las fechas, la app te avisa antes de que acabe una prueba o un contrato.', total: dentro.length, hechas: dentro.length - faltan.length, cuenta: 'están completos', orientativa: true,
      fichas: faltan.map((g) => ({ nombre: g.nombre, falta: [!g.tipo && 'tipo de contrato', sinAlta(g) && 'fecha de alta'].filter(Boolean).join(' y '), url: ficha(g.nombre) })),
    });
  }
  for (const g of dentro) {
    const n = g.nombre;
    const quien = { area: 'contratos', url: ficha(n), url_texto: 'Ver su ficha', manual: true };
    if (g.prueba_hasta && g.prueba_hasta >= hoy) {
      res.push({ ...quien, clave: `prueba-${norm(n)}-${g.prueba_hasta}`, desde: sumar(g.prueba_hasta, -21), limite: g.prueba_hasta, avisar_dias: [15, 5, 1], boton: 'Ya lo he decidido',
        titulo: `${n} acaba el período de prueba`, texto: 'Decide si sigue. Después de ese día, terminar el contrato ya es un despido.' });
    }
    if (g.tipo === 'temporal' && g.contrato_hasta) {
      const corta = !sinAlta(g) && entre(g.alta, g.contrato_hasta) < 365;
      res.push({ ...quien, clave: `contrato-${norm(n)}-${g.contrato_hasta}`, desde: sumar(g.contrato_hasta, -45), limite: sumar(g.contrato_hasta, -15), avisar_dias: [15, 5, 1, -10], boton: 'Ya está decidido',
        titulo: `A ${n} se le acaba el contrato el ${larga(g.contrato_hasta)}`,
        texto: `Renueva, haz indefinido o avísale con 15 días${corta ? '' : ' (obligatorio si el contrato dura más de un año)'}. Si sigue viniendo sin nada firmado, pasa a indefinido.` });
    }
    if (!sinAlta(g) && g.alta >= sumar(hoy, -30) && g.alta <= sumar(hoy, 30) && g.alta >= '2026-12-01') {
      const futuro = g.alta > hoy;
      res.push({ ...quien, clave: `alta-${norm(n)}-${g.alta}`, desde: sumar(g.alta, -30), limite: futuro ? sumar(g.alta, -1) : sumar(g.alta, 30), boton: 'Está todo',
        titulo: futuro ? `${n} empieza el ${larga(g.alta)}` : `Alta de ${n}: comprueba que está todo`,
        pasos: ['Contrato y condiciones por escrito, antes de empezar', 'Alta en la Seguridad Social, antes de empezar', 'Formación de prevención y de higiene alimentaria', 'PIN, avisos en el móvil y las dos guías de la app'].map((texto) => ({ texto, hecho: null })) });
    }
    if (g.baja && g.baja >= hoy) {
      res.push({ ...quien, clave: `salida-${norm(n)}-${g.baja}`, desde: sumar(g.baja, -30), limite: g.baja, boton: 'Está todo', titulo: `${n} se va el ${larga(g.baja)}`,
        pasos: ['Avisar a la asesoría y pedir el finiquito', 'Contar las vacaciones y las horas de bolsa que le queden', 'Recoger llaves y uniforme'].map((texto) => ({ texto, hecho: null })) });
    }
  }
  return res;
}

function papeles(hoy) {
  const res = [];
  const anio = Number(hoy.slice(0, 4));
  const SUBIDA = { 2027: '4 %', 2028: '3 %' };
  for (const a of [anio, anio + 1].filter((x) => x >= 2027)) {
    const uno = (x) => res.push({ area: 'papeles', manual: true, boton: 'Hecho', ...x });
    uno({ clave: `calendario-laboral-${a}`, desde: `${a}-01-08`, limite: `${a}-02-19`, titulo: `Colgar el calendario laboral de ${a}`,
      texto: 'El convenio de Cataluña lo pide en cada local antes del 20 de febrero. Pídeselo a la asesoría. En Madrid manda otro convenio: pregúntales la fecha.' });
    uno({ clave: `subida-convenio-${a}`, desde: `${a}-01-08`, limite: `${a}-01-25`, titulo: 'Subida del convenio en la nómina de enero', orientativa: true,
      texto: `${SUBIDA[a] ? `En Cataluña toca un ${SUBIDA[a]} desde el 1 de enero. ` : ''}Comprueba con la asesoría que ya va en la nómina.` });
    uno({ clave: `prevencion-${a}`, desde: `${a}-02-01`, limite: `${a}-02-28`, titulo: 'Prevención de riesgos al día', orientativa: true,
      texto: 'Que todo el equipo tenga su formación, que la evaluación de riesgos esté hecha en cada local y que se haya ofrecido la revisión médica.' });
    uno({ clave: `registro-salarios-${a - 1}`, desde: `${a}-03-01`, limite: `${a}-03-31`, titulo: `Registro de salarios de ${a - 1}`, orientativa: true,
      texto: 'Es obligatorio cada año, tenga la empresa el tamaño que tenga. Lo prepara la asesoría: pídeselo y guárdalo.' });
    uno({ clave: `paga-verano-${a}`, area: 'nominas', desde: `${a}-06-25`, limite: `${a}-07-10`, titulo: 'Paga extra de verano', texto: 'En Cataluña se paga el 10 de julio. En Madrid, mira la fecha de su convenio.', boton: 'Pagada' });
    uno({ clave: `paga-navidad-${a}`, area: 'nominas', desde: `${a}-12-07`, limite: `${a}-12-22`, titulo: 'Paga extra de Navidad', texto: 'En Cataluña se paga el 22 de diciembre. En Madrid, mira la fecha de su convenio.', boton: 'Pagada' });
    if (a > 2027) uno({ clave: `vacaciones-${a}`, area: 'equipo', desde: `${a - 1}-11-01`, limite: `${a - 1}-12-31`, titulo: `Abrir y cerrar las vacaciones de ${a}`, texto: 'El equipo podrá elegir desde el 1 de noviembre. La app les avisa.' });
  }
  res.push({ clave: 'protocolos', area: 'papeles', manual: true, boton: 'Los tenemos', desde: '2027-04-01', limite: '2027-04-30', titulo: 'Protocolo de acoso y desconexión digital', orientativa: true,
    texto: 'Los dos son obligatorios en cualquier empresa. Pregunta a la asesoría si los tenéis y dónde están.' });
  return res;
}

async function nominas(db, hoy, ahora, suyo) {
  const res = [];
  const mes = hoy.slice(0, 7);
  const anterior = sumar(`${mes}-01`, -1).slice(0, 7);
  for (const m of [anterior, mes].filter((x) => x >= '2026-12')) {
    const siguiente = sumar(`${m}-28`, 7).slice(0, 7);
    const p = { clave: `nominas-${m}`, area: 'nominas', desde: `${m}-25`, limite: `${siguiente}-03`, orientativa: true, manual: true, boton: 'Ya las he mandado', url: `/nominas.html?mes=${m}`, url_texto: 'Ver las horas',
      titulo: `Horas de ${MESES[Number(m.slice(5)) - 1]} para la asesoría`, texto: 'Arregla lo que no cuadre y mándalas.' };
    if (p.desde <= hoy) {
      const fin = sumar(`${siguiente}-01`, -1);
      const raros = (await seguro('días que no cuadran', () => diasPorRevisar(db, { desde: `${m}-01`, hasta: hoy < fin ? hoy : fin, ahora }), [])).filter((d) => suyo(d.centro)).length;
      const dudosos = (await seguro('fichajes por aprobar', () => filas(db, 'SELECT centro FROM fichajes WHERE por_aprobar = 1 AND COALESCE(corregido, 0) = 0 AND fecha LIKE ?', [`${m}-%`]), [])).filter((d) => suyo(d.centro)).length;
      p.pasos = [
        { texto: 'Días que no cuadran con el horario', hecho: !raros, detalle: raros ? cuantos(raros, 'día', 'días') : '', url: `/nominas.html?mes=${m}`, boton: 'Mirar' },
        { texto: 'Fichajes sin conexión por aprobar', hecho: !dudosos, detalle: dudosos ? String(dudosos) : '', url: '/hoy.html', boton: 'Aprobar' },
        { texto: 'Mandar las horas a la asesoría', hecho: false },
      ];
    }
    res.push(p);
  }
  return res;
}

/** Todo lo pendiente, en tres montones: lo que toca ahora, lo siguiente y el resto del año. */
export async function verPersonal(db, ahora = Date.now(), { locales = [] } = {}) {
  await prepararPersonal(db);
  const hoy = fechaMadrid(ahora);
  const mios = new Set(locales.map(norm));
  const suyo = (c) => !mios.size || !String(c || '').trim() || mios.has(norm(c));
  const centros = (await centrosConHorario(db)).filter(suyo);
  const marcas = new Map((await filas(db, 'SELECT * FROM personal_procesos')).map((m) => [m.clave, m]));
  const todos = [
    ...await seguro('equipo', () => deVacacionesYHoras(db, centros, hoy, ahora), []),
    ...await seguro('contratos', () => deContratos(db, hoy, suyo), []),
    ...papeles(hoy),
    ...await seguro('nóminas', () => nominas(db, hoy, ahora, suyo), []),
  ];
  // La misma clave una vez: manda la que lleva los datos (las vacaciones ya abiertas, no su recordatorio).
  const vistos = new Set();
  const pendientes = todos.filter((p) => !p.acabado && !vistos.has(p.clave) && vistos.add(p.clave)).map((p) => {
    const limite = marcas.get(p.clave)?.limite || p.limite;
    return { ...p, limite, ...(limite !== p.limite ? { desde: p.desde < limite ? p.desde : limite, orientativa: false, cambiada: true } : {}), quedan: entre(hoy, limite), vencido: limite < hoy };
  }).filter((p) => !marcas.get(p.clave)?.hecho_en).sort((a, b) => a.limite.localeCompare(b.limite) || a.titulo.localeCompare(b.titulo, 'es'));
  const ahoraToca = pendientes.filter((p) => p.desde <= hoy);
  const despues = pendientes.filter((p) => p.desde > hoy);
  return {
    hoy, ahora: ahoraToca, siguiente: despues.filter((p) => p.quedan <= 75), anio: despues.filter((p) => p.quedan > 75 && p.quedan <= 400),
    hechos: [...marcas.values()].filter((m) => Number(m.hecho_en) > ahora - 60 * DIA).sort((a, b) => b.hecho_en - a.hecho_en)
      .map((m) => ({ clave: m.clave, titulo: m.titulo || m.clave, dia: fechaMadrid(Number(m.hecho_en)) })),
  };
}

/** Gerencia: darlo por hecho, deshacerlo o cambiarle la fecha. */
export async function cambiarProceso(db, b, req, ahora = Date.now()) {
  await prepararPersonal(db);
  const clave = String(b.clave || '').trim();
  if (!clave || clave.length > 200) return [400, { error: 'Falta qué proceso.' }];
  const antes = (await filas(db, 'SELECT * FROM personal_procesos WHERE clave = ?', [clave]))[0];
  const visto = await verPersonal(db, ahora);
  const p = [...visto.ahora, ...visto.siguiente, ...visto.anio].find((x) => x.clave === clave);
  if (!p && !antes) return [404, { error: 'Eso ya no está pendiente. Actualiza la página.' }];
  let hecho = antes?.hecho_en ?? null;
  let limite = antes?.limite || '';
  if (b.accion === 'hecho') {
    if (!p?.manual) return [400, { error: 'Eso se cierra solo cuando no falta nada.' }];
    hecho = ahora;
  } else if (b.accion === 'deshacer') hecho = null;
  else if (b.accion === 'fecha') {
    if (b.limite && !esFecha(b.limite)) return [400, { error: 'Fecha no válida.' }];
    limite = b.limite || '';
  } else return [400, { error: 'Acción desconocida' }];
  await db.execute({
    sql: `INSERT INTO personal_procesos (clave, hecho_en, limite, titulo) VALUES (?, ?, ?, ?)
          ON CONFLICT(clave) DO UPDATE SET hecho_en = excluded.hecho_en, limite = excluded.limite, titulo = excluded.titulo`,
    args: [clave, hecho, limite, p?.titulo || antes?.titulo || ''],
  });
  await auditar(db, req || { headers: {} }, { tipo_evento: 'PERSONAL_PROCESO', entidad: 'personal', entidad_id: clave, payload: { accion: b.accion, limite } });
  return [200, { ok: true }];
}

