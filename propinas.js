/* Reparto de propinas de 25 a 24 por horas del horario validado. El encargado mete los importes y
   lo envía; gerencia lo valida. Ver api/_propinas.js. */
const $ = (id) => document.getElementById(id);
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
    'septiembre', 'octubre', 'noviembre', 'diciembre'];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const euros = (x) => `${Number(x || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const num = (x) => Number(x || 0).toLocaleString('es-ES', { maximumFractionDigits: 2 });
const fechaLarga = (f) => { const [y, m, d] = f.split('-').map(Number); return `${d} de ${MESES[m - 1]} de ${y}`; };

const esGerencia = !!sessionStorage.getItem('adminToken');
const params = new URLSearchParams(location.search);
// El periodo se nombra por el mes en que acaba (el 24): hasta el 24 va en curso; desde el 25, toca cerrarlo.
let periodo = /^\d{4}-\d{2}$/.test(params.get('periodo') || '') ? params.get('periodo')
    : (() => { const h = new Date(); return `${h.getFullYear()}-${String(h.getMonth() + 1).padStart(2, '0')}`; })();
let tocado = false;   // si se han tecleado importes, no se pisan con lo enviado
let ultimo = null;
let espera = null;

function toast(texto) {
    const t = $('toast');
    t.textContent = texto;
    t.classList.add('visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.remove('visible'), 3500);
}

const clave = () => `propinas:${$('selCentro').value}:${periodo}`;
function guardarBorrador() {
    try { localStorage.setItem(clave(), JSON.stringify({ t: $('inTarjeta').value, e: $('inEfectivo').value, n: $('inNota').value })); } catch {}
}
function leerBorrador() {
    try { return JSON.parse(localStorage.getItem(clave()) || 'null'); } catch { return null; }
}

function moverPeriodo(n) {
    const [y, m] = periodo.split('-').map(Number);
    const d = new Date(y, m - 1 + n, 1);
    periodo = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    $('inTarjeta').value = ''; $('inEfectivo').value = ''; $('inNota').value = '';
    tocado = false;
    cargar(true);
}

async function cargarCentros() {
    let centros = [];
    try { centros = (await (await fetch('/config.json')).json()).centros || []; } catch { /* sin config */ }
    const guardado = params.get('centro') || localStorage.getItem('propinasCentro') || localStorage.getItem('nominasCentro');
    $('selCentro').innerHTML = centros.map((c) => `<option ${c === guardado ? 'selected' : ''}>${esc(c)}</option>`).join('');
}

async function cargar(reponerBorrador = false) {
    const [y, m] = periodo.split('-').map(Number);
    $('mesTexto').textContent = `${MESES[m - 1]} ${y}`;
    const centro = $('selCentro').value;
    if (!centro) { $('tabla').innerHTML = '<div class="vacio">No hay locales configurados.</div>'; return; }
    if (reponerBorrador) {
        const b = leerBorrador();
        if (b) { $('inTarjeta').value = b.t || ''; $('inEfectivo').value = b.e || ''; $('inNota').value = b.n || ''; }
    }
    const q = new URLSearchParams({ modulo: 'propinas', centro, periodo, tarjeta: $('inTarjeta').value, efectivo: $('inEfectivo').value });
    let r;
    try { r = await fetch(`/api/horarios?${q}`, { cache: 'no-store' }); }
    catch { $('tabla').innerHTML = '<div class="vacio">Sin conexión.</div>'; return; }
    if (typeof siNoAutorizado === 'function' && siNoAutorizado(r, 'login.html')) return;
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
        if (/Importe/.test(d.error || '')) { $('total').textContent = 'Importe no válido'; return; }
        $('tabla').innerHTML = `<div class="vacio">${esc(d.error || 'No se pudo cargar.')}</div>`;
        return;
    }
    ultimo = d;
    pintar(d);
}

const cifra = (x) => Number(x || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });

function pintar(d) {
    const cerrado = d.estado === 'cerrado';
    const propuesto = d.estado === 'propuesto';
    // Lo que envió el encargado aparece ya puesto (si no se está tecleando otra cosa).
    if (propuesto && !tocado && d.propuesta) {
        $('inTarjeta').value = cifra(d.propuesta.tarjeta); $('inEfectivo').value = cifra(d.propuesta.efectivo); $('inNota').value = d.propuesta.nota || '';
    }
    $('avisoPropuesta').classList.toggle('hidden', !propuesto);
    if (propuesto) {
        const cuando = new Date(d.propuesta.en).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        $('avisoPropuestaTxt').textContent = `Lo envió ${d.propuesta.por === 'gerencia' ? 'gerencia' : 'el encargado'} el ${cuando}: tarjeta ${euros(d.propuesta.tarjeta)}, efectivo ${euros(d.propuesta.efectivo)}.`;
        const cambiado = Math.abs(d.total - d.propuesta.tarjeta - d.propuesta.efectivo) > 0.004;
        $('avisoPropuestaSub').textContent = esGerencia
            ? (cambiado ? 'Has cambiado los importes: se validará con los que ves ahora.' : 'Revísalo y valídalo para que cada uno vea su parte.')
            : 'Gerencia tiene que validarlo. Si te has equivocado, corrígelo y vuelve a enviarlo.';
    }
    $('periodo').textContent = `Del ${fechaLarga(d.desde)} al ${fechaLarga(d.hasta)}`;
    $('estado').className = `chip ${cerrado ? 'c-cerrado' : propuesto ? 'c-propuesto' : 'c-abierto'}`;
    $('estado').textContent = cerrado
        ? `Validado el ${new Date(d.cerrado_en).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}`
        : propuesto ? 'Pendiente de validar' : (d.terminado ? 'Por enviar' : 'En curso');
    for (const id of ['inTarjeta', 'inEfectivo', 'inNota']) $(id).disabled = cerrado;
    if (cerrado) {
        $('inTarjeta').value = num(d.tarjeta); $('inEfectivo').value = num(d.efectivo); $('inNota').value = d.nota || '';
    }
    $('total').textContent = euros(d.total);

    $('avisoValidar').classList.toggle('hidden', !d.sin_validar);
    $('avisoValidarTxt').textContent = d.sin_validar === 1
        ? '1 turno del periodo está sin validar y no cuenta.'
        : `${d.sin_validar} turnos del periodo están sin validar y no cuentan.`;
    $('avisoAbierto').classList.toggle('hidden', cerrado || d.terminado);
    $('avisoAbiertoTxt').textContent = `El periodo aún no ha terminado (acaba el ${fechaLarga(d.hasta)}).`;

    const horas = d.personas.reduce((n, p) => n + p.horas, 0);
    $('resumen').innerHTML = [
        ['Total', euros(d.total)], ['Personas', d.personas.length], ['Horas', num(horas)],
        ['Por hora', horas ? euros(d.total / horas) : '—'],
    ].map(([t, v]) => `<div class="dato"><span>${t}</span><b>${v}</b></div>`).join('');

    $('tabla').innerHTML = d.personas.length ? `<table>
        <thead><tr><th>Persona</th><th>Horas</th><th>%</th><th>Le toca</th></tr></thead>
        <tbody>${d.personas.map((p) => `<tr><td>${esc(p.empleado)}</td><td>${num(p.horas)}</td><td>${num(p.porcentaje)} %</td><td><b>${euros(p.importe)}</b></td></tr>`).join('')}</tbody>
        <tfoot><tr><td>Total</td><td>${num(horas)}</td><td>100 %</td><td>${euros(d.personas.reduce((n, p) => n + p.importe, 0))}</td></tr></tfoot>
    </table>` : '<div class="vacio">No hay horas de horario validado en este periodo y local.</div>';

    const csv = `/api/horarios?${new URLSearchParams({ modulo: 'propinas', centro: d.centro, periodo: d.periodo, formato: 'csv', tarjeta: $('inTarjeta').value, efectivo: $('inEfectivo').value })}`;
    const listo = !cerrado && d.terminado && d.total > 0 && d.personas.length;
    const bajar = `<button class="gris" type="button" data-descargar="${esc(csv)}" ${d.personas.length ? '' : 'disabled'}>Descargar (Excel)</button>`;
    $('acciones').innerHTML = cerrado
        ? bajar + (esGerencia ? '<button class="gris" type="button" data-reabrir>Reabrir</button>' : '')
        : bajar + (esGerencia
            ? `<button class="verde" type="button" data-cerrar ${listo ? '' : 'disabled'}>Validar y avisar al equipo</button>`
            : `<button class="verde" type="button" data-proponer ${listo ? '' : 'disabled'}>${propuesto ? 'Volver a enviar a gerencia' : 'Enviar a gerencia'}</button>`);
}

async function descargar(url) {
    try {
        const r = await fetch(url);
        if (!r.ok) throw new Error();
        const blob = await r.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `propinas-${periodo}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch { toast('No se ha podido descargar.'); }
}

