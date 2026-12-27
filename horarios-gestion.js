// Horarios automáticos — pantalla de gerencia/encargado (api/_horarios-modulos.js, módulo gestion).

const API = '/api/horarios';
const params = new URLSearchParams(location.search);
const CENTRO = params.get('centro') || 'Corte de Manga';
const ESTADOS = {
    programada: 'Programada', abierta: 'Plazo abierto', cerrada: 'Plazo cerrado', generando: 'Generando…',
    generada: 'Generada: falta validar', publicada: 'Publicada',
};
const TIPOS = { libre: 'Librar', manana: 'Mañana', tarde: 'Tarde' };
let fichas = [];

const token = () => sessionStorage.getItem('adminToken') || sessionStorage.getItem('encargadoToken') || '';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ddmm = (f) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;
const cuando = (ms) => ms ? new Date(Number(ms)).toLocaleString('es-ES', { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' }) : '';
const diaSemana = (f) => new Date(`${f}T12:00:00Z`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });

async function api(metodo, query, cuerpo, { salirSiNoAutorizado = metodo === 'GET' } = {}) {
    const r = await fetch(`${API}?${new URLSearchParams({ modulo: 'gestion', centro: CENTRO, ...query })}`, {
        method: metodo,
        headers: { 'Content-Type': 'application/json', 'x-auth-token': token() },
        body: cuerpo ? JSON.stringify(cuerpo) : undefined,
        cache: 'no-store',
    });
    if (salirSiNoAutorizado && siNoAutorizado(r, 'login-encargado.html')) return { ok: false, datos: {} };
    let datos = {};
    try { datos = await r.json(); } catch { /* sin cuerpo */ }
    return { ok: r.ok, status: r.status, datos };
}

function toast(texto) {
    const t = document.getElementById('toast');
    t.textContent = texto;
    t.classList.add('visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.remove('visible'), texto.length > 60 ? 7000 : 3500);
}

// ── Semanas ────────────────────────────────────────────────────────────────────────────────
// Lo pedido («Generar ahora», «Abrir plazo ya») queda en cola hasta que el motor lo recoge: mientras
// tanto la lista se refresca sola y, al acabar, se avisa y se abre el resultado.
let colaAntes = null;
let refresco = null;
const ESPERA_MAX_MS = 8 * 60_000;

function avisoCola(cola, inmediato) {
    const partes = [];
    if (!inmediato) partes.push(`<div class="aviso warn"><b>«Generar» todavía no es al momento.</b> Falta conectar la llave de GitHub
        (GITHUB_DISPATCH_TOKEN en Vercel). Mientras, lo pedido se hace cuando pasa el motor, que no tiene hora fija.</div>`);
    for (const c of cola) {
        const min = Math.max(0, Math.round((Date.now() - c.creado_en) / 60_000));
        const que = c.accion === 'abrir' ? 'Abriendo el plazo de la semana' : 'Generando el horario de la semana';
        const lento = Date.now() - c.creado_en > ESPERA_MAX_MS ? ' GitHub va lento: te llegará el aviso cuando esté.' : '';
        partes.push(`<div class="aviso info" data-cola="${esc(c.lunes)}">⏳ ${que} del ${ddmm(c.lunes)}… (pedido hace ${min} min).${lento}</div>`);
    }
    return partes.join('');
}

function vigilarCola(cola, semanas) {
    if (colaAntes) {
        for (const c of colaAntes) {
            if (cola.some((x) => x.lunes === c.lunes && x.accion === c.accion)) continue;
            const s = semanas.find((x) => x.lunes === c.lunes);
            if (s?.resumen?.error) toast(`No se pudo generar la semana del ${ddmm(c.lunes)}: mira el aviso en la semana.`);
            else if (c.accion === 'generar') { toast(`Listo: horario de la semana del ${ddmm(c.lunes)} generado.`); verSemana(c.lunes); }
            else toast(`Plazo de la semana del ${ddmm(c.lunes)} abierto.`);
        }
    }
    colaAntes = cola;
    clearTimeout(refresco);
    const esperando = cola.some((c) => Date.now() - c.creado_en < ESPERA_MAX_MS);
    if (esperando) refresco = setTimeout(() => (document.visibilityState === 'visible' ? cargarSemanas() : vigilarCola(cola, semanas)), 10_000);
}

async function cargarSemanas() {
    const r = await api('GET', { que: 'semanas' });
    const cont = document.getElementById('semanas');
    const semanas = (r.datos.semanas || []).slice().sort((a, b) => a.lunes.localeCompare(b.lunes));
    const cola = r.datos.cola || [];
    const enCola = (lunes) => cola.find((c) => c.lunes === lunes);
    const cabecera = r.ok ? avisoCola(cola, r.datos.inmediato !== false) : '';
    if (!semanas.length) {
        cont.innerHTML = cabecera + '<div class="aviso info">Aún no hay semanas. El motor las programa solo, 4 semanas antes de cada lunes. También puedes abrir el plazo de una semana a mano.</div>';
    } else {
        cont.innerHTML = cabecera + semanas.map((s) => {
            const plazo = s.estado === 'programada' ? `abre ${cuando(s.abre_en)}` : s.estado === 'abierta' ? `cierra ${cuando(s.cierra_en)}` : '';
            const error = s.resumen?.error ? `<div class="aviso error" style="width:100%">No se pudo generar: ${esc(s.resumen.error)}</div>` : '';
            return `<div class="fila">
                <div><b>Semana del ${ddmm(s.lunes)}</b> <span class="chip ${s.estado}">${ESTADOS[s.estado] || s.estado}</span>
                    <div class="sub">${esc(plazo)}${plazo ? ' · ' : ''}${s.peticiones} ${s.peticiones === 1 ? 'petición' : 'peticiones'}</div></div>
                <div class="botones">
                    <button class="gris" data-ver="${s.lunes}" type="button">Ver</button>
                    ${enCola(s.lunes) ? `<button class="verde" type="button" disabled>${enCola(s.lunes).accion === 'abrir' ? 'Abriendo…' : 'Generando…'}</button>` : `
                    ${s.estado === 'programada' ? `<button class="azul" data-abrir="${s.lunes}" type="button">Abrir plazo ya</button>` : ''}
                    ${sessionStorage.getItem('adminToken') && ['generada', 'cerrada'].includes(s.estado) && (Number(s.cierra_en) > Date.now() || s.lunes > hoyIso())
                        ? `<button class="azul" data-reabrir="${s.lunes}" data-cierra="${s.cierra_en}" type="button">Reabrir plazo</button>` : ''}
                    ${sessionStorage.getItem('adminToken') && s.estado === 'publicada' && s.lunes > hoyIso()
                        ? `<button class="azul" data-borrador="${s.lunes}" type="button">Reabrir</button>` : ''}
                    ${s.estado !== 'publicada' ? `<button class="verde" data-generar="${s.lunes}" type="button">${s.estado === 'generada' ? 'Volver a generar' : 'Generar ahora'}</button>` : ''}`}
                </div>${error}</div>`;
        }).join('');
    }
    const extra = document.createElement('div');
    extra.className = 'form';
    // Arriba del todo: abajo quedaba debajo de una docena de semanas y no se encontraba.
    extra.innerHTML = `<b style="width:100%;font-size:14px">¿Una semana que no está en la lista? Elige su lunes</b>
        <label>Lunes<input type="date" id="otraSemana"></label>
        <button class="azul" type="button" id="btnAbrirOtra">Abrir plazo</button>
        <button class="verde" type="button" id="btnGenerarOtra">Generar sin peticiones</button>`;
    cont.prepend(extra);
    cont.querySelectorAll('[data-ver]').forEach((b) => b.addEventListener('click', () => verSemana(b.dataset.ver)));
    cont.querySelectorAll('[data-abrir]').forEach((b) => b.addEventListener('click', () => lanzar('abrir', b.dataset.abrir, b)));
    cont.querySelectorAll('[data-reabrir]').forEach((b) => b.addEventListener('click', () => reabrir(b.dataset.reabrir, Number(b.dataset.cierra), b)));
    cont.querySelectorAll('[data-borrador]').forEach((b) => b.addEventListener('click', () => volverABorrador(b.dataset.borrador, b)));
    cont.querySelectorAll('[data-generar]').forEach((b) => b.addEventListener('click', () => lanzar('generar', b.dataset.generar, b)));
    const otra = () => {
        const v = document.getElementById('otraSemana').value;
        if (!v || new Date(`${v}T12:00:00Z`).getUTCDay() !== 1) { toast('Elige un lunes'); return null; }
        return v;
    };
    document.getElementById('btnAbrirOtra').addEventListener('click', (e) => { const v = otra(); if (v) lanzar('abrir', v, e.target); });
    document.getElementById('btnGenerarOtra').addEventListener('click', (e) => { const v = otra(); if (v) lanzar('generar', v, e.target); });
    if (r.ok) vigilarCola(cola, semanas);
}

// Reabrir el plazo de una semana generada sin publicar (solo gerencia): se descarta la propuesta del
// motor (lo puesto a mano y lo validado se quedan), el equipo recibe el aviso para pedir sus días y,
// al cerrarse el plazo, se genera de nuevo. Si su plazo ya pasó (una semana generada «al momento»),
// se elige hasta qué día pueden pedir (Coran, 9 dic 2026: semana del 21/12).
const hoyIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date());
const masDias = (f, n) => new Date(Date.parse(`${f}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
async function reabrir(lunes, cierra, boton) {
    // Con menos de dos días por delante también se elige: el motor siempre da dos días como poco.
    if (cierra <= Date.now() + 2 * 86400000) { elegirHasta(lunes, boton); return; }
    if (!confirm(`¿Reabrir el plazo de peticiones de la semana del ${ddmm(lunes)} hasta el ${cuando(cierra)}?\n\nSe descarta la propuesta generada (lo puesto a mano y lo validado se quedan), al equipo le llega el aviso para pedir sus días y, al cerrarse el plazo, se genera de nuevo con todas las peticiones.`)) return;
    await enviarReapertura(lunes, null, boton);
}

function elegirHasta(lunes, boton) {
    const minimo = masDias(hoyIso(), 2);
    const maximo = masDias(lunes, -1);
    if (minimo > maximo) { toast('Esta semana empieza demasiado pronto para abrir plazo: retócala a mano.'); return; }
    const caja = document.createElement('div');
    caja.className = 'form';
    caja.style.cssText = 'width:100%;margin-top:8px';
    caja.innerHTML = `<label>Pueden pedir hasta el<input type="date" min="${minimo}" max="${maximo}" value="${minimo}"></label>
        <button class="azul" type="button" data-ok>Reabrir plazo</button><button class="gris" type="button" data-no>Cancelar</button>
        <span class="sub" style="width:100%">Cierra ese día a las 23:59. Se descarta la propuesta generada (lo puesto a mano y lo validado se quedan) y al equipo le llega el aviso.</span>`;
    boton.closest('.fila').appendChild(caja);
    boton.disabled = true;
    caja.querySelector('[data-no]').addEventListener('click', () => { caja.remove(); boton.disabled = false; });
    caja.querySelector('[data-ok]').addEventListener('click', async (e) => {
        const hasta = caja.querySelector('input').value;
        if (!hasta || hasta < minimo || hasta > maximo) { toast(`Elige un día entre el ${ddmm(minimo)} y el ${ddmm(maximo)}`); return; }
        await enviarReapertura(lunes, hasta, e.target);
    });
}

// Reabrir una semana ya publicada (solo gerencia, antes de que empiece): vuelve a borrador con sus
// turnos, y aparecen los botones de siempre (Coran, 26 dic 2026: semana del 18/01).
async function volverABorrador(lunes, boton) {
    if (!confirm(`¿Reabrir la semana del ${ddmm(lunes)}, que ya está publicada?\n\nVuelve a ser un borrador: no se borra ningún turno, pero el equipo deja de verla y le llega el aviso de que se está rehaciendo.\n\nDespués puedes retocarla, volver a generarla o reabrir el plazo para que pidan días. Acuérdate de publicarla otra vez.`)) return;
    boton.disabled = true;
    const r = await api('POST', { accion: 'borrador', lunes }, null, { salirSiNoAutorizado: false });
    toast(r.datos.mensaje || r.datos.error || (r.ok ? 'Hecho' : 'No se ha podido'));
    boton.disabled = false;
    if (!r.ok) return;
    await cargarSemanas();
    await verSemana(lunes);
}

async function enviarReapertura(lunes, hasta, boton) {
    boton.disabled = true;
    const r = await api('POST', { accion: 'reabrir', lunes, ...(hasta ? { hasta } : {}) }, null, { salirSiNoAutorizado: false });
    toast(r.datos.mensaje || r.datos.error || (r.ok ? 'Hecho' : 'No se ha podido'));
    boton.disabled = false;
    cargarSemanas();
}

async function lanzar(accion, lunes, boton) {
    const pregunta = accion === 'abrir'
        ? `¿Abrir ya el plazo de peticiones de la semana del ${ddmm(lunes)}? Le llegará un aviso a todo el equipo.`
        : `¿Generar el horario de la semana del ${ddmm(lunes)}? Sustituye lo generado antes que no esté validado (lo validado y lo puesto a mano no se toca).`;
    if (!confirm(pregunta)) return;
    boton.disabled = true;
    const r = await api('POST', { accion, lunes }, null, { salirSiNoAutorizado: false });
    toast(r.datos.mensaje || r.datos.error || (r.ok ? 'Hecho' : 'No se ha podido'));
    boton.disabled = false;
    cargarSemanas();
}

function tablaHoras(res) {
    const horas = res.horas || {};
    const nombres = Object.keys(horas).sort();
    if (!nombres.length) return '';
    const fichaDe = (n) => fichas.find((f) => f.empleado.trim().toLowerCase() === n.trim().toLowerCase());
    return `<table><tr><th>Persona</th><th>Horas</th><th>Contrato</th></tr>${nombres.map((n) => {
        const f = fichaDe(n);
        return `<tr><td>${esc(n)}</td><td>${hh(horas[n])} h</td><td>${f ? `${f.horas_contrato} h${f.horas_max ? ` (hasta ${f.horas_max})` : ''}${res.horas_le_tocan?.[n] !== undefined ? `<br><span class="sub">esta semana le tocan ${hh(res.horas_le_tocan[n])}</span>` : ''}` : ''}</td></tr>`;
    }).join('')}</table>`;
}

const PREGUNTA = { pendiente: 'Se le ha preguntado si salen de su bolsa: aún no contesta.', si: 'Ha dicho que sí: salen de su bolsa.', no: 'Ha dicho que no: su bolsa no se toca. Háblalo en persona.',
    sin_horas: 'No le llega la bolsa: no se le ha preguntado ni se le resta nada.' };
const hh = (x) => String(x).replace('.', ',');
/** A quién le faltan horas de contrato, por qué y qué lo arregla (Coran, 26 dic 2026). */
function faltanDeContrato(xs, publicada) {
    if (!xs?.length) return '';
    return `<div class="aviso warn"><b>Por debajo de su contrato:</b><ul style="margin:6px 0 0 18px">${xs.map((x) => `<li style="margin-bottom:6px"><b>${esc(x.empleado)}: ${hh(x.hechas)} h de ${hh(x.objetivo)}.</b> ${
        esc(PREGUNTA[x.pregunta] || (publicada ? String(x.motivo).replace(/ (Al publicar|Se arregla si) .*$/, '').replace('vuelve a generar la semana o ponle', 'ponle') : x.motivo))}</li>`).join('')}</ul></div>`;
}

function informe(res, faltanHoras, publicada) {
    if (!res || !Object.keys(res).length) return '<div class="sub">Aún no se ha generado.</div>';
    if (res.error) return `<div class="aviso error">No se pudo generar: ${esc(res.error)}</div>`;
    const faltan = Object.entries(res.horas_que_faltan || {});
    const podrian = res.podrian_hacerlas || [];
    const partes = [];
    partes.push(faltan.length
        ? `<div class="aviso warn"><b>Faltan horas:</b> ${faltan.map(([a, h]) => `${h} h de ${a}`).join(' y ')}, que van a extras (abajo, los turnos).${podrian.length ? `<br>Podrían hacerlas en vez de extras: ${podrian.map((p) => `${esc(p.empleado)} (hasta ${p.horas_hasta_40} h más)`).join(', ')}.` : ''}</div>`
        : '<div class="aviso info">No hacen falta extras.</div>');
    // Horas de más de quien se ofreció (22 dic 2026): van aparte en el cierre del mes.
    const deMas = Object.entries(res.horas_de_mas || {});
    if (deMas.length) {
        const anio = res.extraordinarias_anio || {};
        partes.push(`<div class="aviso info"><b>Horas de más:</b> ${deMas.map(([n, x]) => `${esc(n)} ${x.horas} h (${esc(x.tipo)})`).join(', ')}. Se ofrecieron ellos; se pagan aparte.${
            Object.keys(anio).length ? `<br>Extraordinarias en el año, con esta semana: ${Object.entries(anio).map(([n, x]) => `${esc(n)} ${x.horas} de ${x.tope} h`).join(', ')}.` : ''}</div>`);
    }
    partes.push(faltanDeContrato(faltanHoras, publicada));
    if ((res.incidencias || []).length) partes.push(`<div class="aviso error"><b>${res.incidencias.length} reglas sin cumplir</b> — revísalo antes de validar:<br>${res.incidencias.map((i) => `${esc(i.codigo)} ${esc(i.empleado || '')} ${i.fecha ? ddmm(i.fecha) : ''} ${esc(i.detalle || '')}`).join('<br>')}</div>`);
    if ((res.conflictos || []).length) partes.push(`<div class="aviso info">Turnos que ya estaban puestos a mano y se han respetado: ${res.conflictos.map(esc).join('; ')}.</div>`);
    partes.push(tablaHoras(res));
    return partes.join('');
}

async function verSemana(lunes) {
    const r = await api('GET', { que: 'semana', lunes });
    const { semana, peticiones = [], huecos = [], dias = [], horasMas = [], faltanHoras = [], sinPublicar } = r.datos;
    const especiales = dias.filter((d) => d.clase);
    const div = document.getElementById('detalleSemana');
    div.classList.remove('hidden');
    div.innerHTML = `
        <div class="bloque"><h3>Semana del ${ddmm(lunes)} — ${ESTADOS[semana?.estado] || 'sin programar'}</h3>
            <p style="margin:6px 0 8px"><a class="boton azul" style="display:inline-block;padding:8px 12px;border-radius:8px;background:#2563eb;color:#fff;text-decoration:none;font-weight:600" href="/cuadrante.html?centro=${encodeURIComponent(CENTRO)}&lunes=${lunes}">Ver cuadrante</a></p>
            ${esGerencia() && sinPublicar ? `<p style="margin-bottom:8px"><button class="verde" type="button" id="btnPublicar">Validar y publicar (${sinPublicar.turnos} ${sinPublicar.turnos === 1 ? 'turno' : 'turnos'} sin publicar)</button></p><div id="confirmarPublicar"></div>` : ''}
            ${semana?.estado === 'generada' ? '<div class="aviso info">El horario está en «Horario de turno» como pendiente: el encargado puede retocarlo ahí y gerencia lo valida aquí o en Administración → Horarios. Antes de publicar se vuelven a comprobar las reglas; al publicar, a cada uno le llega el aviso.</div>' : ''}</div>
        <div class="bloque"><h3>Festivos y días especiales</h3>${especiales.length
            ? `<table>${especiales.map((d) => `<tr><td>${diaSemana(d.fecha)}</td><td><b>${esc(d.texto)}</b></td><td>${esc(d.detalle || 'como su día')}</td></tr>`).join('')}</table>
               <p class="sub" style="margin-top:6px">Así lo cubre el generador. Si quieres más gente un día, ponle un refuerzo en Festivos → Días especiales y vuelve a generar.</p>`
            : '<div class="sub">Ninguno esta semana: cada día con su gente de siempre.</div>'}</div>
        <div class="bloque"><h3>Informe de horas</h3>${informe(semana?.resumen, faltanHoras, semana?.estado === 'publicada')}</div>
        <div class="bloque"><h3>Turnos para extras</h3>${huecos.length ? `<table><tr><th>Día</th><th>Área</th><th>Horario</th><th>Quién lo cubre</th></tr>
            ${huecos.map((h) => `<tr><td>${diaSemana(h.fecha)}</td><td>${esc(h.area)}</td><td>${esc(h.inicio)}–${esc(h.fin)}</td>
            <td><input type="text" value="${esc(h.quien)}" data-hueco="${h.id}" placeholder="Nombre del extra"></td></tr>`).join('')}</table>` : '<div class="sub">Ninguno.</div>'}</div>
        <div class="bloque"><h3>Se ofrecen para horas de más (${horasMas.length})</h3>${horasMas.length ? `<table><tr><th>Persona</th><th>Como mucho</th><th>Cuándo puede</th></tr>
            ${horasMas.map((o) => `<tr><td>${esc(o.empleado)}</td><td>${o.max ?? '—'} h (${esc(o.tipo)})</td>
            <td>${o.dias.map((x) => `${diaSemana(x.fecha)} ${esc(x.desde)}–${esc(x.hasta)}`).join('<br>')}</td></tr>`).join('')}</table>
            <p class="sub" style="margin-top:6px">El generador les da horas de más solo en esos días y horas, y antes que dejar un turno para un extra. Si se ofrecen después de generar, vuelve a generar.</p>`
            : '<div class="sub">Nadie. Para que alguien pueda ofrecerse, ponle sus «Horas de más» en Plantilla.</div>'}</div>
        <div class="bloque"><h3>Peticiones del equipo (${peticiones.length})</h3>${peticiones.length ? `<table><tr><th>Persona</th><th>Día</th><th>Pide</th><th>Cuándo</th></tr>
            ${peticiones.map((p) => `<tr><td>${esc(p.empleado)}</td><td>${diaSemana(p.fecha)}</td><td>${TIPOS[p.tipo] || esc(p.tipo)}</td><td>${cuando(p.creado_en)}</td></tr>`).join('')}</table>` : '<div class="sub">Ninguna.</div>'}</div>`;
    div.querySelectorAll('[data-hueco]').forEach((inp) => inp.addEventListener('change', async () => {
        const r2 = await api('PUT', { que: 'hueco' }, { id: inp.dataset.hueco, quien: inp.value }, { salirSiNoAutorizado: false });
        toast(r2.ok ? 'Guardado' : (r2.datos.error || 'No se ha podido guardar'));
    }));
    document.getElementById('btnPublicar')?.addEventListener('click', (e) => {
        if (confirm(`¿Publicar el horario de la semana del ${ddmm(lunes)}? A cada persona le llega el aviso.`)) publicar(lunes, sinPublicar.semana, false, e.target);
    });
    div.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Publicar vuelve a comprobar las reglas en el servidor (se retoca a mano después de generar). Si
// alguna no se cumple, se enseña la lista y hay que decir «Publicar igualmente»; queda apuntado quién.
async function publicar(lunes, semana, confirmar, boton) {
    boton.disabled = true;
    let r = null;
    let datos = {};
    try {
        r = await fetch(API, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-auth-token': token() },
            body: JSON.stringify({ semana, centro: CENTRO, estado: 'validado', confirmar }) });
        datos = await r.json();
    } catch { /* sin red o sin cuerpo */ }
    boton.disabled = false;
    const caja = document.getElementById('confirmarPublicar');
    if (r?.status === 409 && datos.requiere_confirmacion) {
        const n = datos.incidencias.length;
        caja.innerHTML = `<div class="aviso error"><b>Todavía sin publicar: ${n === 1 ? 'una regla sin cumplir' : `${n} reglas sin cumplir`}</b>
            <ul style="margin:6px 0 8px 18px">${datos.incidencias.map((i) => `<li>${esc(i.texto)}</li>`).join('')}</ul>
            <div class="botones"><button class="ambar" type="button" id="btnIgualmente">Publicar igualmente</button>
            <button class="gris" type="button" id="btnNoPublicar">Cancelar</button></div>
            <div style="margin-top:6px">Si publicas así, queda apuntado quién lo ha confirmado y qué reglas no se cumplían.</div></div>`;
        document.getElementById('btnIgualmente').addEventListener('click', (e) => publicar(lunes, semana, true, e.target));
        document.getElementById('btnNoPublicar').addEventListener('click', () => { caja.innerHTML = ''; });
        return;
    }
    if (!r?.ok) { toast(datos.error || 'No se ha podido publicar'); return; }
    toast('Horario publicado');
    await cargarSemanas();
    await verSemana(lunes);
}

// ── Plantilla ──────────────────────────────────────────────────────────────────────────────
async function cargarFichas() {
    const r = await api('GET', { que: 'fichas' });
    fichas = r.datos.fichas || [];
    const t = document.getElementById('tablaFichas');
    t.innerHTML = `<tr><th>Persona</th><th>Sala</th><th>Cocina</th><th>Horas</th><th>Máx.</th><th title="Horas de más por semana que puede ofrecer, como mucho. 0 o vacío: no puede ofrecerse.">Horas de más</th><th>Producción</th><th>Abre</th><th>Cierra</th>
        <th>Turno fijo</th><th>Prefiere</th><th>Alta</th><th>Baja</th><th></th></tr>` + fichas.map((f, i) => {
        const areas = String(f.areas).split(',');
        return `<tr data-i="${i}" style="${f.activo ? '' : 'opacity:.5'}">
            <td><b>${esc(f.empleado)}</b></td>
            <td><input type="checkbox" data-c="sala" ${areas.includes('sala') ? 'checked' : ''}></td>
            <td><input type="checkbox" data-c="cocina" ${areas.includes('cocina') ? 'checked' : ''}></td>
            <td><input type="number" min="0" max="40" step="0.5" data-c="horas_contrato" value="${f.horas_contrato}"></td>
            <td><input type="number" min="0" max="40" step="0.5" data-c="horas_max" value="${f.horas_max ?? ''}" placeholder="="></td>
            <td><input type="number" min="0" max="20" step="0.5" data-c="horas_mas_max" value="${Number(f.horas_mas_max) || ''}" placeholder="0" title="Horas de más por semana que puede ofrecer, como mucho. Jornada completa: hasta 5 (extraordinarias). Media jornada: por debajo de 40 h en total (complementarias)."></td>
            <td><input type="checkbox" data-c="produccion" ${f.produccion ? 'checked' : ''}></td>
            <td><input type="checkbox" data-c="puede_abrir" ${f.puede_abrir ? 'checked' : ''}></td>
            <td><input type="checkbox" data-c="puede_cerrar" ${f.puede_cerrar ? 'checked' : ''}></td>
            <td><input type="text" data-c="turno_fijo" value="${esc(f.turno_fijo)}" placeholder="—" title="Turno fijo, p. ej. 10:00-18:00" style="width:105px"></td>
            <td><select data-c="preferencia" title="«Prefiere» se respeta si se puede; «Solo» es obligatorio"><option value="">—</option>${[['manana', 'Prefiere mañanas'], ['tarde', 'Prefiere tardes'], ['solo_manana', 'Solo mañanas'], ['solo_tarde', 'Solo tardes']]
                .map(([v, t]) => `<option value="${v}" ${f.preferencia === v ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
            <td><input type="date" data-c="alta" value="${esc(f.alta)}"></td>
            <td><input type="date" data-c="baja" value="${esc(f.baja)}"></td>
            <td><button class="azul" type="button" data-guardar="${i}">Guardar</button></td></tr>`;
    }).join('');
    t.querySelectorAll('[data-guardar]').forEach((b) => b.addEventListener('click', () => guardarFicha(Number(b.dataset.guardar), b)));
    const sin = r.datos.sinFicha || [];
    document.getElementById('sinFicha').innerHTML = sin.length
        ? `<div class="aviso info">Sin ficha de horario (el generador no los tiene en cuenta): ${sin.map((n) => `<button class="gris" type="button" data-alta="${esc(n)}" style="margin:2px">+ ${esc(n)}</button>`).join('')}</div>`
        : '';
    document.querySelectorAll('[data-alta]').forEach((b) => b.addEventListener('click', async () => {
        const r2 = await api('PUT', { que: 'ficha' }, { empleado: b.dataset.alta, centro: CENTRO, areas: 'sala', horas_contrato: 0 }, { salirSiNoAutorizado: false });
        toast(r2.ok ? 'Ficha creada: ponle sus horas y guarda' : (r2.datos.error || 'No se ha podido'));
        cargarFichas();
    }));
    const opciones = fichas.filter((f) => f.activo).map((f) => `<option>${esc(f.empleado)}</option>`).join('');
    document.getElementById('aEmpleado').innerHTML = opciones;
    document.getElementById('rEmpleado').innerHTML = opciones;
}

/** «9:00-17:00» → «09:00-17:00»; '' si está vacío y null si no es un turno (antes se guardaba vacío sin avisar). */
function turnoFijo(texto) {
    const t = String(texto || '').trim();
    if (!t) return '';
    const m = /^(\d{1,2}):([0-5]\d)\s*[-–]\s*(\d{1,2}):([0-5]\d)$/.exec(t);
    if (!m || Number(m[1]) > 23 || Number(m[3]) > 23) return null;
    return `${m[1].padStart(2, '0')}:${m[2]}-${m[3].padStart(2, '0')}:${m[4]}`;
}

async function guardarFicha(i, boton) {
    const fila = document.querySelector(`#tablaFichas tr[data-i="${i}"]`);
    const v = (c) => fila.querySelector(`[data-c="${c}"]`);
    const areas = ['sala', 'cocina'].filter((a) => v(a).checked).join(',');
    const cuerpo = {
        empleado: fichas[i].empleado, centro: CENTRO, areas, horas_contrato: Number(v('horas_contrato').value),
        horas_max: v('horas_max').value === '' ? null : Number(v('horas_max').value), produccion: v('produccion').checked,
        horas_mas_max: v('horas_mas_max').value === '' ? 0 : Number(v('horas_mas_max').value),
        puede_abrir: v('puede_abrir').checked, puede_cerrar: v('puede_cerrar').checked, turno_fijo: turnoFijo(v('turno_fijo').value),
        preferencia: v('preferencia').value, alta: v('alta').value, baja: v('baja').value,
    };
    if (!areas) { toast('Marca al menos sala o cocina'); return; }
    // Una casilla vaciada no es un contrato de 0 h.
    if (v('horas_contrato').value === '') { toast('Pon las horas de contrato.'); return; }
    if (cuerpo.turno_fijo === null) { toast('Turno fijo no válido: pon algo como 10:00-18:00.'); return; }
    boton.disabled = true;
    const r = await api('PUT', { que: 'ficha' }, cuerpo, { salirSiNoAutorizado: false });
    toast(r.ok ? 'Guardado' : (r.datos.error || 'No se ha podido guardar'));
    boton.disabled = false;
}

// ── Calendario y ausencias ─────────────────────────────────────────────────────────────────
// Refuerzos de un día especial: el motor los guarda en franjas de media hora desde las 7:30.
let especiales = [];
const franjaAHora = (s) => { const m = 7 * 60 + 30 + 30 * s; return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const refuerzosDe = (e) => { try { return JSON.parse(e.refuerzos || '[]'); } catch { return []; } };
async function cargarCalendario() {
    const r = await api('GET', { que: 'calendario' });
    const hoy = new Date().toISOString().slice(0, 10);
    // Solo los festivos de este local (los de Madrid y Barcelona no son los mismos).
    const deAqui = (f) => !f.centros || f.centros.split(',').map((c) => c.trim().toLowerCase()).includes(CENTRO.toLowerCase());
    const festivos = (r.datos.festivos || []).filter((f) => f.fecha >= hoy && deAqui(f));
    document.getElementById('tablaFestivos').innerHTML = '<tr><th>Fecha</th><th>Festivo</th><th>De</th><th>Cómo va</th><th></th></tr>' +
        festivos.map((f) => `<tr><td>${new Date(`${f.fecha}T12:00:00Z`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}</td>
        <td>${esc(f.nombre)}</td><td>${f.centros ? esc(f.centros.split(',').join(', ')) : 'Todos'}</td><td><select data-modo="${f.fecha}" data-nombre="${esc(f.nombre)}"><option value="fuerte" ${f.modo !== 'normal' ? 'selected' : ''}>Fuerte</option><option value="normal" ${f.modo === 'normal' ? 'selected' : ''}>Normal</option></select></td>
        <td><button class="rojo" type="button" data-borrar-festivo="${f.fecha}">Quitar</button></td></tr>`).join('');
    document.querySelectorAll('[data-modo]').forEach((s) => s.addEventListener('change', async () => {
        const r2 = await api('PUT', { que: 'festivo' }, { fecha: s.dataset.modo, nombre: s.dataset.nombre, modo: s.value }, { salirSiNoAutorizado: false });
        toast(r2.ok ? 'Guardado' : (r2.datos.error || 'No se ha podido'));
    }));
    document.querySelectorAll('[data-borrar-festivo]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('¿Quitar este festivo?')) return;
        await api('DELETE', { que: 'festivo', fecha: b.dataset.borrarFestivo }, null, { salirSiNoAutorizado: false });
        cargarCalendario();
    }));
    const nombres = { L: 'lunes', M: 'martes', X: 'miércoles', J: 'jueves', V: 'viernes', S: 'sábado', D: 'domingo' };
    especiales = (r.datos.especiales || []).filter((e) => e.fecha >= hoy);
    const refuerzoTxt = (x) => `+${x.personas} en ${x.area} de ${franjaAHora(x.desde)} a ${franjaAHora(x.hasta)}`;
    document.getElementById('tablaEspeciales').innerHTML = '<tr><th>Fecha</th><th>Va como un</th><th>Refuerzo</th><th>Nota</th><th></th></tr>' +
        especiales.map((e) => `<tr><td>${esc(e.fecha)}</td><td>${nombres[e.plantilla] || 'su día'}</td>
        <td>${refuerzosDe(e).map(refuerzoTxt).map(esc).join('<br>') || '—'}${refuerzosDe(e).length ? `<br><button class="gris" type="button" data-sin-refuerzo="${e.fecha}" style="margin-top:4px">Quitar refuerzo</button>` : ''}</td>
        <td>${esc(e.notas)}</td><td><button class="rojo" type="button" data-borrar-especial="${e.fecha}">Quitar</button></td></tr>`).join('');
    document.querySelectorAll('[data-sin-refuerzo]').forEach((b) => b.addEventListener('click', async () => {
        const e = especiales.find((x) => x.fecha === b.dataset.sinRefuerzo);
        const r2 = await api('PUT', { que: 'especial' }, { fecha: e.fecha, plantilla: e.plantilla, notas: e.notas, refuerzos: [] }, { salirSiNoAutorizado: false });
        toast(r2.ok ? 'Refuerzo quitado' : (r2.datos.error || 'No se ha podido'));
        cargarCalendario();
    }));
    document.querySelectorAll('[data-borrar-especial]').forEach((b) => b.addEventListener('click', async () => {
        await api('DELETE', { que: 'especial', fecha: b.dataset.borrarEspecial }, null, { salirSiNoAutorizado: false });
        cargarCalendario();
    }));
}

async function cargarAusencias() {
    const r = await api('GET', { que: 'ausencias' });
    const tipos = { vacaciones: 'Vacaciones', baja: 'Baja', compensacion: 'Compensación de festivo' };
    const hoy = new Date().toISOString().slice(0, 10);
    document.getElementById('tablaAusencias').innerHTML = '<tr><th>Persona</th><th>Desde</th><th>Hasta</th><th>Tipo</th><th></th></tr>' +
        (r.datos.ausencias || []).filter((a) => !a.hasta || a.hasta >= hoy).map((a) => `<tr><td>${esc(a.empleado)}</td><td>${esc(a.desde)}</td>
        <td>${esc(a.hasta || 'sin fecha')}</td><td>${tipos[a.tipo] || esc(a.tipo)}</td>
        <td><button class="rojo" type="button" data-borrar-ausencia="${a.id}">Quitar</button></td></tr>`).join('');
    document.querySelectorAll('[data-borrar-ausencia]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('¿Quitar esta ausencia?')) return;
        const r2 = await api('DELETE', { que: 'ausencia', id: b.dataset.borrarAusencia }, null, { salirSiNoAutorizado: false });
        if (!r2.ok) toast(r2.datos.error || 'No se ha podido');
        cargarAusencias();
    }));
}

