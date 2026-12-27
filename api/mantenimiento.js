import { getDbClient } from "./_db.js";
import { turnosSinCerrar } from "./_turnos-sin-cerrar.js";
import {
  initSchema, getCentroCfg, epochDesdeLocal, auditar, nivelDesdeReq,
  centroCanonico, prepararSesion,
} from "./_tareas-lib.js";
import { atenderCopia } from "./_copia.js";
import { responderFallo } from './_vigilancia.js';

/** La traza no debe tumbar un arreglo que ya se ha aplicado. */
async function auditarSuave(db, req, datos) {
  try { await auditar(db, req, datos); } catch {}
}

/**
 * Arreglos de datos que antes había que hacer a mano en la base.
 *
 * Los dos casos reales: alguien se va sin fichar la salida y se queda
 * "trabajando" para siempre, y un empleado que se da de alta otra vez con el
 * nombre escrito de otra forma, lo que parte su historial en dos personas.
 * Borrar el fichaje o el empleado resuelve la pantalla pero pierde las horas,
 * así que aquí se cierra el turno con su hora real y se fusiona el nombre.
 */

/**
 * Todas las tablas donde el nombre de una persona viaja como texto: [tabla, columna, clave]. `clave`: las
 * otras columnas que, con el nombre, no se pueden repetir (si las dos personas la tienen, manda la buena).
 * Una prueba falla si aparece una tabla con `empleado` que no esté aquí o en TABLAS_SIN_FUSION.
 */
export const COLUMNAS_CON_NOMBRE = [
  ['fichajes', 'empleado'],
  ['horarios', 'empleado'],
  ['solicitudes', 'empleado'],
  ['turno_notas', 'autor'],
  ['turno_notas', 'resuelto_por'],
  ['turno_notas_vistos', 'empleado', ['nota_id']],
  ['tarea_instancias', 'completada_por'],
  ['evento_auditoria', 'empleado'],
  ['caja_turnos', 'empleado'],
  ['horario_fichas', 'empleado', []],
  ['horario_preferencias', 'empleado', ['dia']],
  ['horario_ausencias', 'empleado'],
  ['horario_restricciones', 'empleado'],
  ['horario_peticiones', 'empleado', ['fecha']],
  ['horario_disponibilidad', 'empleado', ['fecha']],
  ['horario_disponibilidad_semana', 'empleado', ['lunes']],
  ['horario_huecos', 'quien'],
  ['horario_cambios', 'solicitante'],
  ['horario_cambios', 'companero'],
  ['horario_vacaciones_pedidas', 'empleado'],
  ['horario_saldos', 'empleado', ['anio']],
  ['push_suscripciones', 'empleado'],
  ['propinas_lineas', 'empleado', ['reparto_id']],
  ['festivos_bolsa_inicio', 'empleado', []],
  ['festivos_declaraciones', 'empleado'],
  ['festivos_movimientos', 'empleado'],
  ['festivos_origen', 'empleado', ['fecha']],
  ['bolsa_preguntas', 'empleado', ['centro', 'lunes']],
  ['horas_ajustes', 'empleado', ['fecha']],
  ['personal_contratos', 'empleado', []],
  ['personal_sin_festivos', 'empleado', []],
];
export const TABLAS_SIN_FUSION = [];

/**
 * Pasa todo lo de `origen` a `destino` y retira el nombre viejo, en una sola transacción. Lo que choca
 * con algo que el nombre bueno ya tiene no se mueve: se queda el suyo y se devuelve en `noFusionado`
 * (las filas enteras, para poder recuperarlas). Las propinas repartidas se suman: es dinero.
 */
