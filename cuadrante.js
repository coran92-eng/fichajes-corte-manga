/* Cuadrante de la semana con el estilo del Excel de Albert. Ver api/_cuadrante.js. */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// Los colores de la plantilla de Albert (los mismos que lee horario-xlsx.js).
const COLOR = {
    sala: '#fff056', cocina: '#00a1fe', extra: '#ff42a1', libre: '#919191', vacaciones: '#88f94e', baja: '#ee2a1b',
    barra: '#c084fc', limpieza: '#5eead4', encargado: '#fff056', mixto: '#a78bfa', ausencia: '#88f94e',
};
const NOMBRE = { sala: 'Sala', cocina: 'Cocina', extra: 'Extra', libre: 'Libre', vacaciones: 'Vacaciones', baja: 'Baja',
    barra: 'Barra', limpieza: 'Limpieza', encargado: 'Encargado', mixto: 'Mixto' };
const DESDE = 7 * 60;            // la rejilla empieza a las 7:00…
const MEDIAS = 42;               // …y llega a las 4:00: 21 horas en medias horas

const params = new URLSearchParams(location.search);
const esResponsable = !!(sessionStorage.getItem('adminToken') || sessionStorage.getItem('encargadoToken'));
const esGerencia = !!sessionStorage.getItem('adminToken');
const sesion = (() => { try { return JSON.parse(localStorage.getItem('sesionEmpleado') || 'null'); } catch { return null; } })();

const fechaISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function lunesDe(d) { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return fechaISO(x); }
let lunes = /^\d{4}-\d{2}-\d{2}$/.test(params.get('lunes') || '') ? lunesDe(new Date(`${params.get('lunes')}T12:00:00`)) : lunesDe(new Date());
let datos = null;
let vista = params.get('vista') === 'excel' ? 'excel' : 'dia';
let diaSel = /^[0-6]$/.test(params.get('dia') || '') ? Number(params.get('dia')) : null;
const SPAN = MEDIAS * 30;      // 21 horas, de 7:00 a 4:00, en minutos
const SUAVE = {
    sala: ['#FDE68A', '#78350F'], cocina: ['#BAE6FD', '#0C4A6E'], extra: ['#FBCFE8', '#831843'], barra: ['#E9D5FF', '#581C87'],
    limpieza: ['#CCFBF1', '#115E59'], encargado: ['#FDE68A', '#78350F'], mixto: ['#E9D5FF', '#581C87'],
};
const TIPO_PETICION = { libre: 'pidió librar', manana: 'pidió mañana', tarde: 'pidió tarde' };
// Restricciones de gerencia (obligatorias para el generador).
const quePeticion = (p) => p.obligatoria
    ? `🔒 <b>no puede ${p.tipo === 'no_dia' ? 'en todo el día' : `${p.tipo === 'no_desde' ? 'a partir de las' : 'antes de las'} ${esc(p.hora)}`}</b>${p.de_su_parte ? ' (lo pidió él: lo que falte, de su bolsa)' : ''}`
    : (TIPO_PETICION[p.tipo] || esc(p.tipo));
const RESULTADO = { no_cumplida: '✗ No se ha cumplido', cumplida: '✓ Cumplida', libra: 'Libra ese día', ausente: 'Ausente ese día' };

/** «02:30» → minutos desde las 7:00 de ese día (lo de antes de las 7 es de la madrugada siguiente). */
function op(hhmm) {
    const [h, m] = String(hhmm).split(':').map(Number);
    let x = h * 60 + m;
    if (x < DESDE) x += 24 * 60;
    return x - DESDE;
}

function semanaIso(l) {
    const jueves = new Date(`${l}T00:00:00Z`);
    jueves.setUTCDate(jueves.getUTCDate() - ((jueves.getUTCDay() + 6) % 7) + 3);
    const año = jueves.getUTCFullYear();
    const sem1 = new Date(Date.UTC(año, 0, 4));
    const n = 1 + Math.round(((jueves - sem1) / 86400000 - 3 + ((sem1.getUTCDay() + 6) % 7)) / 7);
    return `${año}-W${String(n).padStart(2, '0')}`;
}

const fechaCorta = (f) => { const [y, m, d] = f.split('-').map(Number); return `${d}/${m}/${y}`; };
const horas = (h) => (h ? String(Math.round(h * 100) / 100).replace('.', ',') : '');

