// Qué botones quedan encendidos sin cobertura: lo último conocido más lo que está sin enviar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { estadoDeFichar, botonesDe } from '../estado-fichaje.js';

const AHORA = Date.UTC(2026, 11, 22, 0, 30);
const hace = (tipo, horas, empleado = 'Ana') => ({ tipo, empleado, timestamp: AHORA - horas * 3600000 });
const frio = (extra) => estadoDeFichar({ empleado: 'Ana', ahora: AHORA, sinServidor: true, ...extra });
const encendidos = (e) => Object.keys(e.botones).filter((k) => e.botones[k]);

test('abrir sin red después de una entrada deja fichar la salida', () => {
  const e = frio({ conocido: hace('entrada', 8) });
  assert.deepEqual(encendidos(e), ['salida', 'inicio_descanso']);
  assert.equal(e.dudoso, false);
});

test('abrir sin red después de una salida deja fichar la entrada', () => {
  assert.deepEqual(encendidos(frio({ conocido: hace('salida', 12) })), ['entrada']);
});

test('entrada en la cola: sin red se puede fichar la salida', () => {
  const e = frio({ conocido: hace('salida', 20), cola: [hace('entrada', 5)] });
  assert.equal(e.ultimo.enCola, true);
  assert.deepEqual(encendidos(e), ['salida', 'inicio_descanso']);
});

test('lo de la cola de otra persona no cuenta, ni lo más viejo que lo del servidor', () => {
  assert.equal(frio({ conocido: hace('salida', 1), cola: [hace('entrada', 0.5, 'Bruno'), hace('entrada', 3)] }).tipo, 'salida');
});

test('un fichaje rechazado ya no está en la cola: vuelve a mandar lo del servidor', () => {
  assert.equal(frio({ conocido: hace('salida', 2), cola: [] }).tipo, 'salida');
  assert.deepEqual(encendidos(frio({ cola: [] })), ['entrada', 'salida']);
});

test('sin saber nada, o con algo de hace más de 16 h: entrada y salida', () => {
  for (const e of [frio({}), frio({ conocido: hace('salida', 17) }), frio({ conocido: hace('entrada', 17), olvidado: true })]) {
    assert.equal(e.dudoso, true);
    assert.deepEqual(encendidos(e), ['entrada', 'salida']);
  }
});

test('con servidor no hay dudas, y con un envío en marcha no se enciende nada', () => {
  assert.deepEqual(encendidos(estadoDeFichar({ empleado: 'Ana', ahora: AHORA })), ['entrada']);
  assert.deepEqual(encendidos(frio({ conocido: hace('entrada', 1), enCurso: true })), []);
  assert.deepEqual(Object.values(botonesDe('entrada', { olvidado: true })), [false, false, false, false]);
  assert.deepEqual(botonesDe('inicio_descanso'), { entrada: false, salida: false, inicio_descanso: false, fin_descanso: true });
});

test('el import de app.js está en la precarga con el mismo ?v=', () => {
  const leer = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const url = leer('app.js').match(/from '\.(\/estado-fichaje\.js\?v=\d+)'/)[1];
  assert.ok(leer('sw.js').includes(`'${url}'`));
});
