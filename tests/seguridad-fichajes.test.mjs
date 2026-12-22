// Fallos de seguridad del fichaje: cada prueba reproduce el ataque y, al lado, el camino legítimo.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'seg-')), 's.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '' });

const L = await import('../api/_tareas-lib.js');
const fichajes = (await import('../api/fichajes.js')).default;
const db = createClient({ url: URL_BD });

const CM = 'Corte de Manga';
const SB = 'La Sastreria BCN';
const WIFI = '81.40.1.2';
const GENTE = { Carlos: '000123', Paola: '654321', Marta: '111222', Luis: '333444', Ana: '555666' };
// El hash lleva sal al azar: se calcula una vez, el mismo para la ficha y para su sesión.
const HASHES = Object.fromEntries(Object.keys(GENTE).map((n) => [n, L.hashPin(n, GENTE[n])]));
const hashDe = (n) => HASHES[n];
const sesionDe = (n) => L.emitirSesionEmpleado(n, hashDe(n));
const ADMIN = () => ({ 'x-auth-token': L.emitirSesionResponsable('ADMIN', 'adm') });

const llamar = async (req) => { const res = respuesta(); await fichajes(peticion(req), res); return res; };
const fichar = (empleado, { headers = {}, ip = WIFI, ...extra } = {}) => llamar({
  method: 'POST', headers: { 'x-forwarded-for': ip, ...headers },
  body: { empleado, tipo: 'entrada', fecha: 'x', hora: 'x', timestamp: Date.now(), centro: CM, ...extra },
});
const conSesion = (empleado, extra = {}) => fichar(empleado, { ...extra, headers: { 'x-sesion': sesionDe(empleado), ...(extra.headers || {}) } });
const contar = async (sql, args = []) => Number((await db.execute({ sql, args })).rows[0].n);

before(async () => {
  await crearEmpleados(db, Object.keys(GENTE).map((n) => [n, hashDe(n)]));
  await L.initSchema(db);
  await llamar({ headers: ADMIN() }); // crea la tabla de fichajes
  await L.getCentroCfg(db, CM);
  await db.execute({ sql: 'UPDATE centros_cfg SET ips_autorizadas = ? WHERE centro = ?', args: [WIFI, CM] });
  await L.getCentroCfg(db, SB);
  await db.execute({ sql: "UPDATE centros_cfg SET ips_autorizadas = ?, dispositivos_confianza = 'dev_tablet_secreta', ubicacion_lat = '41.38', ubicacion_lng = '2.15' WHERE centro = ?", args: [WIFI, SB] });
});

// ── 1. Lo que pinta la pantalla de gerencia ─────────────────
const MALO = '"><img src=x onerror=alert(1)>';
function pantalla(solicitudes) {
  const src = readFileSync(new URL('../admin.js', import.meta.url), 'utf8');
  const funciones = ['escHtml', 'getTipoLabel', 'describirCambio', 'cargarSolicitudes', 'crearContenidoCronologico',
    'crearContenidoPestanas', 'crearPestanas', 'detectarDescansosLargos']
    .map((n) => src.match(new RegExp(`^(?:async )?function ${n}\\([\\s\\S]*?^}`, 'm'))[0]).join('\n');
  const etiquetas = src.match(/^const SOL_TIPO_LABEL[\s\S]*?^};/m)[0];
  const nodos = {};
  const nodo = () => ({ innerHTML: '', classList: { add() {} }, querySelectorAll: () => [], insertAdjacentElement() {} });
  const document = {
    getElementById: (id) => (nodos[id] ||= nodo()),
    createElement: () => (nodos.aviso = nodo()),
    querySelector: () => nodo(),
  };
  const api = new Function('document', 'fetch', `${etiquetas}\n${funciones}
    return { cargarSolicitudes, crearContenidoCronologico, crearContenidoPestanas, crearPestanas, detectarDescansosLargos };`)(
    document, async () => ({ ok: true, json: async () => solicitudes }));
  return { api, nodos };
}

test('las correcciones no inyectan HTML en la pantalla de gerencia', async () => {
  const base = { id: 1, estado: 'pendiente', empleado: MALO, fecha: MALO, tipo_fichaje: MALO, motivo: MALO, nota_admin: MALO };
  for (const s of [
    { ...base, tipo_solicitud: 'modificar', hora_original: MALO, hora_propuesta: MALO },
    { ...base, tipo_solicitud: 'crear', hora_propuesta: MALO },
    { ...base, tipo_solicitud: 'eliminar', hora_original: MALO, estado: MALO },
    { ...base, tipo_solicitud: MALO },
  ]) {
    const { api, nodos } = pantalla([s]);
    await api.cargarSolicitudes();
    const html = nodos.solicitudesContenido.innerHTML;
    assert.match(html, /&lt;img/);
    assert.doesNotMatch(html, /<img/);
  }
});