function celdasDeFila(f) {
    const celdas = Array(MEDIAS).fill('');
    if (f.tipo === 'libre') return celdas.fill(COLOR.libre);
    for (const t of f.tramos) {
        let a = op(t.desde), b = op(t.hasta);
        if (b <= a) b += 24 * 60;
        for (let i = 0; i < MEDIAS; i++) {
            const centro = i * 30 + 15;
            if (centro >= a && centro < b) celdas[i] = COLOR[t.rol] || COLOR.sala;
        }
    }
    // El descanso, en gris dentro del turno (media hora), como en la plantilla.
    if (f.descanso) {
        const i = Math.floor(op(f.descanso) / 30);
        if (i >= 0 && i < MEDIAS && celdas[i]) celdas[i] = COLOR.libre;
    }
    return celdas;
}

function filaHtml(f) {
    const nombre = `<td class="nombre" title="${esc(f.empleado)}">${esc(f.empleado)}</td>`;
    if (f.tipo === 'ausencia') {
        const color = f.ausencia === 'baja' ? COLOR.baja : COLOR.vacaciones;
        const texto = (f.ausencia === 'baja' ? 'BAJA' : String(f.ausencia).toUpperCase()).split('').join(' ');
        return `<tr>${nombre}<td class="banda" colspan="${MEDIAS}" style="background:${color}">${esc(texto)}</td><td class="total"></td></tr>`;
    }
    if (f.hueco) return filaHueco(f, nombre);
    if (f.tipo === 'revision') return `<tr>${nombre}<td class="revision" colspan="${MEDIAS}">CAMBIO EN REVISIÓN</td><td class="total"></td></tr>`;
    // Barra continua, como en la plantilla: sin raya entre medias horas del mismo color.
    const cs = celdasDeFila(f);
    const celdas = cs.map((c, i) => {
        if (!c) return '<td></td>';
        const izq = cs[i - 1] === c ? `border-left-color:${c};` : '';
        const der = cs[i + 1] === c ? `border-right-color:${c};` : '';
        return `<td style="background:${c};${izq}${der}"></td>`;
    }).join('');
    return `<tr class="${f.pendiente ? 'pendiente' : ''}">${nombre}${celdas}<td class="total">${horas(f.horas)}</td></tr>`;
}

// Turno para extras: una barra rosa con el área dentro; «EXTRA n» resaltado si nadie lo cubre todavía.
function filaHueco(f, nombre) {
    const cs = celdasDeFila(f);
    const a = cs.findIndex(Boolean);
    if (a < 0) return `<tr>${nombre}${'<td></td>'.repeat(MEDIAS)}<td class="total">${horas(f.horas)}</td></tr>`;
    let b = a;
    while (b + 1 < MEDIAS && cs[b + 1]) b++;
    const celdaNombre = f.por_cubrir ? nombre.replace('<td class="nombre"', '<td class="nombre por-cubrir"') : nombre;
    return `<tr class="hueco">${celdaNombre}${'<td></td>'.repeat(a)}<td class="barra" colspan="${b - a + 1}" style="background:${COLOR.extra}">${esc((f.area || '').toUpperCase())}</td>${'<td></td>'.repeat(MEDIAS - b - 1)}<td class="total">${horas(f.horas)}</td></tr>`;
}

/** Festivo, víspera o día especial, con cómo lo cubre el generador («como un viernes», refuerzos). */
function marcaHtml(m) {
    if (!m) return '';
    return `<span class="marca ${esc(m.clase)}">${esc(m.texto)}${m.detalle ? ` <small>· ${esc(m.detalle)}</small>` : ''}</span>`;
}

function diaHtml(d) {
    const arriba = Array.from({ length: 21 }, (_, i) => `<th colspan="2">${(7 + i) % 24}</th>`).join('');
    const abajo = Array.from({ length: 21 }, (_, i) => `<th colspan="2">${(8 + i) % 24}</th>`).join('');
    const cols = `<col class="nombre">${'<col class="media">'.repeat(MEDIAS)}<col class="total">`;
    return `<section class="dia">
        <h3>${esc(d.nombre)}${marcaHtml(d.marca)}</h3>
        <div class="marco"><table class="rejilla"><colgroup>${cols}</colgroup>
            <thead><tr><th class="fecha" rowspan="2">${fechaCorta(d.fecha)}</th>${arriba}<th rowspan="2"></th></tr><tr>${abajo}</tr></thead>
            <tbody>${d.filas.map(filaHtml).join('')}</tbody>
            <tfoot><tr><td></td><td colspan="${MEDIAS}"></td><td></td></tr></tfoot>
        </table></div>
    </section>`;
}

