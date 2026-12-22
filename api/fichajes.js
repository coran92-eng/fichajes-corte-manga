import { randomBytes } from "node:crypto";
import { getDbClient } from "./_db.js";
import {
  initSchema, getCentroCfg, esRedAutorizada, ipDeReq, huellaRed, auditar, distanciaMetros,
  emitirTokenQr, validarTokenQr, hayQrConfigurado, exigirQr,
  idDispositivo, esEncargadoOSuperior, verificarPin,
  esDispositivoConfianza, hayDispositivosDeConfianza, centroDeEmpleado,
  claveAdmin, claveEncargado, claveCoincide, nivelDesdeReq, hayUbicacionConfigurada, prepararSesion,
  fallosDePinRecientes, aparatosDe, conTestigo, idDerivado, idDeTestigo, testigoAparato,
  anadirAparato, quitarAparato, aceptaTestigo, pasarATestigo,
  validarSesionEmpleado, cuentaDesdeReq, telegramChatDeEmpleado,
} from "./_tareas-lib.js";
import { avisarTelegram, escTelegram, conEnlacePanel } from "./_telegram.js";
import { quienPide, sinAcceso, sinSensibles, ventanaDeEquipo, mismoNombre } from "./_acceso.js";
import { olvidadosDelLocal } from "./_turnos-sin-cerrar.js";
import { avisarGerencia, avisarSeguidores, avisarPersona } from "./_avisos.js";
import { avisarEmpleado } from "./_telegram-empleados.js";
import { estaPorAprobar, SQL_POR_APROBAR } from "./_nominas.js";
import { avisarLlegadaTarde } from "./_puntualidad.js";
import { responderFallo } from './_vigilancia.js';

// «Deshacer» del móvil: el propio empleado puede borrar su fichaje solo justo después de hacerlo.
const DESHACER_MS = 2 * 60_000;

const listaCsv = txt => String(txt || '').split(',').map(x => x.trim()).filter(Boolean);

const TIPOS_FICHAJE = ['entrada', 'salida', 'inicio_descanso', 'fin_descanso'];

// Los locales que ofrece la app: los mismos que config.json (tests/funciones-vercel.test.mjs lo comprueba).
// Escritos aquí y no leídos del archivo: Vercel convierte estas funciones a CommonJS e «import.meta» las
// tumba enteras al arrancar (22 dic 2026: fichar dio error 500 en producción).
const CENTROS_APP = ['Corte de Manga', 'La Sastreria BCN', 'La Sastreria MDR'];

/**
 * ¿Es un local de verdad? Un centro inventado no tendría wifi ni código que pedir: se ficharía desde
 * casa. No vale que exista la fila en centros_cfg (se crea sola con solo preguntar por un centro):
 * tiene que estar en la app, en la ficha de alguien, o configurado por gerencia.
 */
async function centroConocido(db, centro) {
  const limpio = String(centro).trim().toLowerCase();
  if (CENTROS_APP.some(c => c.trim().toLowerCase() === limpio)) return true;
  const r = await db.execute({
    sql: `SELECT 1 FROM empleados WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))
          UNION SELECT 1 FROM centros_cfg WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))
            AND (ips_autorizadas <> '' OR dispositivos_confianza <> '' OR ubicacion_lat <> '')`,
    args: [centro, centro],
  });
  return r.rows.length > 0;
}

/** Los iPads que pasaron a testigo: identificador de ahora → el que tenían antes. */
async function identificadoresAnteriores(db, centro) {
  const mapa = new Map();
  try {
    const r = await db.execute({
      sql: `SELECT device_id, payload FROM evento_auditoria
            WHERE tipo_evento = 'APARATO_CON_TESTIGO' AND LOWER(TRIM(centro)) = LOWER(TRIM(?))`,
      args: [centro],
    });
    for (const f of r.rows) mapa.set(f.device_id, JSON.parse(f.payload || '{}').anterior || '');
  } catch { /* sin auditoría */ }
  return mapa;
}

/**
 * Redes y dispositivos del local (antes era api/red-local.js; fusionado aquí
 * para no gastar una función de Vercel más — llega por el rewrite de
 * vercel.json, que lo enruta a /api/fichajes?modulo=red).
 *
 * La idea es que no haya que tocar configuración técnica: se abre esta
 * pantalla ESTANDO EN EL LOCAL y se pulsa el botón. El día que el operador
 * cambie la IP, se vuelve a pulsar y listo.
 *
 * Dos cosas distintas conviven aquí:
 *  · Redes autorizadas — desde dónde se puede fichar.
 *  · Dispositivos de confianza — el iPad del bar, exento de leer el código QR
 *    que muestra él mismo. Cualquier otro aparato sí tiene que leerlo.
 */
