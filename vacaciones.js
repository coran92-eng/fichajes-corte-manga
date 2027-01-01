/* Vacaciones con saldo y bolsa de horas de festivos. Ver api/_vacaciones.js. */
const $ = (id) => document.getElementById(id);
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const TIPO = { vacaciones: 'Vacaciones', compensacion: 'Compensación de festivo', baja: 'Baja' };
const LETRA = { vacaciones: 'V', compensacion: 'C', baja: 'B' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const corta = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
const n = (x) => (Math.round(x * 10) / 10).toLocaleString('es-ES');
const esGerencia = !!sessionStorage.getItem('adminToken');
const hoy = new Date();
let anio = hoy.getFullYear();
let mes = hoy.getMonth();
let datos = null;
let bolsas = new Map();
let editando = null;
let pdfListo = null;      // el PDF del año que se ve; al recargar los datos se vuelve a pedir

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
        if (typeof siNoAutorizado === 'function' && metodo === 'GET' && siNoAutorizado(r, 'login.html')) return { ok: false, datos: {} };
        return { ok: r.ok, datos: await r.json().catch(() => ({})) };
    } catch { return { ok: false, datos: { error: 'Sin conexión.' } }; }
}

async function cargarCentros() {
    let centros = [];
    try { centros = (await (await fetch('/config.json')).json()).centros || []; } catch { /* sin config */ }
    const guardado = localStorage.getItem('vacacionesCentro');
    $('selCentro').innerHTML = centros.map((c) => `<option ${c === guardado ? 'selected' : ''}>${esc(c)}</option>`).join('');
}

async function cargar() {
    $('anioTexto').textContent = anio;
    const centro = $('selCentro').value;
    if (!centro) { $('tabla').innerHTML = '<div class="vacio">No hay centros configurados.</div>'; return; }
    const [r, rb] = await Promise.all([
        api('GET', `/api/horarios?modulo=vacaciones&anio=${anio}&centro=${encodeURIComponent(centro)}`),
        api('GET', `/api/horarios?modulo=festivos&centro=${encodeURIComponent(centro)}`),
    ]);
    if (!r.ok) { $('tabla').innerHTML = `<div class="vacio">${esc(r.datos.error || 'No se pudo cargar.')}</div>`; return; }
    datos = r.datos;
    pdfListo = null;
    bolsas = new Map((rb.datos.personas || []).map((b) => [b.nombre, b]));
    pintar();
    // Desde «Personal» se llega aquí con la tarjeta que toca.
    if (globalThis.location?.hash === '#confirmarCard') { $('confirmarCard').scrollIntoView(); history.replaceState(null, '', location.pathname); }
}

