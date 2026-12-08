/* Equipo: la lista del local y lo que le falta a cada uno. Ver api/_equipo.js. */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x) => (Math.round(x * 10) / 10).toLocaleString('es-ES', { maximumFractionDigits: 1 });

async function cargarCentros() {
    let centros = [];
    try { centros = (await (await fetch('/config.json')).json()).centros || []; } catch { /* sin config */ }
    const guardado = localStorage.getItem('equipoCentro');
    $('selCentro').innerHTML = centros.map((c) => `<option ${c === guardado ? 'selected' : ''}>${esc(c)}</option>`).join('');
}

async function cargar() {
    const centro = $('selCentro').value;
    if (!centro) return;
    let r;
    try { r = await fetch(`/api/horarios?modulo=equipo&centro=${encodeURIComponent(centro)}`); }
    catch { $('lista').innerHTML = '<div class="vacio">Sin conexión.</div>'; return; }
    if (typeof siNoAutorizado === 'function' && siNoAutorizado(r, 'login.html')) return;
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('lista').innerHTML = `<div class="vacio">${esc(d.error || 'No se pudo cargar.')}</div>`; return; }
    const sinPin = d.personas.filter((p) => !p.tiene_pin).map((p) => p.nombre);
    const sinFicha = d.personas.filter((p) => !p.ficha).map((p) => p.nombre);
    $('faltaCard').classList.toggle('hidden', !sinPin.length && !sinFicha.length);
    $('faltaTitulo').textContent = 'Al equipo le falta';
    $('faltaTexto').innerHTML = [sinPin.length ? `PIN: ${esc(sinPin.join(', '))}` : '', sinFicha.length ? `Ficha de contrato: ${esc(sinFicha.join(', '))}` : '']
        .filter(Boolean).join('<br>');
    $('sub').textContent = `${d.personas.length} personas · horas de este mes hasta ayer`;
    $('lista').innerHTML = d.personas.length ? d.personas.map((p) => {
        const chips = [
            !p.tiene_pin ? '<span class="etiqueta e-rojo">sin PIN</span>' : '',
            !p.ficha ? '<span class="etiqueta e-gris">sin ficha</span>' : '',
            p.turnos_abiertos ? `<span class="etiqueta e-ambar">${p.turnos_abiertos} sin cerrar</span>` : '',
        ].join('');
        const dif = p.contrato_semanal_h ? ` (${p.diferencia_h > 0 ? '+' : ''}${num(p.diferencia_h)})` : '';
        const vac = p.vacaciones_quedan == null ? '' : ` · vacaciones: quedan ${num(p.vacaciones_quedan)}`;
        const fes = p.festivos_pendientes ? ` · festivos: ${num(p.festivos_pendientes)}` : '';
        return `<a class="persona" href="/persona.html?nombre=${encodeURIComponent(p.nombre)}">
            <div><b>${esc(p.nombre)}</b>${chips}<div class="datos">${p.contrato_semanal_h ? `${num(p.contrato_semanal_h)} h/semana` : 'sin contrato'}${esc(vac)}${esc(fes)}</div></div>
            <div class="der"><b>${num(p.trabajado_h)} h</b>este mes${esc(dif)}</div></a>`;
    }).join('') : '<div class="vacio">No hay nadie en este local.</div>';
}

$('selCentro').addEventListener('change', () => { localStorage.setItem('equipoCentro', $('selCentro').value); cargar(); });
cargarCentros().then(cargar);
