/**
 * Registro de jornada por persona y periodo (art. 34.9 ET).
 *
 * Es el documento que se enseña si lo pide Inspección, un juzgado o la propia
 * persona (lo descarga gerencia; el empleado no se lo baja él mismo): cada día, la hora de entrada y salida, los descansos y el total, y
 * cada cambio posterior (añadido, modificado, borrado o cerrado por gerencia):
 * qué había, qué quedó, cuándo y quién. Sale de la auditoría. El motivo de cada
 * corrección no sale: suele ser personal y no hace falta para el registro.
 *
 * La huella (SHA-256 de los datos) permite comprobar más adelante que un PDF
 * no se ha tocado: se vuelve a generar del mismo periodo y debe coincidir.
 */
import { createHash } from 'node:crypto';
import { msDeMadrid, fechaMadrid } from './_reloj.js';
import { auditar, estaPorAprobar } from './_tareas-lib.js';

const HORA = 3600_000;
const DIA = 24 * HORA;
const TURNO_MAX_MS = 16 * HORA;
export const MAX_DIAS_REGISTRO = 366;

const utc = (f) => { const [y, m, d] = f.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const sumarDias = (f, n) => new Date(utc(f) + n * DIA).toISOString().slice(0, 10);
const horaMadrid = (ms) => new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
const QUIEN = { ADMIN: 'Gerencia', ENCARGADO: 'Encargado', TELEGRAM: 'Gerencia (Telegram)' };

let preparada = null;
export async function prepararRegistro(db) {
  if (preparada === db) return;
  preparada = db;
  try { await db.execute("ALTER TABLE solicitudes ADD COLUMN resuelto_por TEXT NOT NULL DEFAULT ''"); } catch { /* ya existe */ }
}

/**
 * Las correcciones aprobadas antes de este arreglo guardaban la hora como si
 * fuera UTC (el servidor está en UTC): una salida a las 18:00 contaba como las
 * 19:00, o las 20:00 en verano. Se reconocen porque su marca de tiempo es
 * exactamente la fecha y hora escritas leídas en UTC. Solo se tocan esas; se
 * hace una vez y queda en la auditoría qué se cambió.
 */
export async function repararHorasCorregidas(db) {
  const hecho = await db.execute("SELECT valor FROM horario_config WHERE clave = 'reparado_tz_correcciones'");
  if (hecho.rows.length) return { reparados: 0 };
  const filas = (await db.execute('SELECT id, empleado, tipo, fecha, hora, timestamp, centro FROM fichajes WHERE corregido = 1')).rows;
  const cambios = [];
  for (const f of filas) {
    const [h, m, s = '0'] = String(f.hora).split(':');
    const [y, mo, d] = String(f.fecha).split('-').map(Number);
    const comoUtc = Date.UTC(y, mo - 1, d, Number(h), Number(m), Number(s));
    if (Number(f.timestamp) !== comoUtc) continue;
    const bueno = msDeMadrid(f.fecha, f.hora) + Number(s) * 1000;
    if (bueno === comoUtc) continue;
    await db.execute({ sql: 'UPDATE fichajes SET timestamp = ? WHERE id = ?', args: [bueno, f.id] });
    cambios.push({ id: Number(f.id), empleado: f.empleado, tipo: f.tipo, fecha: f.fecha, hora: f.hora, antes: comoUtc, despues: bueno });
  }
  await db.execute({
    sql: "INSERT INTO horario_config (clave, valor) VALUES ('reparado_tz_correcciones', ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor",
    args: [String(cambios.length)],
  });
  if (cambios.length) {
    await auditar(db, { headers: {} }, {
      tipo_evento: 'FICHAJES_REPARADOS', entidad: 'fichajes', empleado: 'SISTEMA',
      payload: { motivo: 'Correcciones guardadas en hora UTC en vez de hora de Madrid', cambios },
    });
  }
  return { reparados: cambios.length };
}

const salidaDe = (x) => x.salida == null ? ''
  : horaMadrid(x.salida) + (x.entrada != null && fechaMadrid(x.salida) !== fechaMadrid(x.entrada) ? ' (+1)' : '');
const minutosDe = (x) => x.entrada != null && x.salida != null
  ? Math.max(0, Math.round((x.salida - x.entrada) / 60000 - x.descansoMin)) : 0;

/** Empareja los fichajes de UNA persona (en orden) en tramos entrada-salida con sus descansos. */
function tramosDe(filas) {
  const tramos = [];
  let t = null;
  const marcas = (e) => ({ corregido: e.corregido, sinConexion: e.sinConexion, porAprobar: e.porAprobar, ids: [e.id] });
  const sumar = (e) => { t.corregido ||= e.corregido; t.sinConexion ||= e.sinConexion; t.porAprobar ||= e.porAprobar; t.ids.push(e.id); };
  const descansar = (hasta) => {
    t.descansoMin += (hasta - t.descanso) / 60000;
    t.descansos.push(`${horaMadrid(t.descanso)}-${horaMadrid(hasta)}`);
    t.descanso = null;
  };
  const cerrar = (salida) => {
    if (!t) return;
    if (salida) { t.salida = salida.ts; sumar(salida); if (t.descanso != null) descansar(salida.ts); }
    tramos.push(t);
    t = null;
  };
  for (const f of filas) {
    const e = {
      id: Number(f.id), tipo: f.tipo, ts: Number(f.timestamp), centro: f.centro,
      corregido: Number(f.corregido) === 1, sinConexion: Number(f.sin_conexion) === 1, porAprobar: estaPorAprobar(f),
    };
    if (t && e.ts - t.entrada > TURNO_MAX_MS) cerrar(null);
    if (e.tipo === 'entrada') { cerrar(null); t = { entrada: e.ts, salida: null, descansoMin: 0, descansos: [], descanso: null, centro: e.centro, ...marcas(e) }; }
    else if (e.tipo === 'salida') {
      if (t) cerrar(e);
      else tramos.push({ entrada: null, salida: e.ts, descansoMin: 0, descansos: [], centro: e.centro, ...marcas(e) });
    } else if (e.tipo === 'inicio_descanso' && t) { t.descanso = e.ts; sumar(e); }
    else if (e.tipo === 'fin_descanso' && t && t.descanso != null) { sumar(e); descansar(e.ts); }
  }
  cerrar(null);
  return tramos;
}

// ── cambios ─────────────────────────────────────────────────────────────────
const EVENTOS_DE_CAMBIO = ['CORRECCION_APLICADA', 'TURNO_CERRADO_A_MANO', 'FICHAJE_BORRADO', 'FICHAJE_APROBADO', 'FICHAJES_REPARADOS', 'EMPLEADO_FUSIONADO'];
const norm = (s) => String(s || '').trim().toLowerCase();
const minuto = (f) => f ? `${f.fecha} ${String(f.hora).slice(0, 5)}` : '';
const instante = (ms) => `${fechaMadrid(ms)} ${horaMadrid(ms)}`;
/** El día de la jornada: una salida de madrugada es del día anterior (el bar corta a las 7:00). */
const diaDe = (tipo, momento) => {
  const [fecha, hora = ''] = momento.split(' ');
  return (tipo === 'salida' || tipo === 'fin_descanso') && hora && hora < '07:00' ? sumarDias(fecha, -1) : fecha;
};

/** Si la tabla aún no existe no hay nada que contar; cualquier otro fallo no se puede callar en un registro legal. */
async function filasSiHay(db, consulta) {
  try { return (await db.execute(consulta)).rows; }
  catch (e) { if (/no such table/i.test(String(e?.message))) return []; throw e; }
}

/** Todo lo que se ha tocado después de fichar, de todo el mundo, entre dos fechas. */
async function cambiosDelRegistro(db, { desde, hasta }) {
  const eventos = (await filasSiHay(db, {
    sql: `SELECT tipo_evento, entidad_id, empleado, centro, ts_servidor, payload FROM evento_auditoria
          WHERE tipo_evento IN (${EVENTOS_DE_CAMBIO.map(() => '?').join(',')}) ORDER BY ts_servidor, id`,
    args: EVENTOS_DE_CAMBIO,
  })).map((e) => {
    let p = {};
    try { p = JSON.parse(e.payload || '{}'); } catch { /* sin detalle */ }
    return { ...e, p, ts: Number(e.ts_servidor) };
  });
  // Dos nombres unidos después: lo de antes pertenece al nombre bueno.
  const fusiones = eventos.filter((e) => e.tipo_evento === 'EMPLEADO_FUSIONADO');
  const deQuien = (nombre, ts) => fusiones.reduce((n, f) => (f.ts >= ts && norm(n) === norm(f.p.origen) ? f.p.destino : n), String(nombre || '').trim());

  const cambios = [];
  const anotar = ({ empleado, centro = '', fichaje, accion, antes = '', despues = '', cuando, quien }) => {
    const momentos = [antes, despues].filter(Boolean);
    const dias = momentos.map((m) => diaDe(fichaje, m));
    if (!dias.some((d) => d >= desde && d <= hasta)) return;
    cambios.push({ empleado, centro, fecha: dias[0], fichaje: String(fichaje || '').replace(/_/g, ' '), accion, antes, despues, cuando, quien });
  };
  const auditadas = new Set();
  for (const e of eventos) {
    const { p, ts } = e;
    const cuenta = p.hecho_por;
    if (e.tipo_evento === 'CORRECCION_APLICADA') {
      auditadas.add(Number(p.solicitud));
      const f = p.antes || p.despues;
      if (!f) continue;
      anotar({
        empleado: deQuien(e.empleado, ts), centro: f.centro || e.centro, fichaje: f.tipo,
        accion: !p.antes ? 'añadido' : !p.despues ? 'borrado' : 'modificado',
        antes: minuto(p.antes), despues: minuto(p.despues), cuando: ts,
        quien: `${cuenta || QUIEN[p.por] || p.por || 'Gerencia'} (lo pidió la persona)`,
      });
    } else if (e.tipo_evento === 'TURNO_CERRADO_A_MANO') {
      anotar({
        empleado: deQuien(e.empleado, ts), centro: e.centro, fichaje: 'salida', accion: 'cerrado por gerencia',
        despues: String(p.salida || '').slice(0, 16), cuando: ts, quien: cuenta || 'Gerencia',
      });
    } else if (e.tipo_evento === 'FICHAJE_BORRADO' && p.fila) {
      anotar({
        empleado: deQuien(p.fila.empleado, ts), centro: p.fila.centro, fichaje: p.fila.tipo, accion: 'borrado',
        antes: minuto(p.fila), cuando: ts,
        quien: cuenta || (p.por === 'deshacer' ? 'La propia persona (deshacer)' : 'Gerencia'),
      });
    } else if (e.tipo_evento === 'FICHAJE_APROBADO' && p.fila) {
      anotar({
        empleado: deQuien(p.fila.empleado, ts), centro: p.fila.centro, fichaje: p.fila.tipo, accion: 'aprobado (fichado sin conexión)',
        antes: minuto(p.fila), despues: minuto(p.fila), cuando: ts, quien: cuenta || (p.por === 'encargado' ? 'Encargado' : 'Gerencia'),
      });
    } else if (e.tipo_evento === 'FICHAJES_REPARADOS') {
      for (const c of p.cambios || []) {
        anotar({
          empleado: deQuien(c.empleado, ts), fichaje: c.tipo, accion: 'reparado (zona horaria)',
          antes: instante(c.antes), despues: instante(c.despues), cuando: ts, quien: 'La app (reparación automática)',
        });
      }
    }
  }
  // Correcciones aprobadas antes de que se guardara el detalle en la auditoría.
  const sinDetalle = await filasSiHay(db, "SELECT * FROM solicitudes WHERE estado = 'aprobada'");
  for (const c of sinDetalle) {
    if (auditadas.has(Number(c.id))) continue;
    const de = (hora) => (hora ? `${c.fecha} ${String(hora).slice(0, 5)}` : '');
    const antes = c.tipo_solicitud === 'crear' ? '' : de(c.hora_original);
    const despues = c.tipo_solicitud === 'eliminar' ? '' : de(c.hora_propuesta);
    anotar({
      empleado: String(c.empleado).trim(), centro: c.centro, fichaje: c.tipo_fichaje,
      accion: { crear: 'añadido', eliminar: 'borrado' }[c.tipo_solicitud] || 'modificado',
      // Sin hora guardada queda al menos el día.
      antes: antes || (despues ? '' : c.fecha), despues, cuando: Number(c.resuelto_en || 0),
      quien: `${QUIEN[c.resuelto_por] || c.resuelto_por || 'Gerencia'} (lo pidió la persona)`,
    });
  }
  return cambios.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.cuando - b.cuando);
}

