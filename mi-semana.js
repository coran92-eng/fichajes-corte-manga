/* «Mi semana»: los turnos de quien ha entrado con su PIN, un día por tarjeta (opción D).
   Lee el cuadrante publicado de su local (api/_cuadrante.js), el mismo que ve en «Ver el cuadrante del equipo». */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s || '').trim().toLowerCase();
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['LUN', 'MAR', 'MIÉ', 'JUE', 'VIE', 'SÁB', 'DOM'];
const AREA = {
    sala: ['Sala', '#FDE68A', '#78350F'], cocina: ['Cocina', '#BAE6FD', '#0C4A6E'], extra: ['Extra', '#FBCFE8', '#831843'],
    barra: ['Barra', '#E9D5FF', '#581C87'], limpieza: ['Limpieza', '#CCFBF1', '#115E59'], encargado: ['Encargado', '#FDE68A', '#78350F'],
    mixto: ['Mixto', '#E9D5FF', '#581C87'],
};
const AUSENCIA = { vacaciones: 'Vacaciones', baja: 'Baja', compensacion: 'Día de compensación', ausencia: 'Ausencia' };

const sesion = (() => { try { return JSON.parse(localStorage.getItem('sesionEmpleado') || 'null'); } catch { return null; } })();
const params = new URLSearchParams(location.search);
const fechaISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function lunesDe(d) { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return fechaISO(x); }
// La jornada de hoy: hasta las 6:00 sigue siendo la de ayer, igual que «Tu día» (inicio-equipo.js).
const jornadaDeHoy = new Date(Date.now() - 6 * 3600000);
const HOY = fechaISO(jornadaDeHoy);
let lunes = /^\d{4}-\d{2}-\d{2}$/.test(params.get('lunes') || '') ? lunesDe(new Date(`${params.get('lunes')}T12:00:00`)) : lunesDe(jornadaDeHoy);

/** Minutos desde las 7:00 (lo de antes de las 7 es la madrugada del día siguiente), para ver quién coincide. */
function op(hhmm) {
    const [h, m] = String(hhmm).split(':').map(Number);
    let x = h * 60 + m;
    if (x < 7 * 60) x += 24 * 60;
    return x;
}
const corta = (hhmm) => String(hhmm).replace(/^0(\d)/, '$1');
const horas = (n) => `${String(Math.round(n * 100) / 100).replace('.', ',')} h`;
const lista = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);

function olvidarSesionCaducada() {
    try {
        localStorage.removeItem('sesionEmpleado');
        sessionStorage.setItem('avisoPin', 'Tu sesión ya no vale (puede que te hayan cambiado el PIN). Entra otra vez.');
    } catch { /* sin almacenamiento */ }
}

function rango(f) {
    const a = op(f.tramos[0].desde);
    let b = op(f.tramos[f.tramos.length - 1].hasta);
    if (b <= a) b += 24 * 60;
    return [a, b];
}

function tarjeta(dia, i, fila, todas) {
    const fecha = `<div class="fecha"><small>${DIAS[i]}</small><b>${Number(dia.fecha.slice(8, 10))}</b></div>`;
    const hoy = dia.fecha === HOY;
    if (!fila || fila.tipo === 'libre') return `<div class="dia libre">${fecha}<span class="estado">Libre</span></div>`;
    if (fila.tipo === 'ausencia') return `<div class="dia ausencia">${fecha}<span class="estado">${esc(AUSENCIA[fila.ausencia] || fila.ausencia)}</span></div>`;
    if (fila.tipo === 'revision') {
        return `<div class="dia revision${hoy ? ' hoy' : ''}">${fecha}<div class="cuerpo"><span class="estado">Cambio en revisión</span>
            <span class="detalle">Tu turno de este día se está cambiando. Te llegará un aviso cuando esté confirmado.</span></div></div>`;
    }
    const [a, b] = rango(fila);
    const con = todas
        .filter((f) => f !== fila && f.tipo === 'turno' && !f.por_cubrir && f.tramos.length)
        .map((f) => ({ f, r: rango(f) }))
        .filter(({ r }) => r[0] < b && a < r[1])
        .sort((x, y) => x.r[0] - y.r[0])
        .map(({ f }) => f.empleado);
    const roles = [...new Set(fila.tramos.map((t) => t.rol))];
    const chips = roles.map((r) => { const [t, bg, fg] = AREA[r] || [r, '#E5E7EB', '#374151']; return `<span class="chip" style="background:${bg};color:${fg}">${esc(t)}</span>`; }).join('');
    const partes = [horas(fila.horas)];
    if (fila.descanso) partes.push(`descanso a las ${corta(fila.descanso)}`);
    if (roles.length > 1) partes.push(`cambias a ${esc((AREA[roles[1]] || [roles[1]])[0].toLowerCase())} a las ${corta(fila.tramos[1].desde)}`);
    return `<div class="dia${hoy ? ' hoy' : ''}">${fecha}<div class="cuerpo">
        <div class="linea"><span class="hora">${corta(fila.tramos[0].desde)} → ${corta(fila.tramos[fila.tramos.length - 1].hasta)}</span>
            <span class="chips">${hoy ? '<span class="chip hoy">Hoy</span>' : ''}${chips}</span></div>
        <div class="detalle">${partes.join(' · ')}${con.length ? ` · Con ${esc(lista(con))}` : ' · Sin compañeros a la vez'}</div>
    </div></div>`;
}