async function handlerRed(req, res, db) {
  await initSchema(db);
  const centro = req.query.centro || req.body?.centro || '';

  if (req.method === "GET") {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = centro ? await getCentroCfg(db, centro) : { ips_autorizadas: '', dispositivos_confianza: '' };
    const red = esRedAutorizada(req, cfg);
    if (centro) await pasarATestigo(db, req, res, cfg).catch((e) => console.error('Testigo del aparato:', e));
    // Lo que necesita el móvil o el iPad para fichar: solo sí/no sobre ESTA petición.
    const publico = {
      centro,
      estas_dentro: red.permitido && !red.sinConfigurar,
      sin_configurar: !!red.sinConfigurar,
      qr_configurado: hayQrConfigurado(),
      es_de_confianza: esDispositivoConfianza(req, cfg),
      qr_en_uso: hayQrConfigurado() && hayDispositivosDeConfianza(cfg),
      qr_exigible: exigirQr(req, cfg),
      // Con wifi autorizada y la ubicación del local puesta, fuera de la wifi se ficha por ubicación.
      fichar_por_ubicacion: !red.sinConfigurar && hayUbicacionConfigurada(cfg),
      ubicacion_configurada: hayUbicacionConfigurada(cfg),
    };
    // Los identificadores de los aparatos de confianza y las IP solo los ve gerencia: con uno de
    // ellos en la cabecera, cualquiera se haría pasar por el iPad del bar.
    if (!esEncargadoOSuperior(req)) return res.status(200).json(publico);

    // Cada aparato de confianza con cuándo se marcó, para poder quitar desde otro aparato uno
    // marcado por error (Coran, 18 dic 2026: «he marcado el iPad que no era, en el local que no era»).
    const todos = aparatosDe(cfg);
    // Un iPad a medio pasar a testigo está con sus dos identificadores: se enseña una vez.
    const duplicados = new Set(todos.filter((v) => !conTestigo(v)).map((v) => idDerivado(cfg.centro, v)));
    const visibles = todos.filter((id) => !duplicados.has(id));
    const testigoId = idDeTestigo(req, cfg);
    const anteriores = await identificadoresAnteriores(db, centro);
    const dispositivosInfo = [];
    for (const id of visibles) {
      let marcado = 0;
      try {
        marcado = Number((await db.execute({
          sql: `SELECT MAX(ts_servidor) AS t FROM evento_auditoria WHERE tipo_evento = 'DISPOSITIVO_DE_CONFIANZA'
                AND device_id IN (?, ?) AND LOWER(TRIM(centro)) = LOWER(TRIM(?))`,
          args: [id, anteriores.get(id) || id, centro],
        })).rows[0]?.t || 0);
      } catch { /* sin auditoría: sin fecha */ }
      const este = id === idDispositivo(req) || (!!testigoId && (id === testigoId || idDerivado(cfg.centro, id) === testigoId));
      // Sin wifi configurada no se puede pasar solo a testigo: hay que marcarlo otra vez.
      dispositivosInfo.push({ id, marcado_en: marcado, este, volver_a_marcar: !conTestigo(id) && !!red.sinConfigurar });
    }

    return res.status(200).json({
      ...publico,
      red_actual: huellaRed(ipDeReq(req)),
      autorizadas: listaCsv(cfg.ips_autorizadas),
      dispositivos: visibles,
      dispositivos_info: dispositivosInfo,
      este_dispositivo: dispositivosInfo.find((a) => a.este)?.id || testigoId || idDispositivo(req),
      ubicacion_lat: cfg.ubicacion_lat || '',
      ubicacion_lng: cfg.ubicacion_lng || '',
      radio_fichaje_m: cfg.radio_fichaje_m,
      fichaje_solo_confianza: !!cfg.fichaje_solo_confianza,
    });
  }

  if (!esEncargadoOSuperior(req)) {
    return res.status(403).json({ error: "No autorizado" });
  }
  if (!centro) return res.status(400).json({ error: "Centro requerido" });

  const cfg = await getCentroCfg(db, centro);
  const actuales = listaCsv(cfg.ips_autorizadas);
  const aparatos = aparatosDe(cfg);

  // Modo estricto: solo el dispositivo de confianza puede fichar. Pensado
  // para cuando gerencia detecta trampas fichando desde el móvil y quiere
  // volver a que fichar sea solo en la tablet del bar — apaga a la vez el
  // QR desde el móvil (abajo, en el POST principal) y el fichaje por
  // Telegram con ubicación (§ api/telegram-empleados.js), sin tener que
  // acordarse de desactivar esa ubicación aparte.
  if (req.query.recurso === 'modo-fichaje') {
    if (req.method === "POST") {
      if (!hayDispositivosDeConfianza(cfg)) {
        return res.status(409).json({ error: "Primero hay que marcar la tablet como dispositivo de confianza" });
      }
      await db.execute({
        sql: `UPDATE centros_cfg SET fichaje_solo_confianza = 1 WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))`,
        args: [centro],
      });
      await auditar(db, req, { tipo_evento: 'FICHAJE_SOLO_TABLET_ACTIVADO', entidad: 'centros_cfg', entidad_id: centro, centro });
      return res.status(200).json({ success: true });
    }
    if (req.method === "DELETE") {
      await db.execute({
        sql: `UPDATE centros_cfg SET fichaje_solo_confianza = 0 WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))`,
        args: [centro],
      });
      await auditar(db, req, { tipo_evento: 'FICHAJE_SOLO_TABLET_DESACTIVADO', entidad: 'centros_cfg', entidad_id: centro, centro });
      return res.status(200).json({ success: true });
    }
  }

  // Coordenadas del local: activan el fichaje por Telegram compartiendo
  // ubicación (§ api/telegram-empleados.js). Sin esto puesto, esa vía sigue
  // desactivada para el centro y nada cambia respecto a como ficha hoy.
  if (req.query.recurso === 'ubicacion') {
    if (req.method === "POST") {
      const lat = Number(req.body?.lat);
      const lng = Number(req.body?.lng);
      const radio = Number(req.body?.radio_m ?? 150);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90) return res.status(422).json({ error: "Latitud no válida" });
      if (!Number.isFinite(lng) || lng < -180 || lng > 180) return res.status(422).json({ error: "Longitud no válida" });
      if (!Number.isFinite(radio) || radio < 20 || radio > 1000) {
        return res.status(422).json({ error: "El radio debe estar entre 20 y 1000 metros" });
      }
      await db.execute({
        sql: `UPDATE centros_cfg SET ubicacion_lat = ?, ubicacion_lng = ?, radio_fichaje_m = ?
              WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))`,
        args: [String(lat), String(lng), radio, centro],
      });
      await auditar(db, req, {
        tipo_evento: 'UBICACION_CENTRO_CONFIGURADA', entidad: 'centros_cfg', entidad_id: centro,
        centro, payload: { lat, lng, radio_m: radio },
      });
      return res.status(200).json({ success: true, lat, lng, radio_m: radio });
    }
    if (req.method === "DELETE") {
      await db.execute({
        sql: `UPDATE centros_cfg SET ubicacion_lat = '', ubicacion_lng = '' WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))`,
        args: [centro],
      });
      await auditar(db, req, {
        tipo_evento: 'UBICACION_CENTRO_RETIRADA', entidad: 'centros_cfg', entidad_id: centro, centro,
      });
      return res.status(200).json({ success: true });
    }
  }

  if (req.query.recurso === 'dispositivo') {
    const id = idDispositivo(req);

    if (req.method === "POST") {
      if (!id || id.includes(',')) return res.status(422).json({ error: "Este aparato no tiene identificador" });
      if (!esRedAutorizada(req, cfg).permitido) {
        return res.status(403).json({ error: "Solo se puede marcar de confianza estando en el local" });
      }
      const conT = aceptaTestigo(req);
      if (idDeTestigo(req, cfg) || (!conT && aparatos.includes(id))) {
        return res.status(200).json({ success: true, ya_estaba: true, dispositivos: aparatos });
      }
      // Una página antigua en caché no guardaría el testigo: se marca como antes y se pasa solo después.
      const nuevo = conT ? `ap_${randomBytes(16).toString('base64url')}` : id;
      if (conT) {
        await quitarAparato(db, centro, id);
        await quitarAparato(db, centro, idDerivado(cfg.centro, id));
      }
      await anadirAparato(db, centro, nuevo);
      const nuevos = aparatosDe(await getCentroCfg(db, centro));
      await auditar(db, req, {
        tipo_evento: 'DISPOSITIVO_DE_CONFIANZA', entidad: 'centros_cfg', entidad_id: centro,
        centro, device_id: nuevo, payload: { total: nuevos.length },
      });
      if (conT) res.setHeader('X-Aparato-Nuevo', testigoAparato(cfg.centro, nuevo));
      return res.status(201).json({ success: true, dispositivos: nuevos });
    }

    if (req.method === "DELETE") {
      const quitar = req.query.id || req.body?.id || id;
      if (!quitar) return res.status(400).json({ error: "Dispositivo requerido" });
      // «Este aparato» llega con el identificador del navegador, no con el del testigo.
      const fuera = new Set([quitar, quitar === id ? idDeTestigo(req, cfg) : '']);
      for (const v of aparatos.filter((x) => !conTestigo(x))) {
        const par = idDerivado(cfg.centro, v);
        if (fuera.has(v) || fuera.has(par)) { fuera.add(v); fuera.add(par); }
      }
      for (const x of fuera) if (x) await quitarAparato(db, centro, x);
      const nuevos = aparatosDe(await getCentroCfg(db, centro));
      await auditar(db, req, {
        tipo_evento: 'DISPOSITIVO_RETIRADO', entidad: 'centros_cfg', entidad_id: centro,
        centro, device_id: quitar, payload: { quedan: nuevos.length },
      });
      return res.status(200).json({ success: true, dispositivos: nuevos });
    }
  }

  if (req.method === "POST") {
    const red = huellaRed(ipDeReq(req));
    if (!red) return res.status(422).json({ error: "No se ha podido identificar la red" });
    if (actuales.includes(red)) {
      return res.status(200).json({ success: true, ya_estaba: true, red });
    }

    const nuevas = [...actuales, red];
    await db.execute({
      sql: "UPDATE centros_cfg SET ips_autorizadas = ? WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))",
      args: [nuevas.join(','), centro],
    });
    await auditar(db, req, {
      tipo_evento: 'RED_AUTORIZADA', entidad: 'centros_cfg', entidad_id: centro,
      centro, payload: { red, total: nuevas.length },
    });
    return res.status(201).json({ success: true, red, autorizadas: nuevas });
  }

  if (req.method === "DELETE") {
    const red = req.query.red || req.body?.red;
    if (!red) return res.status(400).json({ error: "Red requerida" });

    const nuevas = actuales.filter(x => x !== red);
    await db.execute({
      sql: "UPDATE centros_cfg SET ips_autorizadas = ? WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))",
      args: [nuevas.join(','), centro],
    });
    await auditar(db, req, {
      tipo_evento: 'RED_RETIRADA', entidad: 'centros_cfg', entidad_id: centro,
      centro, payload: { red, quedan: nuevas.length },
    });
    return res.status(200).json({ success: true, autorizadas: nuevas });
  }

  return res.status(405).json({ error: "Method not allowed" });
}

/**
 * ¿La ubicación que manda el móvil le pone dentro del local? Solo cuenta si el local tiene sus
 * coordenadas puestas. Una ubicación más imprecisa que el radio (o de 100 m, si es mayor) no vale:
 * con ±500 m cualquiera «estaría» dentro.
 * → { ok, distancia?, precision?, pedir?, error?, mensaje?, donde }
 */
