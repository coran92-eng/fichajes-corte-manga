/**
 * Horas que faltan por lo que pidió la propia persona → bolsa de horas, si ella quiere.
 *
 * Cuando a alguien le salen menos horas que su contrato por lo que ha pedido (una restricción marcada «la
 * pidió él» o un día libre que, según el generador, le quita horas), al publicar la semana la app le
 * PREGUNTA si salen de su bolsa (Coran, 26 dic 2026; desde el 9 de diciembre se restaban sin preguntar).
 *  - Dice que sí: un movimiento «restriccion» en su bolsa, con la nota de por qué.
 *  - Dice que no, no contesta o no tiene horas suficientes: no se toca nada y lo ve gerencia.
 *  - Si le faltan por otra cosa (lo que pidió otro, los descansos…): ni se le pregunta ni se le resta. El
 *    art. 30 del Estatuto no deja compensar las horas que la empresa no le da.
 *
 * Se recalcula al publicar o volver a validar la semana y al marcar o quitar una restricción: si luego
 * llega a su contrato, la pregunta o el descuento desaparecen. Lo que aceptó vale también para menos horas;
 * para más, se le vuelve a preguntar. Mientras tenga un cambio sin validar esa semana, se deja como estaba.
 */
import { bolsaDe, prepararBolsa } from './_festivos.js';
import { avisarGerencia, avisarPersona } from './_avisos.js';
import { auditar } from './_tareas-lib.js';
import { fechaMadrid } from './_reloj.js';
import { coma, diaCorto, horasQueFaltan, lista, motivosDeLaSemana, noEsPorEl } from './_motivos-horas.js';

const DIA = 86400_000;
const norm = (s) => String(s || '').trim().toLowerCase();
const r2 = (x) => Math.round(x * 100) / 100;
const sumar = (f, n) => new Date(Date.parse(`${f}T00:00:00Z`) + n * DIA).toISOString().slice(0, 10);
const ddmm = (f) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;
const json = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

export async function prepararPreguntas(db) {
  await db.execute(`CREATE TABLE IF NOT EXISTS bolsa_preguntas (
    id INTEGER PRIMARY KEY AUTOINCREMENT, centro TEXT NOT NULL, empleado TEXT NOT NULL, lunes TEXT NOT NULL,
    horas REAL NOT NULL, objetivo REAL NOT NULL, hechas REAL NOT NULL, fecha TEXT NOT NULL, dias TEXT NOT NULL DEFAULT '[]', nota TEXT NOT NULL DEFAULT '',
    estado TEXT NOT NULL DEFAULT 'pendiente', creado_en INTEGER NOT NULL, respondido_en INTEGER, UNIQUE (empleado, centro, lunes))`);
}

function queNoPuede(r) {
  if (r.tipo === 'libre') return `${diaCorto(r.fecha)}: día libre`;
  if (r.tipo === 'dia') return `${diaCorto(r.fecha)}: no puede en todo el día`;
  return `${diaCorto(r.fecha)}: no puede ${r.tipo === 'desde' ? 'a partir de las' : 'antes de las'} ${String(r.hora).slice(0, 5)}`;
}

/** Lo que le falta a esa persona por lo que pidió: null si nada; undefined si tiene un cambio sin validar. */
async function loQueFalta(db, { centro, lunes, nombre, suyas }) {
  const x = (await horasQueFaltan(db, { centro, lunes, solo: nombre }))[0];
  if (!x) return null;
  if (x.sin_validar) return undefined;
  return {
    horas: x.falta, objetivo: x.objetivo, hechas: x.hechas, fecha: suyas.map((r) => String(r.fecha)).sort()[0], dias: [...new Set(suyas.map((r) => String(r.fecha)))].sort(),
    nota: `Semana del ${ddmm(lunes)}: ${coma(x.hechas)} h de ${coma(x.objetivo)} por lo que pidió (${suyas.map(queNoPuede).join('; ')}).`,
  };
}