function pintar() {
    pintarConfirmar();
    pintarPedidas();
    pintarBolsas();
    pintarFaltan();
    $('sub').textContent = `${datos.festivos.length} festivos de este local en ${anio}` + (datos.festivos.length ? '' : ' (apúntalos en Horarios → Calendario)');
    $('coincideCard').classList.toggle('hidden', !datos.coincidencias.length);
    $('coincideTexto').innerHTML = datos.coincidencias.map((c) => `${esc(c.personas.join(' y '))}: ${c.desde === c.hasta ? `el ${corta(c.desde)}` : `del ${corta(c.desde)} al ${corta(c.hasta)}`}`).join('<br>');

    $('tabla').innerHTML = datos.personas.length ? `<table>
        <thead><tr><th>Persona</th><th>Vacaciones quedan</th><th>Tocan</th><th>Cogidas</th><th>Planificadas</th><th>Semanas · sueltos</th>
            ${esGerencia ? '<th></th>' : ''}</tr></thead>
        <tbody>${datos.personas.map((p) => `<tr>
            <td><b>${esc(p.nombre)}</b></td>
            <td><b class="${p.vacaciones.quedan < 0 ? 'menos' : ''}">${n(p.vacaciones.quedan)}</b>${arrastreTexto(p)}</td>
            <td>${n(p.vacaciones.tocan)}${p.sin_fecha_alta ? '<br><small>sin fecha de alta</small>' : ''}</td><td>${p.vacaciones.cogidas}</td><td>${p.vacaciones.planificadas}</td>
            <td>${p.vacaciones.semanas_completas} · ${p.vacaciones.sueltos}</td>
            ${esGerencia ? `<td><button class="mini" type="button" data-editar="${esc(p.nombre)}">Editar</button></td>` : ''}
        </tr>`).join('')}</tbody></table>` : '<div class="vacio">No hay nadie en este local.</div>';

    pintarCalendario();
    $('btnPdf').textContent = `Descargar ${anio} en PDF`;
    $('btnPdf').disabled = !datos.personas.length;
    $('apuntarCard').classList.toggle('hidden', !esGerencia);
    $('aEmpleado').innerHTML = datos.personas.map((p) => `<option>${esc(p.nombre)}</option>`).join('');
    const delAnio = [...datos.ausencias].sort((a, b) => a.desde.localeCompare(b.desde));
    $('lista').innerHTML = delAnio.length ? `<table><thead><tr><th>Persona</th><th>Tipo</th><th>Desde</th><th>Hasta</th><th></th></tr></thead><tbody>
        ${delAnio.map((a) => `<tr><td>${esc(a.empleado)}</td><td>${TIPO[a.tipo] || esc(a.tipo)}</td><td>${corta(a.desde)}</td><td>${a.hasta ? corta(a.hasta) : 'sin fecha'}</td>
            <td><button class="mini rojo" type="button" data-quitar="${a.id}">Quitar</button></td></tr>`).join('')}</tbody></table>` : '<div class="vacio">Nada apuntado este año.</div>';
}

const horas = (x) => `${(Math.round(x * 100) / 100).toLocaleString('es-ES', { maximumFractionDigits: 2 })} h`;
const larga = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).replace(/\./g, '');

/** Nombre y horas acumuladas de cada uno; la «i» dice en qué días las generó. */
function pintarBolsas() {
    const todas = [...bolsas.values()];
    const con = todas.filter((b) => b.saldo_h || b.planificado_h || b.festivos_trabajados || b.por_revisar || b.avisos);
    const sin = todas.filter((b) => !con.includes(b)).map((b) => b.nombre);
    $('bolsas').innerHTML = (con.map((b) => `<div class="persona-bolsa"><div class="q"><b>${esc(b.nombre)}</b>${b.por_revisar ? ' <span class="etiqueta e-ambar">por aprobar</span>' : b.avisos ? ' <span class="etiqueta e-ambar">por revisar</span>' : ''}${
        b.planificado_h ? `<small>Le quedarán ${horas(b.saldo_tras_planificado_h)} con lo que ya tiene cogido</small>` : ''}</div>
        <span class="h ${b.saldo_h < 0 ? 'menos' : ''}">${horas(b.saldo_h)}</span>
        <button class="btn-i" type="button" data-info="${esc(b.nombre)}" aria-label="En qué días generó sus horas ${esc(b.nombre)}">i</button></div>`).join('') || '<div class="vacio">Nadie tiene horas acumuladas.</div>')
        + (con.length && sin.length ? `<p class="nota">Sin horas: ${esc(sin.join(', '))}.</p>` : '');
}

