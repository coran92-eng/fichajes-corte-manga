/* Cambios de turno entre compañeros. Ver api/_cambios.js. */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dia = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'short' });
const tTxt = (t) => t ? `${dia(t.fecha)}, ${String(t.hora_entrada ?? t.entrada).slice(0, 5)}–${String(t.hora_salida ?? t.salida).slice(0, 5)}` : '(ese turno ya no existe)';
const ESTADO = {
    espera_companero: (c) => [`Esperando a ${c.companero}`, 'c-azul'], espera_gerencia: () => ['Esperando aprobación', 'c-ambar'],
    aprobado: () => ['Aprobado', 'c-verde'], rechazado: () => ['No aprobado', 'c-rojo'],
    rechazado_companero: (c) => [`${c.companero} no puede`, 'c-rojo'], cancelado: () => ['Cancelado', 'c-gris'],
};
const sesion = (() => { try { return JSON.parse(localStorage.getItem('sesionEmpleado') || 'null'); } catch { return null; } })();
let datos = null;
let turnoElegido = null;

function toast(t) {
    const el = $('toast');
    el.textContent = t;
    el.classList.add('visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('visible'), 5000);
}

async function api(metodo, url, cuerpo) {
    try {
        const r = await fetch(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
        return { ok: r.ok, status: r.status, datos: await r.json().catch(() => ({})) };
    } catch { return { ok: false, status: 0, datos: { error: 'Sin conexión. Prueba otra vez.' } }; }
}

/** Sesión que el servidor ya no acepta (p. ej. le cambiaron el PIN): se olvida para que «entrar» pida el PIN otra vez. */
function olvidarSesionCaducada() {
    try {
        localStorage.removeItem('sesionEmpleado');
        sessionStorage.setItem('avisoPin', 'Tu sesión ya no vale (puede que te hayan cambiado el PIN). Entra otra vez.');
    } catch {}
}

const sinSesion = () => {
    $('quien').textContent = '';
    $('contenido').innerHTML = '<div class="card"><div class="vacio">Entra con tu PIN en la pantalla de fichar, en tu móvil, para cambiar turnos.</div></div>';
};

async function cargar() {
    const r = await api('GET', '/api/horarios?modulo=cambios');
    if (r.status === 401) olvidarSesionCaducada();
    if (r.status === 401 || r.status === 403) return sinSesion();
    if (!r.ok) { $('mios').innerHTML = `<div class="vacio">${esc(r.datos.error || 'No se pudo cargar.')}</div>`; return; }
    datos = r.datos;
    pintar();
}

function pintar() {
    $('quien').textContent = datos.nombre + (datos.centro ? ` · ${datos.centro}` : '');
    const ocupados = new Set(datos.enviadas.filter((c) => c.estado.startsWith('espera')).map((c) => c.horario_id));

    $('recCard').classList.toggle('hidden', !datos.recibidas.length);
    $('recibidas').innerHTML = datos.recibidas.map((c) => `<div class="turno"><div class="que">
            <b>${esc(c.solicitante)}</b>
            <span class="linea">${c.turno_companero ? `Te propone hacer su turno del ${esc(tTxt(c.turno))} y que él/ella haga tu ${esc(tTxt(c.turno_companero))}.` : `Te pide que hagas su turno del ${esc(tTxt(c.turno))}.`}</span>
            ${c.mensaje ? `<div class="linea">«${esc(c.mensaje)}»</div>` : ''}</div>
        <div class="botones"><button class="verde" data-responder="${c.id}" data-acepta="1">Acepto</button><button class="rojo" data-responder="${c.id}" data-acepta="0">No puedo</button></div></div>`).join('');

    $('mios').innerHTML = datos.mios.length ? datos.mios.map((t) => `<div class="turno"><div class="que"><b>${esc(dia(t.fecha))}</b>
            <span class="linea">${esc(t.entrada)}–${esc(t.salida)}</span></div>
        ${ocupados.has(t.id) ? '<span class="chip c-azul">Cambio pedido</span>' : `<button class="gris" data-pedir="${t.id}">Cambiar o ceder</button>`}</div>`).join('')
        : '<div class="vacio">No tienes turnos publicados en las próximas tres semanas.</div>';

    $('envCard').classList.toggle('hidden', !datos.enviadas.length);
    $('enviadas').innerHTML = datos.enviadas.map((c) => {
        const [txt, cls] = (ESTADO[c.estado] || (() => [c.estado, 'c-gris']))(c);
        const pendiente = c.estado.startsWith('espera');
        return `<div class="turno"><div class="que"><b>${esc(tTxt(c.turno))}</b>
            <span class="linea">${c.turno_companero ? `A cambio de su ${esc(tTxt(c.turno_companero))}` : `Se lo cedes a ${esc(c.companero)}`}${c.nota ? ` · ${esc(c.nota)}` : ''}</span></div>
            <div class="botones"><span class="chip ${cls}">${esc(txt)}</span>${pendiente ? `<button class="enlace" data-cancelar="${c.id}">Anular</button>` : ''}</div></div>`;
    }).join('');
}

function abrir(id) {
    turnoElegido = datos.mios.find((t) => t.id === Number(id));
    if (!turnoElegido) return;
    $('hoja').reset();
    $('hojaSub').textContent = `Tu turno del ${dia(turnoElegido.fecha)}, ${turnoElegido.entrada}–${turnoElegido.salida}`;
    $('selCompa').innerHTML = datos.companeros.map((c) => `<option value="${esc(c.nombre)}">${esc(c.nombre)}</option>`).join('');
    actualizar();
    $('velo').classList.remove('hidden');
}
function cerrar() { $('velo').classList.add('hidden'); }

function actualizar() {
    const cambiar = document.querySelector('input[name="modo"]:checked')?.value === 'cambiar';
    const compa = datos.companeros.find((c) => c.nombre === $('selCompa').value);
    const turnos = compa?.turnos || [];
    $('campoSuyo').classList.toggle('hidden', !cambiar);
    $('selSuyo').innerHTML = turnos.length
        ? turnos.map((t) => `<option value="${t.id}">${esc(dia(t.fecha))}, ${esc(t.entrada)}–${esc(t.salida)}</option>`).join('')
        : '<option value="">No tiene turnos publicados</option>';
}

async function enviar(e) {
    e.preventDefault();
    const cambiar = document.querySelector('input[name="modo"]:checked')?.value === 'cambiar';
    if (cambiar && !$('selSuyo').value) return toast('Tu compañero no tiene turnos con los que cambiar.');
    $('btnEnviar').disabled = true;
    const r = await api('POST', '/api/horarios?modulo=cambios&accion=pedir', {
        horario_id: turnoElegido.id, companero: $('selCompa').value,
        horario_id_companero: cambiar ? Number($('selSuyo').value) : null, mensaje: $('inMensaje').value.trim(),
    });
    $('btnEnviar').disabled = false;
    if (!r.ok) return toast(r.datos.error || 'No se pudo pedir.');
    cerrar();
    toast(`Pedido a ${$('selCompa').value}. Te avisamos cuando responda.` + (r.datos.avisos?.length ? ` Ojo: ${r.datos.avisos.join(' ')}` : ''));
    cargar();
}

$('btnVolver').addEventListener('click', () => { location.href = '/horario-empleado.html'; });
$('contenido').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.pedir) return abrir(b.dataset.pedir);
    if (b.dataset.responder) {
        b.disabled = true;
        const r = await api('POST', '/api/horarios?modulo=cambios&accion=responder', { id: Number(b.dataset.responder), acepta: b.dataset.acepta === '1' });
        toast(r.ok ? (b.dataset.acepta === '1' ? 'Aceptado. Ahora lo tiene que aprobar el encargado o gerencia.' : 'Hecho. Se lo hemos dicho.') : (r.datos.error || 'No se pudo.'));
        return cargar();
    }
    if (b.dataset.cancelar) {
        if (!confirm('¿Anular este cambio?')) return;
        const r = await api('POST', '/api/horarios?modulo=cambios&accion=cancelar', { id: Number(b.dataset.cancelar) });
        toast(r.ok ? 'Anulado.' : (r.datos.error || 'No se pudo.'));
        return cargar();
    }
});
$('selCompa').addEventListener('change', actualizar);
$('opciones').addEventListener('change', actualizar);
$('btnCancelar').addEventListener('click', cerrar);
$('velo').addEventListener('click', (e) => { if (e.target === $('velo')) cerrar(); });
$('hoja').addEventListener('submit', enviar);

if (!sesion?.sesion) sinSesion(); else cargar();