/** Deja en su bolsa el movimiento de esa semana tal como tiene que quedar (o ninguno). */
async function apuntarEnBolsa(db, { nombre, lunes, ya, quiere, ahora, por = 'app' }) {
  for (const m of ya) await db.execute({ sql: 'DELETE FROM festivos_movimientos WHERE id = ?', args: [m.id] });
  let id = '';
  if (quiere) {
    const r = await db.execute({
      sql: "INSERT INTO festivos_movimientos (empleado, fecha, horas, tipo, nota, creado_en, creado_por) VALUES (?, ?, ?, 'restriccion', ?, ?, ?)",
      args: [nombre, quiere.fecha, -quiere.horas, quiere.nota, ahora, por],
    });
    id = String(r.lastInsertRowid ?? '');
  }
  try {
    await auditar(db, { headers: {} }, {
      tipo_evento: 'BOLSA_RESTRICCION', entidad: 'festivos', entidad_id: id, empleado: nombre,
      payload: { lunes, antes: ya.map((m) => Number(m.horas)), ahora: quiere ? -quiere.horas : 0, nota: quiere?.nota || '' },
    });
  } catch { /* sin tabla de auditoría (pruebas): el movimiento ya queda apuntado */ }
}

const queda = async (db, nombre, ahora) => (await bolsaDe(db, { nombre, ahora })).saldo_tras_planificado_h;

/** Se lo pregunta a la persona, o se lo dice a gerencia si su bolsa no llega. */
async function preguntar(db, { centro, lunes, nombre, falta, ahora }, deps) {
  const tiene = await queda(db, nombre, ahora);
  const estado = tiene >= falta.horas ? 'pendiente' : 'sin_horas';
  await db.execute({
    sql: 'INSERT INTO bolsa_preguntas (centro, empleado, lunes, horas, objetivo, hechas, fecha, dias, nota, estado, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    args: [centro, nombre, lunes, falta.horas, falta.objetivo, falta.hechas, falta.fecha, JSON.stringify(falta.dias), falta.nota, estado, ahora],
  });
  const clave = `bolsa-pregunta|${norm(nombre)}|${lunes}|${falta.horas}|${ahora}`;
  if (estado === 'pendiente') {
    await avisarPersona(db, nombre, {
      titulo: `Semana del ${ddmm(lunes)}: ¿restamos ${coma(falta.horas)} h de tu bolsa?`,
      cuerpo: `Te salen ${coma(falta.hechas)} h de ${coma(falta.objetivo)} por lo que pediste (${lista(falta.dias.map(diaCorto))}). Entra y di sí o no. Si no contestas, no se resta nada.`, url: '/',
    }, clave, deps);
  } else {
    await avisarGerencia(db, {
      nivel: 'resumen', tipo: 'bolsa', centro, clave, url: '/hoy.html', titulo: `${nombre}: ${coma(falta.horas)} h menos y la bolsa no le llega`,
      texto: `${falta.nota} Tiene ${coma(tiene)} h en la bolsa: no se le ha preguntado ni se le resta nada.`,
    }, deps);
  }
  return { empleado: nombre, horas: 0, pregunta: estado, faltan: falta.horas, tiene };
}

const publica = (p) => ({ id: Number(p.id), empleado: p.empleado, centro: p.centro, lunes: p.lunes, horas: Number(p.horas), objetivo: Number(p.objetivo), hechas: Number(p.hechas),
  dias: json(p.dias, []), nota: p.nota, estado: p.estado, creado_en: Number(p.creado_en) });

/** Lo que tiene que contestar esa persona, con lo que le quedaría en la bolsa. */
export async function misPreguntas(db, nombre, ahora = Date.now()) {
  await prepararPreguntas(db);
  const suyas = (await db.execute({ sql: "SELECT * FROM bolsa_preguntas WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND estado = 'pendiente' AND lunes >= ? ORDER BY lunes", args: [nombre, sumar(fechaMadrid(ahora), -28)] })).rows.map(publica);
  if (!suyas.length) return [];
  let tiene = await queda(db, nombre, ahora);
  return suyas.map((p) => { const x = { ...p, tiene, quedarian: r2(tiene - p.horas) }; tiene = x.quedarian; return x; });
}

