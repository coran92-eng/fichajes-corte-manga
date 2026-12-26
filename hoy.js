'use strict';
// «Hoy» de gerencia: lo que espera una decisión, con su botón. Datos de ?modulo=hoy (api/_hoy.js).

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ddmm = (f) => { const [, m, d] = String(f || '').split('-'); return d && m ? `${d}/${m}` : String(f || ''); };
const euros = (n) => `${Number(n) >= 0 ? '+' : '−'}${Math.abs(Number(n) || 0).toFixed(2).replace('.', ',')} €`;
const haceHoras = (ts) => { const h = Math.round((Date.now() - Number(ts)) / 3600000); return h < 1 ? 'hace menos de 1 h' : `hace ${h} h`; };
const TURNO = { manana: 'mañana', tarde: 'tarde' };
const TIPO_FICHAJE = { entrada: 'entrada', salida: 'salida', inicio_descanso: 'inicio de descanso', fin_descanso: 'fin de descanso' };

function toast(texto) {
    const t = document.getElementById('toast');
    t.textContent = texto;
    t.classList.add('visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.remove('visible'), 3200);
}

// Cuándo avisar de llegar tarde, no fichar y no cerrar el turno (solo gerencia).
async function prepararAjustesAvisos() {
    if (!sessionStorage.getItem('adminToken')) return;
    const caja = document.getElementById('ajustesAvisos');
    const { ok, datos } = await api('GET', '/api/horarios?modulo=ajustes-avisos');
    if (!ok) return;
    document.getElementById('aTarde').value = datos.tarde_min;
    document.getElementById('aEntrada').value = datos.sin_entrada_min;
    document.getElementById('aSalida').value = datos.sin_salida_min;
    document.getElementById('aRecordatorio').value = datos.recordatorio_min ?? 30;
    caja.classList.remove('hidden');
    document.getElementById('formAvisos').addEventListener('submit', async (e) => {
        e.preventDefault();
        const r = await api('PUT', '/api/horarios?modulo=ajustes-avisos', {
            tarde_min: Number(document.getElementById('aTarde').value),
            sin_entrada_min: Number(document.getElementById('aEntrada').value),
            sin_salida_min: Number(document.getElementById('aSalida').value),
            recordatorio_min: Number(document.getElementById('aRecordatorio').value),
        });
        toast(r.ok ? 'Guardado' : (r.datos.error || 'No se ha podido guardar'));
    });
}

// Lo que toca con el equipo y su plazo (api/_personal.js), solo gerencia.
async function pintarPersonal() {
    if (!sessionStorage.getItem('adminToken')) return;
    const { ok, datos } = await api('GET', '/api/horarios?modulo=personal');
    // Lo que vence en dos semanas o ya venció; lo demás está en «Personal».
    const toca = ok ? datos.ahora.filter((p) => p.quedan <= 14) : [];
    document.getElementById('personalCard').classList.toggle('hidden', !toca.length);
    const cuando = (p) => (p.quedan < 0 ? '<span class="rojo-t">Se ha pasado el plazo</span>' : p.quedan === 0 ? '<span class="rojo-t">Vence hoy</span>' : p.quedan === 1 ? '<span class="rojo-t">Vence mañana</span>' : `Hasta el ${ddmm(p.limite)}`);
    const faltan = (p) => (p.faltan?.length ? ` · ${p.faltan.length === 1 ? 'falta' : 'faltan'} ${p.faltan.length}` : '');
    document.getElementById('personalLista').innerHTML = toca.slice(0, 3).map((p) => `<div class="item"><div class="que"><b>${esc(p.titulo)}</b><span>${cuando(p)}${faltan(p)}</span></div></div>`).join('')
        + (toca.length > 3 ? `<p class="sub">Y ${toca.length - 3} más.</p>` : '');
}

// Cuentas de gerencia propias (Dani): solo con la sesión de gerencia principal, no con otra cuenta.
async function prepararCuentas() {
    const testigo = sessionStorage.getItem('adminToken') || '';
    if (!testigo || testigo.split('.').length === 4) return;
    const caja = document.getElementById('cuentasCard');
    const [cuentas, config, equipo] = await Promise.all([
        api('GET', '/api/horarios?modulo=cuentas'),
        fetch('/config.json').then((r) => r.json()).catch(() => ({ centros: [] })),
        fetch('/api/empleados').then((r) => r.json()).catch(() => []),
    ]);
    if (!cuentas.ok) return;
    caja.classList.remove('hidden');
    const $ = (id) => document.getElementById(id);
    const marcas = (dentro, nombres, nombreCampo) => {
        dentro.innerHTML = nombres.map((n) => `<label style="display:flex;gap:5px;align-items:center;font-size:14px">
            <input type="checkbox" name="${nombreCampo}" value="${esc(n)}"> ${esc(n)}</label>`).join('') || '<span class="sub">—</span>';
    };
    marcas($('cuentaLocales'), config.centros || [], 'local');
    marcas($('cuentaPersonas'), (Array.isArray(equipo) ? equipo : []).map((e) => e.nombre).filter(Boolean).sort((a, b) => a.localeCompare(b, 'es')), 'persona');
    const elegidos = (campo) => [...document.querySelectorAll(`input[name="${campo}"]:checked`)].map((c) => c.value);
    const marcar = (campo, valores) => document.querySelectorAll(`input[name="${campo}"]`).forEach((c) => { c.checked = valores.includes(c.value); });
    const verPin = (nombre, pin) => {
        $('cuentaPin').innerHTML = `PIN de <b>${esc(nombre)}</b>: <b style="font-size:20px;letter-spacing:2px">${esc(pin)}</b><br>Dáselo tú. No se vuelve a mostrar. Con él entra en la app, en el mismo teclado que el equipo.`;
        $('cuentaPin').classList.remove('hidden');
    };
    const limpiar = () => {
        $('cuentaId').value = ''; $('cuentaNombre').value = ''; $('cuentaNombre').disabled = false;
        marcar('local', []); marcar('persona', []);
        $('cuentaTitulo').textContent = 'Nueva cuenta'; $('cuentaGuardar').textContent = 'Crear cuenta';
        $('cuentaCancelar').classList.add('hidden');
    };
    let lista = cuentas.datos.cuentas || [];
    const pintar = () => {
        $('cuentasLista').innerHTML = lista.map((c) => `<div style="border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;margin-bottom:8px">
            <b>${esc(c.nombre)}</b> ${c.activa ? '' : '<span class="sub">· desactivada</span>'}
            <div class="sub">Avisos de: ${esc(c.locales.join(', ') || '—')} · Sigue a: ${esc(c.personas.join(', ') || '—')}</div>
            <div class="sub">Último acceso: ${c.ultimo_acceso ? new Date(c.ultimo_acceso).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' }) : 'aún no ha entrado'}</div>
            <div class="acciones" style="margin-top:6px">
                <button class="gris" type="button" data-editar="${c.id}">Cambiar avisos</button>
                <button class="gris" type="button" data-pin="${c.id}">Nuevo PIN</button>
                <button class="${c.activa ? 'rojo' : 'azul'}" type="button" data-activa="${c.id}">${c.activa ? 'Desactivar' : 'Activar'}</button>
            </div></div>`).join('') || '<p class="sub">Aún no hay ninguna.</p>';
        document.querySelectorAll('[data-editar]').forEach((b) => b.addEventListener('click', () => {
            const c = lista.find((x) => String(x.id) === b.dataset.editar);
            $('cuentaId').value = c.id; $('cuentaNombre').value = c.nombre; $('cuentaNombre').disabled = true;
            marcar('local', c.locales); marcar('persona', c.personas);
            $('cuentaTitulo').textContent = `Avisos de ${c.nombre}`; $('cuentaGuardar').textContent = 'Guardar';
            $('cuentaCancelar').classList.remove('hidden');
            $('formCuenta').scrollIntoView({ behavior: 'smooth', block: 'center' });
        }));
        document.querySelectorAll('[data-pin]').forEach((b) => b.addEventListener('click', async () => {
            const c = lista.find((x) => String(x.id) === b.dataset.pin);
            if (!confirm(`¿Dar un PIN nuevo a ${c.nombre}? El de ahora deja de valer y tendrá que volver a entrar.`)) return;
            const r = await api('PUT', '/api/horarios?modulo=cuentas', { id: c.id, nuevo_pin: true });
            if (r.ok) verPin(c.nombre, r.datos.pin); else toast(r.datos.error || 'No se ha podido');
        }));
        document.querySelectorAll('[data-activa]').forEach((b) => b.addEventListener('click', async () => {
            const c = lista.find((x) => String(x.id) === b.dataset.activa);
            if (c.activa && !confirm(`¿Desactivar la cuenta de ${c.nombre}? Se queda fuera de la app al momento y deja de recibir avisos.`)) return;
            const r = await api('PUT', '/api/horarios?modulo=cuentas', { id: c.id, activa: !c.activa });
            toast(r.ok ? (c.activa ? 'Desactivada' : 'Activada') : (r.datos.error || 'No se ha podido'));
            recargar();
        }));
    };
    const recargar = async () => { const r = await api('GET', '/api/horarios?modulo=cuentas'); if (r.ok) { lista = r.datos.cuentas || []; pintar(); } };
    $('cuentaCancelar').addEventListener('click', limpiar);
    $('formCuenta').addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = $('cuentaId').value;
        const cuerpo = { locales: elegidos('local'), personas: elegidos('persona') };
        let r;
        if (id) {
            r = await api('PUT', '/api/horarios?modulo=cuentas', { id: Number(id), ...cuerpo });
        } else {
            const nombre = $('cuentaNombre').value.trim();
            if (!nombre) { toast('Pon el nombre'); return; }
            r = await api('POST', '/api/horarios?modulo=cuentas', { nombre, ...cuerpo });
            if (r.ok) verPin(nombre, r.datos.pin);
        }
        toast(r.ok ? 'Guardado' : (r.datos.error || 'No se ha podido'));
        if (r.ok) { limpiar(); recargar(); }
    });
    pintar();
}

