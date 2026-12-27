/* Ficha de una persona: todo en una pantalla. Ver api/_equipo.js. */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x) => (Math.round(x * 10) / 10).toLocaleString('es-ES', { maximumFractionDigits: 1 });
const dia = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' });
const TIPO = { vacaciones: 'Vacaciones', compensacion: 'Compensación de festivo', baja: 'Baja' };
const nombre = new URLSearchParams(location.search).get('nombre') || '';
let p = null;

function toast(t) {
    const el = $('toast');
    el.textContent = t;
    el.classList.add('visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('visible'), 6000);
}
async function api(metodo, url, cuerpo) {
    try {
        const r = await fetch(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
        if (metodo === 'GET' && typeof siNoAutorizado === 'function' && siNoAutorizado(r, 'login.html')) return { ok: false, datos: {} };
        return { ok: r.ok, datos: await r.json().catch(() => ({})) };
    } catch { return { ok: false, datos: { error: 'Sin conexión.' } }; }
}

async function cargar() {
    const [r, rb] = await Promise.all([
        api('GET', `/api/horarios?modulo=persona&nombre=${encodeURIComponent(nombre)}`),
        api('GET', `/api/horarios?modulo=festivos&nombre=${encodeURIComponent(nombre)}`),
    ]);
    if (!r.ok) { $('nombre').textContent = r.datos.error || 'No se pudo cargar.'; return; }
    p = r.datos;
    pintar();
    if (rb.ok) pintarBolsa($('bolsa'), rb.datos, { gerencia: true, alCambiar: cargar, aviso: toast });
    else $('bolsa').innerHTML = `<div class="vacio">${esc(rb.datos.error || 'No se pudo cargar.')}</div>`;
}

function pintar() {
    document.title = `${p.nombre} · Gerencia`;
    $('nombre').textContent = p.nombre;
    $('subtitulo').textContent = [p.centro, p.rol, p.tiene_pin ? 'con PIN' : 'sin PIN', p.telegram ? 'Telegram vinculado' : ''].filter(Boolean).join(' · ');
    $('btnPin').textContent = p.tiene_pin ? 'PIN nuevo' : 'Generar PIN';
    const avisos = [
        !p.tiene_pin ? 'No tiene PIN: no puede entrar en su móvil.' : '',
        !p.ficha ? 'No tiene ficha de contrato: el horario automático no la tiene en cuenta y no hay horas con las que comparar. Rellena «Contrato y horario».' : '',
        p.mes?.turnos_abiertos ? `${p.mes.turnos_abiertos} turno(s) sin cerrar este mes: <a href="/mantenimiento.html">arréglalos</a>.` : '',
        p.correcciones_pendientes ? `${p.correcciones_pendientes} corrección(es) pendientes: <a href="/hoy.html">resuélvelas en Hoy</a>.` : '',
    ].filter(Boolean);
    $('avisoCard').classList.toggle('hidden', !avisos.length);
    $('avisoTexto').innerHTML = avisos.join('<br>');

    const m = p.mes;
    $('resumen').innerHTML = m ? [
        ['Trabajadas este mes', `${num(m.trabajado_h)} h`], ['Esperadas', `${num(m.esperado_h)} h`],
        ['Diferencia', `<span class="${m.diferencia_h >= 1 ? 'mas' : m.diferencia_h <= -1 ? 'menos' : ''}">${m.diferencia_h > 0 ? '+' : ''}${num(m.diferencia_h)} h</span>`],
        ['Según horario', `${num(m.horario_h)} h`],
    ].map(([t, v]) => `<div class="dato"><span>${t}</span><b>${v}</b></div>`).join('') : '';

    const f = p.ficha || { horas_contrato: '', horas_max: null, alta: '', baja: '', turno_fijo: '', preferencia: '', areas: 'sala', produccion: false, puede_abrir: true, puede_cerrar: true };
    $('fHoras').value = f.horas_contrato; $('fMax').value = f.horas_max ?? ''; $('fAlta').value = f.alta && f.alta !== '2000-01-01' ? f.alta : '';
    $('fBaja').value = f.baja || ''; $('fFijo').value = f.turno_fijo || ''; $('fPref').value = f.preferencia || '';
    $('fSala').checked = String(f.areas).includes('sala'); $('fCocina').checked = String(f.areas).includes('cocina');
    $('fProd').checked = !!f.produccion; $('fAbre').checked = f.puede_abrir !== false; $('fCierra').checked = f.puede_cerrar !== false;
    const c = p.contrato || {};
    $('fTipo').value = c.tipo || ''; $('fHasta').value = c.contrato_hasta || ''; $('fPrueba').value = c.prueba_hasta || '';
    $('fHastaL').classList.toggle('hidden', $('fTipo').value !== 'temporal');
    $('btnFicha').textContent = p.ficha ? 'Guardar contrato' : 'Crear ficha';

    const v = p.saldo?.vacaciones;
    $('saldo').innerHTML = v ? [
        ['Vacaciones quedan', `${num(v.quedan)} de ${num(v.tocan)}${v.arrastre ? ` <small>(de ${new Date().getFullYear() - 1}: ${num(v.arrastre)} días)</small>` : ''}${v.arrastre_sin_confirmar ? ` <small>(de ${new Date().getFullYear() - 1}: por confirmar)</small>` : ''}`], ['Cogidas · planificadas', `${v.cogidas} · ${v.planificadas}`],
        ['Semanas · sueltos', `${v.semanas_completas} · ${v.sueltos}`],
    ].map(([t, x]) => `<div class="dato"><span>${t}</span><b>${x}</b></div>`).join('') : '<div class="vacio">Sin datos.</div>';

    $('ausencias').innerHTML = p.ausencias.length ? p.ausencias.map((a) => `<div><span>${TIPO[a.tipo] || esc(a.tipo)} · ${dia(a.desde)}${a.hasta ? (a.hasta !== a.desde ? ` – ${dia(a.hasta)}` : '') : ' – sin fecha'}</span>
        <button class="mini rojo" type="button" data-quitar="${a.id}">Quitar</button></div>`).join('') : '<div><span class="sub">Nada apuntado.</span></div>';
    $('proximos').innerHTML = p.proximos.length ? p.proximos.map((t) => `<div><span style="text-transform:capitalize">${dia(t.fecha)}</span><b>${esc(t.entrada)}–${esc(t.salida)}</b></div>`).join('')
        : '<div><span class="sub">Sin turnos publicados en las dos próximas semanas.</span></div>';
}

/** «9:00-17:00» → «09:00-17:00»; '' si está vacío y null si no es un turno (antes se guardaba vacío sin avisar). */
function turnoFijo(texto) {
    const t = String(texto || '').trim();
    if (!t) return '';
    const m = /^(\d{1,2}):([0-5]\d)\s*[-–]\s*(\d{1,2}):([0-5]\d)$/.exec(t);
    if (!m || Number(m[1]) > 23 || Number(m[3]) > 23) return null;
    return `${m[1].padStart(2, '0')}:${m[2]}-${m[3].padStart(2, '0')}:${m[4]}`;
}

async function guardarFicha() {
    const areas = [$('fSala').checked && 'sala', $('fCocina').checked && 'cocina'].filter(Boolean).join(',');
    if (!areas) return toast('Marca sala, cocina o las dos.');
    if ($('fHoras').value === '') return toast('Pon las horas de contrato.');
    if ($('fTipo').value === 'temporal' && !$('fHasta').value) return toast('Contrato temporal: pon hasta qué día.');
    const fijo = turnoFijo($('fFijo').value);
    if (fijo === null) return toast('Turno fijo no válido: pon algo como 10:00-18:00.');
    const r = await api('PUT', '/api/horarios?modulo=gestion&que=ficha', {
        empleado: p.nombre, centro: p.centro, areas, horas_contrato: Number($('fHoras').value),
        horas_max: $('fMax').value === '' ? null : Number($('fMax').value), produccion: $('fProd').checked,
        puede_abrir: $('fAbre').checked, puede_cerrar: $('fCierra').checked, turno_fijo: fijo,
        preferencia: $('fPref').value, alta: $('fAlta').value, baja: $('fBaja').value,
        contrato: { tipo: $('fTipo').value, contrato_hasta: $('fTipo').value === 'temporal' ? $('fHasta').value : '', prueba_hasta: $('fPrueba').value },
    });
    toast(r.ok ? 'Contrato guardado.' : (r.datos.error || 'No se ha podido guardar.'));
    if (r.ok) cargar();
}

async function generarPin() {
    if (!confirm(p.tiene_pin ? `¿Generar un PIN nuevo para ${p.nombre}? El anterior deja de valer y se cierra su sesión en el móvil.` : `¿Generar el PIN de ${p.nombre}?`)) return;
    const r = await api('PUT', '/api/empleados', { nombre: p.nombre, pin: 'generar' });
    if (!r.ok || !r.datos.pin) return toast(r.datos.error || 'No se ha podido generar.');
    // Se enseña una sola vez: se guarda cifrado y no se puede volver a ver.
    alert(`PIN de ${p.nombre}: ${r.datos.pin}\n\nApúntalo ahora: no se puede volver a ver. Si se pierde, se genera otro.`);
    cargar();
}

async function bajarRegistro() {
    const hoy = new Date();
    const desde = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-01`;
    const hasta = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
    try {
        const r = await fetch(`/api/horarios?modulo=registro&empleado=${encodeURIComponent(p.nombre)}&desde=${desde}&hasta=${hasta}`);
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'No se pudo descargar.');
        const url = URL.createObjectURL(await r.blob());
        const a = document.createElement('a');
        a.href = url; a.download = `Registro de jornada ${p.nombre} ${desde} a ${hasta}.pdf`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { toast(e.message); }
}

async function apuntar() {
    const cuerpo = { empleado: p.nombre, tipo: $('aTipo').value, desde: $('aDesde').value, hasta: $('aHasta').value, horas_dia: $('aHoras').value };
    if (!cuerpo.desde) return toast('Pon el día de inicio.');
    let r = await api('POST', '/api/horarios?modulo=gestion&que=ausencia', cuerpo);
    if (r.datos.requiere_confirmacion) {
        if (!confirm(`${r.datos.avisos.join('\n')}\n\nLa norma es que no libren dos a la vez. ¿Lo apunto igualmente?`)) return toast('No se ha apuntado.');
        r = await api('POST', '/api/horarios?modulo=gestion&que=ausencia', { ...cuerpo, confirmar: true });
    }
    if (!r.ok) return toast(r.datos.error || 'No se ha podido apuntar.');
    toast(r.datos.avisos?.length ? `Apuntado. Ojo: ${r.datos.avisos.join(' ')}` : 'Apuntado.');
    $('aDesde').value = ''; $('aHasta').value = '';
    cargar();
}

async function editarSaldo() {
    const anio = new Date().getFullYear();
    const vac = prompt(`Días de vacaciones de ${p.nombre} en ${anio}:`, p.saldo?.vacaciones.tocan ?? 30);
    // Sin cambiarlo no se guarda: quedaría fijado y dejaría de ir en proporción al alta.
    if (vac === null || vac === String(p.saldo?.vacaciones.tocan ?? 30)) return;
    const r = await api('PUT', '/api/horarios?modulo=vacaciones&accion=saldo', { empleado: p.nombre, anio, vacaciones_dias: vac });
    toast(r.ok ? 'Guardado.' : (r.datos.error || 'No se ha podido guardar.'));
    if (r.ok) cargar();
}

$('btnFicha').addEventListener('click', guardarFicha);
$('fTipo').addEventListener('change', () => $('fHastaL').classList.toggle('hidden', $('fTipo').value !== 'temporal'));
$('btnPin').addEventListener('click', generarPin);
$('btnRegistro').addEventListener('click', bajarRegistro);
$('btnAusencia').addEventListener('click', apuntar);
$('btnSaldo').addEventListener('click', editarSaldo);
$('ausencias').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-quitar]');
    if (!b || !confirm('¿Quitar esta ausencia?')) return;
    const r = await api('DELETE', `/api/horarios?modulo=gestion&que=ausencia&id=${b.dataset.quitar}`);
    toast(r.ok ? 'Quitada.' : (r.datos.error || 'No se ha podido.'));
    cargar();
});
if (!nombre) location.href = '/equipo.html'; else cargar();
