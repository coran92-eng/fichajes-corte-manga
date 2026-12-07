import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba } from './ayuda.mjs';
import { prepararEsquemaHorarios } from '../api/_horarios-esquema.js';
import { enviarPush, guardarSuscripcion } from '../api/_push.js';

const sub = (n) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: `p${n}`, auth: `a${n}` } });

test('los avisos llegan a quien toca y las suscripciones caducadas se borran', async () => {
  const db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  await guardarSuscripcion(db, 'Paola', sub(1));
  await guardarSuscripcion(db, 'Paola', sub(2));   // segundo móvil
  await guardarSuscripcion(db, 'Albert', sub(3));
  const llegan = [];
  const enviar = async (s, carga) => {
    if (s.endpoint.endsWith('/2')) { const e = new Error('Gone'); e.statusCode = 410; throw e; }
    llegan.push([s.endpoint, JSON.parse(carga).titulo]);
  };
  const r = await enviarPush(db, [' paola'], { titulo: 'Ya está tu horario', cuerpo: '', url: '/' }, { enviar });
  assert.deepEqual(r, { enviados: 1, borrados: 1 });
  assert.deepEqual(llegan, [['https://push.example/1', 'Ya está tu horario']]);
  const quedan = await db.execute('SELECT endpoint FROM push_suscripciones ORDER BY endpoint');
  assert.deepEqual(quedan.rows.map((f) => f.endpoint), ['https://push.example/1', 'https://push.example/3']);
  const todos = await enviarPush(db, 'todos', { titulo: 'Plazo abierto' }, { enviar });
  assert.equal(todos.enviados, 2);
});

test('sin llaves VAPID no se envía nada y no falla', async () => {
  const db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  await guardarSuscripcion(db, 'Paola', sub(1));
  const r = await enviarPush(db, 'todos', { titulo: 'x' });
  assert.deepEqual(r, { enviados: 0, borrados: 0, sinConfigurar: true });
});