/** Los días de [desde, hasta] a partir de los fichajes de UNA persona, en orden. */
export function diasDeJornada(eventos, desde, hasta) {
  const ini = msDeMadrid(desde, '00:00');
  const fin = msDeMadrid(sumarDias(hasta, 1), '00:00');
  const porDia = new Map();
  for (const x of tramosDe(eventos.filter((e) => Number(e.timestamp) >= ini - TURNO_MAX_MS && Number(e.timestamp) < fin + TURNO_MAX_MS))) {
    const base = x.entrada ?? x.salida;
    if (base < ini || base >= fin) continue;
    const fecha = fechaMadrid(base);
    const minutos = minutosDe(x);
    if (!porDia.has(fecha)) porDia.set(fecha, { fecha, tramos: [], minutos: 0, minutos_por_aprobar: 0, corregido: false, sin_cerrar: false });
    const d = porDia.get(fecha);
    d.tramos.push({ entrada: x.entrada == null ? '' : horaMadrid(x.entrada), salida: salidaDe(x), descanso_min: Math.round(x.descansoMin), minutos, centro: x.centro || '', ...(x.porAprobar ? { por_aprobar: true } : {}) });
    // Sin conexión y sin aprobar todavía: sale en el registro, pero apartado del total.
    if (x.porAprobar) d.minutos_por_aprobar += minutos; else d.minutos += minutos;
    d.corregido ||= x.corregido;
    d.sin_cerrar ||= x.entrada == null || x.salida == null;
  }
  return [...porDia.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));
}