test('los fichajes no inyectan HTML en la pantalla de gerencia, y los normales se ven igual', () => {
  const f = { empleado: MALO, fecha: MALO, hora: MALO, tipo: MALO, centro: MALO };
  const { api, nodos } = pantalla([]);
  api.crearContenidoCronologico([f]);
  api.crearContenidoPestanas({ [MALO]: [f] }, [MALO]);
  api.crearPestanas([MALO]);
  api.detectarDescansosLargos({ [MALO]: [
    { tipo: 'inicio_descanso', fecha: '2026-12-01', hora: '10:00:00' },
    { tipo: 'fin_descanso', fecha: '2026-12-01', hora: '11:00:00' }] });
  for (const html of [nodos.tabsContent.innerHTML, nodos.tabs.innerHTML, nodos.aviso.innerHTML]) {
    assert.match(html, /&lt;img/);
    assert.doesNotMatch(html, /<img/);
  }
  const normal = pantalla([]);
  normal.api.crearContenidoCronologico([{ empleado: 'Paola R.', fecha: '2026-12-01', hora: '18:00:00', tipo: 'inicio_descanso', centro: CM }]);
  for (const t of ['Paola R.', '18:00:00', 'Inicio Descanso', 'class="tipo inicio_descanso"', CM]) {
    assert.ok(normal.nodos.tabsContent.innerHTML.includes(t), t);
  }
});

test('POST solo acepta los tipos de fichaje que usa la app', async () => {
  const antes = await contar('SELECT COUNT(*) n FROM fichajes');
  for (const tipo of ['x"><svg onload=alert(1)>', 'ENTRADA', ['entrada']]) {
    assert.equal((await conSesion('Carlos', { tipo })).statusCode, 400, String(tipo));
  }
  assert.equal(await contar('SELECT COUNT(*) n FROM fichajes'), antes);
  for (const tipo of ['entrada', 'inicio_descanso', 'fin_descanso', 'salida']) {
    const r = await conSesion('Carlos', { tipo });
    assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  }
});

// ── 2. ?modulo=red ──────────────────────────────────────────
const red = (headers = {}, ip = '9.9.9.9') => llamar({ query: { modulo: 'red', centro: SB }, headers: { 'x-forwarded-for': ip, ...headers } });
const PUBLICOS = ['centro', 'es_de_confianza', 'estas_dentro', 'fichar_por_ubicacion', 'qr_configurado', 'qr_en_uso', 'qr_exigible', 'sin_configurar', 'ubicacion_configurada'];

test('sin sesión de gerencia, la red no enseña aparatos de confianza ni IP autorizadas', async () => {
  for (const headers of [{}, { 'x-sesion-empleado': sesionDe('Carlos') }, { 'x-auth-token': 'ADMIN.1.falso' }]) {
    const r = await red(headers);
    assert.equal(r.statusCode, 200);
    assert.deepEqual(Object.keys(r.body).sort(), PUBLICOS);
    assert.doesNotMatch(JSON.stringify(r.body), /dev_tablet_secreta|81\.40\.1\.2/);
  }
});

test('el móvil y el iPad siguen sabiendo lo suyo, y gerencia lo ve todo', async () => {
  const movil = (await red({ 'x-device-id': 'dev_movil' })).body;
  assert.equal(movil.qr_exigible, true);
  assert.equal(movil.fichar_por_ubicacion, true);
  assert.equal(movil.es_de_confianza, false);
  assert.equal(movil.estas_dentro, false);
  const ipad = (await red({ 'x-device-id': 'dev_tablet_secreta' }, WIFI)).body;
  assert.equal(ipad.es_de_confianza, true);
  assert.equal(ipad.qr_exigible, false);
  assert.equal(ipad.estas_dentro, true);
  for (const nivel of [['ADMIN', 'adm'], ['ENCARGADO', 'enc']]) {
    const g = (await red({ 'x-auth-token': L.emitirSesionResponsable(...nivel) })).body;
    assert.deepEqual(g.dispositivos, ['dev_tablet_secreta']);
    assert.deepEqual(g.autorizadas, [WIFI]);
    assert.equal(g.ubicacion_lat, '41.38');
  }
});

test('desde el iPad del local se sigue fichando sin leer el código', async () => {
  const r = await conSesion('Marta', { centro: SB, headers: { 'x-device-id': 'dev_tablet_secreta' } });
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
});

// ── 3. Intentos de PIN ──────────────────────────────────────
test('el PIN no se puede probar sin límite, y el bloqueo es solo de esa persona', async () => {
  const aparato = { 'x-device-id': 'dev_compartido' };
  for (let i = 0; i < 5; i++) {
    const r = await fichar('Paola', { pin: `90000${i}`, headers: aparato });
    assert.equal(r.body.motivo, 'identidad');
  }
  const r = await fichar('Paola', { pin: GENTE.Paola, headers: aparato });
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.motivo, 'bloqueado');
  assert.match(r.body.error, /Demasiados intentos/);
  // El mismo aparato sigue valiendo para los demás, y su sesión sigue fichando.
  assert.equal((await fichar('Luis', { pin: GENTE.Luis, headers: aparato })).statusCode, 201);
  assert.equal((await conSesion('Paola', { headers: aparato })).statusCode, 201);
  // Pasados los diez minutos, el PIN vuelve a valer.
  await db.execute("UPDATE evento_auditoria SET ts_servidor = ts_servidor - 660000 WHERE tipo_evento = 'PIN_FALLIDO_PERSONA'");
  assert.equal((await fichar('Paola', { pin: GENTE.Paola, headers: aparato })).statusCode, 201);
});

