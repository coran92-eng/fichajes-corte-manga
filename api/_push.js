/**
 * Avisos en el móvil (web push) para la app instalada.
 *
 * Las llaves (VAPID) las crea la app la primera vez y las guarda en la base de datos; si en Vercel
 * están VAPID_PUBLIC_KEY y VAPID_PRIVATE_KEY, se usan esas. No hay que configurar nada.
 * En iPhone solo llegan si la app está añadida a la pantalla de inicio (iOS 16.4 o posterior).
 */
import webpush from 'web-push';
import { obtenerConfig } from './_horarios-esquema.js';
import { registrarFallo } from './_vigilancia.js';

// Sin esto, cualquiera con sesión hacía que el servidor llamara a la dirección que quisiera.
const SERVICIOS_PUSH = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

function endpointAdmitido(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && SERVICIOS_PUSH.some((r) => r.test(u.hostname));
  } catch { return false; }
}

export async function llavesVapid(db) {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return { publica: process.env.VAPID_PUBLIC_KEY, privada: process.env.VAPID_PRIVATE_KEY };
  }
  return JSON.parse(await obtenerConfig(db, 'vapid', () => {
    const k = webpush.generateVAPIDKeys();
    return JSON.stringify({ publica: k.publicKey, privada: k.privateKey });
  }));
}

export async function guardarSuscripcion(db, empleado, sub) {
  if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) throw new Error('Suscripción incompleta');
  if (!endpointAdmitido(sub.endpoint)) throw Object.assign(new Error('Servicio de avisos no admitido'), { status: 400 });
  await db.execute({
    sql: `INSERT INTO push_suscripciones (endpoint, empleado, p256dh, auth, creado_en) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(endpoint) DO UPDATE SET empleado = excluded.empleado, p256dh = excluded.p256dh,
          auth = excluded.auth, creado_en = excluded.creado_en`,
    args: [sub.endpoint, String(empleado).trim(), sub.keys.p256dh, sub.keys.auth, Date.now()],
  });
}

export async function borrarSuscripcion(db, endpoint) {
  await db.execute({ sql: 'DELETE FROM push_suscripciones WHERE endpoint = ?', args: [endpoint] });
}

function envioReal(llaves) {
  // Las guardadas antes del filtro tampoco se llaman.
  return async (sub, carga) => endpointAdmitido(sub.endpoint) ? webpush.sendNotification(sub, carga, {
    TTL: 60 * 60 * 24,
    timeout: 3500, // un servicio de avisos colgado no puede retrasar un fichaje
    vapidDetails: { subject: process.env.VAPID_SUBJECT || 'mailto:gerencia@cortedemanga.es', publicKey: llaves.publica, privateKey: llaves.privada },
  }) : Promise.reject(Object.assign(new Error('Servicio de avisos no admitido'), { statusCode: 400 }));
}

/**
 * Manda un aviso a unos empleados (por nombre) o a 'todos'. Las suscripciones que el navegador ya
 * no reconoce (404/410) se borran y el envío sigue con las demás.
 * `enviar` se puede sustituir en pruebas.
 */
export async function enviarPush(db, destinatarios, { titulo, cuerpo = '', url = '/' }, { enviar } = {}) {
  const mandar = enviar || envioReal(await llavesVapid(db));
  let filas;
  if (destinatarios === 'todos') {
    // 'todos' es el equipo: los móviles de gerencia (guardados como '__gerencia__') no entran.
    filas = (await db.execute("SELECT * FROM push_suscripciones WHERE empleado <> '__gerencia__'")).rows;
  } else {
    const nombres = [...new Set((destinatarios || []).map((n) => String(n).trim().toLowerCase()).filter(Boolean))];
    if (!nombres.length) return { enviados: 0, borrados: 0 };
    filas = (await db.execute({
      sql: `SELECT * FROM push_suscripciones WHERE LOWER(TRIM(empleado)) IN (${nombres.map(() => '?').join(',')})`,
      args: nombres,
    })).rows;
  }
  const carga = JSON.stringify({ titulo, cuerpo, url });
  let enviados = 0;
  let borrados = 0;
  let fallo = null;
  // A la vez: con varios móviles, las esperas no se suman.
  await Promise.all(filas.map(async (f) => {
    try {
      await mandar({ endpoint: f.endpoint, keys: { p256dh: f.p256dh, auth: f.auth } }, carga);
      enviados++;
    } catch (e) {
      if (e?.statusCode === 404 || e?.statusCode === 410) {
        await borrarSuscripcion(db, f.endpoint);
        borrados++;
      } else fallo = e;
    }
  }));
  if (fallo) await registrarFallo(db, 'los avisos al móvil', fallo);
  return { enviados, borrados };
}