/** En qué días generó sus horas y cuándo las ha recuperado. Para corregir, la bolsa completa. */
async function abrirInfo(nombre) {
    $('infoTitulo').textContent = nombre;
    $('info').innerHTML = '<div class="vacio">Cargando…</div>';
    $('veloInfo').classList.remove('hidden');
    const r = await api('GET', `/api/horarios?modulo=festivos&nombre=${encodeURIComponent(nombre)}`);
    if (!r.ok) { $('info').innerHTML = `<div class="vacio">${esc(r.datos.error || 'No se pudo cargar.')}</div>`; return; }
    const b = r.datos;
    $('infoTitulo').textContent = `${b.nombre}: ${horas(b.saldo_h)}`;
    const NOMBRE = { inicial: 'Lo que traía de antes', ajuste: 'Ajuste a mano' };
    const fila = (f, que, h, clase = '') => `<div class="info-fila"><div>${esc(larga(f))}<small>${esc(que)}</small></div><span class="h ${clase}">${h}</span></div>`;
    const generadas = b.festivos_generados || [];
    // El detalle ya lleva el nombre del festivo y su horario de ese día.
    const que = (g) => (NOMBRE[g.tipo] ? NOMBRE[g.tipo] + (g.detalle && !['Saldo de partida', 'Ajuste'].includes(g.detalle) ? `: ${g.detalle}` : '') : g.detalle || g.nombre);
    const gastadas = b.movimientos.filter((m) => m.horas < 0);
    const avisos = b.movimientos.filter((m) => m.tipo === 'aviso');
    $('info').innerHTML = `<h3>Días en que las generó</h3>${generadas.map((g) => fila(g.fecha, que(g), `+${horas(g.horas)}`, 'mas')).join('') || '<div class="info-fila"><small>Todavía ninguno.</small></div>'}
        ${gastadas.length ? `<h3>Días en que las recupera</h3>${gastadas.map((m) => fila(m.fecha, `${m.tipo === 'compensacion' ? 'Día libre' : m.detalle}${m.planificado ? ', aún por venir' : ''}`, horas(m.horas).replace('-', '−'), 'menos')).join('')}` : ''}
        ${avisos.length ? `<h3>Por revisar</h3>${avisos.map((m) => `<div class="info-fila"><div>${esc(larga(m.fecha))}<small>${esc(m.detalle)}</small></div></div>`).join('')}` : ''}
        ${b.saldo_h < 0 ? '<p class="nota">Está en negativo: ha recuperado más horas de las que constan. Seguramente le falta meter sus festivos de 2025 y 2026 en «Mis horas».</p>' : ''}
        ${esGerencia ? `<button class="gris" type="button" data-completa="${esc(b.nombre)}" style="width:100%;margin-top:14px">${b.declaraciones?.some((d) => d.estado === 'pendiente') ? 'Revisar lo que ha declarado' : 'Ver todo y corregir'}</button>` : ''}`;
}
$('bolsas').addEventListener('click', (e) => { const b = e.target.closest('[data-info]'); if (b) abrirInfo(b.dataset.info); });
$('btnCerrarInfo').addEventListener('click', () => $('veloInfo').classList.add('hidden'));
$('veloInfo').addEventListener('click', (e) => {
    if (e.target === $('veloInfo')) return $('veloInfo').classList.add('hidden');
    const b = e.target.closest('[data-completa]');
    if (b) { $('veloInfo').classList.add('hidden'); abrirBolsa(b.dataset.completa); }
});

/** A quién le quedan vacaciones por elegir y cuántas veces se lo ha recordado la app (api/_personal-avisos.js). */
function pintarFaltan() {
    const { anio: del, personas = [] } = (esGerencia && datos.sin_elegir) || {};
    $('faltanCard').classList.toggle('hidden', !personas.length);
    $('faltanTitulo').textContent = `Les faltan vacaciones de ${del} por elegir`;
    $('faltan').innerHTML = `<table><tbody>${personas.map((p) => `<tr><td><b>${esc(p.nombre)}</b></td><td>${n(p.quedan)} ${p.quedan === 1 ? 'día' : 'días'}</td><td>${p.veces
        ? `Avisado ${p.veces} ${p.veces === 1 ? 'vez' : 'veces'}, la última el ${corta(p.ultimo)}${p.llego ? '' : '<br><small class="menos">No le llegó: no tiene los avisos activados en el móvil</small>'}` : 'Sin avisar todavía'}</td></tr>`).join('')}</tbody></table>`;
}