// ── Restricciones de gerencia (obligatorias para el generador) ─────────────────────────────
const esGerencia = () => !!sessionStorage.getItem('adminToken');

async function cargarRestricciones() {
    if (!esGerencia()) return;
    const hoy = new Date().toISOString().slice(0, 10);
    const r = await api('GET', { que: 'restricciones', desde: hoy }, null, { salirSiNoAutorizado: false });
    const que = (x) => x.tipo === 'dia' ? 'En todo el día' : `${x.tipo === 'desde' ? 'A partir de las' : 'Antes de las'} ${esc(x.hora)}`;
    const lista = r.datos.restricciones || [];
    document.getElementById('tablaRestricciones').innerHTML = lista.length
        ? '<tr><th>Persona</th><th>Día</th><th>No puede</th><th>Nota</th><th></th></tr>' + lista.map((x) => `<tr><td>${esc(x.empleado)}</td>
            <td>${new Date(`${x.fecha}T12:00:00Z`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</td>
            <td>${que(x)}<br><label style="display:inline-flex;gap:4px;align-items:center;font-size:12px"><input type="checkbox" data-suya="${x.id}" ${Number(x.de_su_parte) ? 'checked' : ''}> La pidió él (se le pregunta)</label></td><td>${esc(x.nota)}</td><td><button class="rojo" type="button" data-borrar-restriccion="${x.id}">Quitar</button></td></tr>`).join('')
        : '<tr><td class="sub">No hay restricciones marcadas.</td></tr>';
    document.querySelectorAll('[data-suya]').forEach((c) => c.addEventListener('change', async () => {
        const r2 = await api('PUT', { que: 'restriccion', id: c.dataset.suya }, { de_su_parte: c.checked }, { salirSiNoAutorizado: false });
        if (!r2.ok) { toast(r2.datos.error || 'No se ha podido'); c.checked = !c.checked; return; }
        const caja = document.getElementById('rAvisos');
        const avisos = r2.datos.avisos || [];
        caja.innerHTML = avisos.map((a) => `⚠️ ${esc(a)}`).join('<br>');
        caja.classList.toggle('hidden', !avisos.length);
        toast('Guardado');
    }));
    document.querySelectorAll('[data-borrar-restriccion]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('¿Quitar esta restricción? Si la semana ya está generada, el turno no cambia solo.')) return;
        const r2 = await api('DELETE', { que: 'restriccion', id: b.dataset.borrarRestriccion }, null, { salirSiNoAutorizado: false });
        if (!r2.ok) toast(r2.datos.error || 'No se ha podido');
        cargarRestricciones();
    }));
}

