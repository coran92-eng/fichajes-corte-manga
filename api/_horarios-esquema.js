/**
 * Tablas del creador de horarios automático (ver docs/superpowers/specs/
 * 2026-12-07-app-horarios-en-fichajes-design.md).
 *
 * El motor (Python, en GitHub Actions) lee este mismo archivo para crear las
 * tablas en sus pruebas: por eso cada sentencia va entre comillas invertidas
 * y sin interpolar nada. Si cambias una columna aquí, cambia para los dos.
 */

export const ESQUEMA_HORARIOS = [
  `CREATE TABLE IF NOT EXISTS horario_fichas (
    empleado TEXT PRIMARY KEY,
    centro TEXT NOT NULL DEFAULT '',
    areas TEXT NOT NULL DEFAULT 'sala',
    horas_contrato REAL NOT NULL DEFAULT 0,
    horas_max REAL,
    produccion INTEGER NOT NULL DEFAULT 0,
    puede_abrir INTEGER NOT NULL DEFAULT 1,
    puede_cerrar INTEGER NOT NULL DEFAULT 1,
    turno_fijo TEXT NOT NULL DEFAULT '',
    preferencia TEXT NOT NULL DEFAULT '',
    alta TEXT NOT NULL DEFAULT '2000-01-01',
    baja TEXT NOT NULL DEFAULT '',
    activo INTEGER NOT NULL DEFAULT 1,
    actualizado_en INTEGER NOT NULL DEFAULT 0,
    horas_mas_max REAL NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS horario_preferencias (
    empleado TEXT NOT NULL,
    dia INTEGER NOT NULL,
    valor TEXT NOT NULL DEFAULT 'igual',
    PRIMARY KEY (empleado, dia)
  )`,
  `CREATE TABLE IF NOT EXISTS horario_festivos (
    fecha TEXT PRIMARY KEY,
    nombre TEXT NOT NULL DEFAULT '',
    modo TEXT NOT NULL DEFAULT 'fuerte',
    centros TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS horario_especiales (
    fecha TEXT PRIMARY KEY,
    plantilla TEXT NOT NULL DEFAULT '',
    refuerzos TEXT NOT NULL DEFAULT '[]',
    notas TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS horario_ausencias (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    empleado TEXT NOT NULL,
    desde TEXT NOT NULL,
    hasta TEXT NOT NULL,
    tipo TEXT NOT NULL DEFAULT 'vacaciones',
    horas_dia REAL
  )`,
  `CREATE TABLE IF NOT EXISTS horario_semanas (
    centro TEXT NOT NULL,
    lunes TEXT NOT NULL,
    abre_en INTEGER NOT NULL,
    cierra_en INTEGER NOT NULL,
    estado TEXT NOT NULL DEFAULT 'programada',
    resumen TEXT NOT NULL DEFAULT '{}',
    actualizado_en INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (centro, lunes)
  )`,
  `CREATE TABLE IF NOT EXISTS horario_plazas (
    centro TEXT NOT NULL,
    fecha TEXT NOT NULL,
    area TEXT NOT NULL,
    plazas INTEGER NOT NULL,
    PRIMARY KEY (centro, fecha, area)
  )`,
  // Restricciones de gerencia: obligatorias para el motor. tipo: 'dia' (no puede en todo el día),
  // 'desde' (no puede a partir de «hora») o 'antes' (no puede antes de «hora»).
  `CREATE TABLE IF NOT EXISTS horario_restricciones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    centro TEXT NOT NULL,
    empleado TEXT NOT NULL,
    fecha TEXT NOT NULL,
    tipo TEXT NOT NULL,
    hora TEXT NOT NULL DEFAULT '',
    nota TEXT NOT NULL DEFAULT '',
    creado_por TEXT NOT NULL DEFAULT '',
    creado_en INTEGER NOT NULL,
    de_su_parte INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS horario_peticiones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    centro TEXT NOT NULL,
    lunes TEXT NOT NULL,
    empleado TEXT NOT NULL,
    fecha TEXT NOT NULL,
    tipo TEXT NOT NULL,
    area TEXT NOT NULL DEFAULT '',
    creado_en INTEGER NOT NULL,
    UNIQUE (empleado, fecha)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_horario_peticiones_dia ON horario_peticiones (centro, fecha, tipo, area)`,
  // Horas de más (Coran, 22 dic 2026): al pedir sus días, cada uno marca qué días y a qué horas puede
  // hacer horas de más esa semana (desde-hasta, HH:MM), y como mucho cuántas. El motor las usa antes que
  // llamar a un extra, sin pasar del tope de su ficha (horas_mas_max).
  `CREATE TABLE IF NOT EXISTS horario_disponibilidad (
    centro TEXT NOT NULL,
    lunes TEXT NOT NULL,
    empleado TEXT NOT NULL,
    fecha TEXT NOT NULL,
    desde TEXT NOT NULL,
    hasta TEXT NOT NULL,
    creado_en INTEGER NOT NULL,
    PRIMARY KEY (empleado, fecha)
  )`,
  `CREATE TABLE IF NOT EXISTS horario_disponibilidad_semana (
    centro TEXT NOT NULL,
    lunes TEXT NOT NULL,
    empleado TEXT NOT NULL,
    max_horas REAL,
    PRIMARY KEY (empleado, lunes)
  )`,
  `CREATE TABLE IF NOT EXISTS horario_huecos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    centro TEXT NOT NULL,
    lunes TEXT NOT NULL,
    fecha TEXT NOT NULL,
    area TEXT NOT NULL,
    inicio TEXT NOT NULL,
    fin TEXT NOT NULL,
    quien TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS horario_config (
    clave TEXT PRIMARY KEY,
    valor TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS horario_solicitudes (
    centro TEXT NOT NULL,
    lunes TEXT NOT NULL,
    accion TEXT NOT NULL,
    creado_en INTEGER NOT NULL,
    PRIMARY KEY (centro, lunes, accion)
  )`,
  `CREATE TABLE IF NOT EXISTS push_suscripciones (
    endpoint TEXT PRIMARY KEY,
    empleado TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    creado_en INTEGER NOT NULL
  )`,
];

