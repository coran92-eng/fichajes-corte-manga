// Registro de jornada: cada cambio (antes, ahora, quién y cuándo) y la exportación a CSV.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable, auditar } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { resolverSolicitud } = await import('../api/solicitudes.js');
const { registroDeJornada, pdfRegistro, exportarRegistro, borrarAusencia, prepararRegistro } = await import('../api/_registro.js');

const db = baseDePrueba();
const CM = 'Corte de Manga';
const F = async (emp, tipo, fecha, hora, extra = {}) => Number((await db.execute({
  sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro, corregido, motivo, sin_conexion) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  args: [emp, tipo, fecha, hora, msDeMadrid(fecha, hora), extra.centro ?? CM, extra.corregido ?? 0, extra.motivo ?? '', extra.sin_conexion ?? 0],
})).lastInsertRowid);
const corregir = async (emp, tipo_solicitud, tipo_fichaje, fecha, hora_propuesta = '', fichaje_id = null) => {
  const r = await db.execute({
    sql: `INSERT INTO solicitudes (empleado, centro, tipo_solicitud, fichaje_id, tipo_fichaje, fecha, hora_propuesta, motivo, creado_en)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'motivo privado', 1)`,
    args: [emp, CM, tipo_solicitud, fichaje_id, tipo_fichaje, fecha, hora_propuesta],
  });
  assert.equal((await resolverSolicitud(db, Number(r.lastInsertRowid), 'aprobada', '', 'ADMIN')).ok, true);
};
/** Lo que hacen api/fichajes.js (DELETE) y api/mantenimiento.js (cerrar-turno). */
const borrarComoGerencia = async (id) => {
  const fila = (await db.execute({ sql: 'SELECT * FROM fichajes WHERE id = ?', args: [id] })).rows[0];
  await db.execute({ sql: 'DELETE FROM fichajes WHERE id = ?', args: [id] });
  await auditar(db, { headers: {} }, {
    tipo_evento: 'FICHAJE_BORRADO', entidad: 'fichajes', entidad_id: String(id), empleado: 'GERENCIA', centro: fila.centro,
    payload: { fila: { ...fila }, por: 'gerencia' },
  });
};

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1'], ['=Malo', 'h2'], ['Nico', 'h3']]);
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await db.execute(`CREATE TABLE fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '',
    corregido INTEGER NOT NULL DEFAULT 0, motivo TEXT NOT NULL DEFAULT '', sin_conexion INTEGER NOT NULL DEFAULT 0)`);
  await db.execute(`CREATE TABLE solicitudes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL,
    centro TEXT NOT NULL DEFAULT '', tipo_solicitud TEXT NOT NULL, fichaje_id INTEGER, tipo_fichaje TEXT NOT NULL,
    fecha TEXT NOT NULL, hora_original TEXT NOT NULL DEFAULT '', hora_propuesta TEXT NOT NULL DEFAULT '',
    motivo TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'pendiente', nota_admin TEXT NOT NULL DEFAULT '',
    creado_en INTEGER NOT NULL, resuelto_en INTEGER)`);
  await prepararRegistro(db);

  // Paola: un turno con descanso al que se le corrige la salida, y una entrada que gerencia borra.
  await F('Paola', 'entrada', '2026-12-02', '10:00:00', { sin_conexion: 1 });
  await F('Paola', 'inicio_descanso', '2026-12-02', '14:00:00');
  await F('Paola', 'fin_descanso', '2026-12-02', '14:30:00');
  const salida = await F('Paola', 'salida', '2026-12-02', '17:00:00');
  await corregir('Paola', 'modificar', 'salida', '2026-12-02', '18:00', salida);
  await borrarComoGerencia(await F('Paola', 'entrada', '2026-12-03', '09:15:00'));
  // Se fue sin fichar y gerencia le cerró el turno (pasada la medianoche, en otro local).
  await F('Paola', 'entrada', '2026-12-05', '18:00:00', { centro: 'La Sastreria BCN' });
  const cierre = await F('Paola', 'salida', '2026-12-06', '02:00:00', {
    centro: 'La Sastreria BCN', corregido: 1, motivo: 'Salida añadida por gerencia: se cerró un turno que quedó sin fichar.' });
  await auditar(db, { headers: {} }, {
    tipo_evento: 'TURNO_CERRADO_A_MANO', entidad: 'fichajes', entidad_id: String(cierre), empleado: 'Paola', centro: 'La Sastreria BCN',
    payload: { entrada: '2026-12-05 18:00:00', salida: '2026-12-06 02:00' },
  });
  await F('=Malo', 'entrada', '2026-11-30', '23:00:00');
  await F('=Malo', 'salida', '2026-12-01', '01:00:00');
  // «Nico» se fusionó en «Nicolás» después de un borrado hecho con el nombre viejo.
  await borrarComoGerencia(await F('Nico', 'entrada', '2026-12-10', '12:00:00'));
  await F('Nicolás', 'entrada', '2026-12-11', '12:00:00');
  await F('Nicolás', 'salida', '2026-12-11', '16:00:00');
  await auditar(db, { headers: {} }, {
    tipo_evento: 'EMPLEADO_FUSIONADO', entidad: 'empleados', empleado: 'Nicolás',
    payload: { origen: 'Nico', destino: 'Nicolás', movidos: {} },
  });
});