function enviarFormulario(boton, que, leer, alTerminar) {
    document.getElementById(boton).addEventListener('click', async (e) => {
        const cuerpo = leer();
        if (!cuerpo) return;
        e.target.disabled = true;
        const enviar = (c) => api(['ausencia', 'restriccion'].includes(que) ? 'POST' : 'PUT', { que }, c, { salirSiNoAutorizado: false });
        let r = await enviar(cuerpo);
        if (r.datos.requiere_confirmacion) {
            if (confirm(`${r.datos.avisos.join('\n')}\n\nLa norma es que no libren dos a la vez. ¿Lo apunto igualmente?`)) r = await enviar({ ...cuerpo, confirmar: true });
            else { e.target.disabled = false; toast('No se ha apuntado.'); return; }
        }
        e.target.disabled = false;
        // Las restricciones enseñan sus avisos en su propia caja (son largos para un aviso flotante).
        const largo = que === 'restriccion';
        toast(r.ok ? (r.datos.avisos?.length && !largo ? `Añadido. Ojo: ${r.datos.avisos.join(' ')}` : 'Añadido') : (r.datos.error || 'No se ha podido'));
        if (r.ok) alTerminar(r);
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
        document.querySelectorAll('section[id^="tab-"]').forEach((s) => s.classList.toggle('hidden', s.id !== `tab-${t.dataset.tab}`));
    }));
    enviarFormulario('btnFestivo', 'festivo', () => {
        const fecha = document.getElementById('fFecha').value;
        if (!fecha) { toast('Pon la fecha'); return null; }
        return { fecha, nombre: document.getElementById('fNombre').value, modo: document.getElementById('fModo').value,
            centros: document.getElementById('fCentros').value === 'este' ? CENTRO : '' };
    }, cargarCalendario);
    enviarFormulario('btnEspecial', 'especial', () => {
        const fecha = document.getElementById('eFecha').value;
        if (!fecha) { toast('Pon la fecha'); return null; }
        const cuerpo = { fecha, plantilla: document.getElementById('ePlantilla').value, notas: document.getElementById('eNotas').value };
        const personas = document.getElementById('ePersonas').value;
        if (personas) {
            // Se suma a los refuerzos que ya tuviera ese día.
            const antes = refuerzosDe(especiales.find((e) => e.fecha === fecha) || {})
                .map((x) => ({ ...x, desde: franjaAHora(x.desde), hasta: franjaAHora(x.hasta) }));
            cuerpo.refuerzos = [...antes, { personas: Number(personas), area: document.getElementById('eArea').value,
                desde: document.getElementById('eDesde').value, hasta: document.getElementById('eHasta').value }];
        }
        return cuerpo;
    }, cargarCalendario);
    enviarFormulario('btnAusencia', 'ausencia', () => {
        const desde = document.getElementById('aDesde').value;
        if (!desde) { toast('Pon desde cuándo'); return null; }
        return { empleado: document.getElementById('aEmpleado').value, desde, hasta: document.getElementById('aHasta').value, tipo: document.getElementById('aTipo').value };
    }, cargarAusencias);
    document.getElementById('tabRestricciones').classList.toggle('hidden', !esGerencia());
    const tipo = document.getElementById('rTipo');
    tipo.addEventListener('change', () => document.getElementById('rHoraCampo').classList.toggle('hidden', tipo.value === 'dia'));
    enviarFormulario('btnRestriccion', 'restriccion', () => {
        const fecha = document.getElementById('rFecha').value;
        const hora = document.getElementById('rHora').value;
        if (!fecha) { toast('Pon el día'); return null; }
        if (tipo.value !== 'dia' && !hora) { toast('Pon la hora'); return null; }
        return { empleado: document.getElementById('rEmpleado').value, fecha, tipo: tipo.value, hora, nota: document.getElementById('rNota').value,
            de_su_parte: document.getElementById('rSuya').checked, centro: CENTRO };
    }, (r) => {
        const caja = document.getElementById('rAvisos');
        const avisos = r.datos.avisos || [];
        caja.innerHTML = avisos.map((a) => `⚠️ ${esc(a)}`).join('<br>');
        caja.classList.toggle('hidden', !avisos.length);
        cargarRestricciones();
    });
    await cargarFichas();
    await Promise.all([cargarSemanas(), cargarCalendario(), cargarAusencias(), cargarRestricciones()]);
});