function presenciaPorUbicacion(cfg, u) {
  if (!hayUbicacionConfigurada(cfg)) return { ok: false, donde: 'fuera de la wifi del local' };
  if (!u || typeof u !== 'object') return { ok: false, pedir: true, donde: 'fuera de la wifi del local' };
  const lat = Number(u.lat), lng = Number(u.lng);
  if (u.error || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { ok: false, error: 'sin_ubicacion', donde: 'fuera de la wifi y sin dar la ubicación',
      mensaje: 'Para fichar fuera de la wifi del local hace falta la ubicación del móvil. Conéctate a la wifi del local o permite la ubicación.' };
  }
  const radio = Number(cfg.radio_fichaje_m) || 150;
  const precision = Math.round(Number(u.precision));
  const distancia = Math.round(distanciaMetros(lat, lng, Number(cfg.ubicacion_lat), Number(cfg.ubicacion_lng)));
  if (!(precision > 0) || precision > Math.max(100, radio)) {
    return { ok: false, error: 'imprecisa', distancia, precision, donde: `fuera de la wifi y con una ubicación poco precisa (±${precision || '?'} m)`,
      mensaje: 'La ubicación del móvil no es lo bastante precisa. Conéctate a la wifi del local o activa la ubicación precisa y vuelve a probar.' };
  }
  if (distancia > radio) {
    return { ok: false, error: 'lejos', distancia, precision, donde: `a ${distancia} m del local y fuera de su wifi`,
      mensaje: `Estás a ${distancia} m del local: solo puedes fichar conectado a su wifi o estando dentro.` };
  }
  return { ok: true, distancia, precision };
}

/** Contraseña de gerencia o de encargado, para autorizar excepciones. */
function claveResponsableValida(clave) {
  if (!clave) return false;
  return claveCoincide(clave, claveAdmin()) || claveCoincide(clave, claveEncargado());
}

// El esquema se prepara una vez por instancia, no en cada petición. Eran seis
// viajes a la base de datos —cuatro de ellos ALTER que fallan y se capturan—
// antes de tocar la consulta, y en la pantalla del panel eso bastaba para
// pasarse del tiempo de espera. Mismo arreglo que se hizo en horarios.js.
let esquemaListo = false;

/** Desfase admitido entre el reloj del móvil y el del servidor. */
const MAX_DESFASE_MS = 2 * 60_000;
/** Un fichaje guardado sin conexión vale si llega en menos de un día. */
const MAX_SIN_CONEXION_MS = 24 * 3600_000;
/** Sin conexión, el código del bar tuvo que leerse en los 10 minutos anteriores (ventanas de 25 s). */
const VENTANAS_QR_SIN_CONEXION = 24;

async function prepararEsquema(db) {
  if (esquemaListo) return;

  await db.execute(`
    CREATE TABLE IF NOT EXISTS fichajes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empleado TEXT NOT NULL,
      tipo TEXT NOT NULL,
      fecha TEXT NOT NULL,
      hora TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      centro TEXT NOT NULL DEFAULT ''
    )
  `);

  try { await db.execute("ALTER TABLE fichajes ADD COLUMN centro TEXT NOT NULL DEFAULT ''"); } catch {}
  try { await db.execute("ALTER TABLE fichajes ADD COLUMN corregido INTEGER NOT NULL DEFAULT 0"); } catch {}

  // Hora prevista del fichaje: la que declara el empleado al entrar y la que
  // marca el horario al salir. Permite comparar lo previsto con lo fichado.
  try { await db.execute("ALTER TABLE fichajes ADD COLUMN hora_prevista TEXT NOT NULL DEFAULT ''"); } catch {}

  // Explicación cuando el fichaje no cuadra con el horario: salida más tarde
  // de la hora (la escribe el empleado) o salida anticipada autorizada.
  try { await db.execute("ALTER TABLE fichajes ADD COLUMN motivo TEXT NOT NULL DEFAULT ''"); } catch {}

  // Ventana del código del bar con el que se fichó. Sirve para impedir que un
  // mismo código valga dos veces a la misma persona.
  try { await db.execute("ALTER TABLE fichajes ADD COLUMN qr_ventana INTEGER"); } catch {}
  try { await db.execute("CREATE INDEX IF NOT EXISTS idx_fichajes_qr ON fichajes (empleado, qr_ventana)"); } catch {}

  // Aparato con el que se fichó (§ dispositivo compartido): si el mismo
  // aparato ficha como dos personas distintas, probablemente alguien le dejó
  // el móvil a un compañero. No identifica a nadie por sí solo —lo pone el
  // propio cliente—, pero sirve para que salte un aviso.
  try { await db.execute("ALTER TABLE fichajes ADD COLUMN device_id TEXT NOT NULL DEFAULT ''"); } catch {}

  // Fichar sin cobertura: el móvil guarda el fichaje con su hora y lo manda al
  // volver la red. id_cliente lo pone el móvil para que, si se corta la
  // respuesta y lo vuelve a mandar, no quede guardado dos veces.
  try { await db.execute("ALTER TABLE fichajes ADD COLUMN sin_conexion INTEGER NOT NULL DEFAULT 0"); } catch {}
  try { await db.execute("ALTER TABLE fichajes ADD COLUMN id_cliente TEXT NOT NULL DEFAULT ''"); } catch {}
  try { await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_fichajes_cliente ON fichajes (id_cliente) WHERE id_cliente <> ''"); } catch {}

  // Sin conexión y sin poder probar que estaba en el local: se guarda con su hora, pero sus horas no
  // cuentan hasta que gerencia lo aprueba (22 dic 2026). La versión anterior no mira la columna.
  try { await db.execute("ALTER TABLE fichajes ADD COLUMN por_aprobar INTEGER NOT NULL DEFAULT 0"); } catch {}

  // Todas las pantallas leen por rango de fechas o por empleado; sin índice
  // cada consulta recorría la tabla entera.
  try { await db.execute("CREATE INDEX IF NOT EXISTS idx_fichajes_ts ON fichajes (timestamp)"); } catch {}
  try { await db.execute("CREATE INDEX IF NOT EXISTS idx_fichajes_emp_ts ON fichajes (empleado, timestamp)"); } catch {}

  esquemaListo = true;
}

const CORTE_JORNADA = 7;   // la jornada del bar va de 07:00 a 07:00
const DIA_MS = 24 * 60 * 60 * 1000;

const dosCifras = n => String(n).padStart(2, '0');
const minutosDeHHMM = h => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(h || '').trim());
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2]);
  return a > 23 || b > 59 ? null : a * 60 + b;
};
/** Diferencia en minutos resuelta por el lado más cercano del reloj. */
const difMin = (a, b) => {
  if (a === null || b === null) return null;
  let d = a - b;
  if (d > 720) d -= 1440;
  if (d < -720) d += 1440;
  return d;
};

/**
 * Fecha de la jornada a la que pertenece un instante. Se calcula sobre la hora
 * local de Madrid, no la del servidor, que en Vercel va en UTC.
 */