// ── Vista por día: línea de tiempo por áreas (opción B) ──
const corta = (hhmm) => String(hhmm).replace(/^0(\d)/, '$1');
function rango(f) {
    const a = op(f.tramos[0].desde);
    let b = op(f.tramos[f.tramos.length - 1].hasta);
    if (b <= a) b += 24 * 60;
    return [a, Math.min(b, SPAN)];
}
const seccionDe = (f) => {
    if (f.por_cubrir) return f.area === 'cocina' ? 'cocina' : 'sala';
    const rol = f.tramos[0]?.rol;
    if (rol === 'extra') return 'extra';
    return ['cocina', 'limpieza'].includes(rol) ? 'cocina' : 'sala';
};

function barraHtml(f, ancho, ini, fin) {
    const [a, b] = rango(f);
    const tot = fin - ini;
    const left = ((a - ini) / tot) * 100, width = ((b - a) / tot) * 100;
    const hora = `${corta(f.tramos[0].desde)}–${corta(f.tramos[f.tramos.length - 1].hasta)}`;
    const nombre = f.por_cubrir ? 'Falta' : f.empleado;
    let fondo, color, borde = 'none';
    if (f.por_cubrir) { fondo = '#FFF0F7'; color = '#9D174D'; borde = '2px dashed #DB2777'; }
    else {
        const [c1, t1] = SUAVE[f.tramos[0].rol] || SUAVE.sala;
        color = t1; fondo = c1;
        if (f.tramos.length > 1) {
            const corte = ((op(f.tramos[1].desde) - a) / Math.max(1, b - a)) * 100;
            const c2 = (SUAVE[f.tramos[1].rol] || SUAVE.sala)[0];
            fondo = `linear-gradient(90deg, ${c1} 0, ${c1} ${corte}%, ${c2} ${corte}%, ${c2} 100%)`;
        }
    }
    const texto = `<b>${esc(nombre)}</b><span>${hora}</span>`;
    // Si el nombre no cabe en la barra, va al lado.
    const cabe = ((nombre.length + hora.length) * 7.4 + 26) <= (width / 100) * ancho;
    const barra = `<div class="barra-t" style="left:${left}%;width:${width}%;background:${fondo};color:${color};border:${borde}">${cabe ? texto : ''}</div>`;
    if (cabe) return `<div class="carril">${barra}</div>`;
    const fuera = left + width < 70
        ? `<div class="etiqueta-fuera" style="left:calc(${left + width}% + 6px);color:${color}">${texto}</div>`
        : `<div class="etiqueta-fuera" style="right:calc(${100 - left}% + 6px);color:${color}">${texto}</div>`;
    return `<div class="carril">${barra}${fuera}</div>`;
}

function coberturaHtml(filas, tintes, ini, fin) {
    return `<div class="cobertura">${Array.from({ length: (fin - ini) / 60 }, (_, i) => {
        const t = ini + i * 60 + 30;
        const n = filas.filter((f) => !f.por_cubrir && rango(f)[0] <= t && t < rango(f)[1]).length;
        const bg = n ? tintes[Math.min(n, 3) - 1] : '#F9FAFB';
        return `<span style="background:${bg};color:${n >= 3 ? '#fff' : n ? '#1f2937' : '#9ca3af'}">${n || '·'}</span>`;
    }).join('')}</div>`;
}

// Franjas del día (minutos desde las 7:00): mañana hasta las 15, tarde hasta las 20, noche hasta las 4.
const ZONAS = [['Mañana', 0, 480, '#FEF3C7', '#92400E', '#FFFBEB'], ['Tarde', 480, 780, '#F3F4F6', '#374151', '#FFFFFF'], ['Noche', 780, SPAN, '#E0E7FF', '#3730A3', '#F5F7FF']];