export async function fusionarEmpleados(db, origen, destino) {
  const columnas = new Map();
  const columnasDe = async (t) => {
    if (!columnas.has(t)) columnas.set(t, new Set((await db.execute(`PRAGMA table_info(${t})`)).rows.map((c) => c.name)));
    return columnas.get(t);
  };
  const sentencias = [];
  const movimientos = [];
  const noFusionado = [];
  for (const [tabla, col, clave] of COLUMNAS_CON_NOMBRE) {
    if (!(await columnasDe(tabla)).has(col)) continue; // tabla que aún no existe en esta base
    if (clave) {
      const misma = clave.map((k) => ` AND d.${k} = ${tabla}.${k}`).join('');
      const choca = `TRIM(${col}) = TRIM(?) AND EXISTS (SELECT 1 FROM ${tabla} AS d WHERE TRIM(d.${col}) = TRIM(?)${misma})`;
      const filas = (await db.execute({ sql: `SELECT * FROM ${tabla} WHERE ${choca}`, args: [origen, destino] })).rows;
      if (filas.length && tabla === 'propinas_lineas') {
        const suma = (c) => `${c} = ${c} + (SELECT o.${c} FROM propinas_lineas AS o WHERE TRIM(o.empleado) = TRIM(?) AND o.reparto_id = propinas_lineas.reparto_id)`;
        sentencias.push({
          sql: `UPDATE propinas_lineas SET ${suma('minutos')}, ${suma('importe_cent')} WHERE TRIM(empleado) = TRIM(?)
                AND reparto_id IN (SELECT reparto_id FROM propinas_lineas WHERE TRIM(empleado) = TRIM(?))`,
          args: [origen, origen, destino, origen],
        });
      } else if (filas.length) {
        noFusionado.push({ tabla, filas: filas.map((f) => ({ ...f })) });
      }
      if (filas.length) sentencias.push({ sql: `DELETE FROM ${tabla} WHERE ${choca}`, args: [origen, destino] });
    }
    movimientos.push([sentencias.length, `${tabla}.${col}`]);
    sentencias.push({ sql: `UPDATE ${tabla} SET ${col} = ? WHERE TRIM(${col}) = TRIM(?)`, args: [destino, origen] });
  }
  // Las cuentas de gerencia guardan a quién siguen en una lista.
  if ((await columnasDe('cuentas_gerencia')).has('personas')) {
    for (const c of (await db.execute('SELECT id, personas FROM cuentas_gerencia')).rows) {
      let lista;
      try { lista = JSON.parse(c.personas || '[]'); } catch { continue; }
      if (!Array.isArray(lista) || !lista.some((p) => String(p).trim() === origen)) continue;
      const nuevas = [...new Set(lista.map((p) => (String(p).trim() === origen ? destino : p)))];
      movimientos.push([sentencias.length, 'cuentas_gerencia.personas']);
      sentencias.push({ sql: 'UPDATE cuentas_gerencia SET personas = ? WHERE id = ?', args: [JSON.stringify(nuevas), c.id] });
    }
  }
  // Si el nombre viejo seguía dado de alta, se retira: ya está fusionado.
  if ((await columnasDe('empleados')).has('nombre')) sentencias.push({ sql: 'DELETE FROM empleados WHERE TRIM(nombre) = TRIM(?)', args: [origen] });

  const r = await db.batch(sentencias, 'write');
  const movidos = {};
  for (const [i, nombre] of movimientos) {
    const n = Number(r[i].rowsAffected || 0);
    if (n) movidos[nombre] = (movidos[nombre] || 0) + n;
  }
  return { movidos, noFusionado };
}

/**
 * Todas las tablas donde el centro viaja como texto. `centros_cfg` no está:
 * es el propio registro de qué centros existen, no algo que normalizar contra
 * sí mismo.
 */
const COLUMNAS_CON_CENTRO = [
  ['empleados', 'centro'],
  ['fichajes', 'centro'],
  ['horarios', 'centro'],
  ['solicitudes', 'centro'],
  ['turno_notas', 'centro'],
  ['tarea_plantillas', 'centro'],
  ['tarea_instancias', 'centro'],
  ['evento_auditoria', 'centro'],
  ['proveedores', 'centro'],
  ['pedidos', 'centro'],
];

/**
 * Qué cambiaría al normalizar cada tabla: por cada valor de centro guardado
 * que es en realidad un centro dado de alta pero escrito de otra forma
 * (mayúsculas, espacios), cuántas filas lo tienen. No toca nada —de aquí
 * salen tanto la vista previa como la propia limpieza, para que lo que se
 * enseña sea exactamente lo que se va a aplicar.
 */
async function centrosSucios(db) {
  const tablas = [];
  for (const [tabla, columna] of COLUMNAS_CON_CENTRO) {
    try {
      const r = await db.execute(
        `SELECT ${columna} AS valor, COUNT(*) AS n FROM ${tabla}
         WHERE TRIM(COALESCE(${columna}, '')) <> '' GROUP BY ${columna}`
      );
      const cambios = [];
      for (const fila of r.rows) {
        // Se compara contra la forma canónica: si coinciden, esta variante ya
        // está bien escrita y no hay nada que hacer con ella.
        const bueno = await centroCanonico(db, fila.valor);
        if (bueno && bueno !== fila.valor) {
          cambios.push({ actual: fila.valor, correcto: bueno, filas: Number(fila.n) });
        }
      }
      if (cambios.length) tablas.push({ tabla, columna, cambios });
    } catch {
      // Una tabla que aún no existe en esta base no debe cortar la vista.
    }
  }
  return tablas;
}