async function api(metodo, url, cuerpo) {
    try {
        const r = await fetch(url, {
            method: metodo,
            headers: { 'Content-Type': 'application/json' },
            body: cuerpo ? JSON.stringify(cuerpo) : undefined,
        });
        if (metodo === 'GET' && typeof siNoAutorizado === 'function' && siNoAutorizado(r, 'login.html')) return { ok: false, datos: {} };
        return { ok: r.ok, datos: await r.json().catch(() => ({})) };
    } catch {
        return { ok: false, datos: { error: 'Sin conexión' } };
    }
}

/** Semana ISO ('2027-W02') del lunes dado: así la guarda la tabla de horarios. */
function semanaIso(lunes) {
    const jueves = new Date(`${lunes}T00:00:00Z`);
    jueves.setUTCDate(jueves.getUTCDate() - ((jueves.getUTCDay() + 6) % 7) + 3);
    const año = jueves.getUTCFullYear();
    const sem1 = new Date(Date.UTC(año, 0, 4)); // el 4 de enero siempre cae en la semana 1
    const n = 1 + Math.round(((jueves - sem1) / 86400000 - 3 + ((sem1.getUTCDay() + 6) % 7)) / 7);
    return `${año}-W${String(n).padStart(2, '0')}`;
}

function tarjeta(titulo, items) {
    if (!items.length) return '';
    return `<section class="card"><h2>${esc(titulo)} <span class="n">${items.length}</span></h2>${items.join('')}</section>`;
}
const item = (que, detalle, acciones = '') => `<div class="item"><div class="que"><b>${que}</b><span>${detalle}</span></div><div class="acciones">${acciones}</div></div>`;

