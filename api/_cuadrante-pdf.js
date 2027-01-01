/**
 * El cuadrante de la semana en PDF (A4 apaisado, una hoja), con el estilo del Excel de Albert.
 *
 * Lo genera el servidor porque imprimir desde la app instalada en el móvil (window.print en
 * una web de pantalla de inicio) no siempre funciona: así el PDF sale igual en cualquier sitio
 * y en el móvil se puede compartir, guardar o imprimir desde el menú del sistema.
 */
export const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MEDIAS = 42;                   // de 7:00 a 4:00 en medias horas
const COLOR = {
  sala: 'fff056', cocina: '00a1fe', extra: 'ff42a1', libre: '919191', vacaciones: '88f94e', baja: 'ee2a1b',
  barra: 'c084fc', limpieza: '5eead4', encargado: 'fff056', mixto: 'a78bfa', revision: 'fef3c7', cabecera: 'd9d9d9',
};

const op = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); let x = h * 60 + m; if (x < 7 * 60) x += 24 * 60; return x - 7 * 60; };
// Helvetica (WinAnsi) no tiene todas las letras: lo que no pueda escribir, fuera, para que el PDF no falle.
export const limpio = (s) => String(s ?? '').normalize('NFC').replace(/[^\x20-\x7E -ÿ–—]/g, '').trim();
const horas = (n) => (n ? String(Math.round(n * 100) / 100).replace('.', ',') : '');

function celdas(f) {
  const out = Array(MEDIAS).fill(null);
  if (f.tipo === 'libre') return out.fill(COLOR.libre);
  for (const t of f.tramos || []) {
    const a = op(t.desde);
    let b = op(t.hasta);
    if (b <= a) b += 24 * 60;
    for (let i = 0; i < MEDIAS; i++) {
      const c = i * 30 + 15;
      if (c >= a && c < b) out[i] = f.hueco ? COLOR.extra : (COLOR[t.rol] || COLOR.sala);
    }
  }
  if (f.descanso) {
    const i = Math.floor(op(f.descanso) / 30);
    if (i >= 0 && i < MEDIAS && out[i]) out[i] = COLOR.libre;
  }
  return out;
}

/** Texto, cajas y líneas con la y contada desde arriba. También lo usa el calendario de vacaciones (api/_vacaciones-pdf.js). */
export function lienzo({ page, normal, rgb, alto }) {
  const hex = (h) => rgb(parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255);
  const texto = (s, x, yTop, size, { font = normal, color = '111111', ancho = null, centro = false } = {}) => {
    let t = limpio(s);
    if (ancho) while (t && font.widthOfTextAtSize(t, size) > ancho) t = t.slice(0, -1);
    const w = font.widthOfTextAtSize(t, size);
    page.drawText(t, { x: centro && ancho ? x + (ancho - w) / 2 : x, y: alto - yTop - size, size, font, color: hex(color) });
  };
  const caja = (x, yTop, w, h, color, borde = null) => page.drawRectangle({
    x, y: alto - yTop - h, width: w, height: h, color: color ? hex(color) : undefined,
    borderColor: borde ? hex(borde) : undefined, borderWidth: borde ? 0.4 : 0,
  });
  const linea = (x1, y1, x2, y2, color = 'c9c9c9', grosor = 0.3) => page.drawLine({
    start: { x: x1, y: alto - y1 }, end: { x: x2, y: alto - y2 }, thickness: grosor, color: hex(color),
  });
  return { texto, caja, linea };
}

