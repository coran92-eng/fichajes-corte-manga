// Pruebas directas de módulos que solo se probaban de rebote: horas con ausencias, «Mis horas», equipo,
// bolsa por restricciones, el PDF del cuadrante, las cuentas de gerencia y quién puede ver qué.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { baseDePrueba, crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const lib = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { horasQueTocan, horasDeCompensacion } = await import('../api/_horas-ausencia.js');
const { misHoras } = await import('../api/_mis-horas.js');
const { fichaPersona, equipoDe } = await import('../api/_equipo.js');
const { bolsaPorRestricciones } = await import('../api/_restricciones-bolsa.js');
const { pdfCuadrante } = await import('../api/_cuadrante-pdf.js');
const cuentas = await import('../api/_cuentas.js');
const acceso = await import('../api/_acceso.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { prepararBolsa } = await import('../api/_festivos.js');

const db = baseDePrueba();
const CM = 'Corte de Manga';
const F = (emp, tipo, fecha, hora, centro = CM) => db.execute({
  sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)',
  args: [emp, tipo, fecha, hora, msDeMadrid(fecha, hora), centro],
});
const turno = (emp, fecha, entrada, salida) => db.execute({
  sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, ?, ?, '', 'validado', 1)",
  args: [emp, CM, fecha, entrada, salida],
});

before(async () => {
  await crearEmpleados(db, [['Ana', 'h1'], ['Berto', 'h2'], ['Otro', '']]);
  await db.execute("UPDATE empleados SET centro = 'La Sastreria BCN' WHERE nombre = 'Otro'");
  await lib.initSchema(db);
  await prepararEsquemaHorarios(db);
  await prepararBolsa(db);
  await db.execute(`CREATE TABLE fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '',
    corregido INTEGER NOT NULL DEFAULT 0, device_id TEXT NOT NULL DEFAULT '', motivo TEXT NOT NULL DEFAULT '')`);
  for (const n of ['Ana', 'Berto']) {
    await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, horas_contrato) VALUES (?, ?, 40)", args: [n, CM] });
  }
  // La noche del cambio de hora (25 oct, se repiten las 2:00) y la noche que cruza de mes.
  await F('Ana', 'entrada', '2026-10-24', '22:00:00');
  await F('Ana', 'salida', '2026-10-25', '04:00:00');
  await F('Ana', 'entrada', '2026-10-31', '22:00:00');
  await F('Ana', 'salida', '2026-11-01', '02:00:00');
  await F('Berto', 'entrada', '2026-10-31', '12:00:00');
  await F('Berto', 'salida', '2026-10-31', '15:00:00');
  await turno('Ana', '2026-10-31', '22:00', '02:00');
  await turno('Berto', '2026-10-31', '12:00', '15:00');
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Ana', '2026-11-04', '2026-11-04', 'vacaciones')");
});

// ── horas con ausencias ─────────────────────────────────────────────────────
test('horas que tocan: vacaciones por días naturales, compensación por su jornada, nunca menos de cero', () => {
  assert.equal(horasQueTocan(40, 7), 40);
  assert.equal(horasQueTocan(40, 7, [{ tipo: 'vacaciones', dias: 1 }]), 40 * 6 / 7);
  assert.equal(horasQueTocan(40, 7, [{ tipo: ' Compensacion ', dias: 2 }]), 24);
  assert.equal(horasQueTocan(40, 7, [{ tipo: 'compensacion', dias: 2, horas_dia: 6 }]), 28);
  assert.equal(horasQueTocan(20, 7, [{ tipo: 'compensacion', dias: 4, horas_dia: 9 }]), 0);
  assert.equal(horasDeCompensacion({ horas_dia: '' }, 30), 6);
  assert.equal(horasDeCompensacion({ horas_dia: 0 }, 30), 0, 'cero puesto a mano es cero');
});

// ── Mis horas ───────────────────────────────────────────────────────────────
const AHORA = msDeMadrid('2026-11-10', '12:00');

test('«Mis horas»: el turno de la noche de fin de mes es del mes en que empieza, y el del cambio de hora dura 7 h', async () => {
  const oct = await misHoras(db, { nombre: 'Ana', mes: '2026-10', ahora: AHORA });
  assert.deepEqual(oct.dias.map((d) => [d.fecha, d.minutos]), [['2026-10-24', 420], ['2026-10-31', 240]]);
  assert.equal(oct.dias[1].tramos[0].salida, '02:00 (+1)');
  assert.equal(oct.dias[1].sin_fichar, false);
  const nov = await misHoras(db, { nombre: 'Ana', mes: '2026-11', ahora: AHORA });
  assert.deepEqual(nov.dias, [], 'la salida de la 1:00 del día 1 no abre un día en noviembre');
  assert.ok(!JSON.stringify([oct, nov]).includes('Berto'), 'nada de otra persona');
  await assert.rejects(misHoras(db, { nombre: 'Ana', mes: 'octubre' }), /Mes no válido/);
});

