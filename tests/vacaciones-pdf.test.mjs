// El calendario de vacaciones del año en PDF: qué sale, qué no sale nunca y quién lo descarga.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { PDFDocument } from 'pdf-lib';
import { baseDePrueba, crearEmpleados, peticion, respuesta, textosDelPdf } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable, emitirSesionEmpleado } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { pdfVacaciones, diasDelEquipo } = await import('../api/_vacaciones-pdf.js');

const db = baseDePrueba();
const CM = 'Corte de Manga';
const A = (empleado, desde, hasta, tipo = 'vacaciones') => ({ empleado, desde, hasta, tipo });
const pedir = async (headers, query = {}) => {
  const res = respuesta();
  await atenderModulo(db, peticion({ query: { modulo: 'vacaciones', anio: '2027', centro: CM, formato: 'pdf', ...query }, headers }), res, { ahora: () => msDeMadrid('2027-01-01', '20:30') });
  return res;
};

before(async () => {
  await crearEmpleados(db, [['Ana', 'h1'], ['Berto', 'h2'], ['Carla', 'h3'], ['Cuenta de prueba', 'h4'], ['Exdani', 'h5'], ['Exeva', 'h6']]);
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  for (const [n, activo] of [['Ana', 1], ['Berto', 1], ['Carla', 1], ['Exdani', 0], ['Exeva', 0]]) {
    await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES (?, ?, ?, 40, ?)', args: [n, CM, 'sala', activo] });
  }
  for (const a of [A('Exeva', '2027-01-04', '2027-01-05', 'compensacion'), A('Ana', '2027-12-13', '2027-12-19'), A('Ana', '2027-12-20', '2027-12-26'), A('Ana', '2027-06-24', '2027-06-24', 'compensacion'),
    A('Berto', '2027-03-01', '', 'baja'), A('Carla', '2027-08-02', '2027-08-15')]) {
    await db.execute({ sql: 'INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES (?, ?, ?, ?)', args: [a.empleado, a.desde, a.hasta, a.tipo] });
  }
  await db.execute("INSERT INTO horario_festivos (fecha, nombre) VALUES ('2027-12-25', 'Navidad')");
});

test('tres hojas apaisadas con los doce meses y las fechas de cada uno; las bajas no salen', async () => {
  const r = await pedir({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.headers['Content-Type'], 'application/pdf');
  assert.match(r.headers['Content-Disposition'], /^attachment; filename="Vacaciones 2027 Corte de Manga\.pdf"/);
  const hojas = (await PDFDocument.load(r.body)).getPages();
  assert.equal(hojas.length, 3);
  assert.ok(hojas.every((h) => h.getWidth() > h.getHeight()));
  const textos = textosDelPdf(r.body);
  for (const t of ['Enero', 'Junio', 'Julio', 'Diciembre', '25 Navidad', '13 \u0096 26 dic', 'Compensación: 24 jun', '14 días + 1 de compensación', '2 \u0096 15 ago', 'Nada aprobado todavía']) {
    assert.ok(textos.includes(t), `falta «${t}»: ${textos.filter((x) => x.length > 2).join('|')}`);
  }
  assert.ok(textos.some((t) => t.includes('Solo lo ya aprobado, a 1 de enero de 2027')));
  assert.equal(textos.filter((t) => t === 'V').length - 53, 28, 'una V por cada día de vacaciones, además de los 53 viernes de 2027');
  assert.ok(!textos.some((t) => /baja/i.test(t)), 'es un dato de salud');
  assert.ok(textos.includes('Berto'), 'está en el equipo aunque no tenga nada aprobado');
  assert.ok(!textos.includes('Exdani') && !textos.includes('Cuenta de prueba'), 'quien ya no está no sale');
  assert.ok(textos.includes('Exeva'), 'salvo que tenga días ese año');
});

test('lo descargan encargado y gerencia; el equipo no', async () => {
  assert.equal((await pedir({ 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') })).statusCode, 200);
  assert.equal((await pedir({ 'x-sesion-empleado': emitirSesionEmpleado('Ana', 'h1') })).statusCode, 403);
  assert.equal((await pedir({})).statusCode, 403);
});

test('unas vacaciones que cruzan el año se escriben enteras y cuentan solo los días de ese año; la baja las interrumpe', () => {
  const [ana, berto] = diasDelEquipo({
    anio: 2027, personas: [{ nombre: 'Ana' }, { nombre: 'Berto' }],
    ausencias: [A('Ana', '2026-12-28', '2027-01-03'), A('ana ', '2027-12-27', '2028-01-02'), A('Berto', '2027-05-03', '2027-05-09'), A('Berto', '2027-05-05', '2027-05-06', 'baja')],
  });
  assert.equal(ana.vacaciones, 8);
  assert.deepEqual(ana.tramos.map((t) => [t.desde, t.hasta]), [['2026-12-28', '2027-01-03'], ['2027-12-27', '2028-01-02']]);
  assert.equal(berto.vacaciones, 5);
  assert.deepEqual(berto.tramos.map((t) => [t.desde, t.hasta]), [['2027-05-03', '2027-05-04'], ['2027-05-07', '2027-05-09']]);
});

test('con mucha gente la lista sigue en otra hoja, y sin nadie no falla', async () => {
  const datos = (n) => ({ anio: 2027, centro: CM, hoy: '2027-01-01', festivos: [], ausencias: [], personas: Array.from({ length: n }, (_, i) => ({ nombre: `Persona ${i} 🎉` })) });
  assert.equal((await PDFDocument.load(await pdfVacaciones(datos(30)))).getPageCount(), 4);
  assert.equal((await PDFDocument.load(await pdfVacaciones(datos(0)))).getPageCount(), 3);
});

test('en el móvil abre el menú de compartir; si el sistema pide otro toque, usa el que ya está preparado; en el ordenador se descarga', async () => {
  const montar = ({ movil, compartir }) => {
    const bajados = [];
    const ctx = vm.createContext({
      File, fetch: async () => ({ ok: true, blob: async () => new Blob(['%PDF']) }), setTimeout: () => 0, matchMedia: () => ({ matches: movil }),
      navigator: { canShare: () => true, share: compartir }, alert: (t) => bajados.push(t), URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
      document: { createElement: () => ({ click() { bajados.push(this.download); }, remove() {} }), body: { appendChild() {} } },
    });
    vm.runInContext(readFileSync(new URL('../compartir-pdf.js', import.meta.url), 'utf8'), ctx);
    return { ctx, bajados };
  };
  const boton = { textContent: 'Descargar 2027 en PDF' };
  const compartidos = [];
  let veces = 0;
  const m = montar({ movil: true, compartir: async ({ files }) => { if (!veces++) throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); compartidos.push(files[0].name); } });
  let listo = null;
  const preparar = async () => { listo = await m.ctx.pedirPdf('/api/x', 'V.pdf'); return listo; };
  await m.ctx.compartirPdf(boton, listo, preparar);
  assert.equal(boton.textContent, 'Listo: toca otra vez');
  await m.ctx.compartirPdf(boton, listo, () => assert.fail('ya estaba preparado'));
  assert.deepEqual(compartidos, ['V.pdf']);
  const o = montar({ movil: false, compartir: () => assert.fail('en el ordenador no') });
  await o.ctx.compartirPdf({ textContent: '' }, null, () => o.ctx.pedirPdf('/api/x', 'V.pdf'));
  await o.ctx.compartirPdf({ textContent: '' }, null, async () => null);
  assert.deepEqual(o.bajados, ['V.pdf', 'No se ha podido preparar el PDF. Prueba otra vez.']);
});
