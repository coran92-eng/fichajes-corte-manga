// La base de producción va por HTTP. Con el fetch que trae su cliente, una respuesta de más de ~64 KB se
// quedaba colgada para siempre: «Mis horas» daba error a los 30 s en cuanto el mes tenía bastantes fichajes.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { getDbClient } from '../api/_db.js';

const FILA = ['1', 'Empleado de prueba', 'entrada', '2026-12-22', '17:00', 'Corte de Manga', 'nota con eñes y acentos: qué más'];
const celda = (value) => ({ type: 'text', value });

/** Habla como la base de producción (v2, JSON). «SELECT n» devuelve n filas; «ERROR», un fallo de SQL. */
function baseDeMentira(recibido) {
  return http.createServer(async (req, res) => {
    if (req.method === 'GET') { res.statusCode = req.url === '/v2' ? 200 : 404; res.end(); return; }
    let crudo = '';
    for await (const c of req) crudo += c;
    const { requests } = JSON.parse(crudo);
    recibido.push({ auth: req.headers.authorization, tipo: req.headers['content-type'], requests });
    const una = (r) => {
      if (r.type === 'close') return { type: 'ok', response: { type: 'close' } };
      if (/ERROR/.test(r.stmt.sql)) return { type: 'error', error: { message: 'duplicate column name: x', code: 'SQLITE_ERROR' } };
      const n = Number(/\d+/.exec(r.stmt.sql)[0]);
      return { type: 'ok', response: { type: 'execute', result: {
        cols: FILA.map((_, i) => ({ name: `c${i}` })), rows: Array.from({ length: n }, () => FILA.map(celda)), affected_row_count: 0, last_insert_rowid: null } } };
    };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ baton: null, base_url: null, results: requests.map(una) }));
  });
}

async function conBase(fn) {
  const recibido = [];
  const srv = baseDeMentira(recibido);
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const antes = { url: process.env.TURSO_DATABASE_URL, token: process.env.TURSO_AUTH_TOKEN };
  process.env.TURSO_DATABASE_URL = `http://127.0.0.1:${srv.address().port}`;
  process.env.TURSO_AUTH_TOKEN = 'testigo-de-prueba';
  try { await fn(getDbClient(), recibido); } finally {
    for (const [k, v] of [['TURSO_DATABASE_URL', antes.url], ['TURSO_AUTH_TOKEN', antes.token]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    srv.closeAllConnections(); srv.close();
  }
}

test('una respuesta grande de la base llega entera y no se queda colgada', { timeout: 15_000 }, async () => {
  await conBase(async (db) => {
    for (const n of [1, 300, 1000, 20_000]) {
      const r = await db.execute({ sql: `SELECT ${n}`, args: [] });
      assert.equal(r.rows.length, n);
      assert.equal(r.rows[n - 1].c6, FILA[6], 'los acentos llegan bien aunque caigan entre dos trozos');
    }
  });
});

test('la consulta sale con su testigo y sus datos, y un error de SQL se recibe como error', { timeout: 15_000 }, async () => {
  await conBase(async (db, recibido) => {
    await db.execute({ sql: 'SELECT 1 WHERE nombre = ?', args: ['Peña'] });
    assert.equal(recibido[0].auth, 'Bearer testigo-de-prueba');
    assert.match(recibido[0].tipo, /application\/json/);
    assert.deepEqual(recibido[0].requests[0].stmt.args, [{ type: 'text', value: 'Peña' }]);
    await assert.rejects(db.execute({ sql: 'ERROR', args: [] }), /duplicate column name/);
    assert.equal((await db.execute({ sql: 'SELECT 2', args: [] })).rows.length, 2, 'después de un error se sigue pudiendo consultar');
  });
});
