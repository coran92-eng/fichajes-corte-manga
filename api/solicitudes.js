import { getDbClient } from "./_db.js";
import { avisarTelegram, escTelegram, conEnlacePanel } from "./_telegram.js";
import { centroDeEmpleado, telegramChatDeEmpleado, esEncargadoOSuperior, prepararSesion } from "./_tareas-lib.js";
import { avisarEmpleado } from "./_telegram-empleados.js";
import { quienPide, sinAcceso } from "./_acceso.js";
import { avisarGerencia } from "./_avisos.js";
import { msDeMadrid } from "./_reloj.js";
import { prepararRegistro } from "./_registro.js";
import { auditar, nivelDesdeReq } from "./_tareas-lib.js";

const TIPOS_SOLICITUD = ['modificar', 'crear', 'eliminar'];
const TIPOS_FICHAJE = ['entrada', 'salida', 'inicio_descanso', 'fin_descanso'];
const HORA_VALIDA = /^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const MOTIVO_MAX = 500;
const TURNO_MAX_MS = 16 * 3600_000;

const mismo = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const sumarDias = (f, n) => new Date(Date.parse(`${f}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
/** AAAA-MM-DD de un día que existe (ni 31 de febrero ni texto suelto). */
const esFecha = (f) => /^\d{4}-\d{2}-\d{2}$/.test(String(f)) && !Number.isNaN(Date.parse(`${f}T00:00:00Z`)) && sumarDias(f, 0) === f;

function horaCompleta(hora) {
  const partes = String(hora).split(':');
  while (partes.length < 3) partes.push('00');
  return partes.slice(0, 3).map(p => p.padStart(2, '0')).join(':');
}

/**
 * La hora que escribe el empleado es hora de Madrid. Antes se leía con
 * new Date(), que en el servidor (UTC) la tomaba como UTC: una salida a las
 * 18:00 quedaba como las 19:00 (las 20:00 en verano). Ver _registro.js.
 */
function calcularTimestamp(fecha, hora) {
  const [h, m, s] = horaCompleta(hora).split(':').map(Number);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha)) || [h, m, s].some(Number.isNaN)) return Date.now();
  return msDeMadrid(fecha, `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`) + s * 1000;
}

const leerFichaje = async (db, id) => id == null ? null
  : (await db.execute({ sql: "SELECT * FROM fichajes WHERE id = ?", args: [id] })).rows[0] || null;

/**
 * Dónde cae una salida corregida. El bar cierra pasada la medianoche: quien
 * pide «01:30» con el día en que entró habla del día siguiente. Se empareja con
 * su entrada y se elige el día en que queda después de ella y a 16 h como mucho.
 * Sin fichaje_id (Telegram), además se busca cuál es la salida que se corrige.
 *
 * Devuelve { actual, fecha, ts }; sin `fecha` si no hay dónde ponerla.
 * mis-horas.js repite la regla para avisar del día: si cambia una, cambia la otra.
 */
async function colocarSalida(db, sol, hora, actual) {
  const F = sol.fecha;
  const filas = (await db.execute({
    sql: `SELECT * FROM fichajes WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND timestamp >= ? AND timestamp < ?
          ORDER BY timestamp`,
    args: [sol.empleado, calcularTimestamp(sumarDias(F, -5), '00:00'), calcularTimestamp(sumarDias(F, 5), '00:00')],
  })).rows.map((f) => ({ ...f, ts: Number(f.timestamp) }));
  const entradas = filas.filter((f) => f.tipo === 'entrada');
  const siguiente = (e) => entradas.find((x) => x.ts > e.ts)?.ts ?? Infinity;
  const cierre = (e, sin) => filas.find((f) => f.tipo === 'salida' && f.id !== sin?.id
    && f.ts > e.ts && f.ts < siguiente(e) && f.ts - e.ts <= TURNO_MAX_MS);
  const antesDe = (ts) => entradas.filter((e) => e.ts < ts).pop();

  if (!actual && sol.tipo_solicitud === 'modificar') {
    const delDia = entradas.filter((e) => e.fecha === F).pop();
    const fila = filas.filter((f) => f.tipo === 'salida' && f.fecha === F).pop();
    // Sin salida propia ese turno, no se le quita la suya al turno anterior.
    actual = delDia
      ? cierre(delDia) || (fila && (fila.ts > delDia.ts || calcularTimestamp(F, hora) < delDia.ts) ? fila : null)
      : fila || null;
  }

  const probar = (dias, vale) => {
    for (const n of dias) {
      const fecha = sumarDias(F, n);
      const ts = calcularTimestamp(fecha, hora);
      if (vale(ts)) return { actual, fecha, ts };
    }
    return null;
  };

  // La entrada que ya cierra la salida que se corrige, si la tiene.
  const suya = actual && antesDe(Number(actual.timestamp));
  if (suya && !filas.some((f) => f.tipo === 'salida' && f.id !== actual.id && f.ts > suya.ts && f.ts < Number(actual.timestamp))) {
    const hueco = probar([0, 1, -1], (ts) => ts > suya.ts && ts - suya.ts <= TURNO_MAX_MS && ts < siguiente(suya));
    return hueco || { actual };
  }
  // Si no, la entrada abierta: primero tal cual se pidió y, si no encaja, al día siguiente.
  return probar([0, 1], (ts) => {
    const e = antesDe(ts);
    return e && ts - e.ts <= TURNO_MAX_MS && !cierre(e, actual);
  }) || { actual };
}

/** Hace en `fichajes` lo que pide la solicitud. Devuelve { antes, despues } o { status, error }. */
async function aplicarCorreccion(db, sol) {
  let hora = horaCompleta(sol.hora_propuesta || sol.hora_original);
  let fecha = sol.fecha;
  let ts = calcularTimestamp(fecha, hora);

  // El fichaje señalado tiene que ser de quien pide la corrección.
  let actual = null;
  if (sol.tipo_solicitud !== 'crear' && sol.fichaje_id != null) {
    actual = await leerFichaje(db, sol.fichaje_id);
    if (!actual || !mismo(actual.empleado, sol.empleado)) {
      return { status: 409, error: `Ese fichaje ya no existe o no es de ${sol.empleado}. Rechaza la solicitud.` };
    }
  }

  if (sol.tipo_solicitud !== 'eliminar' && (actual?.tipo || sol.tipo_fichaje) === 'salida') {
    const sitio = await colocarSalida(db, sol, hora, actual);
    if (!sitio.fecha) {
      return { status: 400, error: `No hay una entrada a la que corresponda una salida a las ${hora.slice(0, 5)} del ${sol.fecha} `
        + '(un turno dura como mucho 16 h). Revisa el día y la hora, o añade antes la entrada.' };
    }
    ({ actual, fecha, ts } = sitio);
  } else if (!actual && sol.tipo_solicitud !== 'crear') {
    const f = await db.execute({
      sql: `SELECT * FROM fichajes WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND fecha = ? AND tipo = ?
            ORDER BY timestamp DESC LIMIT 1`,
      args: [sol.empleado, sol.fecha, sol.tipo_fichaje],
    });
    actual = f.rows[0] || null;
  }

  // Copia de lo que había (sin el `ts` auxiliar), para la auditoría.
  const antes = actual ? await leerFichaje(db, actual.id) : null;
  if (sol.tipo_solicitud === 'eliminar') {
    if (antes) await db.execute({ sql: "DELETE FROM fichajes WHERE id = ?", args: [antes.id] });
    return { antes, despues: null };
  }
  if (antes) {
    await db.execute({
      sql: "UPDATE fichajes SET fecha = ?, hora = ?, timestamp = ?, corregido = 1 WHERE id = ?",
      args: [antes.tipo === 'salida' ? fecha : antes.fecha, hora, ts, antes.id],
    });
    return { antes, despues: await leerFichaje(db, antes.id) };
  }
  const ins = await db.execute({
    sql: "INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro, corregido) VALUES (?, ?, ?, ?, ?, ?, 1)",
    args: [sol.empleado, sol.tipo_fichaje, fecha, hora, ts, sol.centro || ''],
  });
  return { antes: null, despues: await leerFichaje(db, Number(ins.lastInsertRowid)) };
}

/**
 * Aplica una decisión sobre una solicitud pendiente: aprobarla inserta,
 * modifica o borra el fichaje real que pedía; rechazarla no toca fichajes.
 * En los dos casos, queda resuelta y se avisa a quien la pidió. Usado tanto
 * por el PUT de abajo (desde el panel) como por el botón aprobar/rechazar
 * del bot de gerencia en Telegram (§ telegram-webhook.js) — mismo camino,
 * para no mantener la lógica de "aprobar" en dos sitios distintos.
 *
 * Devuelve { ok: true } o { ok: false, status, error }.
 */
export async function resolverSolicitud(db, id, estado, notaAdmin = '', por = '', req = null) {
  await prepararRegistro(db);
  if (estado !== 'aprobada' && estado !== 'rechazada') {
    return { ok: false, status: 400, error: "El estado debe ser 'aprobada' o 'rechazada'" };
  }

  const solRes = await db.execute({ sql: "SELECT * FROM solicitudes WHERE id = ?", args: [id] });
  const sol = solRes.rows[0];
  if (!sol) return { ok: false, status: 404, error: "Solicitud no encontrada" };
  const yaResuelta = { ok: false, status: 409, error: "Ya estaba resuelta" };
  if (sol.estado !== 'pendiente') return yaResuelta;

  // Primero se reserva: panel y Telegram a la vez insertaban el fichaje dos veces.
  const reserva = await db.execute({
    sql: "UPDATE solicitudes SET estado = ?, nota_admin = ?, resuelto_en = ?, resuelto_por = ? WHERE id = ? AND estado = 'pendiente'",
    args: [estado, notaAdmin, Date.now(), por || '', id],
  });
  if (reserva.rowsAffected !== 1) return yaResuelta;

  if (estado === 'aprobada') {
    let aplicada = false;
    // Si no se llega a tocar ningún fichaje, la solicitud vuelve a estar pendiente.
    const liberar = () => db.execute({
      sql: "UPDATE solicitudes SET estado = 'pendiente', nota_admin = '', resuelto_en = NULL, resuelto_por = '' WHERE id = ?",
      args: [id],
    });
    try {
      const r = await aplicarCorreccion(db, sol);
      if (r.error) {
        await liberar();
        return { ok: false, status: r.status, error: r.error };
      }
      aplicada = true;
      // El registro de jornada tiene que poder explicar cada cambio: qué había, qué quedó y quién lo aprobó.
      await auditar(db, req || { headers: {} }, {
        tipo_evento: 'CORRECCION_APLICADA', entidad: 'fichajes', entidad_id: String(r.despues?.id ?? r.antes?.id ?? ''),
        empleado: sol.empleado, centro: sol.centro || '',
        payload: { solicitud: Number(id), tipo: sol.tipo_solicitud, antes: r.antes, despues: r.despues, por: por || '' },
      });
    } catch (e) {
      if (!aplicada) await liberar();
      throw e;
    }
  }

  // Quien la pidió se entera de si se aprobó o se rechazó, en vez de tener
  // que volver a mirar si ya se resolvió.
  // Push al móvil (le llega aunque no tenga Telegram) y, si lo tiene, también por Telegram.
  try {
    const { avisarPersona } = await import("./_avisos.js");
    await avisarPersona(db, sol.empleado, {
      titulo: estado === 'aprobada' ? 'Corrección aprobada' : 'Corrección rechazada',
      cuerpo: `Tu solicitud del ${sol.fecha}` + (notaAdmin ? `: ${notaAdmin}` : '.'), url: '/',
    }, `solicitud|${id}|${estado}`);
  } catch (e) { console.error('Push de la corrección:', e); }
  const chatId = await telegramChatDeEmpleado(db, sol.empleado);
  if (chatId) {
    const emoji = estado === 'aprobada' ? '✅' : '❌';
    await avisarEmpleado(chatId,
      `${emoji} Tu solicitud del ${sol.fecha} ha sido ${estado === 'aprobada' ? 'aprobada' : 'rechazada'}.`
      + (notaAdmin ? `\n${escTelegram(notaAdmin)}` : '')
    );
  }

  return { ok: true, sol };
}

export async function prepararSolicitudes(db) {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS solicitudes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empleado TEXT NOT NULL,
      centro TEXT NOT NULL DEFAULT '',
      tipo_solicitud TEXT NOT NULL,
      fichaje_id INTEGER,
      tipo_fichaje TEXT NOT NULL,
      fecha TEXT NOT NULL,
      hora_original TEXT NOT NULL DEFAULT '',
      hora_propuesta TEXT NOT NULL DEFAULT '',
      motivo TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'pendiente',
      nota_admin TEXT NOT NULL DEFAULT '',
      creado_en INTEGER NOT NULL,
      resuelto_en INTEGER
    )
  `);
}