/** Contesta la persona. Un «no» se puede cambiar por un «sí»; un «sí» ya no se deshace desde aquí. */
export async function responderPregunta(db, nombre, { id, acepta } = {}, deps = {}, ahora = Date.now()) {
  await prepararPreguntas(db);
  await prepararBolsa(db);
  const p = (await db.execute({ sql: 'SELECT * FROM bolsa_preguntas WHERE id = ? AND LOWER(TRIM(empleado)) = LOWER(TRIM(?))', args: [Number(id) || 0, nombre] })).rows[0];
  if (!p) return [404, { error: 'Esa pregunta ya no existe: puede que tu horario haya cambiado.' }];
  if (typeof acepta !== 'boolean') return [400, { error: 'Di sí o no.' }];
  if (!['pendiente', 'no'].includes(p.estado)) return [409, { error: 'Ya estaba contestada.' }];
  if (acepta && await queda(db, p.empleado, ahora) < Number(p.horas)) return [409, { error: 'Ahora mismo no te llegan las horas de la bolsa. Háblalo con gerencia.' }];
  // Quien llega primero contesta: dos toques seguidos no restan dos veces.
  const r = await db.execute({
    sql: `UPDATE bolsa_preguntas SET estado = ?, respondido_en = ? WHERE id = ? AND estado IN (${acepta ? "'pendiente', 'no'" : "'pendiente'"})`, args: [acepta ? 'si' : 'no', ahora, p.id],
  });
  if (!Number(r.rowsAffected)) return [409, { error: 'Ya estaba contestada.' }];
  if (acepta) {
    await apuntarEnBolsa(db, { nombre: p.empleado, lunes: p.lunes, ya: [], quiere: { horas: Number(p.horas), fecha: p.fecha, nota: p.nota }, ahora, por: 'persona' });
    return [200, { estado: 'si', horas: Number(p.horas), quedan: await queda(db, p.empleado, ahora) }];
  }
  try {
    await auditar(db, { headers: {} }, { tipo_evento: 'BOLSA_PREGUNTA_NO', entidad: 'festivos', entidad_id: String(p.id), empleado: p.empleado, centro: p.centro, payload: { lunes: p.lunes, horas: Number(p.horas) } });
  } catch { /* sin tabla de auditoría (pruebas) */ }
  await avisarGerencia(db, {
    nivel: 'momento', tipo: 'bolsa', centro: p.centro, clave: `bolsa-no|${p.id}`, url: '/hoy.html', titulo: `${p.empleado} no quiere que se le resten ${coma(p.horas)} h`,
    texto: `${p.nota} Su bolsa no se toca. Háblalo en persona.`,
  }, deps);
  return [200, { estado: 'no' }];
}

const SIN_CONTESTAR = 3 * DIA;
/** Lo que gerencia tiene que saber: dijo que no, no le llega la bolsa, o lleva tres días sin contestar. */
export async function preguntasParaGerencia(db, ahora = Date.now()) {
  await prepararPreguntas(db);
  return (await db.execute({
    sql: `SELECT p.* FROM bolsa_preguntas p WHERE (p.estado IN ('no', 'sin_horas') OR (p.estado = 'pendiente' AND p.creado_en <= ?))
          AND NOT EXISTS (SELECT 1 FROM hoy_vistos v WHERE v.tipo = 'bolsa' AND v.ref = p.id || '-' || p.estado) ORDER BY p.lunes, p.empleado`, args: [ahora - SIN_CONTESTAR],
  })).rows.map(publica);
}

export async function preguntasDeLaSemana(db, { centro, lunes }) {
  await prepararPreguntas(db);
  return (await db.execute({ sql: 'SELECT * FROM bolsa_preguntas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?', args: [centro, lunes] })).rows.map(publica);
}