export async function pdfCuadrante(c, { gerencia = false } = {}) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.setTitle(limpio(`Cuadrante ${c.centro} ${c.lunes}`));
  const page = doc.addPage([842, 595]);
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const negrita = await doc.embedFont(StandardFonts.HelveticaBold);
  const { texto, caja, linea } = lienzo({ page, normal, rgb, alto: 595 });

  // Cabecera
  const [y, m, d] = c.lunes.split('-').map(Number);
  const fin = new Date(Date.UTC(y, m - 1, d + 6));
  texto(`Cuadrante · ${c.centro}`, 18, 16, 13, { font: negrita });
  const estado = !c.publicado ? '  ·  PROPUESTA SIN VALIDAR' : (c.pendientes && gerencia ? `  ·  ${c.pendientes} sin validar` : '');
  texto(`Semana del ${d} de ${MESES[m - 1]} al ${fin.getUTCDate()} de ${MESES[fin.getUTCMonth()]} de ${fin.getUTCFullYear()}${estado}`, 18, 33, 8.5, { color: '555555' });
  let lx = 470;
  for (const [nombre, col] of [['Sala', COLOR.sala], ['Cocina', COLOR.cocina], ['Extra / sin cubrir', COLOR.extra], ['Libre', COLOR.libre], ['Vacaciones', COLOR.vacaciones], ['Baja', COLOR.baja]]) {
    caja(lx, 21, 10, 7, col, '999999');
    texto(nombre, lx + 13, 21, 7);
    lx += 16 + normal.widthOfTextAtSize(nombre, 7) + 10;
  }

  // Siete bloques: dos columnas, cuatro filas
  const margen = 18, hueco = 14, arriba = 52;
  const anchoB = (842 - margen * 2 - hueco) / 2;
  const altoB = (595 - arriba - margen - 3 * 8) / 4;
  const colNombre = 56, colTotal = 18;
  const anchoCelda = (anchoB - colNombre - colTotal) / MEDIAS;
  c.dias.forEach((dia, i) => {
    const x0 = margen + (i % 2) * (anchoB + hueco);
    const y0 = arriba + Math.floor(i / 2) * (altoB + 8);
    const filas = dia.filas;
    const [, mm, dd] = dia.fecha.split('-').map(Number);
    const marca = dia.marca ? `  ·  ${dia.marca.texto}${dia.marca.detalle ? ` (${dia.marca.detalle})` : ''}` : '';
    texto(`${dia.nombre}${marca}`, x0, y0, 7.5, { font: negrita, ancho: anchoB, centro: true, color: dia.marca?.clase === 'festivo' ? 'b91c1c' : dia.marca ? '92400e' : '111111' });
    // Fila de horas, con la fecha en rojo a la izquierda (como en el Excel)
    const yH = y0 + 10;
    caja(x0, yH, anchoB, 8, COLOR.cabecera);
    texto(`${dd}/${mm}`, x0 + 2, yH + 1.2, 6, { font: negrita, color: 'e11d1d' });
    for (let h = 0; h < 21; h++) texto(String((7 + h) % 24), x0 + colNombre + h * 2 * anchoCelda, yH + 1.6, 5, { ancho: 2 * anchoCelda, centro: true });
    const alto = Math.max(4, Math.min(9, (altoB - 18) / Math.max(1, filas.length)));
    const tam = Math.min(5.6, alto * 0.72);
    // Rejilla primero (una línea por hora): las barras van encima, como en el Excel.
    const yFin = yH + 8 + filas.length * alto;
    for (let h = 0; h <= 21; h++) linea(x0 + colNombre + h * 2 * anchoCelda, yH, x0 + colNombre + h * 2 * anchoCelda, yFin);
    filas.forEach((f, r) => {
      const yF = yH + 8 + r * alto;
      const porCubrir = f.por_cubrir;
      caja(x0, yF, colNombre, alto, porCubrir ? 'fde2ef' : COLOR.cabecera);
      texto(String(f.empleado).toUpperCase(), x0 + 1.5, yF + (alto - tam) / 2, tam, { font: negrita, ancho: colNombre - 3, color: porCubrir ? 'be185d' : '111111' });
      const xC = x0 + colNombre;
      const banda = (color, etiqueta, colorTexto = '111111') => {
        caja(xC, yF, anchoCelda * MEDIAS, alto, color);
        texto(etiqueta, xC, yF + (alto - tam) / 2, tam, { font: negrita, ancho: anchoCelda * MEDIAS, centro: true, color: colorTexto });
      };
      if (f.tipo === 'ausencia') banda(f.ausencia === 'baja' ? COLOR.baja : COLOR.vacaciones, (f.ausencia === 'baja' ? 'BAJA' : String(f.ausencia).toUpperCase()).split('').join(' '));
      else if (f.tipo === 'revision') banda(COLOR.revision, 'CAMBIO EN REVISIÓN', '92400e');
      else {
        // Tramos seguidos del mismo color, de una pieza
        const cs = celdas(f);
        for (let a = 0; a < MEDIAS;) {
          if (!cs[a]) { a++; continue; }
          let b = a;
          while (b + 1 < MEDIAS && cs[b + 1] === cs[a]) b++;
          caja(xC + a * anchoCelda, yF, (b - a + 1) * anchoCelda, alto, cs[a]);
          a = b + 1;
        }
        if (f.hueco) {
          const a = cs.findIndex(Boolean);
          let b = a;
          while (b + 1 < MEDIAS && cs[b + 1]) b++;
          if (a >= 0) texto(String(f.area || '').toUpperCase(), xC + a * anchoCelda, yF + (alto - tam) / 2, tam, { font: negrita, ancho: (b - a + 1) * anchoCelda, centro: true });
        }
      }
      texto(horas(f.horas), x0 + anchoB - colTotal, yF + (alto - tam) / 2, tam, { font: negrita, ancho: colTotal, centro: true });
      linea(x0, yF + alto, x0 + anchoB, yF + alto);
    });
    // Columna de totales y marco
    linea(x0 + anchoB - colTotal, yH, x0 + anchoB - colTotal, yFin, '111111', 0.6);
    caja(x0, yH, anchoB, yFin - yH, null, '666666');
  });
  return doc.save();
}
