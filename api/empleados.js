import { getDbClient } from "./_db.js";
import {
  hashPin, esEncargadoOSuperior, pinYaEnUso, auditar, PIN_DIGITOS,
  guardarPinAdmin, hayPinAdmin, esPinAdmin, nivelDesdeReq, centroCanonico, prepararSesion, cuentaDesdeReq,
  idDispositivo,
} from "./_tareas-lib.js";
import { quienPide, sinAcceso, mismoNombre } from "./_acceso.js";
import crypto from "node:crypto";

const DEFAULTS = ['Albert','Maikel','Carlos','Jecko','Pol','Sonia','Nacho','Claudia'];

// El esquema se prepara una vez por instancia, no en cada petición: eran seis
// viajes a la base antes de cada consulta, y es justo lo que dejó colgadas las
// pantallas del panel y de los horarios.
let esquemaListo = false;

async function prepararEsquema(db) {
  if (esquemaListo) return;

  await db.execute(`
    CREATE TABLE IF NOT EXISTS empleados (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      centro TEXT NOT NULL DEFAULT ''
    )
  `);

  try { await db.execute("ALTER TABLE empleados ADD COLUMN centro TEXT NOT NULL DEFAULT ''"); } catch {}
  try { await db.execute("ALTER TABLE empleados ADD COLUMN rol TEXT NOT NULL DEFAULT ''"); } catch {}
  // PIN para autorizar acciones en la tablet compartida (módulo de tareas).
  try { await db.execute("ALTER TABLE empleados ADD COLUMN pin_hash TEXT NOT NULL DEFAULT ''"); } catch {}
  // Chat de Telegram vinculado (bot de empleados).
  try { await db.execute("ALTER TABLE empleados ADD COLUMN telegram_chat_id TEXT NOT NULL DEFAULT ''"); } catch {}
  // Horario habitual (JSON por día de la semana, 1=lunes ... 7=domingo).
  try { await db.execute("ALTER TABLE empleados ADD COLUMN horario_habitual TEXT NOT NULL DEFAULT ''"); } catch {}

  // El nombre es la identidad: con él se busca el PIN, se firman las sesiones
  // y se une el historial de fichajes. Sin esta restricción se podían crear
  // dos «Albert», y entonces "INSERT OR IGNORE" no ignoraba nada, la búsqueda
  // se quedaba con el primero y los UPDATE tocaban a los dos.
  // Si ya hay duplicados el índice falla; se resuelven uniendo nombres desde
  // la pantalla "Arreglar fichajes", que se escribió justo para esto.
  try {
    await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_empleados_nombre ON empleados (LOWER(TRIM(nombre)))");
  } catch {}

  esquemaListo = true;
}

/** Un PIN de seis dígitos que no tenga ya otro empleado. */
async function generarPin(db, paraQuien) {
  for (let intento = 0; intento < 20; intento++) {
    const n = crypto.randomInt(0, 10 ** PIN_DIGITOS);
    const pin = String(n).padStart(PIN_DIGITOS, '0');
    // Si dos personas comparten número, el PIN deja de identificar a una sola
    // —que es justo lo que se le está pidiendo—, así que se descarta.
    if (!(await pinYaEnUso(db, pin, paraQuien))) return pin;
  }
  return null;
}

