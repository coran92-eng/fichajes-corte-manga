/* «Personal»: lo que toca hacer con el equipo, con su plazo. Datos de ?modulo=personal (api/_personal.js). */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const corta = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }).replace('.', '');
const lista = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);
let datos = null;

function toast(t) {
    const el = $('toast');
    el.textContent = t;
    el.classList.add('visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('visible'), 4000);
}
async function api(metodo, url, cuerpo) {
    try {
        const r = await fetch(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
        if (metodo === 'GET' && typeof siNoAutorizado === 'function' && siNoAutorizado(r, 'login.html')) return { ok: false, datos: {} };
        return { ok: r.ok, datos: await r.json().catch(() => ({})) };
    } catch { return { ok: false, datos: { error: 'Sin conexión.' } }; }
}

function plazo(p) {
    const d = p.quedan;
    const cuando = d < -1 ? `Venció hace ${-d} días` : d === -1 ? 'Venció ayer' : d === 0 ? 'Vence hoy' : d === 1 ? 'Vence mañana' : `Hasta el ${corta(p.limite)} · quedan ${d} días`;
    return `<span class="plazo ${d <= 5 ? 'ya' : d <= 15 ? 'pronto' : ''}">${cuando}</span>`;
}

function personas(p) {
    if (p.fichas) {
        return `<div class="personas">${p.fichas.map((f) => `<div><span><b>${esc(f.nombre)}</b><small>Falta ${esc(f.falta)}</small></span><a class="boton gris mini" href="${esc(f.url)}">Abrir</a></div>`).join('')}</div>`;
    }
    if (!p.faltan?.length) return '';
    const filas = p.faltan.map((x) => {
        const aviso = x.veces ? `Avisado ${x.veces === 1 ? 'una vez' : `${x.veces} veces`}${x.ultimo ? `, la última el ${corta(x.ultimo)}` : ''}` : 'Sin avisar todavía';
        return `<div><span><b>${esc(x.nombre)}</b>${x.detalle ? ` · ${esc(x.detalle)}` : ''}<small>${aviso}</small>${
            x.sin_avisos ? '<small class="ojo">No tiene los avisos activados: díselo tú</small>' : ''}</span>${
            p.sin_festivos ? `<button class="gris mini" type="button" data-ninguno="${esc(x.nombre)}">No le queda ninguno</button>` : ''}</div>`;
    }).join('');
    return `<details${p.faltan.length <= 4 ? ' open' : ''}><summary>${p.faltan.length === 1 ? 'Falta 1' : `Faltan ${p.faltan.length}`}</summary><div class="personas">${filas}</div></details>`;
}

function cuerpo(p) {
    const pasos = p.pasos ? `<ul class="pasos">${p.pasos.map((x) => `<li><span class="m ${x.hecho ? 'si' : x.hecho === null ? 'punto' : ''}">${x.hecho ? '✓' : x.hecho === null ? '•' : ''}</span>
        <span class="t">${esc(x.texto)}${x.detalle ? `<small>${esc(x.detalle)}</small>` : ''}</span>${x.url && !x.hecho ? `<a class="boton gris mini" href="${esc(x.url)}">${esc(x.boton)}</a>` : ''}</li>`).join('')}</ul>` : '';
    const barra = p.total ? `<div class="barra"><i style="width:${Math.round((100 * p.hechas) / p.total)}%"></i></div><p style="margin-top:0"><b>${p.hechas} de ${p.total} ${esc(p.cuenta || '')}.</b></p>` : '';
    const notas = [
        p.faltan?.length && p.avisos?.length ? `La app avisa sola a quien falte: ${lista(p.avisos.map((f) => `el ${corta(f)}`))}.` : '',
        p.faltan?.length && !p.avisos?.length && p.vencido ? 'Se ha pasado el plazo: la app se lo recuerda el primer lunes de cada mes.' : '',
        p.de_baja?.length ? `De baja, sin avisar: ${lista(p.de_baja)}.` : '',
        p.orientativa ? 'La fecha es orientativa: cámbiala si te va mejor otra.' : '',
    ].filter(Boolean).map((t) => `<p class="nota">${esc(t)}</p>`).join('');
    const botones = [
        p.mensaje && p.faltan?.length ? `<button class="azul" type="button" data-copiar="${esc(p.clave)}">Copiar mensaje</button>` : '',
        p.url ? `<a class="boton azul" href="${esc(p.url)}">${esc(p.url_texto || 'Abrir')}</a>` : '',
        p.manual ? `<button class="verde" type="button" data-hecho="${esc(p.clave)}">${esc(p.boton || 'Hecho')}</button>` : '',
        p.manual || p.orientativa || p.cambiada ? `<button class="enlace" type="button" data-fecha="${esc(p.clave)}">Cambiar fecha</button>` : '',
    ].join('');
    return `${p.texto ? `<p>${esc(p.texto)}</p>` : ''}${barra}${pasos}${personas(p)}${notas}${botones ? `<div class="acciones">${botones}</div>` : ''}`;
}

const tarjeta = (p) => `<section class="card">${plazo(p)}<h3>${esc(p.titulo)}</h3>${cuerpo(p)}</section>`;
const filas = (xs) => `<div class="card filas">${xs.map((p) => `<details><summary><span>${esc(p.titulo)}</span><em>${corta(p.limite)}</em></summary><div class="det">${cuerpo(p)}</div></details>`).join('')}</div>`;

function pintar() {
    const d = datos;
    $('lista').innerHTML = `<h2>Toca ahora</h2>${d.ahora.length ? d.ahora.map(tarjeta).join('') : '<div class="card vacio"><b>Todo al día</b><p class="sub">No hay nada pendiente con el equipo.</p></div>'}
        ${d.siguiente.length ? `<h2>Lo siguiente</h2>${filas(d.siguiente)}` : ''}
        ${d.anio.length ? `<h2>El resto del año</h2>${filas(d.anio)}` : ''}
        ${d.hechos.length ? `<h2>Hecho en los últimos dos meses</h2><div class="card filas">${d.hechos.map((h) => `<div class="personas" style="margin:0"><div style="border:none"><span>${esc(h.titulo)}<small>El ${corta(h.dia)}</small></span>
            <button class="gris mini" type="button" data-deshacer="${esc(h.clave)}">Deshacer</button></div></div>`).join('')}</div>` : ''}`;
}

async function cargar() {
    const r = await api('GET', '/api/horarios?modulo=personal');
    if (!r.ok) { $('lista').innerHTML = `<div class="card vacio sub" style="margin-top:16px">${esc(r.datos.error || 'No se ha podido cargar.')}</div>`; return; }
    datos = r.datos;
    pintar();
}
const busca = (clave) => [...datos.ahora, ...datos.siguiente, ...datos.anio].find((p) => p.clave === clave);
async function cambiar(accion, cuerpoPeticion, texto) {
    const r = await api('POST', `/api/horarios?modulo=personal&accion=${accion}`, cuerpoPeticion);
    toast(r.ok ? texto : (r.datos.error || 'No se ha podido.'));
    if (r.ok) cargar();
}

$('lista').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.copiar) {
        const texto = busca(b.dataset.copiar).mensaje;
        try { await navigator.clipboard.writeText(texto); toast('Copiado. Pégalo en el grupo.'); } catch { prompt('Copia el mensaje:', texto); }
    } else if (b.dataset.hecho) {
        const p = busca(b.dataset.hecho);
        if (!confirm(`${p.avisa_si ? `${p.avisa_si} ` : ''}¿Dar por hecho «${p.titulo}»?`)) return;
        cambiar('hecho', { clave: p.clave }, 'Hecho. Si te equivocas, puedes deshacerlo abajo.');
    } else if (b.dataset.deshacer) cambiar('deshacer', { clave: b.dataset.deshacer }, 'Vuelve a estar pendiente.');
    else if (b.dataset.ninguno) {
        if (confirm(`¿A ${b.dataset.ninguno} no le queda ningún festivo de 2025 o 2026 por recuperar?`)) cambiar('sin-festivos', { empleado: b.dataset.ninguno }, 'Apuntado.');
    } else if (b.dataset.fecha) {
        // El calendario del móvil, en el propio botón.
        const p = busca(b.dataset.fecha);
        const caja = document.createElement('span');
        caja.style.cssText = 'display:flex;gap:6px;align-items:center;flex-wrap:wrap';
        caja.innerHTML = `<input type="date" value="${esc(p.limite)}" aria-label="Fecha nueva" style="font:inherit;font-size:16px;padding:7px;border:1px solid #d1d5db;border-radius:8px"><button class="azul mini" type="button">Guardar</button>`;
        b.replaceWith(caja);
        caja.querySelector('button').addEventListener('click', (ev) => {
            ev.stopPropagation();
            const limite = caja.querySelector('input').value;
            if (!limite) return toast('Elige una fecha.');
            cambiar('fecha', { clave: p.clave, limite }, 'Fecha cambiada.');
        });
    }
});
cargar();
