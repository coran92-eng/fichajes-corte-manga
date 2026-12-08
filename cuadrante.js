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

function diaHtml(d) {
    const arriba = Array.from({ length: 21 }, (_, i) => `<th colspan="2">${(7 + i) % 24}</th>`).join('');
    const abajo = Array.from({ length: 21 }, (_, i) => `<th colspan="2">${(8 + i) % 24}</th>`).join('');
    const cols = `<col class="nombre">${'<col class="media">'.repeat(MEDIAS)}<col class="total">`;
    return `<section class="dia">
        <h3>${esc(d.nombre)}</h3>
        <div class="marco"><table class="rejilla"><colgroup>${cols}</colgroup>
            <thead><tr><th class="fecha" rowspan="2">${fechaCorta(d.fecha)}</th>${arriba}<th rowspan="2"></th></tr><tr>${abajo}</tr></thead>
            <tbody>${d.filas.map(filaHtml).join('')}</tbody>
            <tfoot><tr><td></td><td colspan="${MEDIAS}"></td><td></td></tr></tfoot>
        </table></div>
    </section>`;
}

function pintar(c) {
    const [y, m, d] = c.lunes.split('-').map(Number);
    const fin = new Date(y, m - 1, d + 6);
    $('titulo').textContent = `${c.centro} · semana del ${d} de ${MESES[m - 1]} al ${fin.getDate()} de ${MESES[fin.getMonth()]}`;
    $('estado').className = `chip ${c.publicado ? 'c-publicado' : 'c-propuesta'}`;
    $('estado').textContent = c.publicado ? 'Publicado' : (c.pendientes ? 'Propuesta sin validar' : 'Sin horario');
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
    aviso.style.display = !c.publicado && c.pendientes ? 'block' : 'none';
    aviso.textContent = 'Es la propuesta: el equipo todavía no la ve. Los nombres con un punto tienen turnos sin validar.';
    const sinCubrir = c.dias.reduce((n, dd) => n + dd.filas.filter((f) => f.por_cubrir).length, 0);
    $('huecos').style.display = sinCubrir ? 'block' : 'none';
    $('huecos').textContent = `${sinCubrir} ${sinCubrir === 1 ? 'turno' : 'turnos'} sin cubrir esta semana (filas EXTRA en rosa). Para poner quién lo cubre: Horarios automáticos → Ver la semana → Turnos para extras.`;
    $('acciones').innerHTML = (hay ? '<button class="gris" type="button" data-imprimir>Imprimir / PDF</button>' : '')
        + (esGerencia && !c.publicado && c.pendientes ? ' <button class="verde" type="button" data-validar>Validar y publicar</button>' : '');
}

async function cargar() {
    const [y, m, d] = lunes.split('-').map(Number);
    const fin = new Date(y, m - 1, d + 6);
    $('semanaTexto').textContent = `${d}/${m} – ${fin.getDate()}/${fin.getMonth() + 1}`;
    const centro = $('selCentro').value;
    if (!centro) { $('dias').innerHTML = '<div class="vacio">No hay locales configurados.</div>'; return; }
    history.replaceState(null, '', `?${new URLSearchParams({ centro, lunes })}`);
    $('dias').innerHTML = '<div class="vacio">Cargando…</div>';
    let r;
    try { r = await fetch(`/api/horarios?${new URLSearchParams({ modulo: 'cuadrante', centro, lunes })}`, { cache: 'no-store' }); }
    catch { $('dias').innerHTML = '<div class="vacio">Sin conexión.</div>'; return; }
    const b = await r.json().catch(() => ({}));
    if (r.status === 401) { $('dias').innerHTML = '<div class="vacio">Entra con tu PIN en la app para ver el horario.</div>'; return; }
    if (!r.ok) {
        $('titulo').textContent = '';
        $('estado').textContent = '';
        $('dias').innerHTML = `<div class="vacio">${esc(b.error || 'No se ha podido cargar.')}</div>`;
        $('acciones').innerHTML = '';
        return;
    }
    datos = b;
    pintar(b);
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
    cargar();
}

$('acciones').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !datos) return;
    if (b.hasAttribute('data-imprimir')) return window.print();
    if (b.hasAttribute('data-validar')) {
        if (!confirm(`¿Validar y publicar la semana del ${fechaCorta(datos.lunes)}? A cada uno le llegará su horario.`)) return;
        b.disabled = true;
        const r = await fetch('/api/horarios', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ semana: semanaIso(datos.lunes), centro: datos.centro, estado: 'validado' }),
        }).catch(() => null);
        const d = r ? await r.json().catch(() => ({})) : {};
        if (!r || !r.ok) alert(d.error || 'No se ha podido validar.');
        cargar();
    }
});
$('btnAntes').addEventListener('click', () => moverSemana(-1));
$('btnDespues').addEventListener('click', () => moverSemana(1));
$('selCentro').addEventListener('change', cargar);

cargarCentros().then(cargar);