const DIC = { desde: '2026-12-01', hasta: '2026-12-31' };

test('el registro de una persona enseña cada cambio: añadido, modificado, borrado y cerrado por gerencia', async () => {
  const reg = await registroDeJornada(db, { empleado: 'Paola', ...DIC });
  assert.deepEqual(reg.cambios.map((c) => [c.fecha, c.accion, c.fichaje, c.antes, c.despues, c.quien]), [
    ['2026-12-02', 'modificado', 'salida', '2026-12-02 17:00', '2026-12-02 18:00', 'Gerencia (lo pidió la persona)'],
    ['2026-12-03', 'borrado', 'entrada', '2026-12-03 09:15', '', 'Gerencia'],
    ['2026-12-05', 'cerrado por gerencia', 'salida', '', '2026-12-06 02:00', 'Gerencia'],
  ]);
  assert.ok(reg.cambios.every((c) => c.cuando > 0));
  assert.ok(!JSON.stringify(reg.cambios).includes('motivo privado'));
  const pdf = await pdfRegistro(reg);
  assert.equal(Buffer.from(pdf.slice(0, 5)).toString(), '%PDF-');
});

test('lo borrado con el nombre viejo sigue saliendo después de unir dos nombres', async () => {
  const reg = await registroDeJornada(db, { empleado: 'Nicolás', ...DIC });
  assert.deepEqual(reg.cambios.map((c) => [c.fecha, c.accion]), [['2026-12-10', 'borrado']]);
});

test('exportar: una fila por tramo, con descansos, total con coma y marcas', async () => {
  const x = await exportarRegistro(db, DIC);
  assert.equal(x.cabecera, 'Persona;Local;Fecha;Entrada;Salida;Descansos;Minutos de descanso;Horas;Corregido;Sin conexión;Cerrado por gerencia;Sin cerrar;Por aprobar');
  assert.ok(x.filas.includes('Paola;Corte de Manga;02/12/2026;10:00;18:00;14:00-14:30;30;7,50;sí;sí;;;'), x.filas.join('\n'));
  assert.ok(x.filas.includes('Paola;La Sastreria BCN;05/12/2026;18:00;02:00 (+1);;0;8,00;sí;;sí;;'), x.filas.join('\n'));
  assert.ok(!x.filas.some((f) => f.includes('=Malo')), 'su turno es del 30 de noviembre');
  assert.equal(x.cabecera_cambios, 'Persona;Local;Fecha;Fichaje;Qué se hizo;Antes;Ahora;Cuándo;Quién');
  assert.equal(x.cambios.length, 4);
  assert.match(x.cambios.find((f) => f.includes('borrado') && f.startsWith('Paola')), /^Paola;Corte de Manga;03\/12\/2026;entrada;borrado;2026-12-03 09:15;;\d\d\/\d\d\/\d{4} \d\d:\d\d:\d\d;Gerencia$/);
});

test('exportar: un nombre que empieza por = no es una fórmula; se puede pedir un solo local', async () => {
  const nov = await exportarRegistro(db, { desde: '2026-11-01', hasta: '2026-11-30' });
  assert.ok(nov.filas[0].startsWith("'=Malo;"), nov.filas[0]);
  const bcn = await exportarRegistro(db, { ...DIC, centro: 'la sastreria bcn' });
  assert.equal(bcn.filas.length, 1);
  assert.equal(bcn.cambios.length, 1);
});

test('exportar: como mucho un mes por trozo y fechas válidas', async () => {
  await assert.rejects(exportarRegistro(db, { desde: '2026-01-01', hasta: '2026-12-31' }), /mes/);
  await assert.rejects(exportarRegistro(db, { desde: 'ayer', hasta: '2026-12-31' }), /AAAA-MM-DD/);
});

test('borrar una ausencia deja constancia de lo que había y quién', async () => {
  const r = await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Paola', '2026-12-20', '2026-12-24', 'vacaciones')");
  const id = Number(r.lastInsertRowid);
  await borrarAusencia(db, { headers: {} }, id);
  assert.equal((await db.execute({ sql: 'SELECT 1 FROM horario_ausencias WHERE id = ?', args: [id] })).rows.length, 0);
  const a = (await db.execute("SELECT empleado, payload FROM evento_auditoria WHERE tipo_evento = 'AUSENCIA_BORRADA'")).rows;
  assert.equal(a.length, 1);
  assert.equal(a[0].empleado, 'Paola');
  assert.equal(JSON.parse(a[0].payload).antes.hasta, '2026-12-24');
});
