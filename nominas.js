/* Horas para nóminas: contrato, horario y trabajado por persona y mes. Solo gerencia. */
const $ = (id) => document.getElementById(id);
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
    'septiembre', 'octubre', 'noviembre', 'diciembre'];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x) => (Math.round(x * 10) / 10).toLocaleString('es-ES', { maximumFractionDigits: 1 });
const conSigno = (x) => `${x > 0 ? '+' : ''}${num(x)}`;

let mes = (() => {
    const pedido = new URLSearchParams(location.search).get('mes');
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(pedido || '')) return pedido;
    const hoy = new Date();
    // Los primeros días del mes lo normal es cerrar el anterior.
    if (hoy.getDate() <= 5) hoy.setMonth(hoy.getMonth() - 1);
    return `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}`;
})();
let ultimo = null;

function toast(texto) {
    const t = $('toast');
    t.textContent = texto;
    t.classList.add('visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.remove('visible'), 3200);
}

function moverMes(n) {
    const [y, m] = mes.split('-').map(Number);
    const d = new Date(y, m - 1 + n, 1);
    mes = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    cargar();
}

const fechaCorta = (f) => { const [, m, d] = f.split('-').map(Number); return `${d} de ${MESES[m - 1]}`; };

async function cargarCentros() {
    let centros = [];
    try { centros = (await (await fetch('/config.json')).json()).centros || []; } catch { /* sin config */ }
    const guardado = localStorage.getItem('nominasCentro');
    $('selCentro').innerHTML = centros.map((c) => `<option ${c === guardado ? 'selected' : ''}>${esc(c)}</option>`).join('');
}

async function cargar() {
    const [y, m] = mes.split('-').map(Number);
    $('mesTexto').textContent = `${MESES[m - 1]} ${y}`;
    const centro = $('selCentro').value;
    $('btnDescargar').disabled = true;
    if (!centro) { $('tabla').innerHTML = '<div class="vacio">No hay centros configurados.</div>'; return; }
    $('tabla').innerHTML = '<div class="vacio">Cargando…</div>';
    let r;
    try {
        r = await fetch(`/api/horarios?modulo=nominas&mes=${mes}&centro=${encodeURIComponent(centro)}`);
    } catch {
        $('tabla').innerHTML = '<div class="vacio">Sin conexión.</div>';
        return;
    }
    if (typeof siNoAutorizado === 'function' && siNoAutorizado(r, 'login.html')) return;
    const datos = await r.json().catch(() => ({}));
    if (!r.ok) { $('tabla').innerHTML = `<div class="vacio">${esc(datos.error || 'No se pudo cargar.')}</div>`; return; }
    ultimo = datos;
    pintar(datos);
    cargarRaros();
}

/** Días del mes en que lo fichado no cuadra con el horario: los pendientes y los ya decididos. */
async function cargarRaros() {
    const card = $('rarosCard');
    const pedido = `${mes}|${$('selCentro').value}`;
    let dias = [];
    if (ultimo?.por_horario) {
        try {
            const r = await fetch(`/api/horarios?modulo=horas&mes=${mes}&centro=${encodeURIComponent($('selCentro').value)}`);
            if (r.ok) dias = (await r.json()).dias || [];
        } catch { /* sin conexión: la tabla ya lo dice */ }
    }
    if (pedido !== `${mes}|${$('selCentro').value}`) return;
    const pintarDia = (d) => {
        const x = DiasHorario.describir(d);
        return `<div class="raro"><div><b>${x.que}</b><span class="sub">${x.detalle}</span></div><div class="acciones">${x.acciones}</div></div>`;
    };
    const pendientes = dias.filter((d) => !d.ajuste), hechos = dias.filter((d) => d.ajuste);
    card.classList.toggle('hidden', !dias.length);
    $('rarosTitulo').textContent = pendientes.length ? `${pendientes.length} ${pendientes.length === 1 ? 'día no cuadra' : 'días no cuadran'} con el horario` : 'Todos los días revisados';
    $('raros').innerHTML = pendientes.map(pintarDia).join('')
        + (hechos.length ? `<details><summary>Ya decididos (${hechos.length})</summary>${hechos.map(pintarDia).join('')}</details>` : '');
}

/** Aviso de arriba del todo: fichajes sin conexión sin aprobar. Sin texto, se quita. */
function avisoPorAprobar(texto) {
    let caja = $('porAprobarCard');
    if (!caja) {
        caja = document.createElement('div');
        caja.id = 'porAprobarCard';
        caja.innerHTML = '<div><b></b><br><span class="sub">Fichajes sin conexión que gerencia aún no ha aprobado.</span></div>'
            + '<a class="boton azul" href="/hoy.html">Aprobar</a>';
        $('abiertosCard').before(caja);
    }
    caja.className = texto ? 'card aviso' : 'card aviso hidden';
    caja.querySelector('b').textContent = texto;
}

function pintar(inf) {
    if (!inf.dias_contados) {
        $('periodo').textContent = 'Este mes aún no tiene días cerrados.';
    } else {
        $('periodo').textContent = `Del ${fechaCorta(inf.desde)} al ${fechaCorta(inf.hasta)}` +
            (inf.cerrado ? ' · mes cerrado' : ' · mes en curso, contado hasta ayer');
        // La semana que aún no ha terminado no entra en «Por encima del contrato».
        if (inf.semana_pendiente) {
            const [, m, d] = inf.semana_pendiente.split('-');
            $('periodo').textContent += `. Falta la semana del ${d}/${m}: aún no ha terminado.`;
        }
    }
    const filas = inf.filas.filter((f) => f.contrato_semanal_h || f.trabajado_h || f.horario_h || f.ausencias_dias || f.por_aprobar_turnos);
    const abiertos = filas.reduce((n, f) => n + f.turnos_abiertos, 0);
    $('abiertosCard').classList.toggle('hidden', !abiertos);
    $('abiertosTexto').textContent = `${abiertos} ${abiertos === 1 ? 'turno sin cerrar' : 'turnos sin cerrar'} este mes`;

    // Sin conexión y sin aprobar: no suman; se avisa arriba. Si solo se ve una visita, la suya.
    const pendientes = filas.filter((f) => f.por_aprobar_turnos);
    const propiasPend = pendientes.filter((f) => !f.visitante);
    const horasPend = (propiasPend.length ? propiasPend : pendientes).reduce((n, f) => n + f.por_aprobar_h, 0);
    avisoPorAprobar(pendientes.length ? `${num(horasPend)} h por aprobar (no sumadas): ${pendientes.map((f) => f.nombre).join(', ')}` : '');

    // Las visitas ya están en la fila de su local: no suman en los totales.
    const propias = filas.filter((f) => !f.visitante);
    const suma = (k, lista = propias) => lista.reduce((n, f) => n + f[k], 0);
    // Desde diciembre de 2026 lo trabajado es el horario: al lado se enseña lo fichado, para comparar.
    const [otra, otraNombre] = inf.por_horario ? ['fichado_h', 'Fichadas'] : ['horario_h', 'Horario'];
    $('notaCuenta').innerHTML = inf.por_horario
        ? '<b>Trabajadas</b>: las horas del horario publicado, o lo que hayas decidido tú ese día. Quien no tiene horario, por lo fichado. <b>Fichadas</b>: entrada a salida, menos descansos; solo para comparar.'
        : '<b>Horario</b>: lo que ponía el horario validado. <b>Trabajadas</b>: lo fichado (entrada a salida, menos descansos).';
    $('abiertosNota').textContent = inf.por_horario
        ? 'Sus horas cuentan por el horario, pero el registro de jornada se queda sin la salida. Arréglalo antes de mandar las horas.'
        : 'Una entrada sin salida no suma horas. Arréglalo antes de mandar las horas.';
    const total = { esperado: suma('esperado_h'), otra: suma(otra), trabajado: suma('trabajado_h') };
    // La diferencia solo tiene sentido con contrato: quien no tiene ficha no suma ni resta.
    const dif = suma('diferencia_h', propias.filter((f) => f.contrato_semanal_h));
    const fuera = filas.filter((f) => f.contrato_semanal_h && Math.abs(f.diferencia_h) >= 1).length;
    $('resumen').innerHTML = [
        ['Trabajadas', `${num(total.trabajado)} h`],
        ['Esperadas', `${num(total.esperado)} h`],
        ['Diferencia con contrato', `<span class="${dif >= 0 ? 'mas' : 'menos'}">${conSigno(dif)} h</span>`],
        ['Fuera de contrato', `${fuera} ${fuera === 1 ? 'persona' : 'personas'}`],
    ].map(([t, v]) => `<div class="dato"><span>${t}</span><b>${v}</b></div>`).join('');

    if (!filas.length) {
        $('tabla').innerHTML = '<div class="vacio">No hay horas en este mes.</div>';
        return;
    }
    const celdaDif = (f) => {
        if (!f.contrato_semanal_h) return '—';
        const c = f.diferencia_h >= 1 ? 'mas' : f.diferencia_h <= -1 ? 'menos' : '';
        return `<span class="${c}">${conSigno(f.diferencia_h)}</span>`;
    };
    const etiquetas = (f) => [
        f.visitante ? `<span class="etiqueta e-gris">visita · se paga en ${esc(f.local_origen)}</span>` : '',
        f.sin_ficha ? '<span class="etiqueta e-gris">sin ficha</span>' : '',
        f.por_aprobar_turnos ? `<span class="etiqueta e-ambar">${num(f.por_aprobar_h)} h por aprobar</span>` : '',
        f.turnos_abiertos ? `<span class="etiqueta e-ambar">${f.turnos_abiertos} sin cerrar</span>` : '',
    ].join('');
    const ausencias = (f) => f.ausencias_dias
        ? `<span title="${esc(f.ausencias.map((a) => `${a.tipo}: ${a.desde} a ${a.hasta}`).join('\n'))}">${f.ausencias_dias} d</span>`
        : '—';
    // Horas por encima del contrato en el horario (extraordinarias o complementarias): solo si alguien tiene.
    const hayEncima = filas.some((f) => f.por_encima_h > 0);
    const encima = (f) => (f.por_encima_h > 0 ? `<b>${num(f.por_encima_h)}</b> <small>${esc(f.por_encima_tipo)}</small>` : '—');
    $('tabla').innerHTML = `<table>
        <thead><tr><th>Persona</th><th>Trabajadas</th><th>Esperadas</th><th>Diferencia</th><th>${otraNombre}</th>${hayEncima ? '<th title="Horas del horario validado por encima de su contrato, semana a semana. Jornada completa: extraordinarias. Media jornada: complementarias.">Por encima del contrato</th>' : ''}<th>Contrato / sem.</th><th>Ausencias</th></tr></thead>
        <tbody>${filas.map((f) => `<tr>
            <td><b>${esc(f.nombre)}</b>${etiquetas(f)}<button class="mini" type="button" data-registro="${esc(f.nombre)}" title="Registro de jornada en PDF">Registro</button>${(f.otros_locales || []).map((o) => `<br><small>de ellas, ${num(o.trabajado_h)} h en ${esc(o.centro)}</small>`).join('')}</td>
            <td><b>${num(f.trabajado_h)}</b></td>
            <td>${num(f.esperado_h)}</td>
            <td>${celdaDif(f)}</td>
            <td>${num(f[otra])}</td>${hayEncima ? `<td>${encima(f)}</td>` : ''}
            <td>${f.contrato_semanal_h ? num(f.contrato_semanal_h) : '—'}</td>
            <td>${ausencias(f)}</td>
        </tr>`).join('')}</tbody>
        <tfoot><tr><td>Total</td><td>${num(total.trabajado)}</td><td>${num(total.esperado)}</td>
            <td><span class="${dif >= 0 ? 'mas' : 'menos'}">${conSigno(dif)}</span></td><td>${num(total.otra)}</td>${hayEncima ? `<td>${num(suma('por_encima_h'))}</td>` : ''}<td></td><td></td></tr></tfoot>
    </table>`;
    $('btnDescargar').disabled = false;
}

/** Descarga un archivo de la API (lleva la sesión en la cabecera, así que no vale un enlace normal). */
async function bajar(url, nombre) {
    const r = await fetch(url);
    if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        throw new Error(e.error || 'No se pudo descargar.');
    }
    const obj = URL.createObjectURL(await r.blob());
    const a = document.createElement('a');
    a.href = obj;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(obj), 5000);
}

