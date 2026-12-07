import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { baseDePrueba, respuesta, peticion, crearEmpleados } from './ayuda.mjs';
import { generarParDeLlaves, cifrar, descifrar } from '../api/_horarios-cifrado.js';

test('cifrar y descifrar los datos de la plantilla', () => {
  const { publica, privada } = generarParDeLlaves();
  const sobre = cifrar(publica, '{"hola": "Paola"}');
  assert.equal(descifrar(privada, sobre), '{"hola": "Paola"}');
  assert.throws(() => descifrar(privada, { ...sobre, datos: Buffer.from('otra cosa').toString('base64') }));
});

// ── Token de GitHub Actions (OIDC) ─────────────────────────────────────────────────────────
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims = {}, { kid = 'k1', clave = privateKey } = {}) {
  const ahora = Math.floor(Date.now() / 1000);
  const cuerpo = { iss: 'https://token.actions.githubusercontent.com', aud: 'fichajes-horarios',
    repository: 'coran92-eng/fichajes-corte-manga', ref: 'refs/heads/main',
    job_workflow_ref: 'coran92-eng/fichajes-corte-manga/.github/workflows/horarios.yml@refs/heads/main',
    iat: ahora - 10, nbf: ahora - 10, exp: ahora + 300, ...claims };
  const base = `${b64({ alg: 'RS256', typ: 'JWT', kid })}.${b64(cuerpo)}`;
  return `${base}.${crypto.sign('RSA-SHA256', Buffer.from(base), clave).toString('base64url')}`;
}