/** Lo que ha pedido el equipo desde «Mis vacaciones» (api/_vacaciones-equipo.js), de cualquier año. También sale en «Hoy». */
function pintarPedidas() {
    const lista = esGerencia ? datos.pedidas || [] : [];
    $('pedidasCard').classList.toggle('hidden', !lista.length);
    $('pedidas').innerHTML = `<table><tbody>${lista.map((p) => `<tr><td><b>${esc(p.texto)}</b>${p.mensaje ? `<br>«${esc(p.mensaje)}»` : ''}${
        [p.problema, ...p.avisos].filter(Boolean).map((a) => `<br><small class="menos">⚠ ${esc(a)}</small>`).join('')}</td>
        <td>${p.problema ? '' : `<button class="azul" type="button" data-resolver="${p.id}" data-si="1">Aprobar</button> `}<button class="gris" type="button" data-resolver="${p.id}">Rechazar</button></td></tr>`).join('')}</tbody></table>`;
}
$('pedidas').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-resolver]');
    if (!b) return;
    const aprobar = b.dataset.si === '1';
    const nota = aprobar ? '' : prompt('¿Por qué? (lo verá la persona, opcional)');
    if (nota === null) return;
    b.disabled = true;
    const r = await api('POST', '/api/horarios?modulo=mis-vacaciones&accion=resolver', { id: Number(b.dataset.resolver), aprobar, nota });
    toast(r.ok ? [aprobar ? 'Aprobado.' : 'Rechazado.', ...(r.datos.avisos || [])].join(' ') : (r.datos.error || 'No se ha podido.'));
    cargar();
});

// Lo tecleado en otras filas no se pierde al confirmar una.
const escrito = new Map();

/** Gerencia: los días de vacaciones que pasan de 2026 no cuentan hasta que los confirma. La bolsa de horas pasa sola. */
function pintarConfirmar() {
    const lista = esGerencia ? datos.por_confirmar || [] : [];
    $('confirmarCard').classList.toggle('hidden', !lista.length);
    // Nunca relleno: lo que dice la app va escrito al lado y el número lo pone gerencia.
    $('confirmar').innerHTML = lista.map(({ nombre, vac, dias_2026: dias }) => {
        const que = vac.confirmado !== null ? `Ha cambiado desde que lo confirmaste: confirmaste ${n(vac.confirmado)}, ahora saldrían ${n(vac.propuesta)}`
            : vac.propuesta === null ? 'No hay vacaciones apuntadas en 2026: pon el número real' : `Según la app: ${n(vac.propuesta)} (${n(dias)} apuntadas)`;
        const h = bolsas.get(nombre)?.saldo_h;
        return `<div class="conf">
        <b>${esc(nombre)}</b>
        <span>${que}</span>
        <label>Vacaciones que pasan <input type="number" inputmode="decimal" min="-400" max="400" step="0.5" required data-de="${esc(nombre)}" value="${esc(escrito.get(nombre) ?? '')}"> días</label>
        ${h ? `<span>Bolsa de horas: <b class="${h < 0 ? 'menos' : ''}">${horas(h)}</b>, pasa sola</span>` : ''}
        <button class="azul" type="button" data-confirmar="${esc(nombre)}">Confirmar</button>
    </div>`;
    }).join('');
}

async function confirmarArrastre(boton) {
    const nombre = boton.dataset.confirmar;
    const dias = boton.closest('.conf').querySelector('input').value;
    if (dias === '') return toast('Pon un número (puede ser 0).');
    if (!confirm(`¿Sumar ${n(Number(dias))} días a las vacaciones de 2027 de ${nombre}?`)) return;
    boton.disabled = true;
    const r = await api('PUT', '/api/horarios?modulo=vacaciones&accion=saldo', { empleado: nombre, anio: 2027, arrastre_vacaciones: dias });
    if (!r.ok) { boton.disabled = false; return toast(r.datos.error || 'No se ha podido guardar.'); }
    escrito.delete(nombre);
    toast(`Confirmado: ${nombre}.`);
    cargar();
}

