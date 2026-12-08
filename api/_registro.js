/**
 * Registro de jornada por persona y periodo (art. 34.9 ET).
 *
 * Es el documento que se enseña si lo pide Inspección, un juzgado o la propia
 * persona (lo descarga gerencia; el empleado no se lo baja él mismo): cada día, la hora de entrada y salida, los descansos y el total, y
 * qué se corrigió después, cuándo y quién lo aprobó. El motivo de cada
 * corrección no sale: suele ser personal y no hace falta para el registro.
 *
 * La huella (SHA-256 de los datos) permite comprobar más adelante que un PDF
 * no se ha tocado: se vuelve a generar del mismo periodo y debe coincidir.
 */
import { createHash } from 'node:crypto';
import { msDeMadrid, fechaMadrid } from './_reloj.js';
import { auditar } from './_tareas-lib.js';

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

/** Días, tramos y correcciones de una persona entre dos fechas (inclusive). */
export async function registroDeJornada(db, { empleado, desde, hasta }) {
  const ini = msDeMadrid(desde, '00:00');
  const fin = msDeMadrid(sumarDias(hasta, 1), '00:00');
  const emp = (await db.execute({ sql: 'SELECT nombre, centro FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', args: [empleado] })).rows[0];
  const nombre = emp?.nombre || empleado;
  const eventos = (await db.execute({
    sql: `SELECT tipo, timestamp, corregido, centro FROM fichajes
          WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND timestamp >= ? AND timestamp < ? ORDER BY timestamp`,
    args: [empleado, ini - TURNO_MAX_MS, fin + TURNO_MAX_MS],
  })).rows.map((e) => ({ tipo: e.tipo, ts: Number(e.timestamp), corregido: Number(e.corregido) === 1, centro: e.centro }));

  const tramos = [];
  let t = null;
  const cerrar = (salida) => {
    if (!t) return;
    if (salida) { t.salida = salida.ts; t.corregido ||= salida.corregido; }
    if (t.descanso != null && salida) { t.descansoMin += (salida.ts - t.descanso) / 60000; t.descanso = null; }
    tramos.push(t);
    t = null;
  };
  for (const e of eventos) {
    if (t && e.ts - t.entrada > TURNO_MAX_MS) cerrar(null);
    if (e.tipo === 'entrada') { cerrar(null); t = { entrada: e.ts, salida: null, descansoMin: 0, descanso: null, corregido: e.corregido, centro: e.centro }; }
    else if (e.tipo === 'salida') {
      if (t) cerrar(e);
      else tramos.push({ entrada: null, salida: e.ts, descansoMin: 0, corregido: e.corregido, centro: e.centro });
    } else if (e.tipo === 'inicio_descanso' && t) { t.descanso = e.ts; t.corregido ||= e.corregido; }
    else if (e.tipo === 'fin_descanso' && t && t.descanso != null) {
      t.descansoMin += (e.ts - t.descanso) / 60000; t.descanso = null; t.corregido ||= e.corregido;
    }
  }
  cerrar(null);

  const porDia = new Map();
  for (const x of tramos) {
    const base = x.entrada ?? x.salida;
    if (base < ini || base >= fin) continue;
    const fecha = fechaMadrid(base);
    const salidaTxt = x.salida == null ? '' : horaMadrid(x.salida) + (x.entrada != null && fechaMadrid(x.salida) !== fecha ? ' (+1)' : '');
    const minutos = x.entrada != null && x.salida != null ? Math.max(0, Math.round((x.salida - x.entrada) / 60000 - x.descansoMin)) : 0;
    if (!porDia.has(fecha)) porDia.set(fecha, { fecha, tramos: [], minutos: 0, corregido: false, sin_cerrar: false });
    const d = porDia.get(fecha);
    d.tramos.push({ entrada: x.entrada == null ? '' : horaMadrid(x.entrada), salida: salidaTxt, descanso_min: Math.round(x.descansoMin), minutos, centro: x.centro || '' });
    d.minutos += minutos;
    d.corregido ||= x.corregido;
    d.sin_cerrar ||= x.entrada == null || x.salida == null;
  }
  const dias = [...porDia.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));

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
  const datos = { empleado: nombre, centro: emp?.centro || '', desde, hasta, dias, total_min, correcciones };
  const huella = createHash('sha256').update(JSON.stringify(datos)).digest('hex');
  return { ...datos, huella };
}

const hm = (min) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, '0')}`;
const fechaLarga = (f) => {
  const [y, m, d] = f.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('es-ES', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
};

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
      const nota = [d.corregido && i === 0 ? 'corregido' : '', !t.entrada || !t.salida ? 'sin cerrar' : ''].filter(Boolean).join(', ');
      if (nota) texto(nota, M + 380, { color: gris });
      y -= 13;
    });
  }
  sitio(20);
  y -= 4;
  pag.drawLine({ start: { x: M, y: y + 9 }, end: { x: W - M, y: y + 9 }, thickness: 0.5, color: gris });
  texto(`Total: ${hm(reg.total_min)} h en ${reg.dias.length} ${reg.dias.length === 1 ? 'día' : 'días'}`, M, { font: negrita });
  y -= 24;

  if (reg.correcciones.length) {
    sitio(30);
    texto('Correcciones aprobadas', M, { font: negrita, size: 11 });
    y -= 15;
    for (const c of reg.correcciones) {
      sitio();
      const cambio = c.que === 'crear' ? `se añadió la ${c.fichaje} a las ${c.despues}`
        : c.que === 'eliminar' ? `se quitó la ${c.fichaje}${c.antes ? ` de las ${c.antes}` : ''}`
          : `${c.fichaje}: de ${c.antes || '—'} a ${c.despues}`;
      texto(`${c.fecha} · ${cambio} · aprobada el ${c.aprobada_el || '—'} por ${c.resuelto_por}`, M);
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
  const cuando = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', dateStyle: 'short', timeStyle: 'short' }).format(generado);
  texto(`Generado el ${cuando} desde los fichajes guardados. Horas en hora de Madrid.`, M, { size: 8, color: gris });
  y -= 11;
  texto(`Huella SHA-256: ${reg.huella}`, M, { size: 7, color: gris });
  y -= 11;
  texto('Si se vuelve a generar el mismo periodo con los mismos datos, la huella coincide.', M, { size: 8, color: gris });
  const paginas = doc.getPages();
  paginas.forEach((p, i) => p.drawText(`${i + 1} / ${paginas.length}`, { x: W - M - 30, y: 24, size: 8, font: normal, color: gris }));
  return doc.save();
}
