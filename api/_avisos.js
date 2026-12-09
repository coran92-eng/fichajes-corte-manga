/**
 * Avisos a gerencia por gravedad.
 *
 * Antes cada cosa que pasaba en el bar mandaba un Telegram: cada entrada, cada
 * salida, cada tarea hecha… Decenas al día, y lo importante se perdía entre
 * lo demás. Ahora cada aviso dice su nivel:
 *  - momento: necesita una decisión ya. Push al móvil de gerencia; si gerencia
 *    aún no lo tiene dado de alta, por Telegram, para que no se pierda.
 *  - resumen: se guarda y sale en el resumen de la mañana.
 *  - silencio: no avisa (queda en su propio registro: fichajes, tareas…).
 * Con `clave`, el mismo aviso no se repite (el reloj pasa cada pocos minutos).
 */
import { enviarPush as enviarPushReal } from './_push.js';
import { cuentasQueReciben, cuentasQueSiguen } from './_cuentas.js';
import { avisarTelegram as avisarTelegramReal, escTelegram } from './_telegram.js';

/** Nombre con el que se guardan las suscripciones push de gerencia. */
export const GERENCIA = '__gerencia__';

const DDL = [
  `CREATE TABLE IF NOT EXISTS avisos_gerencia (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     creado_en INTEGER NOT NULL,
     nivel TEXT NOT NULL,
     tipo TEXT NOT NULL DEFAULT '',
     centro TEXT NOT NULL DEFAULT '',
     titulo TEXT NOT NULL DEFAULT '',
     texto TEXT NOT NULL DEFAULT '',
     url TEXT NOT NULL DEFAULT '',
     clave TEXT UNIQUE,
     resumido_en INTEGER
   )`,
  'CREATE INDEX IF NOT EXISTS idx_avisos_gerencia_creado ON avisos_gerencia (creado_en)',
  `CREATE TABLE IF NOT EXISTS avisos_hechos (
     clave TEXT PRIMARY KEY,
     creado_en INTEGER NOT NULL
   )`,
];

let preparado = null;
export async function prepararAvisos(db) {
  if (preparado === db) return;
  for (const sql of DDL) await db.execute(sql);
  preparado = db;
}

const dependencias = (deps = {}) => ({
  enviarPush: deps.enviarPush || enviarPushReal,
  avisarTelegram: deps.avisarTelegram || avisarTelegramReal,
  ahora: deps.ahora || Date.now,
});

export async function avisarGerencia(db, aviso, deps = {}) {
  const d = dependencias(deps);
  const nivel = aviso?.nivel || 'resumen';
  if (nivel === 'silencio') return { guardado: false };
  await prepararAvisos(db);
  const r = await db.execute({
    sql: `INSERT OR IGNORE INTO avisos_gerencia (creado_en, nivel, tipo, centro, titulo, texto, url, clave)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [d.ahora(), nivel, aviso.tipo || '', aviso.centro || '', String(aviso.titulo || '').slice(0, 200),
      String(aviso.texto || '').slice(0, 1000), aviso.url || '', aviso.clave || null],
  });
  if (aviso.clave && !r.rowsAffected) return { guardado: false, repetido: true };
  if (nivel !== 'momento') return { guardado: true };

  let push = 0;
  try {
    push = (await d.enviarPush(db, [GERENCIA], { titulo: aviso.titulo, cuerpo: aviso.texto || '', url: aviso.url || '/' })).enviados;
  } catch { push = 0; }
  // Cuentas de gerencia propias (api/_cuentas.js): las de ese local o que siguen a esa persona.
  try {
    const suyas = await cuentasQueReciben(db, aviso, GERENCIA);
    if (suyas.length) await d.enviarPush(db, suyas, { titulo: aviso.titulo, cuerpo: aviso.texto || '', url: aviso.url || '/' });
  } catch { /* sin cuentas todavía */ }
  if (push > 0) return { guardado: true, push };
  // Gerencia aún sin push en el móvil: que lo urgente no se pierda.
  const html = aviso.telegram?.html || `<b>${escTelegram(aviso.titulo || '')}</b>\n${escTelegram(aviso.texto || '')}`;
  try { await d.avisarTelegram(html, aviso.telegram?.opciones); } catch { /* sin Telegram configurado */ }
  return { guardado: true, push: 0, telegram: true };
}

/**
 * Entradas y salidas de una persona, al móvil de las cuentas de gerencia que la siguen (Dani →
 * Paola R.). No pasa por la lista de avisos: es un parte, no algo que resolver.
 */
export async function avisarSeguidores(db, { empleado, centro = '', tipo, hora = '', detalle = '' }, deps = {}) {
  if (!['entrada', 'salida'].includes(tipo)) return { enviados: 0 };
  const d = dependencias(deps);
  try {
    const a = await cuentasQueSiguen(db, empleado, GERENCIA);
    if (!a.length) return { enviados: 0 };
    return await d.enviarPush(db, a, {
      titulo: `${empleado}: ${tipo} a las ${String(hora).slice(0, 5)}`,
      cuerpo: [centro, detalle].filter(Boolean).join(' · '), url: '/panel.html',
    });
  } catch { return { enviados: 0 }; }
}

/** Push a una persona del equipo, una sola vez por clave. */
export async function avisarPersona(db, nombre, carga, clave, deps = {}) {
  const d = dependencias(deps);
  await prepararAvisos(db);
  if (clave) {
    const r = await db.execute({ sql: 'INSERT OR IGNORE INTO avisos_hechos (clave, creado_en) VALUES (?, ?)', args: [clave, d.ahora()] });
    if (!r.rowsAffected) return { repetido: true, enviados: 0 };
  }
  try { return await d.enviarPush(db, [nombre], carga); } catch { return { enviados: 0 }; }
}

export async function pendientesDeResumen(db, desdeTs) {
  await prepararAvisos(db);
  const r = await db.execute({
    sql: `SELECT * FROM avisos_gerencia WHERE nivel = 'resumen' AND resumido_en IS NULL AND creado_en >= ?
          ORDER BY centro, creado_en`,
    args: [desdeTs],
  });
  return r.rows;
}

export async function marcarResumidos(db, ids, ahora = Date.now()) {
  if (!ids?.length) return;
  await db.execute({
    sql: `UPDATE avisos_gerencia SET resumido_en = ? WHERE id IN (${ids.map(() => '?').join(',')})`,
    args: [ahora, ...ids],
  });
}
