/**
 * Cuentas de gerencia propias (Coran, 9 dic 2026: Dani, «que lo pueda ver todo» con su propia
 * cuenta, y que le salten solo los avisos de sus locales y de quien siga).
 *
 * Cada cuenta entra con su PIN en el mismo teclado que el equipo y tiene la sesión de gerencia,
 * pero firmada con su PIN: desactivarla o darle otro PIN la deja fuera al momento. Lo que hace
 * queda a su nombre en el registro. Sus avisos van a su móvil: los de sus locales y los de las
 * personas que sigue (y sus entradas y salidas). La contraseña o el PIN de gerencia principal
 * siguen recibiéndolo todo y son los únicos que gestionan las cuentas.
 *
 * Aquí vive solo lo que no depende del resto: la tabla y la caché de cuentas que usa
 * `nivelDesdeReq` (síncrona) para validar sus sesiones. Esa caché la carga `prepararSesion` al
 * empezar cada petición; si falta o tiene más de un minuto, la sesión de la cuenta no vale.
 */

/** id (texto) → { id, nombre, pin_hash, activa, locales[], personas[], cargada } */
export const CUENTAS = new Map();
export const FRESCURA_CUENTA_MS = 60_000;

let tablaLista = false;
export async function prepararTablaCuentas(db) {
  if (tablaLista) return;
  await db.execute(`CREATE TABLE IF NOT EXISTS cuentas_gerencia (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre TEXT NOT NULL,
    pin_hash TEXT NOT NULL DEFAULT '',
    activa INTEGER NOT NULL DEFAULT 1,
    locales TEXT NOT NULL DEFAULT '[]',
    personas TEXT NOT NULL DEFAULT '[]',
    creado_en INTEGER NOT NULL DEFAULT 0,
    ultimo_acceso INTEGER NOT NULL DEFAULT 0
  )`);
  tablaLista = true;
}

const lista = (x) => { try { const v = JSON.parse(x || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
const norm = (s) => String(s || '').trim().toLowerCase();

export function filaACuenta(f) {
  return {
    id: Number(f.id), nombre: String(f.nombre), pin_hash: String(f.pin_hash || ''), activa: Number(f.activa) === 1 ? 1 : 0,
    locales: lista(f.locales), personas: lista(f.personas),
    creado_en: Number(f.creado_en || 0), ultimo_acceso: Number(f.ultimo_acceso || 0),
  };
}

/** Recarga en la caché la cuenta de esa sesión (o la quita si ya no existe). */
export async function cargarCuenta(db, id) {
  const clave = String(id);
  try {
    await prepararTablaCuentas(db);
    const f = (await db.execute({ sql: 'SELECT * FROM cuentas_gerencia WHERE id = ?', args: [Number(id)] })).rows[0];
    if (f) CUENTAS.set(clave, { ...filaACuenta(f), cargada: Date.now() });
    else CUENTAS.delete(clave);
  } catch {
    CUENTAS.delete(clave);
  }
}

/** Destinatarios de push de las cuentas activas a las que les toca este aviso. */
export async function cuentasQueReciben(db, aviso, prefijo) {
  await prepararTablaCuentas(db);
  const centro = norm(aviso?.centro);
  const empleado = norm(aviso?.empleado);
  const filas = (await db.execute('SELECT id, locales, personas FROM cuentas_gerencia WHERE activa = 1')).rows;
  return filas.filter((f) => (centro && lista(f.locales).some((l) => norm(l) === centro))
    || (empleado && lista(f.personas).some((p) => norm(p) === empleado)))
    .map((f) => `${prefijo}:${Number(f.id)}`);
}

/** Destinatarios de las cuentas activas que siguen a esta persona. */
export async function cuentasQueSiguen(db, empleado, prefijo) {
  await prepararTablaCuentas(db);
  const e = norm(empleado);
  if (!e) return [];
  const filas = (await db.execute('SELECT id, personas FROM cuentas_gerencia WHERE activa = 1')).rows;
  return filas.filter((f) => lista(f.personas).some((p) => norm(p) === e)).map((f) => `${prefijo}:${Number(f.id)}`);
}
