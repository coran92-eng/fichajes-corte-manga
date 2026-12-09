/**
 * Cuadrante de la semana con el estilo del Excel de Albert (gerencia, 8 dic 2026).
 *
 * Por día: una fila por persona del equipo del local (en su orden de alta) y,
 * además, quien tenga turno ese día sin ser del equipo (los extras). Cada fila
 * es un turno (con sus tramos por puesto: sala, cocina, extra…), un día libre
 * o una ausencia (baja, vacaciones…). Las horas cuentan de punta a punta,
 * descanso incluido, como en el Excel.
 *
 * Los turnos que el motor deja para extras (horario_huecos) salen detrás, como
 * «EXTRA 1», «EXTRA 2»… por día (sala antes que cocina, por hora de entrada), o
 * con el nombre de quien lo cubre si ya se ha puesto en «Turnos para extras».
 *
 * Gerencia y el encargado ven también la propuesta sin validar; el equipo, solo
 * cuando la semana está publicada (gerencia la ha validado), y solo la de su
 * local. Si después se retoca un turno, la semana sigue a la vista y ese día
 * sale «en revisión» (sin enseñar el cambio) hasta que gerencia lo valide.
 *
 * Gerencia ve además las peticiones de la semana y si se han cumplido, con las
 * mismas fronteras que el motor: mañana = acaba como tarde a las 19:00; tarde =
 * empieza a las 15:30 o más tarde.
 */