const faltanCampos = (d) => !d.empleado || !d.tipo_solicitud || !d.tipo_fichaje || !d.fecha || !d.motivo;

/**
 * Valida, guarda y avisa de una solicitud de corrección. La usan el POST de abajo y el bot del equipo,
 * para que las dos vías exijan lo mismo. Quién puede pedirla lo comprueba cada llamador.
 * Devuelve { ok: true, id, centro } o { ok: false, status, error }.
 */
export async function crearSolicitud(db, datos, { via = '' } = {}) {
  const {
    empleado, centro = '', tipo_solicitud, fichaje_id = null, tipo_fichaje, fecha,
    hora_original = '', hora_propuesta = '', motivo,
  } = datos;
  if (faltanCampos(datos)) return { ok: false, status: 400, error: "Faltan campos requeridos" };
  if (!TIPOS_SOLICITUD.includes(tipo_solicitud)) {
    return { ok: false, status: 400, error: "tipo_solicitud no válido" };
  }
  if (!TIPOS_FICHAJE.includes(tipo_fichaje)) {
    return { ok: false, status: 400, error: "tipo_fichaje no válido" };
  }
  if ((tipo_solicitud === 'crear' || tipo_solicitud === 'modificar') && !hora_propuesta) {
    return { ok: false, status: 400, error: "Falta la hora propuesta" };
  }

  // Lo escrito acaba en la pantalla de gerencia y en el registro: nada raro.
  if (!esFecha(fecha)) {
    return { ok: false, status: 400, error: "Fecha no válida (AAAA-MM-DD)" };
  }
  if ([hora_propuesta, hora_original].some((h) => h && !HORA_VALIDA.test(String(h)))) {
    return { ok: false, status: 400, error: "Hora no válida (HH:MM)" };
  }
  if (typeof motivo !== 'string' || motivo.length > MOTIVO_MAX) {
    return { ok: false, status: 400, error: `El motivo puede tener como mucho ${MOTIVO_MAX} caracteres` };
  }
  if (fichaje_id != null) {
    if (!/^\d+$/.test(String(fichaje_id))) return { ok: false, status: 400, error: "fichaje_id no válido" };
    const fichaje = await leerFichaje(db, Number(fichaje_id));
    if (!fichaje || !mismo(fichaje.empleado, empleado)) {
      return { ok: false, status: 403, error: "Ese fichaje no es tuyo o ya no existe." };
    }
  }

  const centroResuelto = await centroDeEmpleado(db, empleado, centro);

  const result = await db.execute({
    sql: `INSERT INTO solicitudes
      (empleado, centro, tipo_solicitud, fichaje_id, tipo_fichaje, fecha, hora_original, hora_propuesta, motivo, estado, creado_en)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?)`,
    args: [
      empleado, centroResuelto, tipo_solicitud, fichaje_id, tipo_fichaje, fecha,
      hora_original, hora_propuesta, motivo, Date.now(),
    ],
  });

  // Toda solicitud de corrección avisa: es el empleado pidiendo que
  // alguien con acceso al panel revise y apruebe o rechace un fichaje.
  const campo = String(tipo_fichaje).replace(/_/g, ' ');
  const verbo = tipo_solicitud === 'crear'
    ? `crear un fichaje de ${campo} el ${fecha} a las ${hora_propuesta}`
    : tipo_solicitud === 'modificar'
      ? `corregir su ${campo} del ${fecha}` + (hora_original
          ? ` (${hora_original} → ${hora_propuesta})`
          : ` a las ${hora_propuesta}`)
      : `eliminar su ${campo} del ${fecha}` + (hora_original ? ` (${hora_original})` : '');

  await avisarGerencia(db, {
    nivel: 'momento', tipo: 'correccion', centro: centroResuelto,
    titulo: `${empleado} pide ${verbo.split(' ')[0]} un fichaje`,
    texto: `Quiere ${verbo}. Motivo: ${motivo}`, url: '/hoy.html',
    telegram: { html: conEnlacePanel(
      `✏️ <b>${escTelegram(empleado)}</b> ha pedido ${escTelegram(verbo)} en ${escTelegram(centroResuelto || 'la app')}${via}.\n`
      + `Motivo: ${escTelegram(motivo)}`,
      centroResuelto
    ) },
  });

  return { ok: true, id: result.lastInsertRowid.toString(), centro: centroResuelto };
}

