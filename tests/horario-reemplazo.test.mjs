// Importar el Excel encima de una semana guardada: qué turnos viejos sobran.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cambiosAlImportar } from '../horario-reemplazo.js';

const h = (empleado, fecha, id) => ({ id, empleado, fecha, hora_entrada: '10:00', hora_salida: '18:00' });

test('se quitan los de quien ahora libra o está de vacaciones; quien no sale se pregunta', () => {
  const dias = [
    { fecha: '2027-01-11', personas: [{ nombre: 'ANA', estado: 'turno' }, { nombre: 'Bruno', estado: 'libre' }, { nombre: 'Zoe', estado: 'libre' }] },
    { fecha: '2027-01-12', personas: [{ nombre: 'Ana', estado: 'vacaciones' }] },
  ];
  const guardadas = [h('Ana', '2027-01-11', 1), h('Ana', '2027-01-12', 2), h('Bruno', '2027-01-11', 3),
    h('Bruno', '2027-01-12', 4), h('Carla', '2027-01-11', 5), h('Zoe', '2027-01-11', 6), h('Ana', '2027-01-13', 7),
    h('ana', '2027-01-11', 8)];
  const r = cambiosAlImportar(dias, guardadas, ['Ana', 'Bruno', 'Carla']);
  // El 1 lo pisa el turno nuevo; el 8 es de Ana escrito de otra forma; Bruno el 12 no tiene fila: libra.
  assert.deepEqual(r.quitar.map((x) => x.id), [2, 3, 4, 8]);
  assert.deepEqual(r.ausentes.map((a) => [a.nombre, a.turnos.length]), [['Carla', 1], ['Zoe', 1]]);
  assert.deepEqual(r.sinDia.map((x) => x.id), [7]);
});

test('un bloque sin fecha no quita nada', () => {
  const r = cambiosAlImportar([{ fecha: null, personas: [{ nombre: 'Ana', estado: 'libre' }] }], [h('Ana', '2027-01-11', 1)], ['Ana']);
  assert.deepEqual(r.quitar, []);
});