function lineaHtml(dia) {
    const conTurno = dia.filas.filter((f) => f.tipo === 'turno' && f.tramos.length);
    // Solo las horas de ese día, de la primera entrada a la última salida (en el móvil cabe casi entera).
    const rs = conTurno.map(rango);
    const ini = rs.length ? Math.floor(Math.min(...rs.map((r) => r[0])) / 60) * 60 : 0;
    const fin = rs.length ? Math.min(SPAN, Math.ceil(Math.max(...rs.map((r) => r[1])) / 60) * 60) : SPAN;
    const nh = Math.max(1, (fin - ini) / 60);
    const disponible = $('linea').clientWidth || 720;
    const ancho = Math.max(nh * 21, disponible);
    const pct = (m) => ((Math.min(Math.max(m, ini), fin) - ini) / (fin - ini)) * 100;
    const zonas = ZONAS.filter(([, a, b]) => b > ini && a < fin);
    const zonasHtml = zonas.map(([t, a, b, bg, fg]) => `<div class="z" style="left:${pct(a)}%;width:${pct(b) - pct(a)}%;background:${bg};color:${fg}">${(pct(b) - pct(a)) * ancho / 100 > 46 ? t : ''}</div>`).join('');
    const tinte = zonas.map(([, a, b, , , suave]) => `${suave} ${pct(a)}%, ${suave} ${pct(b)}%`).join(', ');
    const fondoCarriles = `background-image: repeating-linear-gradient(90deg, #e5e7eb 0, #e5e7eb 1px, transparent 1px, transparent ${100 / nh}%), linear-gradient(90deg, ${tinte})`;
    const cadaDos = ancho / nh < 30;
    const por = { sala: [], cocina: [], extra: [] };
    for (const f of conTurno) por[seccionDe(f)].push(f);
    for (const k of Object.keys(por)) por[k].sort((x, y) => rango(x)[0] - rango(y)[0]);
    const nombres = (pred) => dia.filas.filter(pred).map((f) => esc(f.empleado));
    const libran = nombres((f) => f.tipo === 'libre');
    const ausentes = dia.filas.filter((f) => f.tipo === 'ausencia').map((f) => `${esc(f.empleado)} (${esc(f.ausencia)})`);
    const revision = nombres((f) => f.tipo === 'revision');
    const faltan = dia.filas.filter((f) => f.por_cubrir).length;
    const quien = [libran.length ? `Libran: <b>${libran.join(', ')}</b>` : '', ausentes.length ? `Fuera: <b>${ausentes.join(', ')}</b>` : '',
        revision.length ? `En revisión: <b>${revision.join(', ')}</b>` : '',
        faltan ? `<b style="color:#9d174d">${faltan} ${faltan === 1 ? 'turno' : 'turnos'} sin cubrir</b>` : ''].filter(Boolean).join(' · ');
    const area = (titulo, filas, punto, color, tintes) => (filas.length ? `<div class="area">
        <h4 style="color:${color}"><i style="background:${punto}"></i>${titulo}</h4>
        <div class="carriles" style="${fondoCarriles}">${filas.map((f) => barraHtml(f, ancho, ini, fin)).join('')}</div>
        ${tintes ? coberturaHtml(filas.concat(titulo === 'SALA' ? por.extra : []), tintes, ini, fin) : ''}</div>` : '');
    const horas = Array.from({ length: nh }, (_, i) => `<span>${cadaDos && i % 2 ? '' : `${(7 + ini / 60 + i) % 24}h`}</span>`).join('');
    const [y, m, d] = dia.fecha.split('-').map(Number);
    return `<div class="cab"><h2>${esc(dia.nombre)} ${d} de ${MESES[m - 1]}${marcaHtml(dia.marca)}</h2><span class="quien">${quien}</span></div>
        ${conTurno.length ? `<div class="marco-linea"><div class="pista" style="min-width:${Math.round(nh * 21)}px">
            <div class="zonas">${zonasHtml}<div class="horas">${horas}</div></div>
            ${area('SALA', por.sala, '#F59E0B', '#78350F', ['#FDE68A', '#FBBF24', '#B45309'])}
            ${area('COCINA', por.cocina, '#0EA5E9', '#0C4A6E', ['#BAE6FD', '#38BDF8', '#0369A1'])}
            ${area('EXTRAS', por.extra, '#EC4899', '#831843', null)}
            <div class="nota-cob">Debajo de sala y cocina, cuántas personas hay en cada hora (los extras cuentan en sala).</div>
        </div></div>` : '<div class="vacio">No hay turnos este día.</div>'}`;
}