export default async function handler(req, res) {
  try {
    const db = getDbClient();
    await prepararSesion(db, req);   // cuentas de gerencia propias (api/_cuentas.js)

    await prepararSolicitudes(db);

    try {
      await db.execute("ALTER TABLE fichajes ADD COLUMN corregido INTEGER NOT NULL DEFAULT 0");
    } catch {}

    if (req.method === "GET") {
      const { estado, centro } = req.query;
      // Las correcciones llevan motivos personales: sin sesión no se ven, y
      // cada empleado solo ve las suyas.
      const quien = await quienPide(db, req);
      if (!quien || quien.rol === 'local') return sinAcceso(res, quien);
      const empleado = quien.rol === 'empleado' ? quien.nombre : req.query.empleado;

      let conditions = [];
      let args = [];

      if (estado) {
        conditions.push("estado = ?");
        args.push(estado);
      }
      if (empleado) {
        conditions.push("empleado = ?");
        args.push(empleado);
      }
      if (centro) {
        conditions.push("LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))");
        args.push(centro);
      }

      let query = "SELECT * FROM solicitudes";
      if (conditions.length) query += " WHERE " + conditions.join(" AND ");
      query += " ORDER BY creado_en DESC";

      const result = await db.execute({ sql: query, args });
      return res.status(200).json(result.rows);
    }
    else if (req.method === "POST") {
      const {
        empleado,
        centro = '',
        tipo_solicitud,
        fichaje_id = null,
        tipo_fichaje,
        fecha,
        hora_original = '',
        hora_propuesta = '',
        motivo,
      } = req.body;

      if (faltanCampos(req.body)) {
        return res.status(400).json({ error: "Faltan campos requeridos" });
      }
      // Antes cualquiera, sin sesión, podía pedir correcciones en nombre de
      // cualquiera. Ahora: la persona con su PIN (solo en su nombre), el
      // aparato del bar o un responsable.
      const quien = await quienPide(db, req, centro);
      if (!quien) return sinAcceso(res, quien);
      if (quien.rol === 'empleado' && quien.nombre.trim().toLowerCase() !== String(empleado).trim().toLowerCase()) {
        return res.status(403).json({ error: "Solo puedes pedir correcciones de tus propios fichajes." });
      }
      const r = await crearSolicitud(db, {
        empleado, centro, tipo_solicitud, fichaje_id, tipo_fichaje, fecha, hora_original, hora_propuesta, motivo,
      });
      if (!r.ok) return res.status(r.status).json({ error: r.error });
      return res.status(201).json({ success: true, id: r.id });
    }
    else if (req.method === "PUT") {
      // Aprobar o rechazar una solicitud inserta/modifica/borra fichajes de
      // verdad: antes no había ninguna comprobación, así que cualquiera con
      // la URL podía aprobarse su propia solicitud.
      if (!esEncargadoOSuperior(req)) {
        return res.status(403).json({ error: "No autorizado" });
      }
      const { id, estado, nota_admin = '' } = req.body;
      if (!id) {
        return res.status(400).json({ error: "Falta el id de la solicitud" });
      }

      const r = await resolverSolicitud(db, id, estado, nota_admin, nivelDesdeReq(req), req);
      if (!r.ok) return res.status(r.status).json({ error: r.error });
      return res.status(200).json({ success: true });
    }
    else {
      return res.status(405).json({ error: "Method not allowed" });
    }
  } catch (error) {
    console.error("API Error:", error);
    return res.status(500).json({ error: "Error del servidor. Inténtalo otra vez en un momento." });
  }
}
