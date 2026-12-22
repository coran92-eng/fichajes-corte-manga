/**
 * Copia de seguridad y exportación del registro (solo gerencia; lo comprueba api/mantenimiento.js).
 *
 * La copia son todas las tablas de la base en JSON, por trozos, que la pantalla une y guarda en el
 * dispositivo. Los secretos no salen. Se restaura con scripts/restaurar-copia.mjs, nunca desde la app.
 */
import { auditar } from './_tareas-lib.js';
import { exportarRegistro } from './_registro.js';

/** Columnas que no salen de la base: PIN, llaves de avisos e identificadores que abren puertas. */
export const COLUMNAS_SECRETAS = {
  empleados: ['pin_hash'],
  cuentas_gerencia: ['pin_hash'],
  centros_cfg: ['dispositivos_confianza'],   // con uno de estos se pasa por el iPad del bar
  fichajes: ['device_id'],
  evento_auditoria: ['device_id'],
  evidencias: ['device_id'],
  push_suscripciones: ['endpoint', 'p256dh', 'auth'],
};
/** Filas enteras que no salen (tabla → condición SQL de las que sí). */
const FILAS_SECRETAS = {
  push_suscripciones: '0',                                    // sin sus llaves no sirven: se activan otra vez
  horario_config: "clave NOT IN ('vapid', 'llave_motor')",    // llaves privadas que la app se crea sola
  mantenimiento: "clave <> 'pin_admin'",
};

const MAX_FILAS = 500;
const MAX_BYTES = 2_500_000;   // Vercel corta las respuestas en unos 4,5 MB
const entreComillas = (n) => `"${String(n).replace(/"/g, '""')}"`;

async function tablasDe(db) {
  const r = await db.execute("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'index') AND sql IS NOT NULL");
  const propia = (n) => !/^(sqlite_|libsql_|_)/.test(n);
  return r.rows.filter((x) => x.type === 'table' && propia(x.name)).map((t) => ({
    nombre: t.name, sql: t.sql,
    indices: r.rows.filter((x) => x.type === 'index' && x.tbl_name === t.name).map((x) => x.sql),
  })).sort((a, b) => a.nombre.localeCompare(b.nombre));
}

async function indice(db) {
  let secuencias = [];
  try { secuencias = (await db.execute('SELECT name, seq FROM sqlite_sequence')).rows.map((x) => [x.name, Number(x.seq)]); } catch { /* sin AUTOINCREMENT */ }
  return { app: 'fichajes-corte-manga', version: 1, creada: new Date().toISOString(), tablas: await tablasDe(db), secuencias, sin: COLUMNAS_SECRETAS };
}

/** Un trozo de una tabla a partir del rowid `desde`. `siguiente` es null cuando no queda nada. */
async function trozo(db, nombre, desde) {
  const columnas = (await db.execute(`PRAGMA table_info(${entreComillas(nombre)})`)).rows
    .map((c) => c.name).filter((c) => !COLUMNAS_SECRETAS[nombre]?.includes(c));
  const r = await db.execute({
    sql: `SELECT rowid AS "__fila"${columnas.map((c) => `, ${entreComillas(c)}`).join('')} FROM ${entreComillas(nombre)}
          WHERE rowid > ? AND (${FILAS_SECRETAS[nombre] || '1'}) ORDER BY rowid LIMIT ${MAX_FILAS}`,
    args: [desde],
  });
  const filas = [];
  let bytes = 0, ultima = desde;
  for (const f of r.rows) {
    const fila = columnas.map((c) => f[c]);
    bytes += Buffer.byteLength(JSON.stringify(fila));
    if (filas.length && bytes > MAX_BYTES) break;
    filas.push(fila);
    ultima = Number(f.__fila);
  }
  const queda = filas.length < r.rows.length || r.rows.length === MAX_FILAS;
  return { columnas, filas, siguiente: queda ? ultima : null };
}

/** Atiende las acciones de copia y exportación. Devuelve false si la acción no es suya. */
export async function atenderCopia(db, req, res, accion) {
  if (req.method !== 'GET' || !['copia-indice', 'copia-tabla', 'registro-csv'].includes(accion)) return false;
  const q = req.query || {};
  res.setHeader('Cache-Control', 'no-store');
  if (accion === 'registro-csv') {
    try {
      res.status(200).json(await exportarRegistro(db, { desde: q.desde, hasta: q.hasta, centro: q.centro || '' }));
    } catch (e) {
      if (!/^(Fechas|Cada trozo)/.test(e.message)) throw e;
      res.status(400).json({ error: e.message });
    }
  } else if (accion === 'copia-indice') {
    // Queda apuntado quién se ha llevado los datos.
    await auditar(db, req, { tipo_evento: 'COPIA_DESCARGADA', entidad: 'copia' }).catch(() => {});
    res.status(200).json(await indice(db));
  } else {
    // El nombre solo vale si es una tabla que existe: va escrito dentro de la consulta.
    if (!(await tablasDe(db)).some((t) => t.nombre === q.tabla)) res.status(404).json({ error: 'Esa tabla no existe.' });
    else res.status(200).json(await trozo(db, q.tabla, Number(q.desde) || 0));
  }
  return true;
}
