/**
 * El motor (GitHub Actions) habla con la base de datos a través de la app, sin secretos compartidos.
 *
 * GitHub da a cada ejecución del workflow un token firmado (OIDC) que dice de qué repositorio,
 * rama y workflow viene. La app comprueba la firma con las llaves públicas de GitHub y solo acepta
 * el workflow de horarios de la rama main de este repositorio. Así no hay que copiar la llave de la
 * base de datos a GitHub.
 *
 * Además: solo deja tocar las tablas de horarios (y leer los nombres de `empleados`), y descifra los
 * datos de la plantilla que van cifrados en el repositorio (ver _horarios-cifrado.js).
 */
import crypto from 'node:crypto';
import { obtenerConfig } from './_horarios-esquema.js';
import { generarParDeLlaves, descifrar } from './_horarios-cifrado.js';

export const AUDIENCIA = 'fichajes-horarios';
const EMISOR = 'https://token.actions.githubusercontent.com';
const JWKS_URL = `${EMISOR}/.well-known/jwks`;

let cacheClaves = { claves: null, hasta: 0 };

async function clavesGitHub(forzar = false) {
  if (!forzar && cacheClaves.claves && Date.now() < cacheClaves.hasta) return cacheClaves.claves;
  const r = await fetch(JWKS_URL);
  if (!r.ok) throw new Error(`No se pudieron leer las llaves de GitHub (${r.status})`);
  cacheClaves = { claves: (await r.json()).keys || [], hasta: Date.now() + 60 * 60 * 1000 };
  return cacheClaves.claves;
}

const json64 = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

/** Devuelve los datos del token si es del workflow de horarios en main de este repositorio; si no, lanza. */
export async function verificarTokenGitHub(token, { obtenerClaves = clavesGitHub, ahora = Date.now() } = {}) {
  const partes = String(token || '').split('.');
  if (partes.length !== 3) throw new Error('Token mal formado');
  const cab = json64(partes[0]);
  if (cab.alg !== 'RS256') throw new Error('Algoritmo no admitido');
  let claves = await obtenerClaves(false);
  let jwk = claves.find((k) => k.kid === cab.kid);
  if (!jwk) { claves = await obtenerClaves(true); jwk = claves.find((k) => k.kid === cab.kid); }
  if (!jwk) throw new Error('Llave desconocida');
  const llave = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const firmaOk = crypto.verify('RSA-SHA256', Buffer.from(`${partes[0]}.${partes[1]}`), llave, Buffer.from(partes[2], 'base64url'));
  if (!firmaOk) throw new Error('Firma no válida');
  const c = json64(partes[1]);
  const seg = Math.floor(ahora / 1000);
  const repo = process.env.GITHUB_REPO || 'coran92-eng/fichajes-corte-manga';
  const ramas = (process.env.HORARIOS_RAMAS || 'main').split(',').map((r) => r.trim()).filter(Boolean);
  const audiencias = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (c.iss !== EMISOR) throw new Error('Emisor no válido');
  if (!audiencias.includes(AUDIENCIA)) throw new Error('Audiencia no válida');
  if (!(c.exp > seg) || (c.nbf && c.nbf > seg + 60)) throw new Error('Token caducado');
  if (c.repository !== repo) throw new Error('Repositorio no válido');
  const workflows = ramas.map((r) => `${repo}/.github/workflows/horarios.yml@refs/heads/${r}`);
  if (!workflows.includes(c.job_workflow_ref)) throw new Error('Workflow o rama no válidos');
  return c;
}

const ESCRIBIBLES = (t) => t === 'horarios' || t.startsWith('horario_');
const LEGIBLES = (t) => ESCRIBIBLES(t) || t === 'empleados';

/** ¿Puede el motor ejecutar esta sentencia? Solo tablas de horarios, y de `empleados` solo los nombres. */
export function sentenciaPermitida(sql) {
  const s = String(sql || '').trim();
  if (!s || s.includes(';') || /--|\/\*/.test(s)) return false;
  if (/\b(DROP|ALTER|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|TRIGGER|CREATE)\b/i.test(s) || /sqlite_/i.test(s)) return false;
  const primera = s.split(/\s+/)[0].toUpperCase();
  if (!['SELECT', 'INSERT', 'UPDATE', 'DELETE'].includes(primera)) return false;
  const destino = (/^INSERT\s+(?:OR\s+\w+\s+)?INTO\s+(\w+)/i.exec(s) || /^UPDATE\s+(\w+)/i.exec(s) || /^DELETE\s+FROM\s+(\w+)/i.exec(s) || [])[1];
  if (primera !== 'SELECT' && !(destino && ESCRIBIBLES(destino.toLowerCase()))) return false;
  const leidas = [...s.matchAll(/\b(?:FROM|JOIN)\s+(\w+)/gi)].map((m) => m[1].toLowerCase());
  if (!leidas.every(LEGIBLES)) return false;
  if (leidas.includes('empleados') && !/^SELECT\s+nombre\s+FROM\s+empleados\b/i.test(s)) return false;
  return true;
}

export async function llaveDeLaApp(db) {
  return JSON.parse(await obtenerConfig(db, 'llave_motor', () => JSON.stringify(generarParDeLlaves())));
}

function filasComoObjetos(r) {
  return r.rows.map((f) => Object.fromEntries(r.columns.map((c, i) => [c, f[i] ?? f[c] ?? null])));
}

/** POST ?modulo=motor (con el token del workflow): { op: 'sql' | 'descifrar', ... } */
export async function atenderMotor(db, req, { obtenerClaves } = {}) {
  const token = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '');
  try {
    await verificarTokenGitHub(token, obtenerClaves ? { obtenerClaves } : {});
  } catch (e) {
    return [403, { error: `No autorizado: ${e.message}` }];
  }
  const b = req.body || {};
  if (b.op === 'sql') {
    const sentencias = (b.sentencias || []).map((x) => ({ sql: String(x.sql || ''), args: Array.isArray(x.args) ? x.args : [] }));
    const mala = sentencias.find((x) => !sentenciaPermitida(x.sql));
    if (!sentencias.length || mala) return [400, { error: `Sentencia no permitida: ${mala ? mala.sql.slice(0, 120) : '(vacía)'}` }];
    if (b.lote) {
      await db.batch(sentencias, 'write');
      return [200, { ok: true }];
    }
    const r = await db.execute(sentencias[0]);
    return [200, { filas: filasComoObjetos(r), cambiadas: Number(r.rowsAffected || 0) }];
  }
  if (b.op === 'descifrar') {
    try {
      return [200, { texto: descifrar((await llaveDeLaApp(db)).privada, b.sobre) }];
    } catch (e) {
      return [400, { error: `No se pudo descifrar: ${e.message}` }];
    }
  }
  return [400, { error: 'Operación desconocida' }];
}

/** ¿Viene del motor? Vale el token de GitHub o, si está configurada, la clave MOTOR_SECRET. */
export async function esDelMotor(req, { obtenerClaves } = {}) {
  const clave = process.env.MOTOR_SECRET;
  const dada = String(req.headers?.['x-motor-clave'] || '');
  if (clave && dada.length === clave.length && crypto.timingSafeEqual(Buffer.from(dada), Buffer.from(clave))) return true;
  const token = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return false;
  try { await verificarTokenGitHub(token, obtenerClaves ? { obtenerClaves } : {}); return true; } catch { return false; }
}
