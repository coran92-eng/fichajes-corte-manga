// Utilidades de las pruebas: base de datos sqlite temporal, peticiones y respuestas falsas.
import { createClient } from '@libsql/client';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

export function baseDePrueba() {
  const dir = mkdtempSync(join(tmpdir(), 'horarios-'));
  return createClient({ url: 'file:' + join(dir, 'prueba.db') });
}

/** Respuesta falsa con la misma forma que usa Vercel (status().json(), setHeader). */
export function respuesta() {
  return {
    statusCode: 200, body: undefined, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; },
  };
}

export function peticion({ method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  return { method, query, body, headers };
}

/** La tabla de empleados tal como la deja la app tras sus migraciones. */
export async function crearEmpleados(db, filas) {
  await db.execute(`CREATE TABLE IF NOT EXISTS empleados (id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT NOT NULL,
    centro TEXT NOT NULL DEFAULT '', rol TEXT NOT NULL DEFAULT '', pin_hash TEXT NOT NULL DEFAULT '',
    telegram_chat_id TEXT NOT NULL DEFAULT '', horario_habitual TEXT NOT NULL DEFAULT '')`);
  await db.execute(`CREATE TABLE IF NOT EXISTS horarios (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL,
    centro TEXT NOT NULL DEFAULT '', fecha TEXT NOT NULL, hora_entrada TEXT NOT NULL, hora_salida TEXT NOT NULL,
    semana TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'pendiente', creado_en INTEGER NOT NULL,
    notas TEXT NOT NULL DEFAULT '', rol_primera TEXT NOT NULL DEFAULT '', hora_cambio TEXT NOT NULL DEFAULT '',
    rol_segunda TEXT NOT NULL DEFAULT '', hora_descanso TEXT NOT NULL DEFAULT '')`);
  for (const [nombre, pin, chat = ''] of filas) {
    await db.execute({ sql: 'INSERT INTO empleados (nombre, centro, pin_hash, telegram_chat_id) VALUES (?, ?, ?, ?)',
      args: [nombre, 'Corte de Manga', pin, chat] });
  }
}

/** Los textos escritos en un PDF, en orden. */
export function textosDelPdf(bytes) {
  const b = Buffer.from(bytes);
  let salida = '';
  for (let i = b.indexOf('stream'); i !== -1; i = b.indexOf('stream', i + 6)) {
    const ini = b.indexOf('\n', i) + 1;
    try { salida += inflateSync(b.subarray(ini, b.indexOf('endstream', ini))).toString('latin1'); } catch { /* no es texto */ }
  }
  return [...salida.matchAll(/<([0-9A-Fa-f]+)> Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1'));
}
