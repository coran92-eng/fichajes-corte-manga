/**
 * Vacaciones que coge y cambia cada uno desde su móvil (Coran, 26 dic 2026).
 *
 * Hasta ahora solo las apuntaba gerencia. Ahora cada persona, con su PIN, coge, cambia o quita sus
 * semanas; quedan reservadas a su nombre y gerencia las aprueba en «Hoy». Solo entonces cambian de verdad.
 * Las reglas:
 *  - Los días que le tocan van en semanas completas de lunes a domingo, y el resto sueltos (30 = 4 semanas y 2 días).
 *  - Nunca libran dos a la vez, sean de sala o de cocina. La compensación de festivos cuenta igual, y lo
 *    que alguien ha pedido y espera respuesta, también.
 *  - Con un mes de antelación como mínimo, para cogerlas y para cambiar las que ya se tienen.
 */
import { fechaMadrid } from './_reloj.js';
import { avisarGerencia, avisarPersona } from './_avisos.js';
import { auditar } from './_tareas-lib.js';
import { ausenciaPorDia, horasDeCompensacion, lunesDeFecha } from './_horas-ausencia.js';
import { bolsaDe, diasFuertes } from './_festivos.js';
import { saldoDe } from './_vacaciones.js';
import { pideSinLibrar, TEXTO_SEMANA_ENTERA, TEXTO_SIN_LIBRAR } from './_horarios-reglas.js';

const DIA = 86400_000;
const ABIERTA = '9999-12-31';
const TIPOS = ['vacaciones', 'compensacion'];
const ACCIONES = ['coger', 'cambiar', 'quitar'];
/** De una vez, como mucho: cuatro semanas y los dos sueltos con margen; de compensación, dos semanas. */
const MAX_DIAS = { vacaciones: 31, compensacion: 14 };
const RECIENTES_MS = 60 * DIA;