async function descargarRegistro(nombre, boton) {
    if (!ultimo?.dias_contados) { toast('Este mes aún no tiene días cerrados.'); return; }
    boton.disabled = true;
    try {
        await bajar(`/api/horarios?modulo=registro&empleado=${encodeURIComponent(nombre)}&desde=${ultimo.desde}&hasta=${ultimo.hasta}`,
            `Registro de jornada ${nombre} ${ultimo.desde} a ${ultimo.hasta}.pdf`);
    } catch (e) {
        toast(e.message);
    } finally {
        boton.disabled = false;
    }
}

async function descargar() {
    const centro = $('selCentro').value;
    const b = $('btnDescargar');
    b.disabled = true;
    try {
        await bajar(`/api/horarios?modulo=nominas&mes=${mes}&centro=${encodeURIComponent(centro)}&formato=csv`,
            `Horas ${MESES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)} - ${centro}.csv`);
        if (ultimo && !ultimo.cerrado) toast('Ojo: el mes aún no ha terminado. Las horas llegan hasta ayer.');
    } catch {
        toast('No se pudo descargar. Prueba otra vez.');
    } finally {
        b.disabled = false;
    }
}

$('btnAntes').addEventListener('click', () => moverMes(-1));
$('btnDespues').addEventListener('click', () => moverMes(1));
$('selCentro').addEventListener('change', () => { localStorage.setItem('nominasCentro', $('selCentro').value); cargar(); });
$('btnDescargar').addEventListener('click', descargar);
$('tabla').addEventListener('click', (e) => {
    const b = e.target.closest('[data-registro]');
    if (b) descargarRegistro(b.dataset.registro, b);
});
$('raros').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-accion]');
    if (!b) return;
    b.disabled = true;
    const r = await DiasHorario.decidir(b, toast);
    if (!r?.ok) { b.disabled = false; if (r) toast(r.datos.error || 'No se ha podido hacer.'); return; }
    toast('Hecho');
    cargar();
});
cargarCentros().then(cargar);