async function enviar(accion, cuerpo) {
    const r = await fetch(`/api/horarios?modulo=propinas&accion=${accion}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo),
    }).catch(() => null);
    if (!r) { toast('Sin conexión.'); return false; }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { toast(d.error || 'No se ha podido.'); return false; }
    return true;
}

$('acciones').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !ultimo) return;
    if (b.dataset.descargar) return descargar(b.dataset.descargar);
    if (b.hasAttribute('data-proponer')) {
        if (!confirm(`¿Enviar a gerencia ${euros(ultimo.total)} de propina (tarjeta ${euros(ultimo.tarjeta)}, efectivo ${euros(ultimo.efectivo)})?`)) return;
        b.disabled = true;
        const ok = await enviar('proponer', { centro: ultimo.centro, periodo: ultimo.periodo, tarjeta: $('inTarjeta').value, efectivo: $('inEfectivo').value, nota: $('inNota').value });
        if (ok) { tocado = false; try { localStorage.removeItem(clave()); } catch {} toast('Enviado a gerencia para validar.'); }
        b.disabled = false;
        cargar();
    }
    if (b.hasAttribute('data-cerrar')) {
        if (!confirm(`¿Validar el reparto de ${euros(ultimo.total)} entre ${ultimo.personas.length} personas?\n\nQueda fijo y a cada uno le llega un aviso con su parte en «Mis horas».`)) return;
        b.disabled = true;
        const ok = await enviar('cerrar', { centro: ultimo.centro, periodo: ultimo.periodo, tarjeta: $('inTarjeta').value, efectivo: $('inEfectivo').value, nota: $('inNota').value });
        if (ok) { tocado = false; try { localStorage.removeItem(clave()); } catch {} toast('Reparto validado. Ya lo ve cada uno en «Mis horas».'); }
        b.disabled = false;
        cargar();
    }
    if (b.hasAttribute('data-reabrir')) {
        if (!confirm('¿Reabrir el reparto? Dejará de verse en «Mis horas» y se recalculará con el horario de ahora.')) return;
        if (await enviar('reabrir', { centro: ultimo.centro, periodo: ultimo.periodo })) toast('Reparto reabierto.');
        cargar();
    }
});

for (const id of ['inTarjeta', 'inEfectivo']) {
    $(id).addEventListener('input', () => { tocado = true; guardarBorrador(); clearTimeout(espera); espera = setTimeout(() => cargar(), 350); });
}
$('inNota').addEventListener('input', () => { tocado = true; guardarBorrador(); });
$('btnAntes').addEventListener('click', () => moverPeriodo(-1));
$('btnDespues').addEventListener('click', () => moverPeriodo(1));
$('selCentro').addEventListener('change', () => { localStorage.setItem('propinasCentro', $('selCentro').value); cargar(true); });

cargarCentros().then(() => cargar(true));