const horaMadrid = (ms) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms)));
/**
 * Lo lanza el reloj, de 12:00 a 20:00: un solo recordatorio al día siguiente a quien no ha contestado y,
 * a quien no le llegaba la bolsa, la pregunta en cuanto le llegue (p. ej., al aprobarle sus festivos).
 */
export async function repasarPreguntas(db, ahora = Date.now(), deps = {}) {
  const hora = horaMadrid(ahora);
  if (hora < 12 || hora >= 20) return { recordadas: 0, preguntadas: 0 };
  await prepararPreguntas(db);
  const vivas = (await db.execute({ sql: "SELECT * FROM bolsa_preguntas WHERE estado IN ('pendiente', 'sin_horas') AND lunes >= ?", args: [sumar(fechaMadrid(ahora), -28)] })).rows;
  let recordadas = 0;
  let preguntadas = 0;
  for (const p of vivas) {
    const x = publica(p);
    if (x.estado === 'pendiente') {
      if (fechaMadrid(x.creado_en) >= fechaMadrid(ahora)) continue;
      const r = await avisarPersona(db, x.empleado, {
        titulo: `¿Restamos ${coma(x.horas)} h de tu bolsa?`, cuerpo: `Semana del ${ddmm(x.lunes)}: te salen ${coma(x.hechas)} h de ${coma(x.objetivo)} por lo que pediste. Entra y di sí o no.`, url: '/',
      }, `bolsa-recordar|${x.id}`, deps);
      if (!r?.repetido) recordadas++;
    } else if (await queda(db, x.empleado, ahora) >= x.horas) {
      await db.execute({ sql: 'DELETE FROM bolsa_preguntas WHERE id = ?', args: [x.id] });
      await preguntar(db, { centro: x.centro, lunes: x.lunes, nombre: x.empleado, falta: { ...x, fecha: p.fecha }, ahora }, deps);
      preguntadas++;
    }
  }
  return { recordadas, preguntadas };
}

/**
 * Pone al día lo que falta de una semana: pregunta, apunta lo aceptado o quita lo que ya no toca.
 * Devuelve [{ empleado, horas, pregunta?, faltan? }] con lo que ha cambiado.
 * `deps`: { ahora, enviarPush } (los de la app; en pruebas, de mentira).
 */