const norm = (s) => String(s || '').trim().toLowerCase();
const utc = (f) => Date.parse(`${f}T00:00:00Z`);
const sumar = (f, n) => new Date(utc(f) + n * DIA).toISOString().slice(0, 10);
const cuantos = (desde, hasta) => Math.round((utc(hasta) - utc(desde)) / DIA) + 1;
const dias = (desde, hasta) => Array.from({ length: cuantos(desde, hasta) }, (_, i) => sumar(desde, i));
const esFecha = (f) => /^\d{4}-\d{2}-\d{2}$/.test(String(f)) && !Number.isNaN(utc(f)) && sumar(f, 0) === f;
const sePisan = (a, b) => a.desde <= (b.hasta || ABIERTA) && b.desde <= (a.hasta || ABIERTA);
const corta = (f) => new Date(`${f}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(/\./g, '');
/** «el 5 may 2027», «del 16 al 22 ago 2027», «del 28 jun al 4 jul 2027»: mes y año solo se repiten si cambian. */
function tramo(desde, hasta) {
  if (desde === hasta) return `el ${corta(desde)}`;
  const quita = desde.slice(0, 7) === hasta.slice(0, 7) ? 2 : desde.slice(0, 4) === hasta.slice(0, 4) ? 1 : 0;
  const ini = corta(desde).split(' ');
  return `del ${ini.slice(0, ini.length - quita).join(' ')} al ${corta(hasta)}`;
}
const lista = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);
const nDias = (n) => `${String(n).replace('.', ',')} ${n === 1 ? 'día' : 'días'}`;

/** El primer día que se puede coger o cambiar: el mismo día del mes que viene (o el último, si no lo hay). */
export function primerDiaPosible(hoy) {
  const [y, m, d] = hoy.split('-').map(Number);
  const ultimo = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, ultimo))).toISOString().slice(0, 10);
}

let preparado = null;
export async function prepararPedidas(db) {
  if (preparado === db) return;
  await db.execute(`CREATE TABLE IF NOT EXISTS horario_vacaciones_pedidas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    centro TEXT NOT NULL DEFAULT '',
    empleado TEXT NOT NULL,
    accion TEXT NOT NULL,
    tipo TEXT NOT NULL DEFAULT 'vacaciones',
    desde TEXT NOT NULL DEFAULT '',
    hasta TEXT NOT NULL DEFAULT '',
    antes_desde TEXT NOT NULL DEFAULT '',
    antes_hasta TEXT NOT NULL DEFAULT '',
    mensaje TEXT NOT NULL DEFAULT '',
    estado TEXT NOT NULL DEFAULT 'pendiente',
    creado_en INTEGER NOT NULL,
    resuelto_en INTEGER,
    resuelto_por TEXT NOT NULL DEFAULT '',
    nota TEXT NOT NULL DEFAULT ''
  )`);
  preparado = db;
}

const filas = async (db, sql, args = []) => (await db.execute({ sql, args })).rows;

/** Los locales con horario automático: en los demás, las vacaciones se siguen hablando con gerencia. */
async function seUsaEn(db, centro) {
  try {
    return (await filas(db, 'SELECT 1 FROM horario_semanas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) LIMIT 1', [centro])).length > 0;
  } catch { return false; }
}

/** Vacaciones y compensaciones de la gente de ese local. */
const libranEn = (db, centro) => filas(db, `SELECT a.id, a.empleado, a.desde, a.hasta, a.tipo, a.horas_dia FROM horario_ausencias a
  JOIN empleados e ON LOWER(TRIM(e.nombre)) = LOWER(TRIM(a.empleado))
  WHERE LOWER(TRIM(COALESCE(e.centro, ''))) = LOWER(TRIM(?)) AND a.tipo IN ('vacaciones', 'compensacion') ORDER BY a.desde`, [centro]);

export const pendientesEn = (db, centro) => filas(db, `SELECT * FROM horario_vacaciones_pedidas
  WHERE estado = 'pendiente' AND LOWER(TRIM(centro)) = LOWER(TRIM(?)) ORDER BY creado_en, id`, [centro]);

/** Las ausencias sin los días [desde, hasta] de esa persona y tipo: lo que asoma por delante y por detrás se queda. */
export function sinTramo(ausencias, { empleado, tipo, desde, hasta }) {
  return ausencias.flatMap((a) => {
    if (norm(a.empleado) !== norm(empleado) || a.tipo !== tipo || !sePisan(a, { desde, hasta })) return [a];
    const trozos = [];
    if (a.desde < desde) trozos.push({ ...a, hasta: sumar(desde, -1) });
    if ((a.hasta || ABIERTA) > hasta) trozos.push({ ...a, desde: sumar(hasta, 1) });
    return trozos;
  });
}

/** Cómo quedan las ausencias con esos cambios hechos. */
export const conCambios = (cambios) => (ausencias) => cambios.reduce((lista, c) => {
  const sin = c.antes_desde ? sinTramo(lista, { empleado: c.empleado, tipo: c.tipo, desde: c.antes_desde, hasta: c.antes_hasta }) : lista;
  return c.desde ? [...sin, { empleado: c.empleado, desde: c.desde, hasta: c.hasta, tipo: c.tipo }] : sin;
}, ausencias);

/** Días sueltos que le caben: lo que sobra de las semanas completas (30 días: 2; 33 con lo que arrastra: 5). */
const sueltosDe = (total) => Math.max(0, Math.floor(total)) % 7;

/**
 * ¿Se puede? → { error, status } o { avisos }. Con `alAprobar` ya no se mira el mes de antelación (la
 * espera no es culpa de quien lo pidió), pero sí todo lo demás: mientras tanto han podido cambiar cosas.
 */
async function comprobar(db, p, ahora, { alAprobar = false } = {}) {
  const hoy = fechaMadrid(ahora);
  const minimo = primerDiaPosible(hoy);
  const no = (error, status = 409) => ({ error, status });
  const { empleado, centro, accion, tipo, desde, hasta, antes_desde: aDesde, antes_hasta: aHasta } = p;
  const rango = (a, b) => esFecha(a) && esFecha(b) && a <= b;

  const todas = await libranEn(db, centro);
  const pendientes = (await pendientesEn(db, centro)).filter((x) => Number(x.id) !== Number(p.id));
  const mias = todas.filter((a) => norm(a.empleado) === norm(empleado));

  if (accion !== 'coger') {
    if (!rango(aDesde, aHasta)) return no('No sé qué días quieres cambiar.', 400);
    if (!dias(aDesde, aHasta).every((f) => mias.some((a) => a.tipo === tipo && a.desde <= f && f <= (a.hasta || ABIERTA)))) {
      return no(alAprobar ? 'Esas vacaciones ya han cambiado. Recházalo y que lo pida otra vez.' : 'Esos días ya no los tienes cogidos. Vuelve a cargar la página.');
    }
    if (!alAprobar && aDesde < minimo) return no('Falta menos de un mes para esos días: para cambiarlos, habla con gerencia.');
    if (alAprobar && aDesde <= hoy) return no('Esos días ya han empezado: no se pueden cambiar.');
    if (pendientes.some((x) => norm(x.empleado) === norm(empleado) && x.antes_desde && sePisan({ desde: x.antes_desde, hasta: x.antes_hasta }, { desde: aDesde, hasta: aHasta }))) {
      return no('Ya has pedido cambiar esos días. Anúlalo antes si quieres pedir otra cosa.');
    }
  }

  const avisos = [];
  if (accion !== 'quitar') {
    if (!rango(desde, hasta)) return no('Elige las fechas: «hasta» no puede ser antes que «desde».', 400);
    if (cuantos(desde, hasta) > MAX_DIAS[tipo]) return no(`De una vez, como mucho ${MAX_DIAS[tipo]} días.`, 400);
    if (accion === 'cambiar' && desde === aDesde && hasta === aHasta) return no('Son las mismas fechas que ya tienes.', 400);
    if (!alAprobar && desde < minimo) return no(`Tiene que ser con un mes de antelación: como pronto, el ${corta(minimo)}.`);
    if (alAprobar && desde <= hoy) return no('Esa fecha ya ha pasado.');
    const ultimoAnio = Number(hoy.slice(0, 4)) + 1;
    if (Number(hasta.slice(0, 4)) > ultimoAnio) return no(`Todavía solo se puede pedir hasta el final de ${ultimoAnio}.`);
    // Navidad y Año Nuevo: ni días sueltos ni compensación; en una semana entera de vacaciones, sí (Coran, 30 dic
    // 2026). Lo pedido antes lo decide gerencia.
    const cerrados = pideSinLibrar({ tipo, desde, hasta });
    if (cerrados && !alAprobar) return no(`No se puede. ${TEXTO_SIN_LIBRAR}${tipo === 'vacaciones' ? ` ${TEXTO_SEMANA_ENTERA}` : ''}`);
    if (cerrados) avisos.push(TEXTO_SIN_LIBRAR);
    const ficha = (await filas(db, 'SELECT alta, baja, horas_contrato FROM horario_fichas WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', [empleado]))[0];
    if ((ficha?.alta && desde < ficha.alta) || (ficha?.baja && hasta > ficha.baja)) return no('Hay días en los que no estás de alta.');

    const nuevo = { desde, hasta };
    const siguen = accion === 'cambiar' ? sinTramo(mias, { empleado, tipo, desde: aDesde, hasta: aHasta }) : mias;
    if (siguen.some((a) => sePisan(a, nuevo))) return no(alAprobar ? `${empleado} ya tiene cogidos algunos de esos días.` : 'Algunos de esos días ya los tienes cogidos.');
    const otro = todas.find((a) => norm(a.empleado) !== norm(empleado) && sePisan(a, nuevo));
    if (otro) return no(`No se puede: ${otro.empleado} libra ${tramo(otro.desde, otro.hasta || otro.desde)}. Nunca libran dos a la vez.`);
    const pedida = pendientes.find((x) => x.desde && sePisan(x, nuevo));
    if (pedida) {
      return no(norm(pedida.empleado) === norm(empleado) ? 'Ya has pedido algunos de esos días.'
        : `No se puede: ${pedida.empleado} ha pedido antes ${tramo(pedida.desde, pedida.hasta)} y está esperando respuesta.`);
    }

    const turnos = await filas(db, `SELECT fecha, LOWER(TRIM(estado)) AS estado FROM horarios WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))
      AND fecha >= ? AND fecha <= ? AND LOWER(TRIM(estado)) <> 'rechazado' ORDER BY fecha`, [empleado, desde, hasta]);
    if (!alAprobar && turnos.some((t) => t.estado === 'validado')) return no('Ya tienes el horario publicado en esos días: habla con gerencia.');
    if (turnos.length) avisos.push(`Ya tiene turnos puestos esos días (${turnos.map((t) => corta(t.fecha)).join(', ')}): quítaselos o vuelve a generar esa semana.`);

    // Festivos fuertes y vísperas: los cubre la plantilla, así que no se piden de compensación (Coran, 26 dic 2026).
    if (tipo === 'compensacion' && !cerrados) {
      const fuertes = await diasFuertes(db, centro, desde, hasta);
      if (fuertes.length) {
        const cuales = lista(fuertes.map((x) => `el ${corta(x.fecha)} es ${x.vispera ? 'víspera de festivo' : 'festivo'}`));
        if (!alAprobar) return no(`No se puede: ${cuales}. Esos días los cubre la plantilla y no se cogen de compensación.`);
        avisos.push(`${cuales.replace(/^./, (c) => c.toUpperCase())}: la norma es que esos días los cubre la plantilla.`);
      }
    }

    // La compensación sale de su bolsa de festivos. Si no llega, se avisa: puede que le falten festivos por apuntar.
    if (tipo === 'compensacion' && accion === 'coger') {
      try {
        const deMas = pendientes.filter((x) => norm(x.empleado) === norm(empleado) && x.tipo === 'compensacion');
        const gasta = [...conCambios(deMas)([]), { empleado, tipo, desde, hasta }]
          .reduce((n, a) => n + ausenciaPorDia([a], a.desde, a.hasta).size * horasDeCompensacion(a, ficha?.horas_contrato), 0);
        const queda = Math.round(((await bolsaDe(db, { nombre: empleado, ahora })).saldo_tras_planificado_h - gasta) * 100) / 100;
        if (queda < 0) avisos.push(`No le llega la bolsa de festivos: se quedaría en ${String(queda).replace('.', ',')} h.`);
      } catch { /* sin bolsa todavía */ }
    }
  }

  // Los días que le tocan y los sueltos, con lo demás que tiene pedido. Si ya iba pasado, se le deja mover, no empeorar.
  if (tipo === 'vacaciones') {
    const suyas = pendientes.filter((x) => norm(x.empleado) === norm(empleado));
    const anios = new Set([desde, hasta, aDesde, aHasta].filter(Boolean).map((f) => Number(f.slice(0, 4))));
    for (const anio of [...anios].sort()) {
      const v = async (cambios) => {
        const x = (await saldoDe(db, { nombre: empleado, anio, ahora, cambio: conCambios(cambios) })).vacaciones;
        return { ...x, total: x.tocan + (x.arrastre || 0) };
      };
      const antes = await v(suyas);
      const luego = await v([...suyas, p]);
      if (luego.quedan < 0 && luego.quedan < antes.quedan) {
        return no(`En ${anio} ${alAprobar ? 'le' : 'te'} ${antes.quedan === 1 ? 'queda' : 'quedan'} ${nDias(Math.max(0, antes.quedan))} de vacaciones y con esto ${alAprobar ? 'se pasa' : 'te pasas'}.`);
      }
      const caben = sueltosDe(luego.total);
      if (luego.sueltos > caben && luego.sueltos > antes.sueltos) {
        return no(`Las vacaciones van por semanas completas, de lunes a domingo, y ${caben === 1 ? 'solo 1 día suelto' : `como mucho ${caben} días sueltos`} en ${anio}. Con esto ${alAprobar ? 'tendría' : 'tendrías'} ${luego.sueltos}.`);
      }
    }
  }
  return { avisos, mias };
}

const resumen = (p, quien = '') => {
  const que = p.tipo === 'compensacion' ? 'días de compensación' : 'vacaciones';
  const q = quien ? `${quien} quiere ` : '';
  const de = quien ? 'sus' : 'tus';
  const los = tramo(p.antes_desde || p.desde, p.antes_hasta || p.hasta);
  if (p.accion === 'quitar') return `${q}quitar ${de} ${que} ${los}`;
  if (p.accion === 'cambiar') return `${q}cambiar ${de} ${que} ${los} por ${p.tipo === 'compensacion' ? 'otros' : 'otras'} ${tramo(p.desde, p.hasta)}`;
  return `${q}coger ${que} ${tramo(p.desde, p.hasta)}`;
};

export async function pedirVacaciones(db, nombre, cuerpo, deps = {}, ahora = Date.now()) {
  await prepararPedidas(db);
  const yo = (await filas(db, 'SELECT nombre, centro FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', [nombre]))[0];
  if (!yo) return [404, { error: 'No te encuentro en el equipo.' }];
  if (!await seUsaEn(db, yo.centro)) return [403, { error: 'En tu local las vacaciones se hablan con gerencia.' }];
  const accion = String(cuerpo?.accion || '');
  const tipo = String(cuerpo?.tipo || 'vacaciones');
  if (!ACCIONES.includes(accion) || !TIPOS.includes(tipo)) return [400, { error: 'No entiendo qué quieres hacer.' }];
  const p = {
    empleado: yo.nombre, centro: String(yo.centro || '').trim(), accion, tipo,
    desde: accion === 'quitar' ? '' : String(cuerpo.desde || ''), hasta: accion === 'quitar' ? '' : String(cuerpo.hasta || cuerpo.desde || ''),
    antes_desde: accion === 'coger' ? '' : String(cuerpo.antes_desde || ''), antes_hasta: accion === 'coger' ? '' : String(cuerpo.antes_hasta || ''),
    mensaje: String(cuerpo.mensaje || '').trim().slice(0, 200),
  };
  const v = await comprobar(db, p, ahora);
  if (v.error) return [v.status, { error: v.error }];
  // Si dos piden lo mismo a la vez, solo entra el primero: la comprobación y el alta van en la misma orden.
  const r = await db.execute({
    sql: `INSERT INTO horario_vacaciones_pedidas (centro, empleado, accion, tipo, desde, hasta, antes_desde, antes_hasta, mensaje, creado_en)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
            SELECT 1 FROM horario_vacaciones_pedidas WHERE estado = 'pendiente' AND LOWER(TRIM(centro)) = LOWER(TRIM(?))
              AND ((desde <> '' AND ? <> '' AND desde <= ? AND hasta >= ?)
                OR (LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND antes_desde <> '' AND ? <> '' AND antes_desde <= ? AND antes_hasta >= ?)))`,
    args: [p.centro, p.empleado, p.accion, p.tipo, p.desde, p.hasta, p.antes_desde, p.antes_hasta, p.mensaje, ahora,
      p.centro, p.desde, p.hasta, p.desde, p.empleado, p.antes_desde, p.antes_hasta, p.antes_desde],
  });
  if (!Number(r.rowsAffected)) return [409, { error: 'Alguien acaba de pedir esos días. Vuelve a mirar el calendario.' }];
  const id = Number(r.lastInsertRowid);
  await avisarGerencia(db, {
    nivel: 'momento', tipo: 'vacaciones', centro: p.centro, clave: `vacaciones|${id}`, url: '/hoy.html',
    titulo: 'Vacaciones para aprobar', texto: `${resumen(p, p.empleado)}.${p.mensaje ? ` «${p.mensaje}»` : ''}${v.avisos.length ? ` Ojo: ${v.avisos.join(' ')}` : ''}`,
  }, deps);
  return [201, { id }];
}

export async function anularPedida(db, nombre, { id } = {}, ahora = Date.now()) {
  await prepararPedidas(db);
  const r = await db.execute({
    sql: "UPDATE horario_vacaciones_pedidas SET estado = 'anulada', resuelto_en = ? WHERE id = ? AND estado = 'pendiente' AND LOWER(TRIM(empleado)) = LOWER(TRIM(?))",
    args: [ahora, Number(id) || 0, nombre],
  });
  return Number(r.rowsAffected) ? [200, { estado: 'anulada' }] : [409, { error: 'Eso ya está resuelto o no es tuyo.' }];
}

/** Gerencia aprueba o rechaza. Al aprobar se comprueba todo otra vez y se cambian las ausencias de una vez. */
export async function resolverPedida(db, { id, aprobar, nota = '' } = {}, por, req, deps = {}, ahora = Date.now()) {
  await prepararPedidas(db);
  const p = (await filas(db, 'SELECT * FROM horario_vacaciones_pedidas WHERE id = ?', [Number(id) || 0]))[0];
  if (!p) return [404, { error: 'Esa petición ya no existe.' }];
  if (p.estado !== 'pendiente') return [409, { error: 'Esa petición ya está resuelta.' }];
  const notaLimpia = String(nota || '').trim().slice(0, 200);
  // Quien llega primero se la queda: dos «Aprobar» a la vez no la aplican dos veces.
  const cerrar = async (estado) => Number((await db.execute({
    sql: "UPDATE horario_vacaciones_pedidas SET estado = ?, resuelto_en = ?, resuelto_por = ?, nota = ? WHERE id = ? AND estado = 'pendiente'",
    args: [estado, ahora, por, notaLimpia, p.id],
  })).rowsAffected) > 0;
  const avisar = (titulo, cuerpo) => avisarPersona(db, p.empleado, { titulo, cuerpo, url: '/mis-vacaciones.html' }, `vacaciones|${p.id}|fin`, deps);

  if (!aprobar) {
    if (!await cerrar('rechazada')) return [409, { error: 'Esa petición ya está resuelta.' }];
    await avisar('Vacaciones: no se ha aprobado', `Pediste ${resumen(p)}.${notaLimpia ? ` ${notaLimpia}` : ''} Lo que tenías sigue igual.`);
    return [200, { estado: 'rechazada' }];
  }
  const v = await comprobar(db, p, ahora, { alAprobar: true });
  if (v.error) return [409, { error: `Ya no se puede: ${v.error}` }];
  if (!await cerrar('aprobada')) return [409, { error: 'Esa petición ya está resuelta.' }];

  const tocadas = p.antes_desde ? v.mias.filter((a) => a.tipo === p.tipo && sePisan(a, { desde: p.antes_desde, hasta: p.antes_hasta })) : [];
  const poner = (a) => ({ sql: 'INSERT INTO horario_ausencias (empleado, desde, hasta, tipo, horas_dia) VALUES (?, ?, ?, ?, ?)', args: [p.empleado, a.desde, a.hasta || '', p.tipo, a.horas_dia ?? null] });
  const quedan = p.antes_desde ? sinTramo(tocadas, { empleado: p.empleado, tipo: p.tipo, desde: p.antes_desde, hasta: p.antes_hasta }) : [];
  const sentencias = [
    ...tocadas.map((a) => ({ sql: 'DELETE FROM horario_ausencias WHERE id = ?', args: [a.id] })),
    ...quedan.map(poner),
    ...(p.desde ? [poner({ desde: p.desde, hasta: p.hasta, horas_dia: tocadas[0]?.horas_dia ?? null })] : []),
  ];
  try {
    await db.batch(sentencias, 'write');
  } catch (e) {
    await db.execute({ sql: "UPDATE horario_vacaciones_pedidas SET estado = 'pendiente', resuelto_en = NULL, resuelto_por = '', nota = '' WHERE id = ?", args: [p.id] });
    throw e;
  }
  await auditar(db, req || { headers: {} }, {
    tipo_evento: 'VACACIONES_CAMBIADAS', entidad: 'horario_ausencias', entidad_id: String(p.id), empleado: p.empleado, centro: p.centro,
    payload: { por, accion: p.accion, tipo: p.tipo, pide: { desde: p.desde, hasta: p.hasta, antes_desde: p.antes_desde, antes_hasta: p.antes_hasta }, antes: tocadas.map((a) => ({ ...a })) },
  });
  await avisar('Vacaciones aprobadas', `Aprobado: ${resumen(p)}.`);
  return [200, { estado: 'aprobada', avisos: v.avisos }];
}

/** Lo de una persona en trozos que se pueden cambiar por separado: cada semana completa, los días sueltos y la compensación. */
export function enTrozos(ausencias) {
  const trozos = [];
  for (const tipo of TIPOS) {
    const fechas = [...new Set(ausencias.filter((a) => a.tipo === tipo && a.hasta).flatMap((a) => dias(a.desde, a.hasta)))].sort();
    const hay = new Set(fechas);
    const completa = (f) => tipo === 'vacaciones' && dias(lunesDeFecha(f), sumar(lunesDeFecha(f), 6)).every((x) => hay.has(x));
    for (const f of fechas) {
      const clase = tipo === 'compensacion' ? 'compensacion' : completa(f) ? 'semana' : 'sueltos';
      const u = trozos[trozos.length - 1];
      const sigue = u && u.tipo === tipo && u.clase === clase && sumar(u.hasta, 1) === f && !(clase === 'semana' && lunesDeFecha(f) === f);
      if (sigue) { u.hasta = f; u.dias++; } else trozos.push({ tipo, clase, desde: f, hasta: f, dias: 1 });
    }
  }
  return trozos.sort((a, b) => a.desde.localeCompare(b.desde));
}

const publica = (p) => ({
  id: Number(p.id), empleado: p.empleado, accion: p.accion, tipo: p.tipo, desde: p.desde, hasta: p.hasta, antes_desde: p.antes_desde, antes_hasta: p.antes_hasta,
  mensaje: p.mensaje, estado: p.estado, nota: p.nota, creado_en: Number(p.creado_en), centro: p.centro,
});

/** Lo que ve cada uno: su saldo, sus trozos, lo pedido y las semanas de este año y el que viene, libres o con quién las tiene. */
export async function verMisVacaciones(db, nombre, ahora = Date.now()) {
  await prepararPedidas(db);
  const yo = (await filas(db, 'SELECT nombre, centro FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', [nombre]))[0];
  const centro = String(yo?.centro || '').trim();
  const base = { nombre: yo?.nombre || nombre, centro };
  if (!yo || !await seUsaEn(db, centro)) return { ...base, disponible: false };
  const hoy = fechaMadrid(ahora);
  const minimo = primerDiaPosible(hoy);
  const todas = await libranEn(db, centro);
  const pendientes = await pendientesEn(db, centro);
  const soyYo = (x) => norm(x.empleado) === norm(yo.nombre);
  const mias = todas.filter(soyYo);
  const misPendientes = pendientes.filter(soyYo);
  // Solo se dice que libran, no por qué: vacaciones y compensación se ven igual.
  const ocupado = [
    ...todas.filter((a) => a.hasta).map((a) => ({ quien: a.empleado, desde: a.desde, hasta: a.hasta, mio: soyYo(a) })),
    ...pendientes.filter((p) => p.desde).map((p) => ({ quien: p.empleado, desde: p.desde, hasta: p.hasta, mio: soyYo(p), pendiente: true })),
  ];
  // Las horas que tiene en la bolsa de festivos trabajados, menos lo que ya ha pedido. Siempre en horas, nunca en días.
  let bolsa = null;
  try {
    const b = await bolsaDe(db, { nombre: yo.nombre, ahora });
    const pedido = misPendientes.filter((p) => p.tipo === 'compensacion' && p.accion === 'coger')
      .reduce((n, p) => n + ausenciaPorDia([p], p.desde, p.hasta).size * b.horas_dia_contrato, 0);
    bolsa = { horas: Math.round((b.saldo_tras_planificado_h - pedido) * 100) / 100 };
  } catch { /* sin bolsa todavía */ }
  const anios = [];
  for (let anio = Number(minimo.slice(0, 4)); anio <= Number(hoy.slice(0, 4)) + 1; anio++) {
    const v = (await saldoDe(db, { nombre: yo.nombre, anio, ahora, cambio: conCambios(misPendientes) })).vacaciones;
    const total = v.tocan + (v.arrastre || 0);
    const semanas = [];
    for (let l = lunesDeFecha(`${anio}-01-04`); sumar(l, 3) <= `${anio}-12-31`; l = sumar(l, 7)) {
      const s = { desde: l, hasta: sumar(l, 6) };
      const quien = ocupado.filter((o) => sePisan(o, s));
      semanas.push({
        ...s, estado: quien.some((o) => !o.mio) ? 'ocupada' : quien.length ? 'mia' : l < minimo ? 'pronto' : 'libre',
        quien: quien.map(({ quien: q, desde, hasta, mio, pendiente }) => ({ quien: q, desde, hasta, ...(mio ? { mio } : {}), ...(pendiente ? { pendiente } : {}) })),
      });
    }
    anios.push({
      anio, saldo: { total, usados: total - v.quedan, quedan: v.quedan, semanas: v.semanas_completas, semanas_total: Math.floor(Math.max(0, total) / 7), sueltos: v.sueltos, sueltos_total: sueltosDe(total) },
      semanas,
    });
  }
  const recientes = await filas(db, `SELECT * FROM horario_vacaciones_pedidas WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND estado <> 'pendiente'
    AND COALESCE(resuelto_en, creado_en) >= ? ORDER BY id DESC LIMIT 10`, [yo.nombre, ahora - RECIENTES_MS]);
  return {
    ...base, disponible: true, hoy, minimo, anios, bolsa,
    mias: enTrozos(mias).filter((t) => t.hasta >= hoy).map((t) => ({
      ...t, se_puede: t.desde >= minimo, pendiente: misPendientes.some((p) => p.antes_desde && p.tipo === t.tipo && sePisan({ desde: p.antes_desde, hasta: p.antes_hasta }, t)),
    })),
    pedidas: [...misPendientes, ...recientes].map(publica),
  };
}

/** Para gerencia («Hoy» y Vacaciones): lo que espera respuesta, con lo que conviene mirar antes de aprobar. */
export async function vacacionesPorAprobar(db, ahora = Date.now(), centro = '') {
  await prepararPedidas(db);
  const lista = centro ? await pendientesEn(db, centro) : await filas(db, "SELECT * FROM horario_vacaciones_pedidas WHERE estado = 'pendiente' ORDER BY creado_en, id");
  const res = [];
  for (const p of lista) {
    let v = {};
    try { v = await comprobar(db, p, ahora, { alAprobar: true }); } catch (e) { console.error('Vacaciones por aprobar:', e); }
    res.push({ ...publica(p), texto: resumen(p, p.empleado), problema: v.error || '', avisos: v.avisos || [] });
  }
  return res;
}

/** Al apuntar gerencia una ausencia a mano: quién tiene pedidos esos días y espera respuesta. */
export async function pedidasQuePisan(db, { empleado, desde, hasta, tipo }) {
  if (!TIPOS.includes(tipo)) return [];
  await prepararPedidas(db);
  const centro = (await filas(db, 'SELECT centro FROM empleados WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?))', [empleado]))[0]?.centro || '';
  return (await pendientesEn(db, centro)).filter((p) => p.desde && sePisan(p, { desde, hasta }))
    .map((p) => `${p.empleado} ha pedido ${tramo(p.desde, p.hasta)} y está sin responder: míralo en «Hoy».`);
}