test('un empleado no puede leer lo de otro pidiéndolo por su nombre', async () => {
  const sesion = { 'x-sesion-empleado': lib.emitirSesionEmpleado('Ana', 'h1') };
  const pedir = async (query) => {
    const res = respuesta();
    await atenderModulo(db, peticion({ query, headers: sesion }), res, { ahora: () => AHORA });
    return res;
  };
  const mias = await pedir({ modulo: 'mis-horas', mes: '2026-10', nombre: 'Berto', empleado: 'Berto' });
  assert.equal(mias.body.nombre, 'Ana');
  assert.ok(mias.body.fichajes.every((f) => ['2026-10-24', '2026-10-25', '2026-10-31'].includes(f.fecha)));
  assert.equal((await pedir({ modulo: 'persona', nombre: 'Berto' })).statusCode, 403);
  assert.equal((await pedir({ modulo: 'equipo', centro: CM })).statusCode, 403);
  assert.equal((await pedir({ modulo: 'registro', empleado: 'Berto', desde: '2026-10-01', hasta: '2026-10-31' })).statusCode, 403);
});

// ── equipo ──────────────────────────────────────────────────────────────────
test('equipo: solo la gente del local; la ficha no mezcla turnos ni ausencias de otros', async () => {
  const e = await equipoDe(db, 'corte de manga', msDeMadrid('2026-10-31', '23:00'));
  assert.deepEqual(e.personas.map((p) => p.nombre), ['Ana', 'Berto']);
  assert.equal(e.mes, '2026-10');
  assert.equal(e.personas[0].contrato_semanal_h, 40);
  const ana = await fichaPersona(db, ' ana ', msDeMadrid('2026-11-02', '10:00'));
  assert.equal(ana.nombre, 'Ana');
  assert.equal(ana.tiene_pin, true);
  assert.deepEqual(ana.ausencias.map((a) => [a.desde, a.tipo]), [['2026-11-04', 'vacaciones']]);
  assert.deepEqual(ana.proximos, [], 'el turno del 31 ya ha pasado');
  assert.ok(!('pin_hash' in ana));
  assert.equal(await fichaPersona(db, 'Nadie'), null);
});

// ── bolsa por restricciones ─────────────────────────────────────────────────
test('bolsa: semana a caballo de dos años con vacaciones en miércoles', async () => {
  const lunes = '2026-12-28';
  for (const f of ['2026-12-28', '2026-12-29', '2026-12-31', '2027-01-01']) await turno('Berto', f, '18:00', '02:00');   // 32 h
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Berto', '2026-12-30', '2026-12-30', 'vacaciones')");
  await db.execute({
    sql: "INSERT INTO horario_restricciones (centro, empleado, fecha, tipo, creado_en, de_su_parte) VALUES (?, 'Berto', '2027-01-02', 'dia', 1, 1)",
    args: [CM],
  });
  const deps = { ahora: () => AHORA, enviarPush: async () => ({ enviados: 0 }) };
  await prepararBolsa(db);
  await db.execute("INSERT INTO festivos_bolsa_inicio (empleado, inicio, saldo_inicial_h) VALUES ('Berto', '2026-01-01', 10)");
  assert.deepEqual(await bolsaPorRestricciones(db, { centro: CM, lunes }, deps), [{ empleado: 'Berto', horas: 0, pregunta: 'pendiente', faltan: 2.5, tiene: 10 }]);
  const m = (await db.execute("SELECT fecha, horas, nota FROM bolsa_preguntas WHERE empleado = 'Berto'")).rows[0];
  assert.equal(m.fecha, '2027-01-02');
  assert.match(m.nota, /^Semana del 28\/12: 32 h de 34,5 .*sáb 2: no puede en todo el día/);
  assert.deepEqual(await bolsaPorRestricciones(db, { centro: CM, lunes }, deps), [], 'volver a calcular no duplica');
  assert.deepEqual(await bolsaPorRestricciones(db, { centro: CM, lunes: 'mañana' }, deps), []);
});