function pintar(c) {
    const yo = norm(sesion.nombre);
    let total = 0, trabaja = 0, libres = 0;
    $('lista').innerHTML = c.dias.map((dia, i) => {
        const fila = dia.filas.find((f) => norm(f.empleado) === yo && !f.por_cubrir);
        if (fila?.tipo === 'turno') { total += fila.horas; trabaja++; } else if (!fila || fila.tipo === 'libre') libres++;
        return tarjeta(dia, i, fila, dia.filas);
    }).join('');
    // Horas de más de esa semana (las que se ofreció a hacer): se le dicen aparte.
    const deMas = Number(c.mis_horas_de_mas) > 0 ? ` · ${horas(c.mis_horas_de_mas)} de más` : '';
    $('total').innerHTML = `<b>${horas(total)}</b><span>${trabaja} ${trabaja === 1 ? 'día' : 'días'} · ${libres} ${libres === 1 ? 'libre' : 'libres'}${deMas}</span>`;
}

async function cargar() {
    const [y, m, d] = lunes.split('-').map(Number);
    const fin = new Date(y, m - 1, d + 6);
    const texto = m - 1 === fin.getMonth() ? `${d} – ${fin.getDate()} de ${MESES[fin.getMonth()]}` : `${d} de ${MESES[m - 1]} – ${fin.getDate()} de ${MESES[fin.getMonth()]}`;
    $('semanaTexto').textContent = texto;
    $('subtitulo').textContent = sesion.centro || '';
    $('total').innerHTML = '';
    const centro = sesion.centro || '';
    const indiceHoy = Math.max(0, Math.min(6, Math.round((Date.parse(`${HOY}T00:00:00Z`) - Date.parse(`${lunes}T00:00:00Z`)) / 86400000)));
    $('enlaceEquipo').href = `/cuadrante.html?${new URLSearchParams({ centro, lunes, dia: String(indiceHoy) })}`;
    history.replaceState(null, '', `?${new URLSearchParams({ lunes })}`);
    $('lista').innerHTML = '<div class="vacio">Cargando…</div>';
    let r;
    try { r = await fetch(`/api/horarios?${new URLSearchParams({ modulo: 'cuadrante', centro, lunes })}`, { cache: 'no-store' }); }
    catch { $('lista').innerHTML = '<div class="vacio">Sin conexión. Prueba otra vez en un momento.</div>'; return; }
    const b = await r.json().catch(() => ({}));
    if (r.status === 401) { olvidarSesionCaducada(); location.href = '/'; return; }
    if (r.status === 404) { $('lista').innerHTML = '<div class="vacio">El horario de esta semana aún no está publicado.<br>Te llegará un aviso cuando lo esté.</div>'; return; }
    if (!r.ok) { $('lista').innerHTML = `<div class="vacio">${esc(b.error || 'No se ha podido cargar.')}</div>`; return; }
    pintar(b);
}

function moverSemana(n) {
    const [y, m, d] = lunes.split('-').map(Number);
    lunes = fechaISO(new Date(y, m - 1, d + 7 * n, 12));
    cargar();
}

$('btnVolver').style.minHeight = $('btnVolver').style.minWidth = '44px';
$('btnVolver').addEventListener('click', () => { location.href = '/'; });
$('btnAntes').addEventListener('click', () => moverSemana(-1));
$('btnDespues').addEventListener('click', () => moverSemana(1));

if (!sesion?.sesion) {
    $('lista').innerHTML = '<div class="vacio">Entra con tu PIN en la app para ver tu semana.</div>';
    $('subtitulo').textContent = '';
    setTimeout(() => { location.href = '/'; }, 2500);
} else {
    cargar();
}
