/**
 * El calendario de vacaciones del año en PDF (A4 apaisado): dos hojas con los doce meses y la lista de
 * fechas de cada uno. Lo pidió Coran (1 ene 2027) para tenerlo fuera de la app.
 *
 * Está pensado para colgarlo o pasarlo al equipo: solo salen vacaciones y días de compensación ya
 * aprobados. Las bajas no salen: son datos de salud.
 */
import { lienzo, limpio, MESES } from './_cuadrante-pdf.js';
import { ausenciaPorDia, lunesDeFecha } from './_horas-ausencia.js';

const COLOR = { vacaciones: '059669', compensacion: '2563eb' };
const LETRA = { vacaciones: 'V', compensacion: 'C' };
const [W, H, M] = [842, 595, 22];
const norm = (s) => String(s || '').trim().toLowerCase();
const sumar = (f, n) => new Date(Date.parse(`${f}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const partes = (f) => f.split('-').map(Number);
const larga = (f) => { const [y, m, d] = partes(f); return `${d} de ${MESES[m - 1]} de ${y}`; };
const mayuscula = (s) => s[0].toUpperCase() + s.slice(1);

/** «13 – 26 dic», «28 jun – 11 jul», «24 dic». El año, solo si se sale del que se pide. */
function tramoTexto({ desde, hasta }, anio) {
  const trozo = (f, conMes) => { const [y, m, d] = partes(f); return `${d}${conMes ? ` ${MESES[m - 1].slice(0, 3)}` : ''}${y === anio ? '' : ` ${y}`}`; };
  if (desde === hasta) return trozo(desde, true);
  return `${trozo(desde, desde.slice(0, 7) !== hasta.slice(0, 7))} – ${trozo(hasta, true)}`;
}

/**
 * Lo que se pinta de cada persona: Map día → tipo, sus tramos seguidos y los días que son de ese año.
 * Con el mismo criterio que el saldo: el día que está de baja no gasta vacaciones.
 * `activos`: los nombres del equipo de ahora. Quien ya no está (o una cuenta de prueba) solo sale si tiene
 * días ese año. Sin nadie con ficha en el local, salen todos.
 */
export function diasDelEquipo({ anio, personas, ausencias }, activos = []) {
  const deAhora = new Set(activos.map(norm));
  const [ini, fin] = [`${anio}-01-01`, `${anio}-12-31`];
  return personas.map(({ nombre }) => {
    const suyas = ausencias.filter((a) => norm(a.empleado) === norm(nombre));
    // Con un margen: unas vacaciones que cruzan el año se escriben enteras.
    const dias = new Map([...ausenciaPorDia(suyas, lunesDeFecha(sumar(ini, -42)), sumar(fin, 42))]
      .filter(([, a]) => LETRA[a.tipo]).map(([f, a]) => [f, a.tipo]));
    const tramos = [];
    for (const [f, tipo] of dias) {
      const ultimo = tramos.at(-1);
      if (ultimo?.tipo === tipo && sumar(ultimo.hasta, 1) === f) ultimo.hasta = f;
      else tramos.push({ tipo, desde: f, hasta: f });
    }
    const delAnio = [...dias].filter(([f]) => f >= ini && f <= fin);
    return {
      nombre, dias, tramos: tramos.filter((t) => t.desde <= fin && t.hasta >= ini),
      vacaciones: delAnio.filter(([, t]) => t === 'vacaciones').length,
      compensacion: delAnio.filter(([, t]) => t === 'compensacion').length,
    };
  }).filter((p) => !deAhora.size || deAhora.has(norm(p.nombre)) || p.tramos.length);
}

/** `datos`: lo que devuelve saldosDelAnio (api/_vacaciones.js). `activos`, como en diasDelEquipo. */
export async function pdfVacaciones(datos, activos = []) {
  const { anio, centro, hoy, festivos } = datos;
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.setTitle(limpio(`Vacaciones ${anio} ${centro}`));
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const negrita = await doc.embedFont(StandardFonts.HelveticaBold);
  const equipo = diasDelEquipo(datos, activos);
  const esFestivo = new Map(festivos.map((f) => [f.fecha, f.nombre]));
  const cuantos = (f) => equipo.filter((p) => p.dias.has(f)).length;
  const hayCoincidencias = [...new Set(equipo.flatMap((p) => [...p.dias.keys()]))].some((f) => f.startsWith(`${anio}-`) && cuantos(f) > 1);

  const hojas = [];
  const nuevaHoja = (subtitulo) => {
    const l = lienzo({ page: doc.addPage([W, H]), normal, rgb, alto: H });
    hojas.push(l);
    l.texto(`Vacaciones ${anio} · ${centro}`, M, 18, 15, { font: negrita });
    l.texto(`${subtitulo}  ·  Solo lo ya aprobado, a ${larga(hoy)}`, M, 38, 8.5, { color: '555555' });
    return l;
  };

  // ── Los doce meses, seis por hoja ──
  const [cols, filasHoja, hueco, arriba, abajo] = [2, 3, 18, 58, 24];
  const anchoB = (W - M * 2 - hueco) / cols;
  const altoB = (H - arriba - abajo - (filasHoja - 1) * 10) / filasHoja;
  const colNombre = 62;
  const anchoDia = (anchoB - colNombre) / 31;
  const alto = Math.max(4, Math.min(12, (altoB - 32) / Math.max(1, equipo.length)));
  const tam = Math.min(7.5, alto * 0.72);
  for (const [primero, subtitulo] of [[0, 'De enero a junio'], [6, 'De julio a diciembre']]) {
    const { texto, caja, linea } = nuevaHoja(subtitulo);
    let lx = 540;
    for (const [nombre, color] of [['Vacaciones', COLOR.vacaciones], ['Compensación', COLOR.compensacion], ...(hayCoincidencias ? [['Coinciden', 'fde68a']] : [])]) {
      caja(lx, 21, 10, 8, color);
      texto(nombre, lx + 14, 21, 7.5);
      lx += 14 + normal.widthOfTextAtSize(nombre, 7.5) + 12;
    }
    texto('Festivo', lx, 21, 7.5, { color: 'b91c1c', font: negrita });
    for (let i = 0; i < 6; i++) {
      const mes = primero + i;
      const x0 = M + (i % cols) * (anchoB + hueco);
      const y0 = arriba + Math.floor(i / cols) * (altoB + 10);
      const dias = new Date(Date.UTC(anio, mes + 1, 0)).getUTCDate();
      const fecha = (d) => `${anio}-${String(mes + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      texto(mayuscula(MESES[mes]), x0, y0, 10, { font: negrita });
      const marcados = festivos.filter((f) => f.fecha.startsWith(fecha(1).slice(0, 7))).map((f) => `${Number(f.fecha.slice(8))} ${f.nombre}`).join(' · ');
      texto(marcados, x0 + colNombre, y0 + 2.5, 6.5, { color: 'b91c1c', ancho: anchoB - colNombre });
      const yC = y0 + 15;
      const yF = yC + 17;
      for (let d = 1; d <= dias; d++) {
        const f = fecha(d);
        const x = x0 + colNombre + (d - 1) * anchoDia;
        const semana = new Date(`${f}T00:00:00Z`).getUTCDay();
        if (semana === 0 || semana === 6) caja(x, yC, anchoDia, 17 + equipo.length * alto, 'eef0f3');
        if (cuantos(f) > 1) caja(x, yC, anchoDia, 17, 'fde68a');
        const o = { ancho: anchoDia, centro: true, color: esFestivo.has(f) ? 'b91c1c' : '555555' };
        texto('DLMXJVS'[semana], x, yC + 1.5, 6, o);
        texto(String(d), x, yC + 8.5, 6.5, { ...o, font: esFestivo.has(f) ? negrita : normal });
      }
      equipo.forEach((p, r) => {
        const y = yF + r * alto;
        texto(p.nombre, x0, y + (alto - tam) / 2, tam, { font: negrita, ancho: colNombre - 4 });
        for (let d = 1; d <= dias; d++) {
          const tipo = p.dias.get(fecha(d));
          if (!tipo) continue;
          const x = x0 + colNombre + (d - 1) * anchoDia;
          caja(x + 0.4, y + 0.6, anchoDia - 0.8, alto - 1.2, COLOR[tipo]);
          // La letra, además del color: se entiende también impreso en blanco y negro.
          texto(LETRA[tipo], x, y + (alto - tam) / 2, tam, { font: negrita, color: 'ffffff', ancho: anchoDia, centro: true });
        }
        linea(x0, y + alto, x0 + colNombre + dias * anchoDia, y + alto, 'd9dce1');
      });
      linea(x0, yF, x0 + colNombre + dias * anchoDia, yF, '9ca3af', 0.5);
    }
  }

  // ── Las fechas de cada uno ──
  const [xFechas, xDias] = [M + 110, W - M - 130];
  let hoja;
  let y;
  const hojaDeLista = () => { hoja = nuevaHoja('Fechas de cada uno'); y = 64; };
  hojaDeLista();
  for (const p of equipo) {
    const lineas = [];
    for (const tipo of ['vacaciones', 'compensacion']) {
      const prefijo = tipo === 'compensacion' ? 'Compensación: ' : '';
      let actual = '';
      for (const t of p.tramos.filter((x) => x.tipo === tipo).map((x) => tramoTexto(x, anio))) {
        const junto = actual ? `${actual}  ·  ${t}` : `${prefijo}${t}`;
        if (actual && normal.widthOfTextAtSize(limpio(junto), 10) > xDias - xFechas - 12) { lineas.push([tipo, actual]); actual = t; } else actual = junto;
      }
      if (actual) lineas.push([tipo, actual]);
    }
    if (!lineas.length) lineas.push(['nada', 'Nada aprobado todavía']);
    const altoP = lineas.length * 15 + 12;
    if (y + altoP > H - abajo) hojaDeLista();
    hoja.texto(p.nombre, M, y + 6, 10.5, { font: negrita, ancho: 104 });
    lineas.forEach(([tipo, t], i) => hoja.texto(t, xFechas, y + 6 + i * 15, 10, { color: { compensacion: '1d4ed8', nada: '6b7280' }[tipo] || '111111' }));
    const d = (n) => `${n} ${n === 1 ? 'día' : 'días'}`;
    hoja.texto([p.vacaciones ? d(p.vacaciones) : '', p.compensacion ? `${p.compensacion} de compensación` : ''].filter(Boolean).join(' + '), xDias, y + 6, 9.5, { color: '555555', ancho: 130 });
    hoja.linea(M, y + altoP, W - M, y + altoP, 'd9dce1');
    y += altoP;
  }

  hojas.forEach((l, i) => l.texto(`${i + 1} de ${hojas.length}`, W - M - 30, H - 16, 7.5, { color: '6b7280' }));
  return doc.save();
}
