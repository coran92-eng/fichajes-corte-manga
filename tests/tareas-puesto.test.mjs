// Las tareas le tocan a quien ocupa ese puesto en el horario a esa hora (Coran, 9 dic 2026).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { crearEmpleados } from './ayuda.mjs';
import { msDeMadrid } from '../api/_reloj.js';
import { asignarPorPuesto } from '../api/_tareas-puesto.js';

const db = createClient({ url: ':memory:' });
const CM = 'Corte de Manga';
const D = '2026-12-11';
const H = (empleado, e, s, rol = 'sala', extra = {}) => db.execute({
  sql: `INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en, rol_primera, hora_cambio, rol_segunda)
        VALUES (?, ?, ?, ?, ?, '2026-W50', ?, 1, ?, ?, ?)`,
  args: [empleado, extra.centro || CM, extra.fecha || D, e, s, extra.estado || 'validado', rol, extra.cambio || '', extra.rol2 || ''],
});
const T = (id, rol, ini, fin, finDia = D) => ({ id, rol_responsable: rol, ventana_inicio_ts: msDeMadrid(D, ini), ventana_fin_ts: msDeMadrid(finDia, fin) });

before(async () => {
  await crearEmpleados(db, [['Maikel', 'h1'], ['Albert', 'h2'], ['Carlos', 'h3'], ['Victor', 'h4'], ['Jacko', 'h5'], ['Niko', 'h6']]);
  await db.execute("UPDATE empleados SET rol = 'encargado' WHERE nombre = 'Albert'");
  await H('Maikel', '07:30', '15:30');
  await H('Albert', '15:00', '23:00');
  await H('Carlos', '17:00', '01:00');
  await H('Victor', '15:00', '22:30', 'sala', { cambio: '17:30', rol2: 'cocina' });
  await H('Jacko', '10:00', '18:00', 'cocina');
  await H('Niko', '17:30', '00:00', 'cocina');
  await H('Niko', '09:00', '12:00', 'sala', { estado: 'rechazado' });          // rechazado: no cuenta
  await H('Maikel', '18:00', '23:00', 'sala', { centro: 'La Sastreria BCN' }); // otro local: no cuenta
});

const quien = async (tareas) => Object.fromEntries((await asignarPorPuesto(db, CM, D, tareas)).map((t) => [t.id, t.responsables]));

test('sala por la mañana: quien abre en sala; cocina: quien está en cocina', async () => {
  const r = await quien([T('terraza', 'SALA', '08:30', '09:30'), T('camaras', 'COCINA', '10:00', '11:00')]);
  assert.deepEqual(r.terraza, ['Maikel']);
  assert.deepEqual(r.camaras, ['Jacko']);
});

test('quien cambia de puesto a mitad de turno: sala antes del cambio y cocina después', async () => {
  const r = await quien([T('repaso', 'SALA', '16:00', '17:00'), T('cena', 'COCINA', '19:00', '20:00')]);
  assert.deepEqual(r.repaso, ['Albert', 'Victor']);
  assert.deepEqual(r.cena, ['Niko', 'Victor'], 'por hora de entrada en el puesto y, a la par, por nombre');
});

test('barra sin nadie en barra: le toca a sala; limpieza: a quien cierra; encargado: al encargado con turno', async () => {
  const r = await quien([
    T('cafetera', 'BARRA', '23:30', '01:00', '2026-12-12'),
    T('limpieza', 'LIMPIEZA', '23:30', '01:30', '2026-12-12'),
    T('caja', 'ENCARGADO', '22:00', '23:00'),
  ]);
  assert.deepEqual(r.cafetera, ['Carlos']);
  assert.deepEqual(r.limpieza, ['Carlos', 'Niko']);
  assert.deepEqual(r.caja, ['Albert']);
});

test('nadie en ese puesto a esa hora: sin nadie (y se ve)', async () => {
  const r = await asignarPorPuesto(db, CM, D, [T('temprano', 'COCINA', '07:00', '08:00')]);
  assert.deepEqual(r[0].responsables, []);
  assert.equal(r[0].asignacion, 'horario');
});

test('sin horario ese día: se queda como estaba (por el puesto de la ficha)', async () => {
  const r = await asignarPorPuesto(db, CM, '2026-12-25', [T('x', 'SALA', '08:30', '09:30')]);
  assert.equal(r[0].asignacion, 'sin_horario');
  assert.deepEqual(r[0].responsables, []);
});