const HASTA_ABIERTA = '9999-12-31';
const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const ORDEN_AREA = { sala: 0, cocina: 1 };
const DIAS_CORTOS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const FIN_MANANA = 19 * 60;
const INICIO_TARDE = 15 * 60 + 30;
const ORDEN_ESTADO = { no_cumplida: 0, ausente: 1, libra: 2, cumplida: 3 };
const norm = (s) => String(s || '').trim().toLowerCase();
const hhmm = (x) => String(x || '').slice(0, 5);
const minutos = (x) => { const [h, m] = hhmm(x).split(':').map(Number); return h * 60 + m; };
const sumarDias = (fecha, n) => new Date(Date.parse(`${fecha}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

function duracion(e, s) {
  let m = minutos(s) - minutos(e);
  if (m <= 0) m += 24 * 60;
  return m;
}

function tramosDe(h) {
  const rol1 = norm(h.rol_primera) || 'sala';
  const cambio = hhmm(h.hora_cambio);
  if (!cambio || !norm(h.rol_segunda)) return [{ desde: hhmm(h.hora_entrada), hasta: hhmm(h.hora_salida), rol: rol1 }];
  return [
    { desde: hhmm(h.hora_entrada), hasta: cambio, rol: rol1 },
    { desde: cambio, hasta: hhmm(h.hora_salida), rol: norm(h.rol_segunda) },
  ];
}

export function lunesValido(lunes) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(lunes || ''))) return false;
  const d = new Date(`${lunes}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.getUTCDay() === 1;
}

/** ¿La semana está publicada? Hay turnos y ninguno pendiente de validar. */
export async function semanaPublicada(db, { centro, lunes }) {
  const r = (await db.execute({
    sql: `SELECT SUM(CASE WHEN LOWER(TRIM(estado)) = 'validado' THEN 1 ELSE 0 END) AS validados,
                 SUM(CASE WHEN LOWER(TRIM(estado)) NOT IN ('validado', 'rechazado') THEN 1 ELSE 0 END) AS pendientes
          FROM horarios WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha <= ?`,
    args: [centro, lunes, sumarDias(lunes, 6)],
  })).rows[0];
  const validados = Number(r?.validados || 0), pendientes = Number(r?.pendientes || 0);
  // Publicada = gerencia la ha validado (aunque luego se haya retocado algún turno).
  return { publicado: validados > 0, validados, pendientes };
}

export const horaTxt = (h) => `${hhmm(h.hora_entrada)}–${hhmm(h.hora_salida)}`;

/**
 * ¿Este turno rompe la restricción de gerencia? Como el motor, cuenta desde las 7:30 (la madrugada
 * es del día anterior). «desde»: no puede trabajar a partir de esa hora; «antes»: antes de esa hora.
 */
export function incumpleRestriccion(r, h) {
  if (r.tipo === 'dia') return true;
  const rel = (x) => (minutos(x) - (7 * 60 + 30) + 24 * 60) % (24 * 60);
  const ini = rel(h.hora_entrada), lim = rel(r.hora);
  return r.tipo === 'desde' ? ini + duracion(h.hora_entrada, h.hora_salida) > lim : ini < lim;
}

const porEstado = (x, y) => ORDEN_ESTADO[x.estado] - ORDEN_ESTADO[y.estado] || x.fecha.localeCompare(y.fecha) || x.empleado.localeCompare(y.empleado);

/** Cada petición de la semana con lo que al final le ha tocado ese día. */
function peticionesConEstado(peticiones, turnos, ausencias) {
  return peticiones.map((p) => {
    const k = norm(p.empleado);
    const fecha = String(p.fecha);
    const tipo = String(p.tipo);
    const i = Math.round((Date.parse(`${fecha}T00:00:00Z`) - Date.parse(`${p.lunes}T00:00:00Z`)) / 86400000);
    const base = { empleado: String(p.empleado).trim(), fecha, dia: `${DIAS_CORTOS[i] ?? ''} ${Number(fecha.slice(8, 10))}`, tipo };
    const a = ausencias.find((x) => x.k === k && x.desde <= fecha && fecha <= x.hasta);
    if (a) return { ...base, estado: 'ausente', tiene: a.tipo.charAt(0).toUpperCase() + a.tipo.slice(1) };
    const suyos = turnos.filter((h) => h.fecha === fecha && norm(h.empleado) === k);
    if (!suyos.length) return { ...base, estado: tipo === 'libre' ? 'cumplida' : 'libra', tiene: 'Libre' };
    const tiene = suyos.map(horaTxt).join(' y ');
    let ok = false;
    if (tipo === 'manana') ok = suyos.every((h) => minutos(h.hora_entrada) + duracion(h.hora_entrada, h.hora_salida) <= FIN_MANANA);
    if (tipo === 'tarde') ok = suyos.every((h) => minutos(h.hora_entrada) >= INICIO_TARDE);
    return { ...base, estado: ok ? 'cumplida' : 'no_cumplida', tiene };
  });
}

/** Las restricciones de gerencia de la semana (obligatorias), con lo que le ha tocado ese día. */
function restriccionesConEstado(restricciones, turnos, ausencias, lunes) {
  return restricciones.map((r) => {
    const k = norm(r.empleado);
    const fecha = String(r.fecha);
    const i = Math.round((Date.parse(`${fecha}T00:00:00Z`) - Date.parse(`${lunes}T00:00:00Z`)) / 86400000);
    const base = { empleado: String(r.empleado).trim(), fecha, dia: `${DIAS_CORTOS[i] ?? ''} ${Number(fecha.slice(8, 10))}`,
      tipo: `no_${r.tipo}`, hora: r.tipo === 'dia' ? '' : hhmm(r.hora), obligatoria: true, nota: String(r.nota || ''),
      de_su_parte: Number(r.de_su_parte || 0) === 1 };
    const a = ausencias.find((x) => x.k === k && x.desde <= fecha && fecha <= x.hasta);
    if (a) return { ...base, estado: 'ausente', tiene: a.tipo.charAt(0).toUpperCase() + a.tipo.slice(1) };
    const suyos = turnos.filter((h) => h.fecha === fecha && norm(h.empleado) === k);
    if (!suyos.length) return { ...base, estado: 'cumplida', tiene: 'Libre' };
    const rompe = suyos.some((h) => incumpleRestriccion({ tipo: String(r.tipo), hora: r.hora }, h));
    return { ...base, estado: rompe ? 'no_cumplida' : 'cumplida', tiene: suyos.map(horaTxt).join(' y ') };
  });
}

// ── Festivos, vísperas y días especiales ─────────────────────────────────────────────────────
// La misma regla que el motor (motor/src/horarios/calendario.py, plantilla_del_dia): no se trabaja el
// fin de semana ni un festivo «fuerte» del local. Si hoy se trabaja y mañana no → como un viernes; si
// hoy no y mañana tampoco → como un sábado; si hoy no y mañana sí → como un domingo. Un día especial
// manda sobre eso. Así el calendario enseña cómo lo va a cubrir el generador (Coran, 9 dic 2026).
const LETRAS = 'LMXJVSD';
const COMO = { L: 'un lunes', M: 'un martes', X: 'un miércoles', J: 'un jueves', V: 'un viernes', S: 'un sábado', D: 'un domingo' };
const diaDeLaSemana = (fecha) => (new Date(`${fecha}T12:00:00Z`).getUTCDay() + 6) % 7;   // 0 = lunes
const delCentro = (centros, centro) => {
  const lista = String(centros || '').split(',').map(norm).filter(Boolean);
  return !lista.length || lista.includes(norm(centro));
};
/** Franja del motor (medias horas desde las 7:30) → «HH:MM». */
const horaDeFranja = (s) => {
  const m = 7 * 60 + 30 + 30 * Number(s);
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

async function filasSeguras(db, sql, args) {
  try { return (await db.execute({ sql, args })).rows; } catch { return []; }   // tabla aún sin crear
}

/**
 * Cómo es cada día de la semana para este local: { fecha, clase ('festivo' | 'vispera' | 'especial' | ''),
 * texto, detalle, como (letra de la plantilla que usa el generador) }.
 */
export async function tiposDeDia(db, centro, lunes) {
  const domingo = sumarDias(lunes, 6);
  const festivos = (await filasSeguras(db, 'SELECT * FROM horario_festivos WHERE fecha >= ? AND fecha <= ?', [lunes, sumarDias(domingo, 1)]))
    .filter((f) => delCentro(f.centros, centro));
  const especiales = await filasSeguras(db, 'SELECT * FROM horario_especiales WHERE fecha >= ? AND fecha <= ?', [lunes, domingo]);
  const fuerte = (f) => norm(f?.modo || 'fuerte') !== 'normal';
  const festivoDe = (fecha) => festivos.find((f) => f.fecha === fecha);
  const noSeTrabaja = (fecha) => diaDeLaSemana(fecha) >= 5 || (festivoDe(fecha) && fuerte(festivoDe(fecha)));

  return Array.from({ length: 7 }, (_, i) => {
    const fecha = sumarDias(lunes, i);
    const manana = sumarDias(fecha, 1);
    const hoyLibre = noSeTrabaja(fecha);
    const mananaLibre = noSeTrabaja(manana);
    const propia = !hoyLibre ? (mananaLibre ? 'V' : LETRAS[diaDeLaSemana(fecha)]) : (mananaLibre ? 'S' : 'D');
    const esp = especiales.find((e) => e.fecha === fecha);
    const como = (esp?.plantilla && LETRAS.includes(esp.plantilla)) ? esp.plantilla : propia;

    const hoy = festivoDe(fecha);
    const sig = festivoDe(manana);
    let clase = '';
    let texto = '';
    if (hoy) {
      clase = 'festivo';
      texto = `Festivo · ${hoy.nombre || 'sin nombre'}`;
    } else if (sig && fuerte(sig)) {
      clase = 'vispera';
      texto = `Víspera de ${sig.nombre || 'festivo'}`;
    } else if (esp) {
      clase = 'especial';
      texto = `Día especial${esp.notas ? ` · ${esp.notas}` : ''}`;
    }
    const partes = [];
    if (hoy && !fuerte(hoy) && !esp?.plantilla) partes.push('como un día normal');
    else if (hoy || (sig && fuerte(sig)) || esp?.plantilla || como !== LETRAS[diaDeLaSemana(fecha)]) partes.push(`como ${COMO[como]}`);
    let refuerzos = [];
    try { refuerzos = JSON.parse(esp?.refuerzos || '[]'); } catch { refuerzos = []; }
    for (const r of refuerzos) {
      partes.push(`+${r.personas} en ${r.area} de ${horaDeFranja(r.desde)} a ${horaDeFranja(r.hasta)}`);
    }
    if (!clase && partes.length) { clase = 'especial'; texto = 'Día especial'; }
    return { fecha, clase, texto, detalle: partes.join(' · '), como };
  });
}

export async function cuadranteSemana(db, { centro, lunes, soloValidado = false, conPeticiones = false }) {
  const domingo = sumarDias(lunes, 6);
  const turnos = (await db.execute({
    sql: `SELECT empleado, fecha, hora_entrada, hora_salida, estado, rol_primera, hora_cambio, rol_segunda, hora_descanso
          FROM horarios WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha <= ?
          ORDER BY fecha, hora_entrada`,
    args: [centro, lunes, domingo],
  })).rows.filter((h) => norm(h.estado) !== 'rechazado');
  const equipo = (await db.execute({
    sql: `SELECT empleado, alta, baja FROM horario_fichas
          WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND activo = 1 ORDER BY rowid`,
    args: [centro],
  })).rows;
  const ausencias = (await db.execute({
    sql: "SELECT empleado, desde, hasta, tipo FROM horario_ausencias WHERE desde <= ? AND (hasta = '' OR hasta >= ?)",
    args: [domingo, lunes],
  })).rows.map((a) => ({ k: norm(a.empleado), desde: a.desde, hasta: a.hasta || HASTA_ABIERTA, tipo: norm(a.tipo) || 'ausencia' }));
  const huecos = (await db.execute({
    sql: `SELECT fecha, area, inicio, fin, quien FROM horario_huecos
          WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha <= ?`,
    args: [centro, lunes, domingo],
  })).rows.sort((a, b) => (ORDEN_AREA[norm(a.area)] ?? 9) - (ORDEN_AREA[norm(b.area)] ?? 9)
    || minutos(a.inicio) - minutos(b.inicio));
  const { publicado, pendientes } = await semanaPublicada(db, { centro, lunes });
  const tipos = await tiposDeDia(db, centro, lunes);

  const dias = [];
  for (let i = 0; i < 7; i++) {
    const fecha = sumarDias(lunes, i);
    const delDia = turnos.filter((h) => h.fecha === fecha);
    const porPersona = new Map();
    for (const h of delDia) {
      const k = norm(h.empleado);
      if (!porPersona.has(k)) porPersona.set(k, { nombre: String(h.empleado).trim(), turnos: [] });
      porPersona.get(k).turnos.push(h);
    }
    const ausente = (k) => ausencias.find((a) => a.k === k && a.desde <= fecha && fecha <= a.hasta);
    const fila = (nombre) => {
      const k = norm(nombre);
      const a = ausente(k);
      if (a) return { empleado: nombre, tipo: 'ausencia', ausencia: a.tipo, tramos: [], descanso: '', horas: 0, pendiente: false };
      const p = porPersona.get(k);
      if (!p) return { empleado: nombre, tipo: 'libre', tramos: [], descanso: '', horas: 0, pendiente: false };
      // El equipo solo ve lo validado; si ese día tiene un cambio sin validar, «en revisión».
      const vistos = soloValidado ? p.turnos.filter((h) => norm(h.estado) === 'validado') : p.turnos;
      if (!vistos.length) return { empleado: p.nombre, tipo: 'revision', tramos: [], descanso: '', horas: 0, pendiente: true };
      const min = vistos.reduce((n, h) => n + duracion(h.hora_entrada, h.hora_salida), 0);
      return {
        empleado: p.nombre, tipo: 'turno',
        tramos: vistos.flatMap(tramosDe),
        descanso: hhmm(vistos.find((h) => h.hora_descanso)?.hora_descanso || ''),
        horas: Math.round((min / 60) * 100) / 100,
        pendiente: vistos.some((h) => norm(h.estado) !== 'validado'),
      };
    };
    const filas = [];
    const vistos = new Set();
    for (const e of equipo) {
      if ((e.alta && e.alta > fecha) || (e.baja && e.baja < fecha)) continue;
      filas.push(fila(String(e.empleado).trim()));
      vistos.add(norm(e.empleado));
    }
    // Quien trabaja ese día sin ser del equipo (extras), detrás, por orden de entrada.
    for (const [k, p] of porPersona) if (!vistos.has(k)) { filas.push(fila(p.nombre)); vistos.add(k); }
    // Turnos para extras: «EXTRA n» si nadie los cubre todavía.
    let n = 0;
    for (const h of huecos.filter((x) => x.fecha === fecha)) {
      const quien = String(h.quien || '').trim();
      if (quien && vistos.has(norm(quien))) continue;     // ya sale con su turno
      filas.push({
        empleado: quien || `EXTRA ${++n}`, tipo: 'turno', hueco: true, por_cubrir: !quien, area: norm(h.area),
        tramos: [{ desde: hhmm(h.inicio), hasta: hhmm(h.fin), rol: 'extra' }], descanso: '',
        horas: Math.round((duracion(h.inicio, h.fin) / 60) * 100) / 100, pendiente: false,
      });
    }
    const t = tipos[i];
    dias.push({ fecha, nombre: DIAS[i], filas, marca: t.clase ? { clase: t.clase, texto: t.texto, detalle: t.detalle } : null });
  }
  const salida = { centro, lunes, domingo, publicado, pendientes, dias };
  if (conPeticiones) {
    const peticiones = (await db.execute({
      sql: `SELECT empleado, fecha, tipo, lunes FROM horario_peticiones
            WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha <= ?`,
      args: [centro, lunes, domingo],
    })).rows;
    const restricciones = (await db.execute({
      sql: `SELECT empleado, fecha, tipo, hora, nota, de_su_parte FROM horario_restricciones
            WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha <= ?`,
      args: [centro, lunes, domingo],
    })).rows;
    salida.peticiones = [...peticionesConEstado(peticiones, turnos, ausencias),
      ...restriccionesConEstado(restricciones, turnos, ausencias, lunes)].sort(porEstado);
  }
  return salida;
}