function textoHoras(resumen) {
    const partes = [];
    const sobran = Object.entries(resumen?.horas_sobrantes || {}).filter(([, h]) => h > 0);
    const faltan = Object.entries(resumen?.horas_que_faltan || {}).filter(([, h]) => h > 0);
    if (sobran.length) partes.push(`Por debajo de su contrato: ${sobran.map(([n, h]) => `${esc(n)} ${String(h).replace('.', ',')} h`).join(', ')}`);
    if (faltan.length) partes.push(`Para extras: ${faltan.map(([n, h]) => `${esc(n)} ${String(h).replace('.', ',')} h`).join(', ')}`);
    return partes.join(' · ') || 'Horas cuadradas con los contratos.';
}

function pintar(h) {
    document.getElementById('fecha').textContent = new Date().toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
    const bloques = [];

    const hora = (ts) => new Date(ts).toLocaleString('es-ES', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    bloques.push(tarjeta('Fichajes sin conexión por aprobar', (h.sinConexion || []).map((f) => item(
        `${esc(f.empleado)} · ${esc(TIPO_FICHAJE[f.tipo] || f.tipo)} del ${ddmm(f.fecha)} a las ${esc(String(f.hora).slice(0, 5))}`,
        `${esc(f.centro || 'Sin local')}${f.llegado_en ? ` · llegó el ${hora(f.llegado_en)}` : ''} · ${esc(f.por_que)}`,
        `<button class="verde" data-accion="fichaje-si" data-id="${f.id}">Aprobar</button><button class="rojo" data-accion="fichaje-no" data-id="${f.id}" data-quien="${esc(f.empleado)}">Rechazar</button>`))));

    bloques.push(tarjeta('Correcciones de fichaje', h.correcciones.map((c) => {
        const que = c.tipo_solicitud === 'crear' ? 'añadir' : c.tipo_solicitud === 'eliminar' ? 'quitar' : 'cambiar';
        const horas = c.hora_original && c.hora_propuesta ? `${esc(String(c.hora_original).slice(0, 5))} → ${esc(String(c.hora_propuesta).slice(0, 5))}`
            : esc(String(c.hora_propuesta || c.hora_original || '').slice(0, 5));
        return item(`${esc(c.empleado)} quiere ${que} su ${esc(String(c.tipo_fichaje).replace(/_/g, ' '))} del ${ddmm(c.fecha)}`,
            `${horas}${c.motivo ? ` · «${esc(c.motivo)}»` : ''}`,
            `<button class="verde" data-accion="aprobar" data-id="${c.id}">Aprobar</button><button class="rojo" data-accion="rechazar" data-id="${c.id}">Rechazar</button>`);
    })));

    bloques.push(tarjeta('Horas que no cuadran con el horario', (h.horasRaras || []).map((d) => {
        const x = DiasHorario.describir(d);
        return item(x.que, x.detalle, x.acciones);
    })));

    const turnoTxt = (t) => t ? `${ddmm(t.fecha)} de ${esc(String(t.hora_entrada).slice(0, 5))} a ${esc(String(t.hora_salida).slice(0, 5))}` : '(ya no existe)';
    bloques.push(tarjeta('Cambios de turno', (h.cambios || []).map((c) => item(
        c.turno_companero
            ? `${esc(c.solicitante)} ↔ ${esc(c.companero)}: se cambian el ${turnoTxt(c.turno)} y el ${turnoTxt(c.turno_companero)}`
            : `${esc(c.companero)} hará el turno de ${esc(c.solicitante)} del ${turnoTxt(c.turno)}`,
        [c.mensaje ? `«${esc(c.mensaje)}»` : '', ...(c.avisos || []).map((a) => `<span class="rojo-t">⚠ ${esc(a)}</span>`)].filter(Boolean).join(' · ') || 'Los dos están de acuerdo.',
        `<button class="verde" data-accion="cambio-si" data-id="${c.id}">Aprobar</button><button class="rojo" data-accion="cambio-no" data-id="${c.id}">Rechazar</button>`))));

    bloques.push(tarjeta('Vacaciones por aprobar', (h.vacaciones || []).map((v) => item(
        esc(v.texto),
        [v.mensaje ? `«${esc(v.mensaje)}»` : '', [v.problema, ...(v.avisos || [])].filter(Boolean).map((a) => `<span class="rojo-t">⚠ ${esc(a)}</span>`).join(' · ') || 'Cumple las reglas.'].filter(Boolean).join(' · '),
        `${v.problema ? '' : `<button class="verde" data-accion="vacas-si" data-id="${v.id}">Aprobar</button>`}<button class="rojo" data-accion="vacas-no" data-id="${v.id}">Rechazar</button>`))));

    const POR_QUE = { no: 'Ha dicho que no: su bolsa no se toca. Háblalo en persona.', sin_horas: 'No le llega la bolsa: no se le ha preguntado ni se le resta nada.', pendiente: 'Lleva tres días sin contestar. Mientras, no se le resta nada.' };
    bloques.push(tarjeta('Horas de contrato por hablar', (h.bolsa || []).map((p) => item(
        `${esc(p.empleado)} · le faltan ${String(p.horas).replace('.', ',')} h la semana del ${ddmm(p.lunes)}`, `${esc(p.nota)} ${POR_QUE[p.estado] || ''}`,
        `<button class="gris" data-accion="visto" data-tipo="bolsa" data-ref="${p.id}-${esc(p.estado)}">Visto</button>`))));

    bloques.push(tarjeta('Horarios por validar', h.semanas.map((s) => item(
        `Semana del ${ddmm(s.lunes)}${s.centro ? ` · ${esc(s.centro)}` : ''}`, textoHoras(s.resumen),
        `<a class="boton azul" href="/cuadrante.html?centro=${encodeURIComponent(s.centro || '')}&lunes=${esc(s.lunes)}">Ver cuadrante</a><a class="boton gris" href="/horario-encargado.html">Retocar</a><button class="verde" data-accion="validar" data-lunes="${esc(s.lunes)}" data-centro="${esc(s.centro)}">Validar y publicar</button>`,
    ))));

    // Solo gerencia valida las propinas: el encargado no ve aquí lo que él mismo ha enviado.
    if (sessionStorage.getItem('adminToken')) {
        const eu = (x) => `${Number(x || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
        bloques.push(tarjeta('Propinas por validar', (h.propinas || []).map((x) => item(
            `${esc(x.nombre)} · ${esc(x.centro)}`, `${eu(x.total)} enviado por ${x.por === 'gerencia' ? 'gerencia' : 'el encargado'}. Revísalo y valídalo.`,
            `<a class="boton azul" href="/propinas.html?centro=${encodeURIComponent(x.centro)}&periodo=${x.periodo}">Revisar</a>`))));
    }

    bloques.push(tarjeta('Horas de festivos declaradas', (h.declaraciones || []).map((x) => item(
        `${esc(x.empleado)} ha declarado ${x.lineas} ${x.lineas === 1 ? 'día' : 'días'}`, 'Festivos de 2025 y 2026: compruébalos y apruébalos para que entren en su bolsa.',
        `<a class="boton azul" href="/persona.html?nombre=${encodeURIComponent(x.empleado)}">Revisar</a>`))));

    bloques.push(tarjeta('Horarios hechos a mano por validar', (h.horariosManuales || []).map((s) => item(
        `Semana del ${ddmm(s.lunes)} · ${esc(s.centro)}`, `${s.turnos} ${s.turnos === 1 ? 'turno' : 'turnos'} sin validar, hechos en Horario de turno.`,
        `<a class="boton gris" href="/horario-encargado.html">Revisar</a><button class="verde" data-accion="validar" data-lunes="${esc(s.lunes)}" data-centro="${esc(s.centro)}">Validar y publicar</button>`))));

    bloques.push(tarjeta('Turnos sin cerrar', h.sinCerrar.map((s) => item(
        `${esc(s.empleado)} no ha fichado la salida`, `Última marca ${haceHoras(s.desde)}${s.centro ? ` · ${esc(s.centro)}` : ''}`,
        '<a class="boton azul" href="/mantenimiento.html">Arreglar</a>',
    ))));

    bloques.push(tarjeta('Caja', h.cajas.map((c) => item(
        `<span class="${c.semaforo === 'rojo' ? 'rojo-t' : ''}">${c.semaforo === 'rojo' ? 'Descuadre' : 'Caja en naranja'}</span> · ${esc(c.centro)}`,
        `${esc(TURNO[c.turno] || c.turno)} del ${ddmm(c.fecha)} · ${esc(c.empleado)} · efectivo ${euros(c.dif_efectivo)}, tarjeta ${euros(c.dif_tarjeta)}`,
        `<a class="boton gris" href="/caja-admin.html">Ver</a><button class="gris" data-accion="visto" data-tipo="caja" data-ref="${c.id}">Visto</button>`,
    ))));

    bloques.push(tarjeta('Roturas y cosas agotadas', h.incidencias.map((n) => item(
        `${n.prioridad === 'alta' ? '<span class="rojo-t">Urgente</span> · ' : ''}${esc(n.texto)}`,
        `${n.tipo === 'falta' ? 'Se ha acabado' : 'Incidencia'} · ${esc(n.centro)} · ${esc(n.autor || 'sin autor')} · ${ddmm(n.fecha_operativa)}`,
        `<button class="verde" data-accion="resuelta" data-id="${n.id}">Resuelta</button>`,
    ))));

    bloques.push(tarjeta('Tareas bloqueantes sin hacer', h.tareas.map((t) => item(
        esc(t.nombre), `${esc(t.centro)} · ${ddmm(t.fecha_operativa)}`,
        `<button class="gris" data-accion="visto" data-tipo="tarea" data-ref="${t.id}">Visto</button>`,
    ))));

    if (h.paraRevisar.length) {
        const lista = h.paraRevisar.map((a) => item(esc(a.titulo), `${esc(a.texto)}${a.centro ? ` · ${esc(a.centro)}` : ''}`)).join('');
        bloques.push(`<section class="card"><h2>Para revisar <span class="n">${h.paraRevisar.length}</span></h2>${lista}
            <div class="acciones" style="margin-top:8px"><button class="gris" data-accion="revisado" data-ids="${h.paraRevisar.map((a) => a.id).join(',')}">Visto todo</button></div></section>`);
    }

    // Del 25 al 5: toca cerrar las horas del mes para el gestor (solo gerencia las ve).
    const dia = new Date().getDate();
    if (sessionStorage.getItem('adminToken') && (dia >= 25 || dia <= 5)) {
        const d = new Date();
        if (dia <= 5) d.setMonth(d.getMonth() - 1);
        const mesNombre = d.toLocaleDateString('es-ES', { month: 'long' });
        bloques.push(`<section class="card"><h2>Horas para nóminas</h2>${item(`Horas de ${esc(mesNombre)} para el gestor`,
            dia >= 25 ? 'Revisa quién se va del contrato y arregla los turnos sin cerrar antes de fin de mes.' : 'El mes ya está cerrado: descárgalas y mándalas.',
            '<a class="boton azul" href="/nominas.html">Ver horas</a>')}</section>`);
    }

    document.getElementById('pendientes').innerHTML = bloques.join('');
    document.getElementById('todoEnOrden').classList.toggle('hidden', h.pendientes > 0);

    const centros = Object.entries(h.dentro || {});
    document.getElementById('centros').innerHTML = centros.length
        ? centros.map(([c, nombres]) => `<div class="centro"><b>${esc(c || 'Sin centro')}</b>${nombres.map(esc).join(', ')}</div>`).join('')
        : '<p class="sub">Ahora mismo no hay nadie fichado dentro.</p>';

    const eq = h.equipo || {};
    const faltas = [];
    if (eq.sinLocal?.length) faltas.push(`<p class="sub" style="color:#991b1b"><b>Sin local asignado</b> (su móvil usa el último local que tenía y sus fichajes van allí):</p><div class="chips">${eq.sinLocal.map((n) => `<span class="chip">${esc(n)}</span>`).join('')}</div>`);
    if (eq.sinPin?.length) faltas.push(`<p class="sub">Sin PIN (no pueden entrar en la app):</p><div class="chips">${eq.sinPin.map((n) => `<span class="chip">${esc(n)}</span>`).join('')}</div>`);
    if (eq.sinFicha?.length) faltas.push(`<p class="sub" style="margin-top:8px">Sin ficha de horario (no entran en el horario automático ni pueden pedir días):</p><div class="chips">${eq.sinFicha.map((n) => `<span class="chip">${esc(n)}</span>`).join('')}</div>`);
    if (faltas.length) faltas.push('<div class="acciones" style="margin-top:10px"><a class="boton gris" href="/admin.html?seccion=empleados">Equipo</a><a class="boton gris" href="/horarios-gestion.html">Plantilla del horario</a></div>');
    document.getElementById('equipo').innerHTML = faltas.join('');
    document.getElementById('equipoCard').classList.toggle('hidden', !faltas.length);
}

async function cargar() {
    // Una cuenta de unos locales (Dani) ve lo suyo; «Ver todos» lo quita mientras dure la sesión.
    const todos = sessionStorage.getItem('hoyTodos') === '1';
    const r = await api('GET', `/api/horarios?modulo=hoy${todos ? '&todos=1' : ''}`);
    if (!r.ok) { toast(r.datos.error || 'No se ha podido cargar.'); return; }
    pintar(r.datos);
    pintarFiltroLocales(r.datos, todos);
}

function pintarFiltroLocales(h, todos) {
    let caja = document.getElementById('filtroLocales');
    if (!h.cuenta) { caja?.remove(); return; }
    if (!caja) {
        caja = document.createElement('p');
        caja.id = 'filtroLocales';
        caja.className = 'sub';
        caja.style.cssText = 'margin:-4px 0 12px';
        document.querySelector('.cabecera').after(caja);
    }
    caja.innerHTML = todos
        ? `Viendo <b>todos los locales</b> · <a href="#" id="filtroCambiar">Ver solo los míos</a>`
        : `Viendo <b>${esc(h.cuenta.locales.join(' y ') || 'todos los locales')}</b> · <a href="#" id="filtroCambiar">Ver todos los locales</a>`;
    caja.querySelector('#filtroCambiar').addEventListener('click', (e) => {
        e.preventDefault();
        try { sessionStorage.setItem('hoyTodos', todos ? '0' : '1'); } catch { /* sin almacenamiento */ }
        cargar();
    });
}

/** Reglas sin cumplir al publicar: las primeras, y qué pasa si se sigue. */
function avisoReglas(lista) {
    const primeras = lista.slice(0, 8).map((i) => `• ${i.texto}`).join('\n');
    return `Sin publicar todavía: ${lista.length === 1 ? 'hay una regla sin cumplir' : `hay ${lista.length} reglas sin cumplir`}.\n\n${primeras}`
        + (lista.length > 8 ? `\n• y ${lista.length - 8} más` : '') + '\n\n¿Publicar igualmente? Queda apuntado quién lo confirma.';
}

async function accion(b) {
    const a = b.dataset.accion;
    b.disabled = true;
    let r = { ok: true, datos: {} };
    if (a === 'aprobar' || a === 'rechazar') {
        const nota = a === 'rechazar' ? (prompt('¿Por qué? (lo verá la persona, opcional)') ?? null) : '';
        if (nota === null) { b.disabled = false; return; }
        r = await api('PUT', '/api/solicitudes', { id: b.dataset.id, estado: a === 'aprobar' ? 'aprobada' : 'rechazada', nota_admin: nota });
    } else if (a === 'fichaje-si') {
        r = await api('PUT', '/api/fichajes', { id: Number(b.dataset.id), accion: 'aprobar' });
    } else if (a === 'fichaje-no') {
        // Se borra: el cuadro de texto hace de confirmación y «Cancelar» no toca nada.
        const motivo = prompt(`¿Rechazar y borrar este fichaje de ${b.dataset.quien}? Escribe el motivo (lo verá la persona).`);
        if (!motivo?.trim()) { if (motivo !== null) toast('Escribe el motivo para rechazarlo.'); b.disabled = false; return; }
        r = await api('PUT', '/api/fichajes', { id: Number(b.dataset.id), accion: 'rechazar', motivo: motivo.trim() });
        if (r.ok && r.datos.aviso) alert(r.datos.aviso);
    } else if (a.startsWith('horas')) {
        r = await DiasHorario.decidir(b, toast);
        if (!r) { b.disabled = false; return; }
    } else if (a === 'validar') {
        if (!confirm(`¿Validar y publicar la semana del ${ddmm(b.dataset.lunes)}? A cada uno le llegará su horario.`)) { b.disabled = false; return; }
        const pedido = { semana: semanaIso(b.dataset.lunes), centro: b.dataset.centro, estado: 'validado' };
        r = await api('PUT', '/api/horarios', pedido);
        if (r.datos.requiere_confirmacion) {
            if (!confirm(avisoReglas(r.datos.incidencias))) { b.disabled = false; return; }
            r = await api('PUT', '/api/horarios', { ...pedido, confirmar: true });
        }
        if (r.ok && !r.datos.filas) r = { ok: false, datos: { error: 'No había turnos de esa semana para validar. Revísala en Horario de turno.' } };
    } else if (a === 'cambio-si' || a === 'cambio-no') {
        const nota = a === 'cambio-no' ? (prompt('¿Por qué? (lo verán los dos, opcional)') ?? null) : '';
        if (nota === null) { b.disabled = false; return; }
        r = await api('POST', '/api/horarios?modulo=cambios&accion=resolver', { id: Number(b.dataset.id), aprobar: a === 'cambio-si', nota });
    } else if (a === 'vacas-si' || a === 'vacas-no') {
        const nota = a === 'vacas-no' ? prompt('¿Por qué? (lo verá la persona, opcional)') : '';
        if (nota === null) { b.disabled = false; return; }
        r = await api('POST', '/api/horarios?modulo=mis-vacaciones&accion=resolver', { id: Number(b.dataset.id), aprobar: a === 'vacas-si', nota });
        if (r.ok && r.datos.avisos?.length) alert(r.datos.avisos.join('\n'));
    } else if (a === 'resuelta') {
        r = await api('PUT', '/api/turno-notas', { id: b.dataset.id, estado: 'resuelta', empleado: 'Gerencia' });
    } else if (a === 'visto') {
        r = await api('POST', '/api/horarios?modulo=hoy&accion=visto', { tipo: b.dataset.tipo, ref: b.dataset.ref });
    } else if (a === 'revisado') {
        for (const id of b.dataset.ids.split(',')) {
            r = await api('POST', '/api/horarios?modulo=hoy&accion=visto', { tipo: 'revisar', ref: id });
            if (!r.ok) break;
        }
    }
    if (!r.ok) {
        toast(r.datos.error || 'No se ha podido hacer.');
        b.disabled = false;
        if (a.startsWith('fichaje')) cargar();   // p. ej. otro ya lo resolvió
        return;
    }
    toast('Hecho');
    cargar();
}

// ── Avisos en este móvil (push de gerencia) ────────────────────────────────
const claveBytes = (b64) => {
    const relleno = '='.repeat((4 - (b64.length % 4)) % 4);
    const crudo = atob((b64 + relleno).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from([...crudo].map((c) => c.charCodeAt(0)));
};

async function prepararAvisos() {
    const card = document.getElementById('avisosCard');
    const texto = document.getElementById('avisosTexto');
    const boton = document.getElementById('btnAvisos');
    const probar = document.getElementById('btnProbar');
    card.classList.remove('hidden');
    if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
        texto.textContent = /iPhone|iPad/.test(navigator.userAgent)
            ? 'En iPhone los avisos solo funcionan con la app instalada: Safari → Compartir → «Añadir a pantalla de inicio», y ábrela desde el icono.'
            : 'Este navegador no admite avisos. Mientras tanto, lo urgente te llega por Telegram.';
        boton.classList.add('hidden');
        return;
    }
    const reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(() => navigator.serviceWorker.ready);
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === 'granted') {
        texto.textContent = 'Avisos activados en este móvil ✓ Lo urgente te llega aquí al momento.';
        boton.textContent = 'Desactivar';
        boton.className = 'gris';
        probar.classList.remove('hidden');
        boton.onclick = async () => {
            await api('DELETE', '/api/horarios?modulo=push-gerencia', { endpoint: sub.endpoint });
            await sub.unsubscribe().catch(() => {});
            toast('Avisos desactivados');
            prepararAvisos();
        };
        return;
    }
    probar.classList.add('hidden');
    boton.textContent = 'Activar avisos';
    boton.className = 'azul';
    boton.onclick = async () => {
        boton.disabled = true;
        try {
            if (await Notification.requestPermission() !== 'granted') {
                toast('Sin permiso: actívalo en los ajustes del móvil para esta app.');
                return;
            }
            const { datos } = await api('GET', '/api/horarios?modulo=push-gerencia');
            const nueva = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: claveBytes(datos.clave) });
            const r = await api('POST', '/api/horarios?modulo=push-gerencia', { suscripcion: nueva.toJSON() });
            toast(r.ok ? 'Avisos activados' : (r.datos.error || 'No se han podido activar.'));
        } finally {
            boton.disabled = false;
            prepararAvisos();
        }
    };
}

document.getElementById('btnProbar').addEventListener('click', async (e) => {
    e.target.disabled = true;
    const r = await api('POST', '/api/horarios?modulo=push-gerencia&accion=prueba');
    toast(r.ok ? 'Enviado. Si no salta, mira las notificaciones del móvil.' : (r.datos.error || 'No se ha podido enviar.'));
    setTimeout(() => { e.target.disabled = false; }, 5000);
});
document.getElementById('pendientes').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-accion]');
    if (b) accion(b);
});
document.getElementById('btnRecargar').addEventListener('click', cargar);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') cargar(); });

// Gerencia también hace de reloj de avisos mientras tiene esto abierto (ver app.js).
const latir = () => { if (document.visibilityState === 'visible') fetch('/api/horarios?modulo=reloj', { method: 'POST' }).catch(() => {}); };

cargar();
prepararAvisos().catch(() => {});
prepararAjustesAvisos().catch(() => {});
prepararCuentas().catch(() => {});
pintarPersonal().catch(() => {});
latir();
setInterval(latir, 5 * 60 * 1000);
setInterval(cargar, 2 * 60 * 1000);