export default async function handler(req, res) {
  try {
    const db = getDbClient();
    await prepararSesion(db, req);   // cuentas de gerencia propias (api/_cuentas.js)
    await prepararEsquema(db);

    // ── PIN de gerencia ──
    // Vive aquí porque es gestión de PIN, aunque no sea de ningún empleado.
    if (req.query.recurso === 'pin-admin') {
      if (nivelDesdeReq(req) !== 'ADMIN') {
        return res.status(403).json({ error: "Solo gerencia" });
      }

      if (req.method === "GET") {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).json({ configurado: await hayPinAdmin(db) });
      }
      // El PIN de la gerencia principal solo lo cambia ella, no una cuenta propia (api/_cuentas.js).
      if (cuentaDesdeReq(req)) {
        return res.status(403).json({ error: "El PIN de gerencia solo lo cambia la gerencia principal" });
      }

      if (req.method === "POST") {
        // Se genera aquí y se enseña una vez: igual que el de los empleados,
        // se guarda hasheado y después ya no hay forma de recuperarlo.
        let pin = null;
        for (let i = 0; i < 20 && !pin; i++) {
          const cand = String(crypto.randomInt(0, 10 ** PIN_DIGITOS)).padStart(PIN_DIGITOS, '0');
          // No puede chocar con el de nadie: si coincidiera, el mismo número
          // llevaría a dos sitios distintos.
          if (!(await pinYaEnUso(db, cand)) && !(await esPinAdmin(db, cand))) pin = cand;
        }
        if (!pin) return res.status(500).json({ error: "No se ha podido generar un PIN libre" });

        await guardarPinAdmin(db, pin);
        await auditar(db, req, { tipo_evento: 'PIN_GERENCIA_GENERADO', entidad: 'mantenimiento' }).catch(() => {});
        return res.status(200).json({ success: true, pin });
      }

      if (req.method === "DELETE") {
        await guardarPinAdmin(db, '');
        await auditar(db, req, { tipo_evento: 'PIN_GERENCIA_RETIRADO', entidad: 'mantenimiento' }).catch(() => {});
        return res.status(200).json({ success: true });
      }
    }

    // «Yo»: quién es la sesión de este móvil y su local de ahora. La app lo mira al abrir, para que
    // un cambio de local en el panel le llegue sin tener que volver a entrar con el PIN.
    if (req.method === "GET" && req.query.recurso === 'yo') {
      res.setHeader('Cache-Control', 'no-store');
      const quien = await quienPide(db, req);
      if (quien?.rol !== 'empleado') return sinAcceso(res, quien);
      const e = (await db.execute({
        sql: "SELECT nombre, centro, rol FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?)) LIMIT 1", args: [quien.nombre],
      })).rows[0];
      if (!e) return sinAcceso(res, null);
      return res.status(200).json({ nombre: e.nombre, centro: e.centro || '', rol: e.rol || '' });
    }

    if (req.method === "GET") {
      res.setHeader('Cache-Control', 'no-store');
      // La lista entera (con PIN, Telegram y horario habitual) es para
      // responsables. Un empleado o el iPad del bar ven nombre, centro y rol de
      // su centro, que es lo que necesitan sus pantallas.
      const quien = await quienPide(db, req, req.query.centro);
      if (!quien) return sinAcceso(res, null);
      if (quien.rol !== 'responsable') {
        const suCentro = req.query.centro || quien.centro;
        if (!suCentro || !mismoNombre(suCentro, quien.centro)) return sinAcceso(res, quien);
        const r = await db.execute({
          sql: `SELECT nombre, centro, rol FROM empleados WHERE LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))
                OR TRIM(COALESCE(centro,'')) = '' ORDER BY nombre ASC`,
          args: [suCentro],
        });
        return res.status(200).json(r.rows.map(e => ({ nombre: e.nombre, centro: e.centro, rol: e.rol || '' })));
      }
      const { centro } = req.query;
      let result;
      // Nunca se devuelve el hash del PIN ni el chat_id de Telegram: solo si
      // los tiene puestos o no. El propio chat_id no pinta nada aquí —es un
      // identificador de Telegram, no algo que el panel necesite mostrar—.
      const COLS = "nombre, centro, rol, horario_habitual, "
        + "CASE WHEN COALESCE(pin_hash,'') = '' THEN 0 ELSE 1 END AS tiene_pin, "
        + "CASE WHEN COALESCE(telegram_chat_id,'') = '' THEN 0 ELSE 1 END AS tiene_telegram";

      if (centro) {
        // Empleados del centro + los que no tengan centro asignado.
        // Comparación tolerante: ignora mayúsculas y espacios sobrantes.
        result = await db.execute({
          sql: `SELECT ${COLS} FROM empleados WHERE LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?)) OR TRIM(COALESCE(centro,'')) = '' ORDER BY nombre ASC`,
          args: [centro]
        });
      } else {
        result = await db.execute(`SELECT ${COLS} FROM empleados ORDER BY nombre ASC`);
      }

      if (result.rows.length === 0) {
        if (centro) {
          // No hay empleados para este centro, usar todos los empleados
          result = await db.execute(`SELECT ${COLS} FROM empleados ORDER BY nombre ASC`);
        }
        if (result.rows.length === 0) {
          // Tabla vacía, insertar defaults
          for (const nombre of DEFAULTS) {
            await db.execute({ sql: "INSERT OR IGNORE INTO empleados (nombre, centro) VALUES (?, '')", args: [nombre] });
          }
          result = await db.execute(`SELECT ${COLS} FROM empleados ORDER BY nombre ASC`);
        }
      }

      return res.status(200).json(result.rows.map(r => ({
        nombre: r.nombre,
        centro: r.centro,
        rol: r.rol || '',
        horario_habitual: r.horario_habitual || '',
        tiene_pin: Number(r.tiene_pin) === 1,
        tiene_telegram: Number(r.tiene_telegram) === 1,
      })));
    }
    else if (req.method === "POST") {
      // Dar de alta estaba abierto a cualquiera. Como la identidad de la gente
      // vive en esta tabla, no puede seguir así.
      if (!esEncargadoOSuperior(req)) {
        return res.status(403).json({ error: "No autorizado" });
      }
      const { nombre, centro = '', rol = '' } = req.body;
      if (!nombre || !nombre.trim()) {
        return res.status(400).json({ error: "Nombre requerido" });
      }
      // Esta ficha es de donde el resto de la app saca a qué centro pertenece
      // cada persona, así que aquí el nombre del centro tiene que quedar en su
      // forma buena: lo que se guarde mal aquí se propaga a todo lo demás.
      await db.execute({
        sql: "INSERT OR IGNORE INTO empleados (nombre, centro, rol) VALUES (?, ?, ?)",
        args: [nombre.trim(), await centroCanonico(db, centro), rol]
      });
      return res.status(201).json({ success: true });
    }
    else if (req.method === "PUT") {
      if (!esEncargadoOSuperior(req)) {
        return res.status(403).json({ error: "No autorizado" });
      }
      const { nombre, centro, rol, pin, horario_habitual } = req.body;
      if (!nombre || !nombre.trim()) {
        return res.status(400).json({ error: "Nombre requerido" });
      }
      // Actualiza solo los campos presentes (para permitir cambiar rol sin tocar centro y viceversa)
      const sets = [];
      const args = [];
      if (typeof centro === 'string') { sets.push("centro = ?"); args.push(await centroCanonico(db, centro)); }
      if (typeof rol === 'string')    { sets.push("rol = ?");    args.push(rol); }

      // El PIN lo genera el servidor y se enseña UNA vez: como se guarda
      // hasheado, después ya no hay forma de recuperarlo, solo de generar otro.
      let pinGenerado = null;
      if (pin !== undefined) {
        const limpio = String(pin).trim();

        if (limpio === '') {
          // Quitar el PIN cierra además todas sus sesiones, porque el hash
          // entra en la firma del testigo. Por lo mismo se desvincula el bot
          // de Telegram: se vinculó con ese PIN, y sin él esa persona no
          // debería seguir viendo su horario ni sus horas ahí.
          sets.push("pin_hash = ?, telegram_chat_id = ''");
          args.push('');
        } else if (limpio === 'generar') {
          pinGenerado = await generarPin(db, nombre.trim());
          if (!pinGenerado) {
            return res.status(500).json({ error: "No se ha podido generar un PIN libre" });
          }
          sets.push("pin_hash = ?, telegram_chat_id = ''");
          args.push(hashPin(nombre.trim(), pinGenerado));
        } else if (!/^\d{4,8}$/.test(limpio)) {
          return res.status(422).json({ error: `El PIN debe tener ${PIN_DIGITOS} dígitos` });
        } else if (await pinYaEnUso(db, limpio, nombre.trim())) {
          return res.status(409).json({ error: "Ese PIN ya lo tiene otra persona. Prueba con otro." });
        } else {
          sets.push("pin_hash = ?");
          args.push(hashPin(nombre.trim(), limpio));
        }
      }

      if (typeof horario_habitual === 'string') {
        // Se guarda tal cual, pero comprobando que es JSON válido.
        if (horario_habitual !== '') {
          try { JSON.parse(horario_habitual); }
          catch { return res.status(422).json({ error: "Horario habitual no válido" }); }
        }
        sets.push("horario_habitual = ?");
        args.push(horario_habitual);
      }

      if (sets.length === 0) {
        return res.status(400).json({ error: "Nada que actualizar (indica centro, rol, pin u horario)" });
      }
      args.push(nombre.trim());
      await db.execute({
        sql: `UPDATE empleados SET ${sets.join(', ')} WHERE nombre = ?`,
        args
      });

      let registrado;
      if (pin !== undefined) {
        // Quién lo hizo: la cuenta propia por su nombre; con las claves compartidas, su nivel.
        const por = cuentaDesdeReq(req)?.nombre || (nivelDesdeReq(req) === 'ADMIN' ? 'gerencia' : 'encargado');
        const cuando = Date.now();
        await auditar(db, req, {
          tipo_evento: pinGenerado ? 'PIN_GENERADO' : 'PIN_CAMBIADO',
          entidad: 'empleados', entidad_id: nombre.trim(), empleado: nombre.trim(),
          device_id: idDispositivo(req), payload: { hecho_por: por },
        }).then(() => { registrado = { por, cuando }; }).catch((e) => console.error('Auditoría del PIN:', e));
      }

      // El PIN viaja en la respuesta una sola vez, para poder enseñárselo.
      return res.status(200).json({ success: true, pin: pinGenerado || undefined, registrado });
    }
    else if (req.method === "DELETE") {
      // Igual que el alta: borrar un empleado estaba al alcance de cualquiera.
      if (!esEncargadoOSuperior(req)) {
        return res.status(403).json({ error: "No autorizado" });
      }
      const { nombre } = req.body;
      if (!nombre) {
        return res.status(400).json({ error: "Nombre requerido" });
      }
      await db.execute({
        sql: "DELETE FROM empleados WHERE nombre = ?",
        args: [nombre]
      });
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