/** Días, tramos y correcciones de una persona entre dos fechas (inclusive). */
export async function registroDeJornada(db, { empleado, desde, hasta }) {
  const ini = msDeMadrid(desde, '00:00');
  const fin = msDeMadrid(sumarDias(hasta, 1), '00:00');
  const emp = (await db.execute({ sql: 'SELECT nombre, centro FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', args: [empleado] })).rows[0];
  const nombre = emp?.nombre || empleado;
  const eventos = (await db.execute({
    sql: `SELECT * FROM fichajes
          WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND timestamp >= ? AND timestamp < ? ORDER BY timestamp`,
    args: [empleado, ini - TURNO_MAX_MS, fin + TURNO_MAX_MS],
  })).rows;
  const dias = diasDeJornada(eventos, desde, hasta);

  let filasCorr = [];
  try {
    filasCorr = (await db.execute({
    sql: `SELECT fecha, tipo_solicitud, tipo_fichaje, hora_original, hora_propuesta, estado, resuelto_en, resuelto_por
          FROM solicitudes WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha <= ? AND estado = 'aprobada'
          ORDER BY fecha, resuelto_en`,
    args: [empleado, desde, hasta],
    })).rows;
  } catch { /* sin tabla de correcciones todavía */ }
  const correcciones = filasCorr.map((c) => ({
    fecha: c.fecha, que: c.tipo_solicitud, fichaje: String(c.tipo_fichaje).replace(/_/g, ' '),
    antes: String(c.hora_original || '').slice(0, 5), despues: String(c.hora_propuesta || '').slice(0, 5),
    aprobada_el: c.resuelto_en ? fechaMadrid(Number(c.resuelto_en)) : '',
    resuelto_por: QUIEN[c.resuelto_por] || (c.resuelto_por ? c.resuelto_por : 'Gerencia'),
  }));

  const total_min = dias.reduce((n, d) => n + d.minutos, 0);
  const por_aprobar_min = dias.reduce((n, d) => n + d.minutos_por_aprobar, 0);
  const cambios = (await cambiosDelRegistro(db, { desde, hasta })).filter((c) => norm(c.empleado) === norm(nombre));
  const datos = { empleado: nombre, centro: emp?.centro || '', desde, hasta, dias, total_min, por_aprobar_min, correcciones, cambios };
  const huella = createHash('sha256').update(JSON.stringify(datos)).digest('hex');
  return { ...datos, huella };
}