/**
 * Aplica lo que enseña centrosSucios(): cada variante mal escrita pasa a la
 * forma dada de alta, tabla por tabla.
 *
 * Esto no crea duplicados que no pudieran existir ya —dos horarios de la
 * misma persona el mismo día con el centro escrito distinto ya eran, de
 * hecho, el mismo turno guardado dos veces (§ fallo real de esta app)—, pero
 * normalizar los hace visibles al coincidir. Por eso se listan aparte al
 * terminar: quedan para revisarlos en "Turnos del cuadrante en un día", que
 * ya tiene el borrado.
 */
async function normalizarCentros(db, req) {
  const sucios = await centrosSucios(db);
  let total = 0;
  const aplicado = [];
  for (const { tabla, columna, cambios } of sucios) {
    for (const c of cambios) {
      const r = await db.execute({
        sql: `UPDATE ${tabla} SET ${columna} = ? WHERE ${columna} = ?`,
        args: [c.correcto, c.actual],
      });
      const n = Number(r.rowsAffected || 0);
      total += n;
      aplicado.push({ tabla, de: c.actual, a: c.correcto, filas: n });
    }
  }

  let duplicadosHorarios = [];
  try {
    const dup = await db.execute(`
      SELECT empleado, fecha, centro, COUNT(*) AS n FROM horarios
      WHERE TRIM(COALESCE(centro,'')) <> ''
      GROUP BY empleado, fecha, centro HAVING COUNT(*) > 1
    `);
    duplicadosHorarios = dup.rows.map(d => ({
      empleado: d.empleado, fecha: d.fecha, centro: d.centro, filas: Number(d.n),
    }));
  } catch {}

  await auditarSuave(db, req, {
    tipo_evento: 'CENTROS_NORMALIZADOS', entidad: 'varias',
    payload: { total, aplicado },
  });

  return { total, aplicado, duplicados_horarios: duplicadosHorarios };
}

/**
 * Turnos abiertos: la última marca de la persona no es una salida.
 * Antes solo miraba la última semana y los fichajes de ese local: un turno de
 * hace 10 días no salía aquí, pero seguía bloqueando la entrada en el móvil, y
 * quien entró en un local y salió en otro aparecía abierto en el primero.
 */
export async function turnosAbiertos(db, centro) {
  const c = String(centro || '').trim().toLowerCase();
  return (await turnosSinCerrar(db))
    .filter((t) => !c || !t.centro || t.centro.trim().toLowerCase() === c);
}

/**
 * Aparatos con fichajes de más de una persona: el aviso de Telegram
 * (§ fichajes.js, avisarDispositivoCompartido) solo se manda la primera vez
 * que aparece cada pareja aparato+dos-nombres, así que no sirve para ver el
 * historial completo — esto sí: quién es el dueño habitual del aparato
 * (quien más lo usa) y, uno por uno, el día y la hora exactos en que
 * alguien más lo usó.
 *
 * Los aparatos de confianza del centro (el iPad del bar) quedan fuera: a ese
 * lo usa todo el mundo a propósito, no es una señal de nada raro.
 */