export async function bolsaPorRestricciones(db, { centro, lunes }, deps = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lunes || '')) return [];
  await prepararBolsa(db);
  await prepararPreguntas(db);
  const ahora = (deps.ahora || Date.now)();
  const domingo = sumar(lunes, 6);
  const publicada = Number((await db.execute({
    sql: `SELECT COUNT(*) AS n FROM horarios WHERE LOWER(TRIM(COALESCE(centro, ''))) = LOWER(TRIM(?))
          AND fecha >= ? AND fecha <= ? AND LOWER(TRIM(estado)) = 'validado'`,
    args: [centro, lunes, domingo],
  })).rows[0]?.n || 0) > 0;
  const restricciones = (await db.execute({
    sql: `SELECT empleado, fecha, tipo, hora FROM horario_restricciones WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))
          AND fecha >= ? AND fecha <= ? AND de_su_parte = 1 ORDER BY fecha`,
    args: [centro, lunes, domingo],
  })).rows;
  // Solo los de este local (su ficha es de aquí y no tiene restricción en otro esa semana, o la tiene
  // aquí): si no, publicar en un local borraba los descuentos de la gente del otro.
  const apuntados = (await db.execute({
    sql: `SELECT id, empleado, horas, fecha, nota FROM festivos_movimientos m WHERE tipo = 'restriccion' AND fecha >= ? AND fecha <= ?
          AND (EXISTS (SELECT 1 FROM horario_restricciones r WHERE LOWER(TRIM(r.empleado)) = LOWER(TRIM(m.empleado))
                 AND LOWER(TRIM(r.centro)) = LOWER(TRIM(?)) AND r.fecha >= ? AND r.fecha <= ? AND r.de_su_parte = 1)
            OR (EXISTS (SELECT 1 FROM horario_fichas f WHERE LOWER(TRIM(f.empleado)) = LOWER(TRIM(m.empleado))
                  AND LOWER(TRIM(f.centro)) = LOWER(TRIM(?)))
              AND NOT EXISTS (SELECT 1 FROM horario_restricciones o WHERE LOWER(TRIM(o.empleado)) = LOWER(TRIM(m.empleado))
                  AND LOWER(TRIM(o.centro)) <> LOWER(TRIM(?)) AND o.fecha >= ? AND o.fecha <= ? AND o.de_su_parte = 1)))`,
    args: [lunes, domingo, centro, lunes, domingo, centro, centro, lunes, domingo],
  })).rows;
  const motivos = publicada ? await motivosDeLaSemana(db, { centro, lunes }) : new Map();
  // Días libres que ha pedido y que, según el generador, le quitan horas.
  const libres = (await db.execute({
    sql: "SELECT empleado, fecha, tipo FROM horario_peticiones WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha <= ? AND tipo = 'libre' ORDER BY fecha",
    args: [centro, lunes, domingo],
  })).rows.filter((p) => motivos.get(norm(p.empleado))?.causa === 'suya' && motivos.get(norm(p.empleado)).dias.includes(String(p.fecha)));
  const preguntas = (await db.execute({ sql: 'SELECT * FROM bolsa_preguntas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?', args: [centro, lunes] })).rows;
  const personas = new Map();
  for (const x of [...restricciones, ...libres, ...apuntados, ...preguntas]) if (!personas.has(norm(x.empleado))) personas.set(norm(x.empleado), String(x.empleado).trim());

  const cambios = [];
  for (const [k, nombre] of personas) {
    const suyo = (x) => norm(x.empleado) === k;
    const suyas = noEsPorEl(motivos.get(k)) ? [] : [...restricciones, ...libres].filter(suyo);
    const ya = apuntados.filter(suyo);
    const p = preguntas.find(suyo);
    const falta = publicada && suyas.length ? await loQueFalta(db, { centro, lunes, nombre, suyas }) : null;
    if (falta === undefined) continue;
    const quitarPregunta = () => db.execute({ sql: 'DELETE FROM bolsa_preguntas WHERE id = ?', args: [p.id] });
    if (!falta) {
      if (p) await quitarPregunta();
      if (ya.length) { await apuntarEnBolsa(db, { nombre, lunes, ya, quiere: null, ahora }); cambios.push({ empleado: nombre, horas: 0 }); }
      continue;
    }
    // Lo que se restó antes de que la app preguntara se da por hablado.
    const aceptadas = p ? (p.estado === 'si' ? Number(p.horas) : 0) : -r2(ya.reduce((n, m) => n + Number(m.horas), 0));
    if (aceptadas >= falta.horas) {
      if (ya.length === 1 && -Number(ya[0].horas) === falta.horas && ya[0].nota === falta.nota && ya[0].fecha === falta.fecha) continue;
      await apuntarEnBolsa(db, { nombre, lunes, ya, quiere: falta, ahora });
      cambios.push({ empleado: nombre, horas: -falta.horas });
      continue;
    }
    // Le falta más de lo que aceptó: se quita y se le pregunta por el total.
    if (ya.length) await apuntarEnBolsa(db, { nombre, lunes, ya, quiere: null, ahora });
    // Ya se le ha preguntado por esto mismo (o por más) y no ha contestado o ha dicho que no: no se le insiste.
    const sigue = p && ['pendiente', 'no'].includes(p.estado) && Number(p.horas) >= falta.horas;
    if (sigue) {
      await db.execute({ sql: 'UPDATE bolsa_preguntas SET horas = ?, objetivo = ?, hechas = ?, fecha = ?, dias = ?, nota = ? WHERE id = ?', args: [falta.horas, falta.objetivo, falta.hechas, falta.fecha, JSON.stringify(falta.dias), falta.nota, p.id] });
      continue;
    }
    if (p) await quitarPregunta();
    cambios.push(await preguntar(db, { centro, lunes, nombre, falta, ahora }, deps));
  }
  return cambios;
}