const hm = (min) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, '0')}`;
const fechaLarga = (f) => {
  const [y, m, d] = f.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('es-ES', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
};

const cuandoTxt = (ms) => new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', dateStyle: 'short', timeStyle: 'short' }).format(ms);

/** PDF A4 del registro. Fuente estándar (los acentos del castellano caben en WinAnsi). */
export async function pdfRegistro(reg, { generado = Date.now() } = {}) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.setTitle(`Registro de jornada ${reg.empleado} ${reg.desde} a ${reg.hasta}`);
  doc.setCreator('Fichajes Corte de Manga');
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const negrita = await doc.embedFont(StandardFonts.HelveticaBold);
  const gris = rgb(0.42, 0.45, 0.5);
  const [W, H, M] = [595.28, 841.89, 48];
  let pag, y;
  const limpio = (s) => String(s ?? '').replace(/[^\x20-\x7E -ÿ–—·]/g, '');
  const texto = (s, x, opts = {}) => pag.drawText(limpio(s), { x, y, size: opts.size || 9, font: opts.font || normal, color: opts.color });
  const nuevaPagina = () => {
    pag = doc.addPage([W, H]);
    y = H - M;
    texto('Registro de jornada', M, { size: 16, font: negrita });
    y -= 18;
    texto(`${reg.empleado}${reg.centro ? ' · ' + reg.centro : ''} · del ${reg.desde} al ${reg.hasta}`, M, { size: 10 });
    y -= 22;
    const cols = [['Fecha', M], ['Entrada', M + 120], ['Salida', M + 185], ['Descanso', M + 265], ['Horas', M + 330], ['Nota', M + 380]];
    for (const [t, x] of cols) texto(t, x, { font: negrita, color: gris });
    y -= 6;
    pag.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: gris });
    y -= 13;
  };
  const sitio = (n = 14) => { if (y < M + n + 30) nuevaPagina(); };
  nuevaPagina();
  if (!reg.dias.length) { texto('Sin fichajes en este periodo.', M, { color: gris }); y -= 14; }
  for (const d of reg.dias) {
    d.tramos.forEach((t, i) => {
      sitio();
      if (i === 0) texto(fechaLarga(d.fecha), M);
      texto(t.entrada || '—', M + 120);
      texto(t.salida || '—', M + 185);
      texto(t.descanso_min ? `${t.descanso_min} min` : '', M + 265);
      texto(t.minutos ? hm(t.minutos) : '', M + 330);
      const nota = [d.corregido && i === 0 ? 'corregido' : '', !t.entrada || !t.salida ? 'sin cerrar' : '', t.por_aprobar ? 'sin conexión, por aprobar' : ''].filter(Boolean).join(', ');
      if (nota) texto(nota, M + 380, { color: gris });
      y -= 13;
    });
  }
  sitio(20);
  y -= 4;
  pag.drawLine({ start: { x: M, y: y + 9 }, end: { x: W - M, y: y + 9 }, thickness: 0.5, color: gris });
  texto(`Total: ${hm(reg.total_min)} h en ${reg.dias.length} ${reg.dias.length === 1 ? 'día' : 'días'}`
    + (reg.por_aprobar_min ? ` · ${hm(reg.por_aprobar_min)} h por aprobar, no sumadas` : ''), M, { font: negrita });
  y -= 24;

  if (reg.cambios.length) {
    sitio(45);
    texto('Cambios en el registro', M, { font: negrita, size: 11 });
    y -= 15;
    for (const c of reg.cambios) {
      sitio(26);
      texto(`${c.fecha} · ${c.fichaje}: ${c.accion} · antes: ${c.antes || 'nada'} · ahora: ${c.despues || 'nada'}`, M);
      y -= 11;
      texto(`${c.cuando ? cuandoTxt(c.cuando) : 'sin fecha'} · ${c.quien}`, M + 12, { size: 8, color: gris });
      y -= 13;
    }
    y -= 10;
  }

  sitio(70);
  y -= 26;
  for (const [t, x] of [['Firma de la empresa', M], ['Firma de la persona trabajadora', M + 260]]) {
    pag.drawLine({ start: { x, y: y + 12 }, end: { x: x + 200, y: y + 12 }, thickness: 0.5, color: gris });
    texto(t, x, { size: 8, color: gris });
  }
  y -= 26;
  texto(`Generado el ${cuandoTxt(generado)} desde los fichajes guardados. Horas en hora de Madrid.`, M, { size: 8, color: gris });
  y -= 11;
  texto(`Huella SHA-256: ${reg.huella}`, M, { size: 7, color: gris });
  y -= 11;
  texto('Si se vuelve a generar el mismo periodo con los mismos datos, la huella coincide.', M, { size: 8, color: gris });
  const paginas = doc.getPages();
  paginas.forEach((p, i) => p.drawText(`${i + 1} / ${paginas.length}`, { x: W - M - 30, y: 24, size: 8, font: normal, color: gris }));
  return doc.save();
}

// ── exportación completa (CSV para Excel en español) ────────────────────────
/** Un campo del CSV. Lo que empiece como una fórmula lleva apóstrofo: Excel no lo ejecuta. */
export function campoCsv(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const filaCsv = (campos) => campos.map(campoCsv).join(';');
const diaEs = (f) => f.split('-').reverse().join('/');
const exactoEs = (ms) => new Intl.DateTimeFormat('es-ES', {
  timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
}).format(ms).replace(',', '');

/**
 * El registro de toda la plantilla (o de un local) de un mes como mucho: la pantalla pide los meses de
 * uno en uno y los une, para no pasar del tiempo ni del tamaño de respuesta de Vercel.
 * → { cabecera, filas, cabecera_cambios, cambios } (líneas de CSV sin salto).
 */
export async function exportarRegistro(db, { desde, hasta, centro = '' }) {
  const fecha = /^\d{4}-\d{2}-\d{2}$/;
  if (!fecha.test(desde || '') || !fecha.test(hasta || '') || desde > hasta) throw new Error('Fechas no válidas (AAAA-MM-DD).');
  if ((utc(hasta) - utc(desde)) / DIA >= 31) throw new Error('Cada trozo es de un mes como mucho.');
  const ini = msDeMadrid(desde, '00:00');
  const fin = msDeMadrid(sumarDias(hasta, 1), '00:00');
  const local = norm(centro);

  const empleados = new Map((await db.execute('SELECT nombre, centro FROM empleados')).rows.map((e) => [norm(e.nombre), e]));
  const filas = (await filasSiHay(db, {
    sql: 'SELECT * FROM fichajes WHERE timestamp >= ? AND timestamp < ? ORDER BY timestamp',
    args: [ini - TURNO_MAX_MS, fin + TURNO_MAX_MS],
  }));
  const porPersona = new Map();
  for (const f of filas) {
    const k = norm(f.empleado);
    if (!porPersona.has(k)) porPersona.set(k, []);
    porPersona.get(k).push(f);
  }
  const cerrados = new Set((await filasSiHay(db, "SELECT entidad_id FROM evento_auditoria WHERE tipo_evento = 'TURNO_CERRADO_A_MANO'"))
    .map((e) => Number(e.entidad_id)));
  const manuales = new Set(filas.filter((f) => cerrados.has(Number(f.id)) || String(f.motivo || '').startsWith('Salida añadida por gerencia'))
    .map((f) => Number(f.id)));

  const si = (x) => (x ? 'sí' : '');
  const salida = [];
  for (const [k, suyas] of [...porPersona].sort((a, b) => a[0].localeCompare(b[0], 'es'))) {
    const nombre = empleados.get(k)?.nombre || String(suyas[0].empleado).trim();
    for (const x of tramosDe(suyas)) {
      const base = x.entrada ?? x.salida;
      const suLocal = x.centro || empleados.get(k)?.centro || '';
      if (base < ini || base >= fin || (local && norm(suLocal) !== local)) continue;
      const min = minutosDe(x);
      salida.push(filaCsv([
        nombre, suLocal, diaEs(fechaMadrid(base)), x.entrada == null ? '' : horaMadrid(x.entrada), salidaDe(x),
        x.descansos.join(', '), Math.round(x.descansoMin),
        x.entrada != null && x.salida != null ? (min / 60).toFixed(2).replace('.', ',') : '',
        si(x.corregido), si(x.sinConexion), si(x.ids.some((id) => manuales.has(id))), si(x.entrada == null || x.salida == null), si(x.porAprobar),
      ]));
    }
  }
  const cambios = (await cambiosDelRegistro(db, { desde, hasta }))
    .map((c) => ({ ...c, centro: c.centro || empleados.get(norm(c.empleado))?.centro || '' }))
    .filter((c) => !local || norm(c.centro) === local)
    .map((c) => filaCsv([c.empleado, c.centro, diaEs(c.fecha), c.fichaje, c.accion, c.antes, c.despues, c.cuando ? exactoEs(c.cuando) : '', c.quien]));

  return {
    cabecera: 'Persona;Local;Fecha;Entrada;Salida;Descansos;Minutos de descanso;Horas;Corregido;Sin conexión;Cerrado por gerencia;Sin cerrar;Por aprobar',
    filas: salida,
    cabecera_cambios: 'Persona;Local;Fecha;Fichaje;Qué se hizo;Antes;Ahora;Cuándo;Quién',
    cambios,
  };
}

// ── ausencias ───────────────────────────────────────────────────────────────
/** Borra una ausencia dejando constancia de lo que había (quien la borra: la sesión de `req`). */
export async function borrarAusencia(db, req, id) {
  const fila = (await db.execute({ sql: 'SELECT * FROM horario_ausencias WHERE id = ?', args: [Number(id) || 0] })).rows[0];
  if (!fila) return false;
  await db.execute({ sql: 'DELETE FROM horario_ausencias WHERE id = ?', args: [fila.id] });
  await auditar(db, req, {
    tipo_evento: 'AUSENCIA_BORRADA', entidad: 'horario_ausencias', entidad_id: String(fila.id), empleado: fila.empleado,
    payload: { antes: { ...fila } },
  });
  return true;
}