// Columnas que se añadieron después de crear la tabla (en una base nueva ya vienen en el CREATE).
const COLUMNAS_NUEVAS = [
  // «La ha pedido él»: lo que le falte de contrato esa semana sale de su bolsa (9 dic 2026).
  'ALTER TABLE horario_restricciones ADD COLUMN de_su_parte INTEGER NOT NULL DEFAULT 0',
  // Tope de horas de más por semana (22 dic 2026). 0 = no puede ofrecerse.
  'ALTER TABLE horario_fichas ADD COLUMN horas_mas_max REAL NOT NULL DEFAULT 0',
];

let listo = false;

/**
 * Un valor de configuración guardado en la base (llaves que la app se crea sola). Si no existe, se
 * crea con `crear()`; si dos instancias lo crean a la vez, gana el primero y las dos devuelven ese.
 */
export async function obtenerConfig(db, clave, crear) {
  const leer = async () => (await db.execute({ sql: 'SELECT valor FROM horario_config WHERE clave = ?', args: [clave] })).rows[0]?.valor;
  const hay = await leer();
  if (hay !== undefined) return hay;
  await db.execute({ sql: 'INSERT OR IGNORE INTO horario_config (clave, valor) VALUES (?, ?)', args: [clave, crear()] });
  return leer();
}

/** Crea las tablas si faltan. Una vez por instancia, salvo `forzar` (pruebas). */
export async function prepararEsquemaHorarios(db, { forzar = false } = {}) {
  if (listo && !forzar) return;
  await db.batch(ESQUEMA_HORARIOS, 'write');
  for (const sql of COLUMNAS_NUEVAS) {
    try { await db.execute(sql); } catch (e) { if (!/duplicate column/i.test(String(e?.message))) throw e; }
  }
  listo = true;
}