function pintarDia() {
    if (!datos) return;
    $('tabs').innerHTML = datos.dias.map((dd, i) => {
        const [, , d] = dd.fecha.split('-').map(Number);
        const falta = dd.filas.some((f) => f.por_cubrir);
        const marca = dd.marca ? `<b class="m ${esc(dd.marca.clase)}" title="${esc(dd.marca.texto)}"></b>` : '';
        return `<button type="button" data-dia="${i}" class="${i === diaSel ? 'activa' : ''}">${esc(dd.nombre.slice(0, 3))} ${d}${falta ? '<i title="Turnos sin cubrir"></i>' : ''}${marca}</button>`;
    }).join('');
    $('linea').innerHTML = lineaHtml(datos.dias[diaSel]);
}

function pintarPeticiones(lista) {
    const caja = $('peticiones');
    if (!Array.isArray(lista)) { caja.style.display = 'none'; return; }
    caja.style.display = 'block';
    if (!lista.length) { caja.innerHTML = '<h2>Peticiones de la semana</h2><p class="resumen">Nadie ha hecho peticiones esta semana y no hay restricciones.</p>'; return; }
    const n = (e) => lista.filter((p) => p.estado === e).length;
    caja.innerHTML = `<h2>Peticiones de la semana</h2>
        <p class="resumen">${lista.length} ${lista.length === 1 ? 'petición' : 'peticiones'} · <b style="color:#166534">${n('cumplida')} cumplidas</b> · <b style="color:#991b1b">${n('no_cumplida')} sin cumplir</b>${n('libra') + n('ausente') ? ` · ${n('libra') + n('ausente')} sin turno ese día` : ''}</p>
        ${lista.map((p) => `<div class="pet"><span class="que"><b>${esc(p.empleado)}</b> · ${esc(p.dia)} · ${quePeticion(p)}
            → ${p.tiene === 'Libre' ? 'libra' : esc(p.tiene)}</span><span class="res ${p.estado}">${RESULTADO[p.estado] || esc(p.estado)}</span></div>`).join('')}
        <p class="nota-cob" style="margin-top:8px">Mañana = acaba como tarde a las 19:00. Tarde = empieza a las 15:30 o más tarde (lo mismo que usa el motor). 🔒 = restricción de gerencia: el generador la cumple siempre.</p>`;
}

function aplicarVista() {
    document.body.classList.toggle('vista-dia', vista === 'dia');
    document.body.classList.toggle('vista-excel', vista === 'excel');
    document.querySelectorAll('[data-vista]').forEach((b) => b.classList.toggle('activa', b.dataset.vista === vista));
    if (vista === 'dia') pintarDia();
}

