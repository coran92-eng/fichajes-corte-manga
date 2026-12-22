/**
 * Restricción «la ha pedido él» → bolsa de horas (Coran, 9 dic 2026).
 *
 * Cuando una persona tiene esa semana alguna restricción de gerencia marcada como pedida por ella
 * y, con la semana publicada, hace menos horas que su contrato, la diferencia sale de su bolsa de
 * horas (la de festivos, la única que hay): un movimiento «restriccion» con la nota de por qué.
 * Se le avisa al móvil y lo ve en «Mis horas».
 *
 * Se recalcula al publicar o volver a validar la semana y al marcar o quitar una restricción: si
 * luego llega a su contrato, o se quita la restricción, el descuento desaparece. Mientras tenga un
 * cambio sin validar esa semana, se deja como estaba.
 * El contrato se prorratea por días de ausencia, como en el motor (40 h con un día de vacaciones: 34,5 h).
 */
import { prepararBolsa } from './_festivos.js';
import { avisarPersona } from './_avisos.js';
import { auditar } from './_tareas-lib.js';
import { esCompensacion, horasDeCompensacion } from './_horas-ausencia.js';

const DIA = 86400_000;
const DIAS = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];
const norm = (s) => String(s || '').trim().toLowerCase();
const r2 = (x) => Math.round(x * 100) / 100;
const coma = (x) => String(r2(x)).replace('.', ',');
const sumar = (f, n) => new Date(Date.parse(`${f}T00:00:00Z`) + n * DIA).toISOString().slice(0, 10);
const ddmm = (f) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;
const minutos = (x) => { const [h, m] = String(x || '').slice(0, 5).split(':').map(Number); return h * 60 + m; };
const duracion = (e, s) => { let m = minutos(s) - minutos(e); if (m <= 0) m += 24 * 60; return m; };

function queNoPuede(r, lunes) {
  const i = Math.round((Date.parse(`${r.fecha}T00:00:00Z`) - Date.parse(`${lunes}T00:00:00Z`)) / DIA);
  const dia = `${DIAS[i] ?? ''} ${Number(String(r.fecha).slice(8, 10))}`;
  if (r.tipo === 'dia') return `${dia}: no puede en todo el día`;
  return `${dia}: no puede ${r.tipo === 'desde' ? 'a partir de las' : 'antes de las'} ${String(r.hora).slice(0, 5)}`;
}

/** Lo que debería tener apuntado esa persona esa semana (o null), según su horario validado. */
async function descuentoDe(db, { centro, lunes, domingo, nombre, suyas }) {
  const turnos = (await db.execute({
    sql: `SELECT hora_entrada, hora_salida, estado FROM horarios WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))
          AND LOWER(TRIM(COALESCE(centro, ''))) = LOWER(TRIM(?)) AND fecha >= ? AND fecha <= ?`,
    args: [nombre, centro, lunes, domingo],
  })).rows.filter((h) => norm(h.estado) !== 'rechazado');
  if (turnos.some((h) => norm(h.estado) !== 'validado')) return undefined;      // cambio sin validar: no se toca
  const ficha = (await db.execute({
    sql: 'SELECT horas_contrato, alta, baja FROM horario_fichas WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?))', args: [nombre],
  })).rows[0];
  const contrato = Number(ficha?.horas_contrato || 0);
  if (!contrato) return null;
  const ausencias = (await db.execute({
    sql: "SELECT * FROM horario_ausencias WHERE LOWER(TRIM(empleado)) = LOWER(TRIM(?)) AND desde <= ? AND (hasta = '' OR hasta >= ?)",
    args: [nombre, domingo, lunes],
  })).rows;
  // Como en el motor (horas_objetivo): vacaciones y bajas por días naturales; compensación, su jornada.
  let ausentes = 0;
  let compensadas = 0;
  for (let i = 0; i < 7; i++) {
    const f = sumar(lunes, i);
    const fuera = (ficha?.alta && f < ficha.alta) || (ficha?.baja && f > ficha.baja);
    const deEseDia = ausencias.filter((a) => a.desde <= f && f <= (a.hasta || '9999-12-31'));
    const comp = !fuera && deEseDia.find(esCompensacion);
    if (comp) compensadas += horasDeCompensacion(comp, contrato);
    else if (fuera || deEseDia.length) ausentes++;
  }
  const objetivo = Math.max(0, Math.floor((contrato * ((7 - ausentes) / 7) - compensadas) * 2 + 0.5) / 2);
  const hechas = r2(turnos.reduce((n, h) => n + duracion(h.hora_entrada, h.hora_salida), 0) / 60);
  const falta = r2(objetivo - hechas);
  if (falta <= 0) return null;
  const fechas = suyas.map((r) => String(r.fecha)).sort();
  return {
    horas: -falta,
    fecha: fechas[0],
    nota: `Semana del ${ddmm(lunes)}: ${coma(hechas)} h de ${coma(objetivo)} por lo que pidió (${suyas.map((r) => queNoPuede(r, lunes)).join('; ')}).`,
  };
}