/** Los días de vacaciones que vienen del año anterior, ya sumados en «Quedan». */
function arrastreTexto({ vacaciones: v }) {
    const de = datos.anio - 1;
    return v.arrastre_sin_confirmar ? `<br><small>de ${de}: por confirmar</small>` : v.arrastre ? `<br><small>de ${de}: ${n(v.arrastre)} días</small>` : '';
}

function pintarCalendario() {
    $('mesTexto').textContent = MESES[mes];
    const dias = new Date(anio, mes + 1, 0).getDate();
    const fecha = (d) => `${anio}-${String(mes + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const festivos = new Set(datos.festivos.map((f) => f.fecha));
    const coincide = (f) => datos.coincidencias.some((c) => c.desde <= f && c.hasta >= f);
    const cab = Array.from({ length: dias }, (_, i) => {
        const f = fecha(i + 1);
        const ds = new Date(`${f}T12:00:00`).getDay();
        return `<th class="${festivos.has(f) ? 'festivo' : ''} ${coincide(f) ? 'coincide' : ''}" title="${esc(datos.festivos.find((x) => x.fecha === f)?.nombre || '')}">${'DLMXJVS'[ds]}<br>${i + 1}</th>`;
    }).join('');
    const filas = datos.personas.map((p) => {
        const suyas = datos.ausencias.filter((a) => a.empleado === p.nombre);
        const celdas = Array.from({ length: dias }, (_, i) => {
            const f = fecha(i + 1);
            const a = suyas.find((x) => x.desde <= f && (!x.hasta || x.hasta >= f));
            const ds = new Date(`${f}T12:00:00`).getDay();
            return a ? `<td class="${LETRA[a.tipo] || 'B'}" title="${esc(TIPO[a.tipo] || a.tipo)}">${LETRA[a.tipo] || ''}</td>` : `<td class="${ds === 0 || ds === 6 ? 'finde' : ''}"></td>`;
        }).join('');
        return `<tr><td class="nombre">${esc(p.nombre)}</td>${celdas}</tr>`;
    }).join('');
    $('calendario').innerHTML = `<table class="cal"><thead><tr><th></th>${cab}</tr></thead><tbody>${filas}</tbody></table>`;
}

async function prepararPdf() {
    const de = datos;
    const file = await pedirPdf(`/api/horarios?${new URLSearchParams({ modulo: 'vacaciones', anio: de.anio, centro: de.centro, formato: 'pdf' })}`, `Vacaciones ${de.anio} ${de.centro}.pdf`);
    if (datos === de) pdfListo = file;
    return file;
}

async function apuntar() {
    const cuerpo = { empleado: $('aEmpleado').value, tipo: $('aTipo').value, desde: $('aDesde').value, hasta: $('aHasta').value, horas_dia: $('aHoras').value };
    if (!cuerpo.empleado || !cuerpo.desde) return toast('Elige la persona y el día de inicio.');
    $('btnApuntar').disabled = true;
    let r = await api('POST', '/api/horarios?modulo=gestion&que=ausencia', cuerpo);
    if (r.datos.requiere_confirmacion) {
        if (confirm(`${r.datos.avisos.join('\n')}\n\n¿Lo apunto igualmente?`)) r = await api('POST', '/api/horarios?modulo=gestion&que=ausencia', { ...cuerpo, confirmar: true });
        else { $('btnApuntar').disabled = false; return toast('No se ha apuntado.'); }
    }
    $('btnApuntar').disabled = false;
    if (!r.ok) return toast(r.datos.error || 'No se ha podido apuntar.');
    toast(r.datos.avisos?.length ? `Apuntado. Ojo: ${r.datos.avisos.join(' ')}` : 'Apuntado.');
    $('aDesde').value = ''; $('aHasta').value = '';
    cargar();
}

function abrirSaldo(nombre) {
    const p = datos.personas.find((x) => x.nombre === nombre);
    editando = nombre;
    $('hojaTitulo').textContent = `${nombre} · ${anio}`;
    $('sVac').value = p.vacaciones.tocan;
    $('sArrastreL').classList.toggle('hidden', p.vacaciones.arrastre === undefined);
    $('sArrastre').value = p.vacaciones.arrastre_a_mano ? p.vacaciones.arrastre : '';
    $('sArrastre').placeholder = p.vacaciones.arrastre_sin_confirmar ? 'por confirmar' : `automático: ${p.vacaciones.arrastre}`;
    alAbrir = Object.fromEntries(CAMPOS.map(([id]) => [id, $(id).value]));
    $('velo').classList.remove('hidden');
}

const CAMPOS = [['sVac', 'vacaciones_dias'], ['sArrastre', 'arrastre_vacaciones']];
let alAbrir = {};

async function guardarSaldo(e) {
    e.preventDefault();
    const cambiados = CAMPOS.filter(([id]) => $(id).value !== alAbrir[id]).map(([id, campo]) => [campo, $(id).value]);
    const r = await api('PUT', '/api/horarios?modulo=vacaciones&accion=saldo', { empleado: editando, anio, ...Object.fromEntries(cambiados) });
    if (!r.ok) return toast(r.datos.error || 'No se ha podido guardar.');
    $('velo').classList.add('hidden');
    toast('Guardado.');
    cargar();
}

$('anioAntes').addEventListener('click', () => { anio--; cargar(); });
$('anioDespues').addEventListener('click', () => { anio++; cargar(); });
// De diciembre a enero (o al revés) cambia el año, y con él los datos.
function cambiarMes(paso) {
    const d = new Date(anio, mes + paso, 1);
    const otroAnio = d.getFullYear() !== anio;
    anio = d.getFullYear();
    mes = d.getMonth();
    if (otroAnio) cargar();
    else if (datos) pintarCalendario();
}
$('mesAntes').addEventListener('click', () => cambiarMes(-1));
$('mesDespues').addEventListener('click', () => cambiarMes(1));
$('btnPdf').addEventListener('click', (e) => compartirPdf(e.currentTarget, pdfListo, prepararPdf));
$('selCentro').addEventListener('change', () => { localStorage.setItem('vacacionesCentro', $('selCentro').value); cargar(); });
$('btnApuntar').addEventListener('click', apuntar);
$('confirmar').addEventListener('input', (e) => { escrito.set(e.target.dataset.de, e.target.value); });
$('confirmar').addEventListener('click', (e) => { const b = e.target.closest('[data-confirmar]'); if (b) confirmarArrastre(b); });
$('tabla').addEventListener('click', (e) => {
    const b = e.target.closest('[data-editar]'); if (b) abrirSaldo(b.dataset.editar);
});
$('aTipo').addEventListener('change', () => $('aHorasL').classList.toggle('hidden', $('aTipo').value !== 'compensacion'));
$('btnCerrarBolsa').addEventListener('click', () => { $('veloBolsa').classList.add('hidden'); cargar(); });

async function abrirBolsa(nombre) {
    $('bolsaTitulo').textContent = `Bolsa de festivos · ${nombre}`;
    $('bolsa').innerHTML = '<div class="vacio">Cargando…</div>';
    $('veloBolsa').classList.remove('hidden');
    const r = await api('GET', `/api/horarios?modulo=festivos&nombre=${encodeURIComponent(nombre)}`);
    if (!r.ok) { $('bolsa').innerHTML = `<div class="vacio">${esc(r.datos.error || 'No se pudo cargar.')}</div>`; return; }
    pintarBolsa($('bolsa'), r.datos, { gerencia: esGerencia, alCambiar: () => abrirBolsa(nombre), aviso: toast });
}
$('lista').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-quitar]');
    if (!b || !confirm('¿Quitar esta ausencia?')) return;
    const r = await api('DELETE', `/api/horarios?modulo=gestion&que=ausencia&id=${b.dataset.quitar}`);
    toast(r.ok ? 'Quitada.' : (r.datos.error || 'No se ha podido.'));
    cargar();
});
$('hoja').addEventListener('submit', guardarSaldo);
$('btnCerrar').addEventListener('click', () => $('velo').classList.add('hidden'));
cargarCentros().then(cargar);