function fechaJornada(ts) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', hour12: false,
  }).formatToParts(new Date(ts));
  const de = t => p.find(x => x.type === t)?.value || '';
  const hora = Number(de('hour'));
  const natural = `${de('year')}-${de('month')}-${de('day')}`;
  if (hora >= CORTE_JORNADA) return natural;
  const d = new Date(`${natural}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return `${d.getUTCFullYear()}-${dosCifras(d.getUTCMonth() + 1)}-${dosCifras(d.getUTCDate())}`;
}

// Mismo margen que ya usan el móvil y el panel para decidir qué es "puntual":
// 5 min en la entrada, 15 en la salida (irse un poco más tarde es habitual;
// llegar tarde no debería serlo tanto).
const MARGEN_ENTRADA_MIN = 5;
const MARGEN_SALIDA_MIN = 15;

/**
 * Avisa por Telegram de cada entrada y salida, comparada con el horario
 * previsto de esa persona ese día — de dónde sale "quién llega tarde, quién
 * se va antes". No bloquea el fichaje si Telegram falla o si no hay horario
 * cargado: avisa igual, diciendo que no hay con qué comparar.
 */
async function avisarFichajeTelegram(db, { empleado, tipo, centro, timestamp, hora }) {
  if (tipo !== 'entrada' && tipo !== 'salida') return;

  try {
    const fecha = fechaJornada(Number(timestamp));
    let prevista = '';
    try {
      const r = await db.execute({
        sql: `SELECT hora_entrada, hora_salida FROM horarios
              WHERE empleado = ? AND fecha = ?
                AND (LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?)) OR TRIM(COALESCE(centro,'')) = '')
                AND LOWER(TRIM(COALESCE(estado,''))) <> 'rechazado'
              LIMIT 1`,
        args: [empleado, fecha, centro || ''],
      });
      if (r.rows.length) {
        const campo = tipo === 'entrada' ? 'hora_entrada' : 'hora_salida';
        prevista = String(r.rows[0][campo] || '').slice(0, 5);
      }
    } catch {}

    let retraso = null;
    const horaReal = String(hora).slice(0, 5);
    const emoji = tipo === 'entrada' ? '🟢' : '🔵';
    const verbo = tipo === 'entrada' ? 'ha fichado su entrada' : 'ha fichado su salida';
    let texto = `${emoji} <b>${escTelegram(empleado)}</b> ${verbo} a las ${horaReal}`;

    if (!prevista) {
      texto += ' (sin horario cargado ese día, no se puede comparar).';
    } else {
      const diff = difMin(minutosDeHHMM(horaReal), minutosDeHHMM(prevista));
      const margen = tipo === 'entrada' ? MARGEN_ENTRADA_MIN : MARGEN_SALIDA_MIN;
      texto += ` (previsto ${prevista}) — `;
      if (diff === null) {
        texto += 'horario no válido para comparar.';
      } else if (Math.abs(diff) <= margen) {
        texto += tipo === 'entrada' ? 'puntual ✅' : 'a su hora ✅';
      } else if (diff > 0) {
        retraso = diff;
        texto += tipo === 'entrada' ? `${diff} min tarde ⚠️` : `${diff} min más tarde de lo previsto ⚠️`;
      } else {
        texto += tipo === 'entrada' ? `${-diff} min antes de su hora` : `${-diff} min antes de lo previsto`;
      }
    }

    // Cada entrada y salida ya no avisa. Llegar tarde avisa al momento a gerencia
    // (api/_puntualidad.js, con su umbral ajustable); el detalle está en el registro.
    void texto; void retraso;
  } catch {}
}

/**
 * Avisa por Telegram si el aparato con el que se acaba de fichar ya se había
 * usado antes para OTRO empleado —probable móvil compartido—. Los
 * dispositivos de confianza (el iPad del bar) quedan fuera: a ese lo usa todo
 * el mundo y no dice nada raro.
 *
 * Para no repetir el aviso en cada fichaje sucesivo del día, solo se manda la
 * PRIMERA vez que aparece esa pareja device_id+dos-nombres: se comprueba si
 * ya hay algún fichaje anterior del otro nombre con este mismo device_id.
 */
async function avisarDispositivoCompartido(db, req, cfg, { empleado, centro, device_id, id_actual }) {
  if (!device_id || esDispositivoConfianza(req, cfg)) return;

  try {
    // Comparación normalizada: "Albert" y "albert" son la misma persona
    // escrita distinto, no un móvil compartido entre dos personas.
    const otro = await db.execute({
      sql: `SELECT DISTINCT empleado FROM fichajes
            WHERE device_id = ? AND LOWER(TRIM(empleado)) <> LOWER(TRIM(?)) AND id < ?
            LIMIT 1`,
      args: [device_id, empleado, id_actual],
    });
    if (!otro.rows.length) return;
    const otroNombre = otro.rows[0].empleado;

    // La pareja ya se había formado antes de este fichaje si "empleado" ya
    // había fichado con este mismo device_id alguna vez (el otro nombre ya
    // sabemos que sí, es quien acabamos de encontrar). Si es así, ya se avisó
    // en su momento: no repetirlo en cada fichaje sucesivo del día.
    const parejaYaFormada = await db.execute({
      sql: "SELECT 1 FROM fichajes WHERE device_id = ? AND LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND id < ? LIMIT 1",
      args: [device_id, empleado, id_actual],
    });
    if (parejaYaFormada.rows.length) return;

    await avisarGerencia(db, {
      nivel: 'resumen', tipo: 'movil_compartido', centro,
      titulo: `El mismo móvil ha fichado como ${empleado} y como ${otroNombre}`,
      texto: 'Puede que alguien le haya dejado el móvil a un compañero.', url: '/panel.html',
    });
  } catch {}
}

/** Qué hizo una persona en su jornada, a partir de sus marcas en orden. */
function jornadaDe(nombre, eventos, prev) {
  let entradaTs = null, descansoIni = null, restar = 0, minutos = 0;
  const descansos = [];
  let entrada = null, salida = null;
  let dudoso = false, porAprobar = 0;   // del turno abierto, y los minutos ya apartados

  for (const f of eventos) {
    const ts = Number(f.timestamp);
    if (f.tipo === 'entrada') {
      if (!entrada) entrada = f;
      entradaTs = ts; descansoIni = null; restar = 0; dudoso = estaPorAprobar(f);
    } else if (f.tipo === 'inicio_descanso') {
      dudoso ||= estaPorAprobar(f);
      if (entradaTs !== null) descansoIni = f;
    } else if (f.tipo === 'fin_descanso') {
      dudoso ||= estaPorAprobar(f);
      if (descansoIni) {
        const min = Math.round((ts - Number(descansoIni.timestamp)) / 60000);
        restar += ts - Number(descansoIni.timestamp);
        descansos.push({ ini: String(descansoIni.hora).slice(0, 5), fin: String(f.hora).slice(0, 5), min });
        descansoIni = null;
      }
    } else if (f.tipo === 'salida') {
      salida = f;
      if (entradaTs !== null) {
        if (descansoIni) { restar += ts - Number(descansoIni.timestamp); descansoIni = null; }
        const hechos = Math.max(0, (ts - entradaTs - restar) / 60000);
        if (dudoso || estaPorAprobar(f)) porAprobar += hechos;
        else minutos += hechos;
      }
      entradaTs = null; restar = 0;
    }
  }

  const hEnt = entrada ? String(entrada.hora).slice(0, 5) : null;
  const hSal = salida ? String(salida.hora).slice(0, 5) : null;

  return {
    nombre,
    entrada: hEnt, salida: hSal,
    prevEntrada: prev?.hora_entrada ? String(prev.hora_entrada).slice(0, 5) : null,
    prevSalida: prev?.hora_salida ? String(prev.hora_salida).slice(0, 5) : null,
    difEnt: hEnt && prev?.hora_entrada ? difMin(minutosDeHHMM(hEnt), minutosDeHHMM(prev.hora_entrada)) : null,
    difSal: hSal && prev?.hora_salida ? difMin(minutosDeHHMM(hSal), minutosDeHHMM(prev.hora_salida)) : null,
    minutos: Math.round(minutos),
    ...(porAprobar ? { minutos_por_aprobar: Math.round(porAprobar) } : {}),
    // Un turno sin cerrar no suma horas: inventarle una salida las falsearía.
    abierto: entradaTs !== null,
    descansos,
    descansoMin: descansos.reduce((a, d) => a + d.min, 0),
    descansoAbierto: !!descansoIni,
  };
}

/** Todo lo que el panel necesita, ya cruzado y en unos pocos KB. */
async function resumenPanel(db, { centro, desde, hasta }) {
  const cond = ["timestamp >= ?", "timestamp < ?"];
  const args = [desde, hasta];
  if (centro) {
    cond.push("(LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?)) OR TRIM(COALESCE(centro,'')) = '')");
    args.push(centro);
  }

  // Solo las columnas que se usan: 'motivo' puede traer texto largo y no hace
  // falta más que en las salidas.
  const marcas = await db.execute({
    sql: `SELECT empleado, tipo, hora, fecha, timestamp, motivo, device_id, por_aprobar, corregido
          FROM fichajes WHERE ${cond.join(' AND ')}
          ORDER BY timestamp ASC LIMIT 8000`,
    args,
  });

  const fDesde = fechaJornada(desde);
  const fHasta = fechaJornada(hasta);
  let cuadrante = { rows: [] };
  try {
    cuadrante = await db.execute({
      sql: `SELECT empleado, fecha, hora_entrada, hora_salida FROM horarios
            WHERE fecha >= ? AND fecha <= ? AND LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))
              AND LOWER(TRIM(COALESCE(estado,''))) <> 'rechazado'
            LIMIT 3000`,
      args: [fDesde, fHasta, centro || ''],
    });
  } catch {}

  const clave = n => String(n || '').trim().toUpperCase();
  const prevDe = {};
  for (const h of cuadrante.rows) prevDe[`${h.fecha}|${clave(h.empleado)}`] = h;

  const porDia = {};
  for (const f of marcas.rows) {
    const fecha = fechaJornada(Number(f.timestamp));
    (porDia[fecha] ||= {});
    (porDia[fecha][clave(f.empleado)] ||= { nombre: f.empleado, ev: [] }).ev.push(f);
  }

  const dias = Object.entries(porDia)
    .map(([fecha, gente]) => ({
      fecha,
      personas: Object.entries(gente)
        .map(([k, p]) => jornadaDe(p.nombre, p.ev, prevDe[`${fecha}|${k}`]))
        .sort((a, b) => String(a.entrada || '99').localeCompare(String(b.entrada || '99'))),
    }))
    .sort((a, b) => a.fecha.localeCompare(b.fecha));

  // Horas previstas por día, incluyendo a quien estaba puesto y no fichó.
  const previstoDia = {};
  for (const h of cuadrante.rows) {
    const ini = minutosDeHHMM(h.hora_entrada), fin = minutosDeHHMM(h.hora_salida);
    if (ini === null || fin === null) continue;
    previstoDia[h.fecha] = (previstoDia[h.fecha] || 0) + ((fin <= ini ? fin + 1440 : fin) - ini);
  }

  // Entradas y salidas con explicación: es lo que hay que leer, y ya no se
  // publica en el parte del turno que ve todo el equipo.
  const motivos = marcas.rows
    .filter(f => (f.tipo === 'salida' || f.tipo === 'entrada') && String(f.motivo || '').trim())
    .slice(-8).reverse()
    .map(f => ({ empleado: f.empleado, fecha: f.fecha, tipo: f.tipo, motivo: String(f.motivo).slice(0, 300) }));

  // Un mismo aparato fichando como dos personas: lo más probable es que
  // alguien le haya dejado el móvil a un compañero, o le haya pedido que
  // cerrara su sesión para fichar él. El iPad del bar queda fuera a
  // propósito: a ese sí lo usa todo el mundo, y no dice nada raro.
  let confiados = [];
  if (centro) {
    try {
      const cfg = await getCentroCfg(db, centro);
      // Con el identificador de antes de tener testigo: sus fichajes viejos siguen siendo del iPad.
      confiados = [...aparatosDe(cfg), ...(await identificadoresAnteriores(db, centro)).values()];
    } catch {}
  }
  const porDispositivo = {};
  for (const f of marcas.rows) {
    const dev = String(f.device_id || '').trim();
    if (!dev || confiados.includes(dev)) continue;
    const grupo = (porDispositivo[dev] ||= new Map());
    grupo.set(clave(f.empleado), f.empleado);
  }
  const dispositivosCompartidos = Object.entries(porDispositivo)
    .filter(([, personas]) => personas.size > 1)
    .map(([dispositivo, personas]) => ({ dispositivo, personas: [...personas.values()] }));

  return {
    dias, previsto_dia: previstoDia, motivos, marcas_leidas: marcas.rows.length,
    dispositivos_compartidos: dispositivosCompartidos,
  };
}

const MOTIVO_RECHAZO_MAX = 300;

/**
 * Gerencia o el encargado deciden un fichaje sin conexión pendiente (desde «Hoy»). El encargado no
 * va por local: su contraseña no dice de cuál es, igual que al aprobar correcciones o cambios.
 * El UPDATE y el DELETE solo tocan lo que sigue pendiente: de dos a la vez, uno llega tarde.
 */
async function decidirPendiente(db, req, res) {
  if (!esEncargadoOSuperior(req)) return res.status(403).json({ error: "No autorizado" });
  const id = Number(req.body?.id);
  const accion = req.body?.accion;
  if (!Number.isInteger(id) || (accion !== 'aprobar' && accion !== 'rechazar')) {
    return res.status(400).json({ error: "Indica qué fichaje y si se aprueba o se rechaza" });
  }
  const motivo = String(req.body?.motivo || '').trim().slice(0, MOTIVO_RECHAZO_MAX);
  if (accion === 'rechazar' && !motivo) return res.status(400).json({ error: "Escribe por qué se rechaza: lo verá la persona" });

  const yaResuelto = () => res.status(409).json({ error: "Ya estaba resuelto" });
  const fila = (await db.execute({ sql: "SELECT * FROM fichajes WHERE id = ?", args: [id] })).rows[0];
  if (!fila || !estaPorAprobar(fila)) return yaResuelto();

  // Nadie aprueba lo suyo, cuando se sabe quién es: su cuenta de gerencia o el PIN de ese móvil.
  const cuenta = cuentaDesdeReq(req);
  const testigo = req.headers?.['x-sesion-empleado'];
  const persona = testigo ? await validarSesionEmpleado(db, testigo) : null;
  if (accion === 'aprobar' && [cuenta?.nombre, persona?.nombre].some((n) => n && mismoNombre(n, fila.empleado))) {
    return res.status(403).json({ error: "No puedes aprobar un fichaje tuyo: que lo haga otra persona de gerencia." });
  }

  const r = await db.execute({
    sql: accion === 'aprobar'
      ? `UPDATE fichajes SET por_aprobar = 0 WHERE id = ? AND ${SQL_POR_APROBAR}`
      : `DELETE FROM fichajes WHERE id = ? AND ${SQL_POR_APROBAR}`,
    args: [id],
  });
  if (r.rowsAffected !== 1) return yaResuelto();

  const por = nivelDesdeReq(req) === 'ADMIN' ? 'gerencia' : 'encargado';
  await auditar(db, req, {
    tipo_evento: accion === 'aprobar' ? 'FICHAJE_APROBADO' : 'FICHAJE_BORRADO', entidad: 'fichajes', entidad_id: String(id),
    empleado: por.toUpperCase(), centro: fila.centro || '',
    payload: { fila: { ...fila }, por, ...(motivo && accion === 'rechazar' ? { motivo } : {}) },
  });

  if (accion === 'rechazar') {
    const [, m, d] = String(fila.fecha).split('-');
    const que = String(fila.tipo).replace(/_/g, ' ').replace('inicio', 'inicio de').replace('fin ', 'fin de ');
    const texto = `Tu ${que} del ${d}/${m} a las ${String(fila.hora).slice(0, 5)} no se ha aprobado: ${motivo}. `
      + 'Si no estás de acuerdo, pide una corrección en «Mis horas».';
    await avisarPersona(db, fila.empleado, { titulo: 'Fichaje sin conexión rechazado', cuerpo: texto, url: '/mis-horas.html' },
      `fichaje-rechazado|${id}`).catch((e) => console.error('Push del rechazo:', e));
    const chatId = await telegramChatDeEmpleado(db, fila.empleado);
    if (chatId) await avisarEmpleado(chatId, `❌ ${escTelegram(texto)}`);
  }
  // Sin su entrada, la salida de ese turno se queda suelta: que gerencia lo sepa al momento.
  let aviso = '';
  if (accion === 'rechazar' && fila.tipo === 'entrada') {
    const sig = (await db.execute({
      sql: `SELECT tipo, fecha, hora FROM fichajes WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND tipo IN ('entrada', 'salida')
              AND timestamp > ? AND timestamp <= ? ORDER BY timestamp LIMIT 1`,
      args: [fila.empleado, Number(fila.timestamp), Number(fila.timestamp) + 16 * 3600000],
    })).rows[0];
    if (sig?.tipo === 'salida') {
      const [, m, d] = String(sig.fecha).split('-');
      aviso = `Rechazado. Su salida del ${d}/${m} a las ${String(sig.hora).slice(0, 5)} se queda sin entrada: arréglala en «Arreglar fichajes».`;
    }
  }
  return res.status(200).json({ success: true, ...(aviso ? { aviso } : {}) });
}

export default async function handler(req, res) {
  try {
    const db = getDbClient();
    await prepararSesion(db, req);   // cuentas de gerencia propias (api/_cuentas.js)

    // Redes y dispositivos de confianza (antes api/red-local.js): llega por
    // el rewrite de vercel.json, no comparte esquema con lo de abajo.
    if (req.query.modulo === 'red') {
      return await handlerRed(req, res, db);
    }

    const t0 = Date.now();
    await prepararEsquema(db);
    const msEsquema = Date.now() - t0;

    // Resumen para el panel de gerencia. Antes se mandaban al navegador
    // varios miles de filas para que las cruzara allí: una fila responde en
    // 185 ms y varios miles no responden. Aquí se leen las columnas justas, se
    // cruza con el cuadrante y se devuelven unos pocos KB ya masticados.
    // Código rotatorio que muestra el iPad del bar. Solo se entrega desde la
    // red del local o con sesión de encargado: si cualquiera pudiera pedirlo
    // desde casa, el código no probaría nada.
    if (req.method === "GET" && req.query.recurso === "qr") {
      const centro = req.query.centro || "";
      if (!centro) return res.status(400).json({ error: "Centro requerido" });
      if (!hayQrConfigurado()) {
        return res.status(503).json({ error: "El código del local no está configurado", motivo: "sin_qr" });
      }

      await initSchema(db);
      const cfg = await getCentroCfg(db, centro);
      const red = esRedAutorizada(req, cfg);
      if (!red.permitido && !esEncargadoOSuperior(req)) {
        return res.status(403).json({ error: "Este código solo se puede mostrar desde el local" });
      }
      // Es la petición que el iPad del bar hace todo el día: aquí recibe su testigo. Si fallara, el código sale igual.
      await pasarATestigo(db, req, res, cfg).catch((e) => console.error('Testigo del aparato:', e));

      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json(emitirTokenQr(centro));
    }

    if (req.method === "GET" && req.query.resumen === "panel") {
      const quienPanel = await quienPide(db, req);
      if (quienPanel?.rol !== 'responsable') return sinAcceso(res, quienPanel);
      const centro = req.query.centro || "";
      const desde = parseInt(req.query.desde, 10) || 0;
      const hasta = parseInt(req.query.hasta, 10) || Date.now();

      const salida = await resumenPanel(db, { centro, desde, hasta });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Ms-Total', String(Date.now() - t0));
      return res.status(200).json({ ...salida, ms_esquema: msEsquema });
    }

    // Quién del local tiene un turno olvidado (entrada de otro día sin salida).
    // Esa persona no puede fichar la entrada hasta que se cierre, y el iPad del
    // bar tiene que poder decirlo: si no, en el local nadie entiende qué pasa.
    if (req.method === "GET" && req.query.recurso === "sin-cerrar") {
      const centro = String(req.query.centro || '').trim();
      if (!centro) return res.status(400).json({ error: "Centro requerido" });
      const quien = await quienPide(db, req, centro);
      if (!quien) return sinAcceso(res, null);
      if (quien.rol !== 'responsable' && !mismoNombre(centro, quien.centro)) return sinAcceso(res, quien);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json(await olvidadosDelLocal(db, centro));
    }

    if (req.method === "GET") {
      const { empleado, limit, centro } = req.query;
      // Una sola lectura: lo que se valida es lo mismo que se consulta. Con Number para validar y
      // parseInt para consultar, «1.7e12» pasaba la ventana y luego pedía desde 1.
      const entero = v => (v ? Math.trunc(Number(v)) : undefined);
      const desde = entero(req.query.desde), hasta = entero(req.query.hasta);

      // Sin sesión no se ve nada. Un empleado ve su historial, y de su centro
      // solo el «equipo de hoy»; el iPad del bar, solo eso último.
      const quien = await quienPide(db, req, centro);
      if (!quien) return sinAcceso(res, null);
      if (quien.rol !== 'responsable') {
        const suyo = quien.rol === 'empleado' && empleado && mismoNombre(empleado, quien.nombre);
        const equipo = !empleado && centro && mismoNombre(centro, quien.centro) && ventanaDeEquipo(desde, hasta);
        if (!suyo && !equipo) return sinAcceso(res, quien);
      }

      let conditions = [];
      let args = [];

      if (empleado) {
        conditions.push("empleado = ?");
        args.push(empleado);
      }
      if (centro) {
        conditions.push("(LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?)) OR TRIM(COALESCE(centro,'')) = '')");
        args.push(centro);
      }
      if (desde !== undefined) {
        conditions.push("timestamp >= ?");
        args.push(desde);
      }
      if (hasta !== undefined) {
        conditions.push("timestamp < ?");
        args.push(hasta);
      }
      // Página siguiente: lo que va después de la última fila recibida (su timestamp y su id, que
      // desempata a los que ficharon en el mismo instante).
      const antes = entero(req.query.antes_de), antesId = entero(req.query.antes_id);
      if (antes !== undefined && antesId !== undefined) {
        conditions.push("(timestamp < ? OR (timestamp = ? AND id < ?))");
        args.push(antes, antes, antesId);
      }

      let query = "SELECT * FROM fichajes";
      if (conditions.length) query += " WHERE " + conditions.join(" AND ");
      query += " ORDER BY timestamp DESC, id DESC";

      // Techo siempre presente: sin él, una llamada sin filtros se traía la
      // tabla entera y crecía con el uso hasta colgar la pantalla. Va inline
      // porque ya es un entero acotado.
      const tope = Math.min(20000, Math.max(1, parseInt(limit, 10) || 5000));
      query += ` LIMIT ${tope}`;

      const result = await db.execute({ sql: query, args });
      res.setHeader('X-Ms-Esquema', String(msEsquema));
      res.setHeader('X-Ms-Total', String(Date.now() - t0));
      if (quien.rol === 'responsable') return res.status(200).json(result.rows);
      // Lo que un compañero tiene por aprobar tampoco es cosa del resto.
      return res.status(200).json(sinSensibles(result.rows, quien.nombre).map((f) => {
        if (quien.nombre && mismoNombre(f.empleado, quien.nombre)) return f;
        const { por_aprobar, ...resto } = f;
        return resto;
      }));
    }
    else if (req.method === "POST") {
      const {
        empleado, tipo, fecha, hora, timestamp, centro: centroPedido = '', hora_prevista = '',
        password_responsable = '', motivo = '', qr = '', pin = '',
      } = req.body;

      if (!empleado || !tipo || !fecha || !hora || !timestamp) {
        return res.status(400).json({ error: "Faltan campos requeridos" });
      }
      if (!TIPOS_FICHAJE.includes(tipo)) {
        return res.status(400).json({ error: "Tipo de fichaje no válido" });
      }

      const sinConexion = req.body.sin_conexion === true;
      const idCliente = String(req.body.id_cliente || '').trim().slice(0, 64);
      if (idCliente) {
        const ya = (await db.execute({ sql: "SELECT id, timestamp, fecha, hora, por_aprobar, corregido FROM fichajes WHERE id_cliente = ? LIMIT 1", args: [idCliente] })).rows[0];
        if (ya) {
          return res.status(200).json({ success: true, repetido: true, id: String(ya.id), timestamp: Number(ya.timestamp), fecha: ya.fecha, hora: ya.hora, por_aprobar: estaPorAprobar(ya) });
        }
      }

      // La hora del fichaje. Con red, la del servidor si el reloj del móvil se
      // desvía más de 2 minutos: si no, bastaría con atrasar el reloj para
      // fichar antes. Sin red, la del momento en que se fichó, siempre que sea
      // de las últimas 24 horas (más viejo ya es una corrección).
      const ahoraServidor = Date.now();
      let ts = Number(timestamp);
      if (sinConexion) {
        if (!Number.isFinite(ts) || ts > ahoraServidor + MAX_DESFASE_MS || ts < ahoraServidor - MAX_SIN_CONEXION_MS) {
          return res.status(422).json({
            error: "Ese fichaje es de hace más de un día. Pide una corrección desde «Mis horas».",
            motivo: "sin_conexion_caducado",
          });
        }
      } else if (!Number.isFinite(ts) || Math.abs(ts - ahoraServidor) > MAX_DESFASE_MS) {
        ts = ahoraServidor;
      }

      // Solo se ficha desde la red del local (§7). Si el centro no tiene
      // ninguna red autorizada todavía, no se restringe nada: así configurarlo
      // es una decisión, no un requisito para que la app funcione.
      // Un fichaje sin centro no es válido: no se sabría a qué local pertenece,
      // y además se saltaría el código del bar, que va firmado por centro.
      // Se comprueba sobre lo que mandó el cliente, no sobre el resuelto: si no
      // ha mandado nada no hay nada que resolver, y el mensaje de error sigue
      // hablando de lo que faltó en la petición.
      if (!centroPedido && hayQrConfigurado()) {
        return res.status(400).json({ error: "Falta el centro del fichaje" });
      }

      let fueraDeRed = false;
      let porUbicacion = null;             // metros al local, si se ha fichado por ubicación
      let comoFichado = '';                // para el parte de entradas y salidas («con la wifi del local»…)
      let presenciaSinComprobar = false;   // sin conexión: ni wifi ni ubicación que lo confirme
      let qrSinConexionDudoso = false;
      let ventanaQrUsada = null;
      let cfg = null;
      // La ficha del empleado manda sobre lo que diga el cliente (§ centroDeEmpleado):
      // si llega igual pero mal escrito gana la ficha, y así el fichaje, la
      // auditoría y el aviso de Telegram quedan todos bajo el mismo nombre de
      // centro que ya usa el resto de la app.
      let centro = centroPedido;

      if (centroPedido) {
        await initSchema(db);
        centro = await centroDeEmpleado(db, empleado, centroPedido);
        if (!await centroConocido(db, centro)) {
          return res.status(400).json({ error: "Ese local no existe. Vuelve a abrir la app y elige tu local." });
        }
        cfg = await getCentroCfg(db, centro);
        const red = esRedAutorizada(req, cfg);

        // Quién ficha: lo dice la sesión del PIN de su móvil (o su PIN). Nadie
        // ficha por nadie (gerencia, 8 dic 2026): ni la tablet del bar —que
        // solo enseña el código—, ni un encargado con su contraseña, ni nadie
        // por quien aún no tiene PIN. Si alguien se queda sin móvil, gerencia
        // lo arregla después en «Arreglar fichajes», que queda auditado.
        const sesionToken = req.body.sesion || req.headers['x-sesion'] || '';
        const identidad = await verificarPin(db, empleado, pin, sesionToken, req);
        if (identidad.ok && identidad.sinPin) {
          return res.status(403).json({
            error: "Todavía no tienes PIN. Pídeselo a gerencia: sin PIN no se puede fichar.",
            motivo: "sin_pin",
          });
        }
        if (identidad.bloqueado) {
          return res.status(403).json({ error: identidad.motivo, motivo: "bloqueado" });
        }
        if (!identidad.ok) {
          return res.status(403).json({
            error: "Ficha desde tu móvil, con tu PIN, leyendo el código de la tablet del bar.",
            motivo: "identidad",
          });
        }

        // El antiguo modo «solo tablet» ya no bloquea la app: la tablet no ficha
        // por nadie, así que bloquear los móviles dejaría a todo el local sin
        // fichar. Ese ajuste solo sigue apagando el fichaje por Telegram
        // (§ api/telegram-empleados.js).

        // Desde un móvil hay que haber leído el código del iPad. El iPad del
        // propio bar está registrado como dispositivo de confianza y ficha
        // como siempre: no tiene sentido pedirle que lea su propia pantalla.
        // Y mientras no haya ningún aparato de confianza, no se exige nada:
        // nadie está enseñando el código todavía (ver `exigirQr`).
        if (exigirQr(req, cfg)) {
          // Se valida contra el centro ya resuelto, no contra lo que mandó el
          // cliente tal cual. No cambia la firma: firmaQr ya normaliza mayúsculas
          // y espacios antes de firmar, y centroDeEmpleado nunca cambia QUÉ
          // centro es, solo cómo se escribe (o, si de verdad es otro local
          // -alguien cubriendo turno-, mantiene ese otro nombre tal cual lo pidió
          // el cliente). El código que muestra el iPad se firma igual, así que un
          // token válido antes lo sigue siendo ahora.
          // Sin red, el código tuvo que leerse poco antes de fichar (no ahora).
          const v = sinConexion ? validarTokenQr(centro, qr, ts, VENTANAS_QR_SIN_CONEXION) : validarTokenQr(centro, qr);
          if (!v.ok && sinConexion) {
            // No se pierde un fichaje por eso, pero gerencia lo ve al momento.
            qrSinConexionDudoso = true;
          } else if (!v.ok) {
            return res.status(403).json({
              error: v.motivo === 'falta'
                ? "Para fichar desde el móvil, lee antes el código de la pantalla del bar"
                : "Ese código ya ha caducado. Vuelve a leer el de la pantalla del bar",
              motivo: "qr",
            });
          }

          // Un mismo código sirve a varias personas —entran juntas al cambio de
          // turno— pero no dos veces a la misma: así cada acción exige que
          // alguien esté delante del iPad en ese momento.
          const repe = v.ok && !sinConexion ? await db.execute({
            sql: "SELECT 1 FROM fichajes WHERE empleado = ? AND qr_ventana = ? LIMIT 1",
            args: [empleado, v.ventana],
          }) : { rows: [] };
          if (repe.rows.length) {
            return res.status(409).json({
              error: "Ya has usado este código. Pide uno nuevo en la pantalla del bar",
              motivo: "qr_repetido",
            });
          }
          if (v.ok) ventanaQrUsada = v.ventana;
        }

        // Lo fichado sin conexión llega cuando vuelve la red, a menudo ya
        // desde fuera del local: no se rechaza por eso, queda marcado.
        // Fuera de la wifi, si el local tiene su ubicación puesta, vale estar dentro del radio
        // (Coran, 9 dic 2026: «con la wifi o estando en el propio local, por localización»).
        const presencia = red.permitido ? { ok: true } : presenciaPorUbicacion(cfg, req.body.ubicacion);
        if (!red.permitido && !sinConexion) {
          // Mismo tope y misma auditoría que el acceso con contraseña (api/auth.js): sin ellos,
          // desde aquí se podía probar la contraseña de gerencia sin límite.
          let autorizado = false;
          if (!presencia.ok && password_responsable) {
            if ((await fallosDePinRecientes(db, req, 'LOGIN_FALLIDO')).bloqueado) {
              // 403 y no 429: la app ya enseña el mensaje de los 403.
              return res.status(403).json({ error: "Demasiados intentos fallidos. Espera unos minutos y vuelve a probar.", motivo: "bloqueado" });
            }
            autorizado = claveResponsableValida(password_responsable);
            if (!autorizado) {
              await auditar(db, req, {
                tipo_evento: 'LOGIN_FALLIDO', entidad: 'auth',
                device_id: idDispositivo(req),
                ip: huellaRed(ipDeReq(req)),
              }).catch(() => {});
            }
          }
          if (presencia.ok) {
            porUbicacion = presencia.distancia;
          } else if (!autorizado) {
            // Excepción con contraseña de responsable: si alguien tiene que
            // fichar desde fuera por un motivo real, ese tiempo debe quedar
            // registrado igualmente.
            if (presencia.pedir) {
              // Aún no ha mandado la ubicación: la app la pide y lo vuelve a intentar.
              return res.status(403).json({
                error: "Fuera de la wifi del local hace falta la ubicación del móvil para fichar.",
                motivo: "red", pedir_ubicacion: true,
              });
            }
            const zonaAviso = cfg?.zona_horaria || 'Europe/Madrid';
            const horaAviso = new Intl.DateTimeFormat('en-GB', { timeZone: zonaAviso, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ahoraServidor);
            const fechaAviso = new Intl.DateTimeFormat('en-CA', { timeZone: zonaAviso, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ahoraServidor);
            const que = { entrada: 'entrada', salida: 'salida', inicio_descanso: 'inicio de descanso', fin_descanso: 'fin de descanso' }[tipo] || tipo;
            await avisarGerencia(db, {
              nivel: 'momento', tipo: 'fuera_del_local', centro, empleado,
              titulo: `${empleado} ha intentado fichar fuera del local`,
              texto: `Su ${que} a las ${horaAviso}, ${presencia.donde}. No se ha registrado.`,
              url: '/panel.html', clave: `fuera|${empleado}|${fechaAviso}|${horaAviso}|${tipo}|${presencia.error || 'red'}`,
            }).catch(() => {});
            await auditar(db, req, {
              tipo_evento: 'FICHAJE_RECHAZADO_FUERA', entidad: 'fichajes', empleado, centro,
              payload: { tipo, red: huellaRed(ipDeReq(req)), error: presencia.error || 'red', distancia_m: presencia.distancia ?? null, precision_m: presencia.precision ?? null },
            }).catch(() => {});
            return res.status(403).json({ error: presencia.mensaje || "Solo puedes fichar desde el local", motivo: "red", distancia: presencia.distancia });
          } else {
            fueraDeRed = true;
          }
        }
        // Sin conexión llega cuando vuelve la red, a menudo ya desde fuera: no se rechaza. Si el local
        // no tiene el código del bar, lo que prueba que estaba dentro es la wifi al enviarlo o la
        // ubicación de cuando fichó; sin ninguna de las dos, queda marcado y gerencia lo ve al momento.
        if (sinConexion && !red.permitido && !exigirQr(req, cfg)) {
          if (presencia.ok) porUbicacion = presencia.distancia;
          else presenciaSinComprobar = true;
        }
        comoFichado = [sinConexion ? 'sin conexión' : '',
          fueraDeRed ? 'autorizado por un responsable'
            : porUbicacion !== null ? `por ubicación, a ${porUbicacion} m`
              : presenciaSinComprobar ? 'sin poder comprobar que estuviera en el local'
                : red.permitido && !red.sinConfigurar ? 'con la wifi del local' : ''].filter(Boolean).join(', ');
      }

      // Fecha y hora salen de la hora guardada, en la zona del local: el móvil
      // puede tener otra zona horaria o el reloj mal.
      const zona = cfg?.zona_horaria || 'Europe/Madrid';
      const fechaGuardada = new Intl.DateTimeFormat('en-CA', { timeZone: zona, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ts);
      const horaGuardada = new Intl.DateTimeFormat('en-GB', { timeZone: zona, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(ts);
      const horaEnvio = new Intl.DateTimeFormat('en-GB', { timeZone: zona, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ahoraServidor);
      const motivoGuardado = [String(motivo || ''), sinConexion ? `Fichado sin conexión; enviado a las ${horaEnvio}.` : '',
        porUbicacion !== null ? `Fichado por ubicación, a ${porUbicacion} m del local.` : '',
        presenciaSinComprobar ? 'No se ha podido comprobar que estuviera en el local (ni la wifi ni la ubicación).' : '']
        .filter(Boolean).join(' ').slice(0, 500);
      const porAprobar = sinConexion && (qrSinConexionDudoso || presenciaSinComprobar);

      let result;
      try {
        result = await db.execute({
          sql: "INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro, hora_prevista, motivo, qr_ventana, device_id, sin_conexion, id_cliente, por_aprobar) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          args: [empleado, tipo, fechaGuardada, horaGuardada, ts, centro, hora_prevista, motivoGuardado, ventanaQrUsada, idDispositivo(req), sinConexion ? 1 : 0, idCliente, porAprobar ? 1 : 0],
        });
      } catch (e) {
        // Dos envíos del mismo fichaje a la vez: el segundo choca con el índice.
        if (idCliente && /UNIQUE/i.test(String(e?.message))) {
          const ya = (await db.execute({ sql: "SELECT id, timestamp, fecha, hora, por_aprobar, corregido FROM fichajes WHERE id_cliente = ? LIMIT 1", args: [idCliente] })).rows[0];
          return res.status(200).json({ success: true, repetido: true, id: String(ya?.id ?? ''), timestamp: Number(ya?.timestamp), fecha: ya?.fecha, hora: ya?.hora, por_aprobar: estaPorAprobar(ya || {}) });
        }
        throw e;
      }
      const timestampGuardado = ts;

      if (sinConexion) {
        const retrasoMin = Math.round((ahoraServidor - ts) / 60000);
        await auditar(db, req, {
          tipo_evento: 'FICHAJE_SIN_CONEXION', entidad: 'fichajes', entidad_id: result.lastInsertRowid?.toString(),
          empleado, centro, device_id: idDispositivo(req),
          payload: { tipo, hora: horaGuardada, enviado: ahoraServidor, retraso_min: retrasoMin, codigo_del_bar: !qrSinConexionDudoso },
        }).catch(() => {});
        const que = { entrada: 'entrada', salida: 'salida', inicio_descanso: 'inicio de descanso', fin_descanso: 'fin de descanso' }[tipo] || tipo;
        await avisarGerencia(db, {
          nivel: porAprobar ? 'momento' : 'resumen', tipo: 'sin_conexion', centro, empleado,
          titulo: `${empleado} fichó sin conexión`,
          texto: `Su ${que} de las ${horaGuardada.slice(0, 5)}, enviada a las ${horaEnvio}`
            + (qrSinConexionDudoso ? ', sin el código del bar: revisa que estuviera en el local.'
              : presenciaSinComprobar ? ': no se ha podido comprobar que estuviera en el local (ni la wifi ni la ubicación).' : '.')
            + (porAprobar ? ' Hay que aprobarlo en «Hoy»: hasta entonces sus horas no cuentan.' : ''),
          url: porAprobar ? '/hoy.html' : '/panel.html',
        }).catch(() => {});
      }

      if (fueraDeRed) {
        await auditar(db, req, {
          tipo_evento: 'FICHAJE_FUERA_DE_RED', entidad: 'fichajes',
          entidad_id: result.lastInsertRowid?.toString(),
          empleado, centro,
          payload: { tipo, hora: horaGuardada, red: huellaRed(ipDeReq(req)) },
        });
        await avisarGerencia(db, {
          nivel: 'resumen', tipo: 'fuera_del_local', centro,
          titulo: `${empleado} fichó desde fuera del local`,
          texto: `Su ${tipo === 'entrada' ? 'entrada' : 'salida'}, autorizada con contraseña de responsable.`, url: '/panel.html',
        }).catch(() => {});
      }

      // Parte de entradas y salidas a las cuentas de gerencia que siguen a esta persona (Dani → Paola R.).
      await avisarSeguidores(db, { empleado, centro, tipo, hora: horaGuardada, detalle: comoFichado }).catch(() => {});

      if (porUbicacion !== null) {
        await auditar(db, req, {
          tipo_evento: 'FICHAJE_POR_UBICACION', entidad: 'fichajes', entidad_id: result.lastInsertRowid?.toString(),
          empleado, centro, device_id: idDispositivo(req),
          payload: { tipo, hora: horaGuardada, distancia_m: porUbicacion, precision_m: Number(req.body.ubicacion?.precision) || null },
        }).catch(() => {});
      }

      if (ventanaQrUsada !== null) {
        await auditar(db, req, {
          tipo_evento: 'FICHAJE_POR_QR', entidad: 'fichajes',
          entidad_id: result.lastInsertRowid?.toString(),
          empleado, centro, device_id: idDispositivo(req),
          payload: { tipo, hora: horaGuardada, ventana: ventanaQrUsada },
        }).catch(() => {});
      }

      await avisarFichajeTelegram(db, { empleado, tipo, centro, timestamp: timestampGuardado, hora: horaGuardada });
      // Llega tarde: aviso al momento a gerencia (pasado su umbral, una vez por turno).
      if (tipo === 'entrada') {
        try { await avisarLlegadaTarde(db, { empleado, centro, timestamp: timestampGuardado }); } catch (e) { console.error('Aviso de llegada tarde:', e); }
      }
      if (centro) {
        await avisarDispositivoCompartido(db, req, cfg, {
          empleado, centro, device_id: idDispositivo(req), id_actual: result.lastInsertRowid,
        });
      }

      return res.status(201).json({
        success: true,
        id: result.lastInsertRowid.toString(),
        fuera_de_red: fueraDeRed,
        por_qr: ventanaQrUsada !== null,
        sin_conexion: sinConexion,
        por_aprobar: porAprobar,
        timestamp: timestampGuardado, fecha: fechaGuardada, hora: horaGuardada,
      });
    } 
    else if (req.method === "PUT") {
      return await decidirPendiente(db, req, res);
    }
    else if (req.method === "DELETE") {
      // El registro de jornada se guarda cuatro años (art. 34.9 ET): no hay
      // borrado total, y cada borrado suelto queda en la auditoría con la fila
      // entera. Borra gerencia; el empleado, solo su «Deshacer» de justo después.
      const { id, empleado } = req.query;
      if (!id || !empleado) {
        return res.status(400).json({ error: "Indica qué fichaje borrar: el registro de jornada no se borra entero." });
      }
      const quien = await quienPide(db, req);
      if (!quien) return sinAcceso(res, null);
      const ts = parseInt(id, 10);
      const fila = (await db.execute({
        sql: "SELECT * FROM fichajes WHERE timestamp = ? AND empleado = ?", args: [ts, empleado],
      })).rows[0];
      if (!fila) return res.status(404).json({ error: "Ese fichaje no existe" });
      const esGerencia = quien.rol === 'responsable' && quien.nivel === 'ADMIN';
      const deshace = quien.rol === 'empleado' && mismoNombre(quien.nombre, empleado)
        && Date.now() - Number(fila.timestamp) <= DESHACER_MS;
      if (!esGerencia && !deshace) return sinAcceso(res, quien);
      await db.execute({ sql: "DELETE FROM fichajes WHERE timestamp = ? AND empleado = ?", args: [ts, empleado] });
      await auditar(db, req, {
        tipo_evento: 'FICHAJE_BORRADO', entidad: 'fichajes', entidad_id: String(fila.id ?? ts),
        empleado: esGerencia ? 'GERENCIA' : quien.nombre, centro: fila.centro || '',
        payload: { fila: { ...fila }, por: esGerencia ? 'gerencia' : 'deshacer' },
      });
      return res.status(200).json({ success: true, message: "Registro eliminado" });
    } 
    else {
      return res.status(405).json({ error: "Method not allowed" });
    }
  } catch (error) {
    return responderFallo(res, 'fichar', error);
  }
}