/**
 * Pone al día los descuentos de una semana. Devuelve [{ empleado, horas }] con lo que ha cambiado.
 * `deps`: { ahora, enviarPush } (los de la app; en pruebas, de mentira).
 */
export async function bolsaPorRestricciones(db, { centro, lunes }, deps = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lunes || '')) return [];
  await prepararBolsa(db);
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
  const personas = new Map();
  for (const x of [...restricciones, ...apuntados]) if (!personas.has(norm(x.empleado))) personas.set(norm(x.empleado), String(x.empleado).trim());

  const cambios = [];
  for (const [k, nombre] of personas) {
    const suyas = restricciones.filter((r) => norm(r.empleado) === k);
    const ya = apuntados.filter((m) => norm(m.empleado) === k);
    const quiere = publicada && suyas.length ? await descuentoDe(db, { centro, lunes, domingo, nombre, suyas }) : null;
    if (quiere === undefined) continue;
    if (quiere && ya.length === 1 && Number(ya[0].horas) === quiere.horas && ya[0].nota === quiere.nota && ya[0].fecha === quiere.fecha) continue;
    if (!quiere && !ya.length) continue;
    for (const m of ya) await db.execute({ sql: 'DELETE FROM festivos_movimientos WHERE id = ?', args: [m.id] });
    let id = null;
    if (quiere) {
      const r = await db.execute({
        sql: "INSERT INTO festivos_movimientos (empleado, fecha, horas, tipo, nota, creado_en, creado_por) VALUES (?, ?, ?, 'restriccion', ?, ?, 'app')",
        args: [nombre, quiere.fecha, quiere.horas, quiere.nota, ahora],
      });
      id = String(r.lastInsertRowid ?? '');
      await avisarPersona(db, nombre, {
        titulo: `Bolsa de horas: ${coma(quiere.horas)} h`,
        cuerpo: `${quiere.nota.replace('por lo que pidió', 'por lo que pediste').replace(/no puede/g, 'no puedes')} Se descuentan ${coma(-quiere.horas)} h de tu bolsa de horas.`,
        url: '/mis-horas.html',
      }, `bolsa-restriccion|${k}|${lunes}|${quiere.horas}`, deps);
    }
    try {
      await auditar(db, { headers: {} }, {
        tipo_evento: 'BOLSA_RESTRICCION', entidad: 'festivos', entidad_id: id || '', empleado: nombre,
        payload: { lunes, antes: ya.map((m) => Number(m.horas)), ahora: quiere?.horas ?? 0, nota: quiere?.nota || '' },
      });
    } catch { /* sin tabla de auditoría (pruebas): el movimiento ya queda apuntado */ }
    cambios.push({ empleado: nombre, horas: quiere?.horas ?? 0 });
  }
  return cambios;
}
