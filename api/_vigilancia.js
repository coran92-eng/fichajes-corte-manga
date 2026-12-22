/**
 * Que alguien se entere cuando algo se rompe: fallos del servidor agrupados y contados, un Telegram a
 * gerencia como mucho cada 6 h por origen, y el «latido» de las tareas que nadie mira.
 */
import { getDbClient } from './_db.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import { avisarTelegram, escTelegram } from './_telegram.js';

const CADA_MS = 6 * 3600_000;
const ESPERA_MS = 1500;
const MAX_DISTINTOS = 20;

/** Compara un secreto en tiempo constante (se comparan los resúmenes: no delata ni la longitud). */
export function claveIgual(a, b) {
  const h = (x) => createHash('sha256').update(String(x ?? '')).digest();
  return timingSafeEqual(h(a), h(b));
}

/** Secretos sin configurar que dejan algo parado (para enseñárselos a gerencia). */
export function faltanClaves() {
  const e = process.env;
  return [
    ['CRON_SECRET', true],
    ['TELEGRAM_WEBHOOK_SECRET', !!e.TELEGRAM_BOT_TOKEN],
    ['TELEGRAM_EMPLEADOS_WEBHOOK_SECRET', !!e.TELEGRAM_EMPLEADOS_BOT_TOKEN],
  ].filter(([n, hace]) => hace && !e[n]).map(([n]) => n);
}

// Nada personal ni secreto: fuera direcciones (llevan el token del bot), correos, texto entrecomillado y números.
const limpiar = (error) => String(error?.message ?? error ?? '')
  .split('\n')[0]
  .replace(/https?:\/\/\S+/g, '…')
  .replace(/\S+@\S+/g, '…')
  .replace(/"[^"]*"|'[^']*'|«[^»]*»/g, '…')
  .replace(/\d+/g, 'N')
  .slice(0, 150);

async function apuntar(db, origen, error, ahora, avisar) {
  await db.execute(`CREATE TABLE IF NOT EXISTS fallos_servidor (origen TEXT NOT NULL, mensaje TEXT NOT NULL,
    veces INTEGER NOT NULL, primero INTEGER NOT NULL, ultimo INTEGER NOT NULL, PRIMARY KEY (origen, mensaje))`);
  await db.execute(`CREATE TABLE IF NOT EXISTS fallos_avisos (origen TEXT PRIMARY KEY, veces INTEGER NOT NULL,
    desde INTEGER NOT NULL, avisado_en INTEGER NOT NULL)`);
  let mensaje = limpiar(error);
  const distintos = (await db.execute({ sql: 'SELECT mensaje FROM fallos_servidor WHERE origen = ?', args: [origen] })).rows;
  if (distintos.length >= MAX_DISTINTOS && !distintos.some((f) => f.mensaje === mensaje)) mensaje = '(otros)';
  await db.execute({
    sql: `INSERT INTO fallos_servidor (origen, mensaje, veces, primero, ultimo) VALUES (?, ?, 1, ?, ?)
          ON CONFLICT (origen, mensaje) DO UPDATE SET veces = veces + 1, ultimo = excluded.ultimo`,
    args: [origen, mensaje, ahora, ahora],
  });
  await db.execute({
    sql: `INSERT INTO fallos_avisos (origen, veces, desde, avisado_en) VALUES (?, 1, ?, 0)
          ON CONFLICT (origen) DO UPDATE SET desde = CASE WHEN veces = 0 THEN excluded.desde ELSE desde END, veces = veces + 1`,
    args: [origen, ahora],
  });
  const f = (await db.execute({ sql: 'SELECT veces, desde, avisado_en FROM fallos_avisos WHERE origen = ?', args: [origen] })).rows[0];
  if (ahora - Number(f.avisado_en) < CADA_MS) return;
  // Con varias peticiones fallando a la vez, solo una se lleva el aviso.
  const mio = await db.execute({
    sql: 'UPDATE fallos_avisos SET avisado_en = ?, veces = 0 WHERE origen = ? AND avisado_en = ?',
    args: [ahora, origen, f.avisado_en],
  });
  if (!mio.rowsAffected) return;
  const hora = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' }).format(Number(f.desde));
  await avisar(`⚠️ La app ha dado un fallo en ${escTelegram(origen)}: ${f.veces} ${Number(f.veces) === 1 ? 'vez' : 'veces'} desde las ${hora}.`);
}

/**
 * Guarda un fallo del servidor y avisa a gerencia. `origen` es lo que leerá gerencia («fichar», «el bot
 * del equipo»). No lanza nunca, espera como mucho 1,5 s y los errores 4xx (culpa de quien pide) se ignoran.
 */
export async function registrarFallo(db, origen, error, { ahora = Date.now, avisar = avisarTelegram, espera = ESPERA_MS } = {}) {
  let reloj;
  try {
    const estado = Number(error?.status ?? error?.statusCode);
    if (!db || (estado >= 400 && estado < 500)) return;
    await Promise.race([
      apuntar(db, String(origen).slice(0, 60), error, ahora(), avisar).catch((e) => console.error('No se pudo registrar el fallo:', e)),
      new Promise((r) => { reloj = setTimeout(r, espera); }),
    ]);
  } catch (e) {
    console.error('No se pudo registrar el fallo:', e);
  } finally {
    clearTimeout(reloj);
  }
}

const DDL_LATIDOS = 'CREATE TABLE IF NOT EXISTS latidos (clave TEXT PRIMARY KEY, ts INTEGER NOT NULL)';

/** Última vez que una tarea terminó bien. */
export async function apuntarLatido(db, clave, ts = Date.now()) {
  await db.execute(DDL_LATIDOS);
  await db.execute({ sql: 'INSERT INTO latidos (clave, ts) VALUES (?, ?) ON CONFLICT (clave) DO UPDATE SET ts = excluded.ts', args: [clave, ts] });
}

export async function leerLatido(db, clave) {
  await db.execute(DDL_LATIDOS);
  const r = await db.execute({ sql: 'SELECT ts FROM latidos WHERE clave = ?', args: [clave] });
  return Number(r.rows[0]?.ts || 0);
}

/** Error inesperado de una función: queda en el registro, se avisa a gerencia y el cliente solo ve un mensaje claro. */
export async function responderFallo(res, origen, error) {
  console.error('API Error:', error);
  let db = null;
  try { db = getDbClient(); } catch { /* sin base de datos no hay dónde apuntarlo */ }
  if (db) await registrarFallo(db, origen, error);
  return res.status(500).json({ error: 'Error del servidor. Inténtalo otra vez en un momento.' });
}