export async function dispositivosCompartidos(db, centro) {
  const cond = ["TRIM(COALESCE(device_id, '')) <> ''"];
  const args = [];
  if (centro) {
    cond.push("LOWER(TRIM(COALESCE(centro,''))) = LOWER(TRIM(?))");
    args.push(centro);
  }

  const r = await db.execute({
    sql: `SELECT device_id, centro, empleado, tipo, fecha, hora, timestamp
          FROM fichajes WHERE ${cond.join(' AND ')}
          ORDER BY timestamp ASC`,
    args,
  });

  const confianzaPorCentro = {};
  async function esConfianza(c, id) {
    if (!(c in confianzaPorCentro)) {
      const cfg = await getCentroCfg(db, c);
      confianzaPorCentro[c] = new Set(
        String(cfg?.dispositivos_confianza || '').split(',').map(x => x.trim()).filter(Boolean)
      );
      // El iPad que ya cambió a testigo firmado fichó antes con otro identificador: también es él.
      try {
        const r = await db.execute("SELECT payload FROM evento_auditoria WHERE tipo_evento = 'APARATO_CON_TESTIGO'");
        for (const f of r.rows) { const antes = JSON.parse(f.payload || '{}').anterior; if (antes) confianzaPorCentro[c].add(antes); }
      } catch { /* sin auditoría todavía */ }
    }
    return confianzaPorCentro[c].has(id);
  }

  const porDispositivo = {};
  for (const fila of r.rows) {
    const clave = `${fila.centro || ''} ${fila.device_id}`;
    (porDispositivo[clave] ||= { device_id: fila.device_id, centro: fila.centro || '', eventos: [] })
      .eventos.push({
        empleado: fila.empleado, tipo: fila.tipo, fecha: fila.fecha,
        hora: String(fila.hora || '').slice(0, 5), timestamp: Number(fila.timestamp),
      });
  }

  const resultado = [];
  for (const grupo of Object.values(porDispositivo)) {
    const nombreCanonico = {};
    for (const e of grupo.eventos) {
      const clave = e.empleado.trim().toLowerCase();
      if (!(clave in nombreCanonico)) nombreCanonico[clave] = e.empleado;
    }
    if (Object.keys(nombreCanonico).length < 2) continue;
    if (await esConfianza(grupo.centro, grupo.device_id)) continue;

    const porPersona = {};
    for (const e of grupo.eventos) {
      const clave = e.empleado.trim().toLowerCase();
      const acc = porPersona[clave] ||= { empleado: nombreCanonico[clave], veces: 0, primero: e.timestamp, ultimo: e.timestamp };
      acc.veces++;
      acc.primero = Math.min(acc.primero, e.timestamp);
      acc.ultimo = Math.max(acc.ultimo, e.timestamp);
    }
    const porUso = Object.values(porPersona).sort((a, b) => b.veces - a.veces || a.primero - b.primero);
    const propietario = porUso[0].empleado;
    const claveDueno = propietario.trim().toLowerCase();

    const prestados = grupo.eventos
      .filter(e => e.empleado.trim().toLowerCase() !== claveDueno)
      .sort((a, b) => b.timestamp - a.timestamp)
      .map(e => ({ empleado: e.empleado, tipo: e.tipo, fecha: e.fecha, hora: e.hora, timestamp: e.timestamp }));

    resultado.push({
      device_id: grupo.device_id,
      centro: grupo.centro,
      propietario,
      total_propietario: porUso[0].veces,
      prestados,
      ultimo_uso: Math.max(...grupo.eventos.map(e => e.timestamp)),
    });
  }

  resultado.sort((a, b) => b.ultimo_uso - a.ultimo_uso);
  return resultado;
}

