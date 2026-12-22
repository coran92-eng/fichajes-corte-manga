// Lo que une los bloques del 22 dic 2026: por aprobar fuera de todas las sumas, ausencias con rastro,
// publicar no resucita turnos rechazados y los errores avisan sin enseñar detalles.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, crearEmpleados, respuesta } from './ayuda.mjs';
process.env.QR_SECRET = 'q'; process.env.AUTH_SECRET = 'a'; process.env.ADMIN_PASSWORD = 'adm'; process.env.ENCARGADO_PASSWORD = 'enc';

const { minutosTrabajados, initSchema } = await import('../api/_tareas-lib.js');
const { registroDeJornada, exportarRegistro, borrarAusencia } = await import('../api/_registro.js');
const { responderFallo } = await import('../api/_vigilancia.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');

const t = (iso) => Date.parse(`${iso}+01:00`);
let db;   // una sola base: initSchema solo prepara las tablas la primera vez
beforeEach(async () => {
  for (const tabla of ['fichajes', 'horario_ausencias', 'evento_auditoria']) await db.execute(`DELETE FROM ${tabla}`);
});
before(async () => {
  db = baseDePrueba();
  await initSchema(db);
  await prepararEsquemaHorarios(db, { forzar: true });
  await crearEmpleados(db, [['Ana', 'h1']]);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, tipo TEXT, fecha TEXT, hora TEXT,
    timestamp INTEGER, centro TEXT DEFAULT '', corregido INTEGER DEFAULT 0, sin_conexion INTEGER DEFAULT 0, por_aprobar INTEGER NOT NULL DEFAULT 0)`);
});
const ficha = (tipo, iso, extra = {}) => db.execute({
  sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro, corregido, sin_conexion, por_aprobar) VALUES (?,?,?,?,?,?,?,?,?)',
  args: ['Ana', tipo, iso.slice(0, 10), iso.slice(11, 19), t(iso), 'Corte de Manga', extra.corregido || 0, extra.sc || 0, extra.pa || 0],
});

test('minutosTrabajados: un fichaje por aprobar aparta su turno, no los demás', () => {
  const turno = (dia, extra = {}) => [
    { tipo: 'entrada', timestamp: t(`2026-12-${dia}T10:00:00`) },
    { tipo: 'salida', timestamp: t(`2026-12-${dia}T14:00:00`), ...extra },
  ];
  assert.equal(minutosTrabajados([...turno('14'), ...turno('15', { por_aprobar: 1 }), ...turno('16')]), 480);
  assert.equal(minutosTrabajados([...turno('14', { por_aprobar: 1, corregido: 1 })]), 240);
  assert.equal(minutosTrabajados(turno('14')), 240);
});

test('registro de jornada: el turno por aprobar sale, marcado y fuera del total', async () => {
  await ficha('entrada', '2026-12-14T10:00:00'); await ficha('salida', '2026-12-14T14:00:00');
  await ficha('entrada', '2026-12-15T10:00:00'); await ficha('salida', '2026-12-15T13:00:00', { sc: 1, pa: 1 });
  const reg = await registroDeJornada(db, { empleado: 'Ana', desde: '2026-12-14', hasta: '2026-12-15' });
  assert.equal(reg.total_min, 240);
  assert.equal(reg.por_aprobar_min, 180);
  assert.equal(reg.dias.length, 2);
  assert.equal(reg.dias[1].tramos[0].por_aprobar, true);
  const csv = await exportarRegistro(db, { desde: '2026-12-14', hasta: '2026-12-15' });
  assert.match(csv.cabecera, /;Por aprobar$/);
  assert.equal(csv.filas.length, 2);
  const n = csv.cabecera.split(';').length;
  for (const f of csv.filas) assert.equal(String(f).split(';').length, n);
});

test('borrar una ausencia deja rastro', async () => {
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Ana', '2026-12-20', '2026-12-24', 'vacaciones')");
  const id = (await db.execute('SELECT id FROM horario_ausencias')).rows[0].id;
  await borrarAusencia(db, { headers: {} }, id);
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM horario_ausencias')).rows[0].n, 0);
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM evento_auditoria WHERE tipo_evento = 'AUSENCIA_BORRADA'")).rows[0].n, 1);
});

test('un error inesperado responde 500 sin detalles', async () => {
  const res = respuesta();
  await responderFallo(res, 'fichar', new Error('SQL secreto en tabla X'));
  assert.equal(res.statusCode, 500);
  assert.doesNotMatch(JSON.stringify(res.body), /SQL|tabla/);
});

test('publicar la semana no resucita un turno rechazado; si todos lo están, sí', async () => {
  await db.execute('DELETE FROM horarios').catch(() => {});
  const { default: horarios } = await import('../api/horarios.js');
  assert.equal(typeof horarios, 'function');
  const sql = `UPDATE horarios SET estado = ?
                WHERE semana = ? AND LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))
                  AND (? <> 'validado' OR LOWER(TRIM(estado)) <> 'rechazado' OR NOT EXISTS (
                    SELECT 1 FROM horarios o WHERE o.semana = horarios.semana
                      AND LOWER(TRIM(COALESCE(o.centro,''))) = LOWER(TRIM(COALESCE(horarios.centro,'')))
                      AND LOWER(TRIM(o.estado)) <> 'rechazado'))`;
  const { readFileSync } = await import('node:fs');
  assert.ok(readFileSync(new URL('../api/horarios.js', import.meta.url), 'utf8').includes(sql), 'la consulta de api/horarios.js ha cambiado: revisar esta prueba');
  await db.execute(`CREATE TABLE IF NOT EXISTS horarios (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, fecha TEXT, hora_entrada TEXT, hora_salida TEXT, semana TEXT, centro TEXT, estado TEXT, creado_en INTEGER)`);
  const pon = (semana, estado) => db.execute({ sql: "INSERT INTO horarios (empleado, fecha, hora_entrada, hora_salida, semana, centro, estado, creado_en) VALUES ('Ana', '2027-01-11', '10:00', '14:00', ?, 'Corte de Manga', ?, 0)", args: [semana, estado] });
  const estados = async (semana) => (await db.execute({ sql: 'SELECT estado FROM horarios WHERE semana = ? ORDER BY id', args: [semana] })).rows.map((r) => r.estado);
  await pon('2027-W02', 'pendiente'); await pon('2027-W02', 'rechazado');
  await pon('2027-W03', 'rechazado'); await pon('2027-W03', 'rechazado');
  for (const s of ['2027-W02', '2027-W03']) await db.execute({ sql, args: ['validado', s, 'corte de manga', 'validado'] });
  assert.deepEqual(await estados('2027-W02'), ['validado', 'rechazado']);
  assert.deepEqual(await estados('2027-W03'), ['validado', 'validado']);
});
