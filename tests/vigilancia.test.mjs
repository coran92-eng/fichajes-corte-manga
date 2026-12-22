// Que alguien se entere cuando algo falla, sin molestar de más y sin romper nada; y avisos al móvil solo
// a los servicios de push conocidos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba } from './ayuda.mjs';
import { prepararEsquemaHorarios } from '../api/_horarios-esquema.js';
import { registrarFallo, faltanClaves } from '../api/_vigilancia.js';
import { enviarPush, guardarSuscripcion } from '../api/_push.js';

const T = Date.UTC(2026, 11, 22, 14, 52); // 15:52 en Madrid
const MIN = 60_000;

test('un fallo repetido se agrupa y avisa a gerencia como mucho una vez cada 6 h por origen', async () => {
  const db = baseDePrueba();
  const avisos = [];
  const d = (ahora) => ({ ahora: () => ahora, avisar: async (t) => { avisos.push(t); } });
  for (let i = 0; i < 50; i++) await registrarFallo(db, 'fichar', new Error(`no such column x${i} ${i}`), d(T + i));
  assert.equal(avisos.length, 1);
  assert.match(avisos[0], /La app ha dado un fallo en fichar: 1 vez desde las 15:52/);
  const filas = (await db.execute("SELECT * FROM fallos_servidor")).rows;
  assert.ok(filas.length <= 21, `un bucle no llena la tabla (${filas.length})`);
  assert.equal(filas.reduce((s, f) => s + Number(f.veces), 0), 50);
  await registrarFallo(db, 'fichar', new Error('otra vez'), d(T + 361 * MIN));
  assert.equal(avisos.length, 2);
  assert.match(avisos[1], /50 veces desde las 15:52/);
});

test('no avisa de un 4xx, no guarda datos personales y nunca lanza ni se queda colgado', async () => {
  const db = baseDePrueba();
  const avisos = [];
  const avisar = async (t) => { avisos.push(t); };
  const e4 = new Error('Gone'); e4.statusCode = 410;
  await registrarFallo(db, 'push', e4, { avisar });
  assert.equal(avisos.length, 0);
  await registrarFallo(db, 'bot', new Error('falló "Paola R." paola@x.es https://api.telegram.org/bot123:SECRETO/x'), { avisar });
  const m = (await db.execute('SELECT mensaje FROM fallos_servidor')).rows[0].mensaje;
  assert.doesNotMatch(m, /Paola|paola@|SECRETO|telegram\.org/);
  await registrarFallo(null, 'x', new Error('sin base'), { avisar });
  const inicio = Date.now();
  await registrarFallo(db, 'lento', new Error('a'), { avisar: () => new Promise(() => {}), espera: 100 });
  assert.ok(Date.now() - inicio < 1000);
});

test('faltanClaves dice qué secreto falta', () => {
  delete process.env.CRON_SECRET;
  process.env.TELEGRAM_BOT_TOKEN = 't';
  delete process.env.TELEGRAM_WEBHOOK_SECRET;
  delete process.env.TELEGRAM_EMPLEADOS_BOT_TOKEN;
  assert.deepEqual(faltanClaves(), ['CRON_SECRET', 'TELEGRAM_WEBHOOK_SECRET']);
  Object.assign(process.env, { CRON_SECRET: 'c', TELEGRAM_WEBHOOK_SECRET: 's' });
  assert.deepEqual(faltanClaves(), []);
});

test('solo se admiten suscripciones de los servicios de push conocidos', async () => {
  const db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  const sub = (endpoint) => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } });
  for (const ok of ['https://fcm.googleapis.com/fcm/send/1', 'https://updates.push.services.mozilla.com/wpush/v2/2',
    'https://web.push.apple.com/3', 'https://api.push.apple.com/4', 'https://wns2-db5p.notify.windows.com/w/?token=5']) {
    await guardarSuscripcion(db, 'Paola', sub(ok));
  }
  for (const mal of ['https://push.example/1', 'http://fcm.googleapis.com/1', 'https://fcm.googleapis.com.evil.com/1',
    'https://169.254.169.254/x', 'https://evilpush.apple.com.es/1', 'https://fcm.googleapis.com@evil.com/1', 'nada']) {
    await assert.rejects(guardarSuscripcion(db, 'Paola', sub(mal)), /no admitid/, mal);
  }
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM push_suscripciones')).rows[0].n, 5);
  // Una guardada antes del filtro no se le manda nada.
  await db.execute("INSERT INTO push_suscripciones (endpoint, empleado, p256dh, auth, creado_en) VALUES ('https://evil.example/x', 'Albert', 'p', 'a', 1)");
  assert.deepEqual(await enviarPush(db, ['Albert'], { titulo: 't' }), { enviados: 0, borrados: 0 });
});