export default async function handler(req, res) {
  try {
    const db = getDbClient();
    await prepararSesion(db, req);   // cuentas de gerencia propias (api/_cuentas.js)
    await initSchema(db);
    // La columna la crea normalmente /api/fichajes; aquí se asegura por si
    // este endpoint es el primero en tocar la base tras un despliegue.
    try { await db.execute("ALTER TABLE fichajes ADD COLUMN motivo TEXT NOT NULL DEFAULT ''"); } catch {}

    // Estas acciones insertan fichajes y reescriben nombres en todo el
    // histórico. Aunque el resto de la API todavía está abierta, esto no puede
    // quedar al alcance de cualquiera que sepa la ruta.
    if (nivelDesdeReq(req) !== 'ADMIN') {
      return res.status(403).json({ error: "Solo gerencia puede usar esta pantalla" });
    }

    const accion = req.query?.accion || req.body?.accion || '';

    // Copia de seguridad y exportación del registro de jornada (api/_copia.js).
    if (await atenderCopia(db, req, res, accion)) return;

    if (req.method === 'GET' && accion === 'turnos-abiertos') {
      return res.status(200).json(await turnosAbiertos(db, req.query.centro || ''));
    }

    if (req.method === 'POST' && accion === 'cerrar-turno') {
      const { empleado, centro = '', fecha, hora } = req.body || {};
      if (!empleado || !/^\d{4}-\d{2}-\d{2}$/.test(fecha || '') || !/^\d{2}:\d{2}/.test(hora || '')) {
        return res.status(400).json({ error: "Faltan empleado, fecha (YYYY-MM-DD) u hora (HH:MM)" });
      }

      const abiertos = await turnosAbiertos(db, centro);
      const turno = abiertos.find(t => t.empleado === empleado);
      if (!turno) {
        return res.status(404).json({ error: "Esa persona no tiene ningún turno abierto" });
      }

      const cfg = await getCentroCfg(db, centro || turno.centro);
      const hhmm = String(hora).slice(0, 5);
      const ts = epochDesdeLocal(fecha, hhmm, cfg.zona_horaria);

      if (ts <= turno.timestamp) {
        return res.status(400).json({
          error: `La salida debe ser posterior a la entrada (${turno.fecha} ${String(turno.hora).slice(0, 5)})`,
        });
      }
      if (ts > Date.now() + 60000) {
        return res.status(400).json({ error: "La salida no puede estar en el futuro" });
      }

      // Si hay algo fichado después de la hora de salida que se va a insertar
      // (un descanso, otra entrada...), esa salida no queda como lo último y
      // la persona seguiría saliendo como "sin cerrar" — un éxito que no
      // arregla nada y encima parece que la herramienta ha fallado. Mejor
      // decirlo antes que dejar que pase.
      const ETIQUETA_TIPO = {
        entrada: 'una entrada', salida: 'una salida',
        inicio_descanso: 'un inicio de descanso', fin_descanso: 'un fin de descanso',
      };
      const posterior = turno.movimientos.find(m => m.timestamp > ts);
      if (posterior) {
        return res.status(409).json({
          error: `Cerrar aquí no bastará: hay ${ETIQUETA_TIPO[posterior.tipo] || 'otro fichaje'} registrado después, `
            + `el ${posterior.fecha} a las ${String(posterior.hora).slice(0, 5)}. `
            + `Pon una hora de salida posterior a ese fichaje, o ciérralo/bórralo también.`,
        });
      }

      // corregido = 1 deja claro que no lo fichó la persona, lo arregló gerencia.
      const r = await db.execute({
        sql: `INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro, corregido, motivo)
              VALUES (?, 'salida', ?, ?, ?, ?, 1, ?)`,
        args: [
          empleado, fecha, `${hhmm}:00`, ts, centro || turno.centro,
          'Salida añadida por gerencia: se cerró un turno que quedó sin fichar.',
        ],
      });

      await auditarSuave(db, req, {
        tipo_evento: 'TURNO_CERRADO_A_MANO', entidad: 'fichajes',
        entidad_id: r.lastInsertRowid?.toString(),
        empleado, centro: centro || turno.centro,
        payload: { entrada: `${turno.fecha} ${turno.hora}`, salida: `${fecha} ${hhmm}` },
      });

      return res.status(201).json({ success: true });
    }

    if (req.method === 'POST' && accion === 'renombrar') {
      const origen = String(req.body?.origen || '').trim();
      const destino = String(req.body?.destino || '').trim();
      if (!origen || !destino) {
        return res.status(400).json({ error: "Faltan el nombre actual y el nuevo" });
      }
      if (origen === destino) {
        return res.status(400).json({ error: "Los dos nombres son el mismo" });
      }

      // El destino debe existir ya como empleado: así el nombre bueno es
      // siempre uno dado de alta, no una errata que se propaga a todo.
      const dest = await db.execute({
        sql: "SELECT nombre FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))",
        args: [destino],
      });
      if (!dest.rows.length) {
        return res.status(400).json({ error: `"${destino}" no está dado de alta como empleado` });
      }
      const nombreBueno = dest.rows[0].nombre;

      const { movidos, noFusionado } = await fusionarEmpleados(db, origen, nombreBueno);

      await auditarSuave(db, req, {
        tipo_evento: 'EMPLEADO_FUSIONADO', entidad: 'empleados',
        empleado: nombreBueno, centro: req.body?.centro || '',
        payload: { origen, destino: nombreBueno, movidos, noFusionado },
      });

      const total = Object.values(movidos).reduce((a, b) => a + b, 0);
      const no_fusionado = noFusionado.map((x) => ({ tabla: x.tabla, filas: x.filas.length }));
      return res.status(200).json({ success: true, destino: nombreBueno, total, movidos, no_fusionado });
    }

    if (req.method === 'GET' && accion === 'centros-sucios') {
      return res.status(200).json(await centrosSucios(db));
    }

    if (req.method === 'GET' && accion === 'dispositivos-compartidos') {
      return res.status(200).json(await dispositivosCompartidos(db, req.query.centro || ''));
    }

    if (req.method === 'POST' && accion === 'normalizar-centros') {
      return res.status(200).json(await normalizarCentros(db, req));
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (error) {
    return responderFallo(res, 'Arreglar fichajes', error);
  }
}