test('cambiar de aparato y de red en cada intento tampoco sirve (también en caja y tareas)', async () => {
  for (let i = 0; i < 30; i++) {
    const req = { headers: { 'x-device-id': `dev_${i}`, 'x-forwarded-for': `10.0.0.${i}` } };
    await L.verificarPin(db, 'Ana', '000000', '', i % 2 ? req : undefined);
  }
  const r = await L.verificarPin(db, 'Ana', GENTE.Ana);
  assert.equal(r.ok, false);
  assert.match(r.motivo, /Demasiados intentos/);
  assert.equal((await L.verificarPin(db, 'Ana', '', sesionDe('Ana'))).ok, true);
  assert.equal((await L.verificarPin(db, 'Luis', GENTE.Luis)).ok, true);
  // No gasta el tope de entrada con PIN de toda la red.
  assert.equal(await contar("SELECT COUNT(*) n FROM evento_auditoria WHERE tipo_evento = 'PIN_FALLIDO'"), 0);
});

// ── 4. Contraseña de responsable ────────────────────────────
test('la contraseña de responsable no se puede probar sin límite y queda en la auditoría', async () => {
  const casa = { ip: '7.7.7.7', headers: { 'x-device-id': 'dev_casa' } };
  assert.equal((await conSesion('Carlos', { ...casa, password_responsable: 'enc' })).statusCode, 201);
  for (let i = 0; i < 5; i++) {
    assert.equal((await conSesion('Carlos', { ...casa, password_responsable: `no${i}` })).body.motivo, 'red');
  }
  const r = await conSesion('Carlos', { ...casa, password_responsable: 'adm' });
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.motivo, 'bloqueado');
  assert.equal(await contar("SELECT COUNT(*) n FROM evento_auditoria WHERE tipo_evento = 'LOGIN_FALLIDO' AND ip = '7.7.7.7'"), 5);
  // Desde la wifi del local se ficha como siempre, aunque mande una contraseña.
  assert.equal((await conSesion('Carlos', { password_responsable: 'no', headers: casa.headers })).statusCode, 201);
});

test('con un aparato distinto cada vez, el tope es por IP', async () => {
  for (let i = 0; i < 30; i++) await conSesion('Carlos', { ip: '6.6.6.6', headers: { 'x-device-id': `d${i}` }, password_responsable: 'no' });
  const r = await conSesion('Carlos', { ip: '6.6.6.6', headers: { 'x-device-id': 'nuevo' }, password_responsable: 'adm' });
  assert.equal(r.body.motivo, 'bloqueado');
});

// ── 5. Centros inventados ───────────────────────────────────
test('no se puede fichar en un centro inventado', async () => {
  // Ni aunque alguien lo haya «dado de alta» antes solo con preguntar por su red.
  await llamar({ query: { modulo: 'red', centro: 'La Luna' } });
  for (const centro of ['La Luna', MALO]) {
    const r = await conSesion('Carlos', { centro, ip: '9.9.9.9' });
    assert.equal(r.statusCode, 400, JSON.stringify(r.body));
  }
  assert.equal(await contar("SELECT COUNT(*) n FROM fichajes WHERE centro NOT IN (?, ?)", [CM, SB]), 0);
  assert.equal(await contar('SELECT COUNT(*) n FROM centros_cfg WHERE centro = ?', [MALO]), 0);
});

test('valen los centros de la app, los de las fichas y los ya configurados', async () => {
  await db.execute("INSERT INTO empleados (nombre, centro, pin_hash) VALUES ('Eva', 'Local Nuevo', '')");
  await db.execute("INSERT INTO centros_cfg (centro, ips_autorizadas) VALUES ('La Roel', '81.40.1.2')");
  for (const centro of ['La Sastreria MDR', 'corte de manga', 'Local Nuevo', 'La Roel']) {
    const r = await conSesion('Luis', { centro });
    assert.equal(r.statusCode, 201, `${centro}: ${JSON.stringify(r.body)}`);
  }
});

// ── 6. Ventana del equipo ───────────────────────────────────
test('la ventana de 3 días no se salta escribiendo la fecha en notación científica', async () => {
  const viejo = Date.now() - 60 * 86400e3;
  await db.execute({ sql: "INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES ('Paola', 'entrada', '2026-10-01', '18:00:00', ?, ?)", args: [viejo, CM] });
  const ayer = Date.now() - 86400e3;
  for (const desde of [`${ayer / 1e12}e12`, String(ayer)]) {
    const r = await llamar({ query: { centro: CM, desde }, headers: { 'x-sesion-empleado': sesionDe('Carlos') } });
    assert.equal(r.statusCode, 200);
    assert.ok(r.body.length > 0);
    assert.ok(r.body.every((f) => Number(f.timestamp) >= ayer), desde);
  }
});