function pintar(c) {
    const [y, m, d] = c.lunes.split('-').map(Number);
    const fin = new Date(y, m - 1, d + 6);
    $('titulo').textContent = `${c.centro} · semana del ${d} de ${MESES[m - 1]} al ${fin.getDate()} de ${MESES[fin.getMonth()]}`;
    $('estado').className = `chip ${c.publicado && !c.pendientes ? 'c-publicado' : 'c-propuesta'}`;
    $('estado').textContent = c.publicado
        ? (c.pendientes && esResponsable ? `Publicado · ${c.pendientes} sin validar` : 'Publicado')
        : (c.pendientes ? 'Propuesta sin validar' : 'Sin horario');
    const usados = new Set(['libre']);
    for (const dia of c.dias) for (const f of dia.filas) {
        if (f.tipo === 'ausencia') usados.add(f.ausencia === 'baja' ? 'baja' : 'vacaciones');
        for (const t of f.tramos) usados.add(t.rol);
    }
    const orden = ['sala', 'cocina', 'extra', 'barra', 'limpieza', 'encargado', 'mixto', 'libre', 'vacaciones', 'baja'];
    $('leyenda').innerHTML = orden.filter((k) => usados.has(k) || ['sala', 'cocina', 'extra'].includes(k))
        .map((k) => `<span><i style="background:${COLOR[k]}"></i>${NOMBRE[k]}</span>`).join('');
    const hay = c.dias.some((dd) => dd.filas.some((f) => f.tipo === 'turno'));
    $('dias').innerHTML = hay ? c.dias.map(diaHtml).join('') : '<div class="vacio">No hay horario para esta semana.</div>';
    const aviso = $('aviso');
    aviso.style.display = esResponsable && c.pendientes ? 'block' : 'none';
    aviso.textContent = c.publicado
        ? `Hay ${c.pendientes} ${c.pendientes === 1 ? 'turno cambiado' : 'turnos cambiados'} sin validar: el equipo ve esos días «en revisión» hasta que se validen.`
        : 'Es la propuesta: el equipo todavía no la ve. Los nombres con un punto tienen turnos sin validar.';
    const sinCubrir = c.dias.reduce((n, dd) => n + dd.filas.filter((f) => f.por_cubrir).length, 0);
    $('huecos').style.display = sinCubrir && esResponsable ? 'block' : 'none';
    $('huecos').textContent = `${sinCubrir} ${sinCubrir === 1 ? 'turno' : 'turnos'} sin cubrir esta semana (en rosa). Para poner quién lo cubre: Horarios automáticos → Ver la semana → Turnos para extras.`;
    $('acciones').innerHTML = (hay ? '<button class="gris" type="button" data-imprimir>PDF / Imprimir</button>' : '')
        + (esGerencia && c.pendientes ? ' <button class="verde" type="button" data-validar>Validar y publicar</button>' : '');
    if (diaSel === null) {
        const hoy = Math.round((Date.parse(`${fechaISO(new Date())}T00:00:00Z`) - Date.parse(`${c.lunes}T00:00:00Z`)) / 86400000);
        diaSel = hoy >= 0 && hoy <= 6 ? hoy : 0;
    }
    pintarPeticiones(c.peticiones);
    aplicarVista();
}

async function cargar() {
    const [y, m, d] = lunes.split('-').map(Number);
    const fin = new Date(y, m - 1, d + 6);
    $('semanaTexto').textContent = `${d}/${m} – ${fin.getDate()}/${fin.getMonth() + 1}`;
    const centro = $('selCentro').value;
    if (!centro) { $('dias').innerHTML = '<div class="vacio">No hay locales configurados.</div>'; return; }
    history.replaceState(null, '', `?${new URLSearchParams({ centro, lunes, vista, ...(diaSel !== null ? { dia: String(diaSel) } : {}) })}`);
    $('dias').innerHTML = '<div class="vacio">Cargando…</div>';
    $('linea').innerHTML = '<div class="vacio">Cargando…</div>';
    $('tabs').innerHTML = '';
    $('peticiones').style.display = 'none';
    let r;
    try { r = await fetch(`/api/horarios?${new URLSearchParams({ modulo: 'cuadrante', centro, lunes })}`, { cache: 'no-store' }); }
    catch { $('dias').innerHTML = '<div class="vacio">Sin conexión.</div>'; return; }
    const b = await r.json().catch(() => ({}));
    if (r.status === 401) { $('dias').innerHTML = $('linea').innerHTML = '<div class="vacio">Entra con tu PIN en la app para ver el horario.</div>'; return; }
    if (!r.ok) {
        $('titulo').textContent = '';
        $('estado').textContent = '';
        $('dias').innerHTML = $('linea').innerHTML = `<div class="vacio">${esc(b.error || 'No se ha podido cargar.')}</div>`;
        $('acciones').innerHTML = '';
        datos = null;
        return;
    }
    datos = b;
    pintar(b);
    descargarPdf();
}

