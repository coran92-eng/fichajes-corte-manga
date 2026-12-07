/**
 * Avisos en el móvil (web push) para la app instalada.
 *
 * Hace falta en Vercel: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY y VAPID_SUBJECT (mailto: de gerencia).
 * Se generan una vez con:  npx web-push generate-vapid-keys
 * Sin ellas no se manda nada y todo sigue funcionando (igual que Telegram sin su token).
 * En iPhone solo llegan si la app está añadida a la pantalla de inicio (iOS 16.4 o posterior).
 */
import webpush from 'web-push';

export function hayPushConfigurado() {
  return !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

export function clavePublicaPush() {
  return process.env.VAPID_PUBLIC_KEY || '';
}

export async function guardarSuscripcion(db, empleado, sub) {
  if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) throw new Error('Suscripción incompleta');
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

function envioReal(sub, carga) {
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:gerencia@cortedemanga.es',
    process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  return webpush.sendNotification(sub, carga, { TTL: 60 * 60 * 24 });
}

/**
 * Manda un aviso a unos empleados (por nombre) o a 'todos'. Las suscripciones que el navegador ya
 * no reconoce (404/410) se borran y el envío sigue con las demás.
 * `enviar` se puede sustituir en pruebas.
 */
export async function enviarPush(db, destinatarios, { titulo, cuerpo = '', url = '/' }, { enviar } = {}) {
  if (!enviar && !hayPushConfigurado()) return { enviados: 0, borrados: 0, sinConfigurar: true };
  const mandar = enviar || envioReal;
  let filas;
  if (destinatarios === 'todos') {
    filas = (await db.execute('SELECT * FROM push_suscripciones')).rows;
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
  for (const f of filas) {
    try {
      await mandar({ endpoint: f.endpoint, keys: { p256dh: f.p256dh, auth: f.auth } }, carga);
      enviados++;
    } catch (e) {
      if (e?.statusCode === 404 || e?.statusCode === 410) {
        await borrarSuscripcion(db, f.endpoint);
        borrados++;
      }
    }
  }
  return { enviados, borrados };
}