// ── PDF del cuadrante ───────────────────────────────────────────────────────
function textosDelPdf(bytes) {
  const b = Buffer.from(bytes);
  let salida = '';
  for (let i = b.indexOf('stream'); i !== -1; i = b.indexOf('stream', i + 6)) {
    const ini = b.indexOf('\n', i) + 1;
    try { salida += inflateSync(b.subarray(ini, b.indexOf('endstream', ini))).toString('latin1'); } catch { /* no es texto */ }
  }
  return [...salida.matchAll(/<([0-9A-Fa-f]+)> Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1'));
}

test('PDF del cuadrante: una hoja apaisada, con turnos de madrugada, ausencias y nombres raros, cruzando de año', async () => {
  const dia = (fecha, nombre, filas = []) => ({ fecha, nombre, filas });
  const c = {
    centro: CM, lunes: '2026-12-28', publicado: false,
    dias: [
      dia('2026-12-28', 'Lunes', [
        { empleado: 'Ana 🎉', tipo: 'turno', tramos: [{ desde: '18:00', hasta: '02:00', rol: 'sala' }], descanso: '22:00', horas: 7.5 },
        { empleado: 'Berto', tipo: 'ausencia', ausencia: 'vacaciones' },
      ]),
      dia('2026-12-29', 'Martes', [{ empleado: 'Berto', tipo: 'revision' }]),
      ...['Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'].map((n, i) => dia(i < 2 ? `2026-12-3${i}` : `2027-01-0${i - 1}`, n)),
    ],
  };
  const bytes = await pdfCuadrante(c);
  const { PDFDocument } = await import('pdf-lib');
  const paginas = (await PDFDocument.load(bytes)).getPages();
  assert.equal(paginas.length, 1);
  assert.ok(paginas[0].getWidth() > paginas[0].getHeight());
  const textos = textosDelPdf(bytes);
  for (const t of ['ANA', 'BERTO', '7,5', 'CAMBIO EN REVISIÓN', 'V A C A C I O N E S']) assert.ok(textos.includes(t), `falta «${t}»: ${textos.join('|')}`);
  assert.ok(textos.some((t) => t.includes('al 3 de enero de 2027') && t.includes('PROPUESTA SIN VALIDAR')));
});

// ── cuentas de gerencia ─────────────────────────────────────────────────────
test('cuentas: solo reciben las activas, por local o persona; una cuenta borrada deja de valer', async () => {
  await cuentas.prepararTablaCuentas(db);
  const alta = (nombre, activa, locales, personas) => db.execute({
    sql: "INSERT INTO cuentas_gerencia (nombre, pin_hash, activa, locales, personas) VALUES (?, 'x', ?, ?, ?)", args: [nombre, activa, locales, personas],
  });
  await alta('Uno', 1, '["Corte de Manga"]', '[]');
  await alta('Dos', 1, '[]', '["Ana"]');
  await alta('Apagada', 0, '["Corte de Manga"]', '["Ana"]');
  await alta('Rota', 1, 'no es json', '{}');
  assert.deepEqual(await cuentas.cuentasQueReciben(db, { centro: ' corte de manga ' }, 'g'), ['g:1']);
  assert.deepEqual(await cuentas.cuentasQueReciben(db, { centro: 'La Sastreria BCN', empleado: 'ANA' }, 'g'), ['g:2']);
  assert.deepEqual(await cuentas.cuentasQueReciben(db, {}, 'g'), []);
  assert.deepEqual(await cuentas.cuentasQueSiguen(db, '', 'g'), []);
  await cuentas.cargarCuenta(db, 2);
  assert.equal(cuentas.CUENTAS.get('2').nombre, 'Dos');
  await db.execute('DELETE FROM cuentas_gerencia WHERE id = 2');
  await cuentas.cargarCuenta(db, 2);
  assert.equal(cuentas.CUENTAS.has('2'), false);
});

// ── quién pide ──────────────────────────────────────────────────────────────
test('acceso: un testigo tocado no vale y de un compañero no se ven sus datos sensibles', async () => {
  const bueno = lib.emitirSesionEmpleado('Ana', 'h1');
  const [nombre, ...resto] = bueno.split('.');
  const pide = (t) => acceso.quienPide(db, peticion({ headers: { 'x-sesion-empleado': t } }));
  assert.equal((await pide(bueno)).nombre, 'Ana');
  assert.equal(await pide([Buffer.from('Berto').toString('base64url'), ...resto].join('.')), null);
  assert.ok(nombre);
  assert.equal(await acceso.quienPide(db, peticion(), CM), null, 'un local sin red configurada no es «el local»');
  const filas = [{ empleado: 'ANA', motivo: 'médico', device_id: 'a' }, { empleado: 'Berto', motivo: 'juicio', device_id: 'b', qr_ventana: 1 }];
  assert.deepEqual(acceso.sinSensibles(filas, 'ana'), [filas[0], { empleado: 'Berto' }]);
  const ahora = msDeMadrid('2026-11-10', '12:00');
  assert.equal(acceso.ventanaDeEquipo(ahora - acceso.VENTANA_EQUIPO_MS, undefined, ahora), true);
  assert.equal(acceso.ventanaDeEquipo(ahora - acceso.VENTANA_EQUIPO_MS - 1, undefined, ahora), false);
  assert.equal(acceso.ventanaDeEquipo('', '', ahora), false);
});