// ── PDF: lo genera el servidor (imprimir desde la app instalada en el móvil no siempre funciona).
// Se prepara al cargar la semana para que, al pulsar, el móvil abra su menú de compartir al momento
// (Imprimir, Guardar en Archivos, WhatsApp…); en el ordenador se abre en otra pestaña.
let pdfListo = null;
const clavePdf = () => `${$('selCentro').value}|${lunes}`;
async function descargarPdf() {
    const clave = clavePdf();
    const [centro] = clave.split('|');
    try {
        const r = await fetch(`/api/horarios?${new URLSearchParams({ modulo: 'cuadrante', centro, lunes, formato: 'pdf' })}`, { cache: 'no-store' });
        if (!r.ok) return null;
        const file = new File([await r.blob()], `Cuadrante ${centro} ${lunes}.pdf`, { type: 'application/pdf' });
        pdfListo = { clave, file };
        return file;
    } catch { return null; }
}
async function compartirPdf(boton) {
    const texto = boton.textContent;
    let file = pdfListo?.clave === clavePdf() ? pdfListo.file : null;
    if (!file) {
        boton.disabled = true; boton.textContent = 'Preparando…';
        file = await descargarPdf();
        boton.disabled = false; boton.textContent = texto;
    }
    if (!file) return alert('No se ha podido preparar el PDF. Prueba otra vez.');
    const movil = matchMedia('(pointer: coarse)').matches;
    if (movil && navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: file.name }); return; }
        catch (e) {
            if (e?.name === 'AbortError') return;                       // lo ha cerrado quien lo usa
            if (e?.name === 'NotAllowedError') { boton.textContent = 'Listo: toca otra vez'; setTimeout(() => { boton.textContent = texto; }, 4000); return; }
        }
    }
    const url = URL.createObjectURL(file);
    const w = movil ? null : window.open(url, '_blank');
    if (!w) {
        const a = document.createElement('a');
        a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function cargarCentros() {
    let centros = [];
    if (esResponsable) {
        try { centros = (await (await fetch('/config.json')).json()).centros || []; } catch { /* sin config */ }
    } else if (sesion?.centro) {
        centros = [sesion.centro];
    }
    const guardado = params.get('centro') || localStorage.getItem('nominasCentro') || centros[0];
    $('selCentro').innerHTML = centros.map((c) => `<option ${c === guardado ? 'selected' : ''}>${esc(c)}</option>`).join('');
    $('selCentro').style.display = centros.length > 1 ? '' : 'none';
}

function moverSemana(n) {
    const [y, m, d] = lunes.split('-').map(Number);
    lunes = fechaISO(new Date(y, m - 1, d + 7 * n, 12));
    diaSel = 0;
    cargar();
}

document.querySelector('.vistas').addEventListener('click', (e) => {
    const b = e.target.closest('[data-vista]');
    if (!b) return;
    vista = b.dataset.vista;
    const q = new URLSearchParams(location.search); q.set('vista', vista); history.replaceState(null, '', `?${q}`);
    aplicarVista();
});
$('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-dia]');
    if (!b) return;
    diaSel = Number(b.dataset.dia);
    const q = new URLSearchParams(location.search); q.set('dia', String(diaSel)); history.replaceState(null, '', `?${q}`);
    pintarDia();
});
let tRedim = null;
window.addEventListener('resize', () => { clearTimeout(tRedim); tRedim = setTimeout(() => { if (vista === 'dia') pintarDia(); }, 150); });
window.addEventListener('beforeprint', () => document.body.classList.add('imprimiendo'));
if (!esResponsable) $('aMiSemana').style.display = 'inline-block';

$('acciones').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !datos) return;
    if (b.hasAttribute('data-imprimir')) return compartirPdf(b);
    if (b.hasAttribute('data-validar')) {
        if (!confirm(`¿Validar y publicar la semana del ${fechaCorta(datos.lunes)}? A cada uno le llegará su horario.`)) return;
        b.disabled = true;
        const publicar = async (confirmar) => {
            const r = await fetch('/api/horarios', {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ semana: semanaIso(datos.lunes), centro: datos.centro, estado: 'validado', confirmar }),
            }).catch(() => null);
            return [r, r ? await r.json().catch(() => ({})) : {}];
        };
        let [r, d] = await publicar(false);
        if (d.requiere_confirmacion) {
            const lista = d.incidencias.slice(0, 8).map((i) => `• ${i.texto}`).join('\n') + (d.incidencias.length > 8 ? `\n• y ${d.incidencias.length - 8} más` : '');
            if (!confirm(`Sin publicar todavía: hay reglas sin cumplir.\n\n${lista}\n\n¿Publicar igualmente? Queda apuntado quién lo confirma.`)) { b.disabled = false; return; }
            [r, d] = await publicar(true);
        }
        if (!r || !r.ok) alert(d.error || 'No se ha podido validar.');
        cargar();
    }
});
$('btnAntes').addEventListener('click', () => moverSemana(-1));
$('btnDespues').addEventListener('click', () => moverSemana(1));
$('selCentro').addEventListener('change', cargar);

cargarCentros().then(cargar);