process.env.QR_SECRET = 'qr'; process.env.AUTH_SECRET = 'auth'; process.env.ADMIN_PASSWORD = 'adm';
const { verificarTokenGitHub, sentenciaPermitida } = await import('../api/_horarios-motor.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { emitirSesionResponsable } = await import('../api/_tareas-lib.js');
const claves = async () => [JWK];

test('el token de GitHub vale solo si es del workflow de horarios en main de este repositorio', async () => {
  assert.equal((await verificarTokenGitHub(token(), { obtenerClaves: claves })).repository, 'coran92-eng/fichajes-corte-manga');
  for (const [claims, que] of [
    [{ repository: 'otro/repo', job_workflow_ref: 'otro/repo/.github/workflows/horarios.yml@refs/heads/main' }, 'otro repositorio'],
    [{ job_workflow_ref: 'coran92-eng/fichajes-corte-manga/.github/workflows/horarios.yml@refs/heads/rama' }, 'otra rama'],
    [{ job_workflow_ref: 'coran92-eng/fichajes-corte-manga/.github/workflows/pruebas.yml@refs/heads/main' }, 'otro workflow'],
    [{ aud: 'otra' }, 'otra audiencia'],
    [{ exp: Math.floor(Date.now() / 1000) - 5 }, 'caducado'],
    [{ iss: 'https://otro' }, 'otro emisor'],
  ]) {
    await assert.rejects(verificarTokenGitHub(token(claims), { obtenerClaves: claves }), undefined, que);
  }
  const falsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(verificarTokenGitHub(token({}, { clave: falsa }), { obtenerClaves: claves }), undefined, 'firma falsa');
});

test('el motor solo puede tocar las tablas de horarios', () => {
  assert.ok(sentenciaPermitida('SELECT * FROM horario_fichas WHERE activo = 1'));
  assert.ok(sentenciaPermitida("SELECT empleado, fecha FROM horarios WHERE estado = 'validado'"));
  assert.ok(sentenciaPermitida('SELECT nombre FROM empleados'));
  assert.ok(sentenciaPermitida('INSERT INTO horarios (empleado) VALUES (?)'));
  assert.ok(sentenciaPermitida('DELETE FROM horario_huecos WHERE lunes = ?'));
  assert.ok(sentenciaPermitida('INSERT OR REPLACE INTO horario_fichas (empleado) VALUES (?)'));
  assert.ok(sentenciaPermitida('UPDATE horario_semanas SET estado = ? WHERE lunes = ?'));
  assert.ok(!sentenciaPermitida('SELECT pin_hash FROM empleados'));
  assert.ok(!sentenciaPermitida('UPDATE empleados SET pin_hash = ?'));
  assert.ok(!sentenciaPermitida('DELETE FROM fichajes'));
  assert.ok(!sentenciaPermitida('DROP TABLE horarios'));
  assert.ok(!sentenciaPermitida('SELECT * FROM horario_fichas; DELETE FROM fichajes'));
  assert.ok(!sentenciaPermitida('PRAGMA table_info(horarios)'));
});

test('el motor usa la base a través de la app con su token, y descifra la plantilla', async () => {
  const db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  await crearEmpleados(db, [['Paola', 'h1']]);
  const deps = { obtenerClaves: claves };
  const llamar = async (req) => { const res = respuesta(); await atenderModulo(db, req, res, deps); return res; };
  const bearer = { authorization: `Bearer ${token()}` };
  const sin = await llamar(peticion({ method: 'POST', query: { modulo: 'motor' }, body: { op: 'sql', sentencias: [{ sql: 'SELECT 1' }] } }));
  assert.equal(sin.statusCode, 403);
  const lote = await llamar(peticion({ method: 'POST', query: { modulo: 'motor' }, headers: bearer, body: { op: 'sql', lote: true,
    sentencias: [{ sql: 'INSERT INTO horario_festivos (fecha, nombre, modo) VALUES (?, ?, ?)', args: ['2027-03-26', 'Viernes Santo', 'normal'] }] } }));
  assert.equal(lote.statusCode, 200);
  const sel = await llamar(peticion({ method: 'POST', query: { modulo: 'motor' }, headers: bearer, body: { op: 'sql',
    sentencias: [{ sql: 'SELECT fecha, modo FROM horario_festivos', args: [] }] } }));
  assert.deepEqual(sel.body.filas, [{ fecha: '2027-03-26', modo: 'normal' }]);
  const malo = await llamar(peticion({ method: 'POST', query: { modulo: 'motor' }, headers: bearer, body: { op: 'sql',
    sentencias: [{ sql: 'SELECT pin_hash FROM empleados' }] } }));
  assert.equal(malo.statusCode, 400);
  // La llave pública es pública; solo el motor puede pedir descifrar.
  const pub = await llamar(peticion({ query: { modulo: 'motor-clave' } }));
  const sobre = cifrar(pub.body.clave_publica, '{"x": 1}');
  const otra = await llamar(peticion({ query: { modulo: 'motor-clave' } }));
  assert.equal(otra.body.clave_publica, pub.body.clave_publica, 'la llave no cambia');
  const sinTok = await llamar(peticion({ method: 'POST', query: { modulo: 'motor' }, body: { op: 'descifrar', sobre } }));
  assert.equal(sinTok.statusCode, 403);
  const des = await llamar(peticion({ method: 'POST', query: { modulo: 'motor' }, headers: bearer, body: { op: 'descifrar', sobre } }));
  assert.equal(des.body.texto, '{"x": 1}');
  // Los avisos del motor también valen con el token (sin MOTOR_SECRET).
  const aviso = await llamar(peticion({ method: 'POST', query: { modulo: 'avisos' }, headers: bearer, body: { tipo: 'error', lunes: '2027-01-11', error: 'x' } }));
  assert.equal(aviso.statusCode, 200);
});

test('sin token de GitHub, «Generar» se apunta y lo hace la siguiente pasada del motor', async () => {
  const db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  delete process.env.GITHUB_DISPATCH_TOKEN;
  const res = respuesta();
  await atenderModulo(db, peticion({ method: 'POST', query: { modulo: 'gestion', accion: 'generar', lunes: '2027-01-11', centro: 'Corte de Manga' },
    headers: { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') } }), res, {});
  assert.equal(res.statusCode, 202);
  assert.match(res.body.mensaje, /próxima pasada/);
  const s = await db.execute('SELECT accion, lunes FROM horario_solicitudes');
  assert.deepEqual(s.rows.map((f) => [f.accion, f.lunes]), [['generar', '2027-01-11']]);
});

test('las llaves de los avisos se crean solas y no cambian', async () => {
  delete process.env.VAPID_PUBLIC_KEY; delete process.env.VAPID_PRIVATE_KEY;
  const { llavesVapid } = await import('../api/_push.js');
  const db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  const a = await llavesVapid(db);
  const b = await llavesVapid(db);
  assert.ok(a.publica.length > 40 && a.privada.length > 20);
  assert.deepEqual(a, b);
});
