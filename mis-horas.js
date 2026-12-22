/* «Mis horas»: el mes de cada persona, con su PIN. Ver api/_mis-horas.js. */
const $ = (id) => document.getElementById(id);
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const TIPO = { entrada: 'Entrada', salida: 'Salida', inicio_descanso: 'Inicio de descanso', fin_descanso: 'Fin de descanso' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x) => (Math.round(x * 10) / 10).toLocaleString('es-ES', { maximumFractionDigits: 1 });
const hm = (min) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, '0')}`;
const fechaBonita = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' });

const sesion = (() => { try { return JSON.parse(localStorage.getItem('sesionEmpleado') || 'null'); } catch { return null; } })();
const hoy = new Date();
const mesActual = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}`;
let mes = mesActual;
let datos = null;
let diaAbierto = null;

/** Sesión que el servidor ya no acepta (p. ej. le cambiaron el PIN): se olvida para que «entrar» pida el PIN otra vez. */
function olvidarSesionCaducada() {
    try {
        localStorage.removeItem('sesionEmpleado');
        sessionStorage.setItem('avisoPin', 'Tu sesión ya no vale (puede que te hayan cambiado el PIN). Entra otra vez.');
    } catch {}
}

function toast(t) {
    const el = $('toast');
    el.textContent = t;
    el.classList.add('visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('visible'), 3500);
}

$('btnVolver').addEventListener('click', () => { location.href = '/'; });

function moverMes(n) {
    const [y, m] = mes.split('-').map(Number);
    const d = new Date(y, m - 1 + n, 1);
    mes = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    cargar();
}

async function cargar() {
    const [y, m] = mes.split('-').map(Number);
    $('mesTexto').textContent = `${MESES[m - 1]} ${y}`;
    $('btnDespues').disabled = mes >= mesActual;
    $('dias').innerHTML = '<div class="vacio">Cargando…</div>';
    let r;
    try { r = await fetch(`/api/horarios?modulo=mis-horas&mes=${mes}`); }
    catch { $('dias').innerHTML = '<div class="vacio">Sin conexión. Prueba otra vez.</div>'; return; }
    const b = await r.json().catch(() => ({}));
    if (r.status === 401 || r.status === 403) {
        if (r.status === 401) olvidarSesionCaducada();
        $('quien').textContent = '';
        $('contenido').innerHTML = '<div class="card"><div class="vacio">Entra con tu PIN en la pantalla de fichar, en tu móvil, para ver tus horas.</div></div>';
        return;
    }
    if (!r.ok) { $('dias').innerHTML = `<div class="vacio">${esc(b.error || 'No se pudo cargar.')}</div>`; return; }
    datos = b;
    pintar();
}

function pintar() {
    const { resumen: s } = datos;
    $('quien').textContent = datos.nombre + (datos.centro ? ` · ${datos.centro}` : '');
    // Desde diciembre de 2026 lo que cuenta es el horario: lo fichado se ve en cada día.
    const porHorario = datos.mes >= '2026-12';
    const tarjetas = [['Trabajadas', `${num(s.trabajado_h)} h`], ...(porHorario ? [] : [['Según tu horario', `${num(s.horario_h)} h`]])];
    // Sin conexión y sin aprobar: no están en «Trabajadas».
    if (s.por_aprobar_h) tarjetas.push(['Por aprobar', `${num(s.por_aprobar_h)} h`]);
    if (s.contrato_semanal_h) {
        tarjetas.push(['Por contrato', `${num(s.esperado_h)} h`]);
        const c = s.diferencia_h >= 1 ? 'mas' : s.diferencia_h <= -1 ? 'menos' : '';
        tarjetas.push(['Diferencia', `<span class="${c}">${s.diferencia_h > 0 ? '+' : ''}${num(s.diferencia_h)} h</span>`]);
    }
    $('resumen').innerHTML = tarjetas.map(([t, v]) => `<div class="dato"><span>${t}</span><b>${v}</b></div>`).join('');
    const v = datos.saldo?.vacaciones;
    // Lo del año anterior: confirmado se dice cuánto es; sin confirmar, no se enseña ningún número.
    const antes = Number(datos.mes.slice(0, 4)) - 1;
    const arrastre = v?.arrastre ? ` (de ${antes}: ${num(v.arrastre)} días)` : '';
    const porConfirmar = v?.arrastre_sin_confirmar ? ` Las vacaciones que te quedan de ${antes} están por confirmar.` : '';
    const saldo = v ? ` Vacaciones de ${datos.mes.slice(0, 4)}: te quedan ${v.quedan} días${arrastre}${v.planificadas ? ` (y ${v.planificadas} ya planificados)` : ''}.${porConfirmar}` : '';
    const props = datos.propinas || [];
    $('propCard').classList.toggle('hidden', !props.length);
    const eur = (x) => `${Number(x || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
    $('props').innerHTML = props.map((p) => `<div class="dia">
        <div class="fila"><span class="fecha">${esc(p.nombre)}</span><span class="horas">${eur(p.importe)}</span></div>
        <div class="linea">Tus ${num(p.horas)} h de horario: el ${num(p.porcentaje)} % de ${eur(p.total)} de propina.</div>
    </div>`).join('');
    $('bolsaCard').classList.toggle('hidden', !datos.bolsa);
    if (datos.bolsa) pintarBolsa($('bolsa'), datos.bolsa, { gerencia: false, empleado: true, alCambiar: cargar, aviso: toast });
    $('nota').textContent = (s.hasta
        ? `Cuentas hasta el ${fechaBonita(s.hasta)}${s.contrato_semanal_h ? ` · contrato de ${num(s.contrato_semanal_h)} h a la semana` : ''}${s.ausencias_dias ? ` · ${s.ausencias_dias === 1 ? '1 día de ausencia, que no cuenta' : `${s.ausencias_dias} días de ausencia, que no cuentan`}` : ''}.`
        : 'Este mes aún no tiene días cerrados.') + (porHorario ? ' Cuentan las horas de tu horario, aunque fiches antes o después.' : '') + saldo;

    const dias = [...datos.dias].reverse();
    $('dias').innerHTML = dias.length ? dias.map((d) => {
        const fichado = d.tramos.map((t) => `${t.entrada || '¿?'} – ${t.salida || '¿?'}${t.descanso_min ? ` (descanso ${t.descanso_min} min)` : ''}`).join(', ');
        const chips = [
            d.sin_fichar ? '<span class="chip c-rojo">No hay fichajes</span>' : '',
            d.sin_turno ? '<span class="chip c-ambar">Sin turno: lo decide gerencia</span>' : '',
            d.en_marcha ? '<span class="chip c-gris">Turno en marcha</span>' : '',
            d.sin_cerrar ? '<span class="chip c-ambar">Falta un fichaje</span>' : '',
            d.por_aprobar ? '<span class="chip c-ambar">Por aprobar</span>' : '',
            d.corregido ? '<span class="chip c-gris">Corregido</span>' : '',
            d.pendiente ? '<span class="chip c-azul">Corrección pedida</span>' : '',
        ].join('');
        const puede = !d.pendiente && datos.mes >= mesAnterior();
        return `<div class="dia">
            <div class="fila"><span class="fecha">${esc(fechaBonita(d.fecha))}</span><span class="horas">${[d.minutos ? `${hm(d.minutos)} h` : '', d.por_aprobar_min ? `${hm(d.por_aprobar_min)} h por aprobar` : ''].filter(Boolean).join(' · ')}</span></div>
            ${d.horario ? `<div class="linea">Horario: ${esc(d.horario)}</div>` : ''}
            ${fichado ? `<div class="linea">Fichado: ${esc(fichado)}</div>` : ''}
            ${d.ajuste ? `<div class="linea">${d.ajuste.minutos === null ? 'Gerencia lo ha revisado: vale tu horario.' : `Gerencia ha puesto ${hm(d.ajuste.minutos)} h.`}${d.ajuste.nota ? ` «${esc(d.ajuste.nota)}»` : ''}</div>` : ''}
            <div class="chips">${chips}${puede ? `<button class="enlace" type="button" data-dia="${d.fecha}">Algo no cuadra</button>` : ''}</div>
        </div>`;
    }).join('') : '<div class="vacio">No hay nada este mes todavía.</div>';

    const ESTADO = { pendiente: ['Pendiente', 'c-azul'], aprobada: ['Aprobada', 'c-verde'], rechazada: ['Rechazada', 'c-rojo'] };
    $('solCard').classList.toggle('hidden', !datos.solicitudes.length);
    $('sols').innerHTML = datos.solicitudes.map((s) => {
        const [txt, cls] = ESTADO[s.estado] || [s.estado, 'c-gris'];
        const que = s.tipo_solicitud === 'crear' ? `Añadir ${TIPO[s.tipo_fichaje]?.toLowerCase()} a las ${String(s.hora_propuesta).slice(0, 5)}`
            : s.tipo_solicitud === 'eliminar' ? `Quitar ${TIPO[s.tipo_fichaje]?.toLowerCase()}${s.hora_original ? ` de las ${String(s.hora_original).slice(0, 5)}` : ''}`
                : `${TIPO[s.tipo_fichaje]}: de ${String(s.hora_original || '¿?').slice(0, 5)} a ${String(s.hora_propuesta).slice(0, 5)}`;
        return `<div class="dia"><div class="fila"><span class="fecha">${esc(fechaBonita(s.fecha))}</span><span class="chip ${cls}">${txt}</span></div>
            <div class="linea">${esc(que)}${s.nota_admin ? ` · ${esc(s.nota_admin)}` : ''}</div></div>`;
    }).join('');
}

/** Solo se piden correcciones del mes actual y del anterior: lo más viejo ya está en la nómina. */
function mesAnterior() {
    const d = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * En qué día se guardará una salida, cuando no es el que se ve en el formulario
 * o ya es pasada la medianoche. Misma regla que colocarSalida (api/solicitudes.js).
 * `actual` es la salida que se corrige, si se corrige una.
 */
function avisoSalida(fichajes, fecha, hora, actual) {
    if (!fecha || !hora) return '';
    const t = (f, h) => Date.parse(`${f}T${h}:00Z`); // hora de pared: aquí solo se compara
    const todos = fichajes.map((f) => ({ ...f, ts: t(f.fecha, f.hora) })).sort((a, b) => a.ts - b.ts);
    const entradas = todos.filter((f) => f.tipo === 'entrada');
    const max = 16 * 3600_000;
    const siguiente = (e) => entradas.find((x) => x.ts > e.ts)?.ts ?? Infinity;
    const antesDe = (ts) => entradas.filter((e) => e.ts < ts).pop();
    const cerrada = (e) => todos.some((f) => f.tipo === 'salida' && f.id !== actual?.id && f.ts > e.ts && f.ts < siguiente(e) && f.ts - e.ts <= max);
    const viejo = actual ? t(actual.fecha, actual.hora) : 0;
    let suya = actual && antesDe(viejo);
    if (suya && todos.some((f) => f.tipo === 'salida' && f.id !== actual.id && f.ts > suya.ts && f.ts < viejo)) suya = null;
    for (const n of suya ? [0, 1, -1] : [0, 1]) {
        const dia = new Date(t(fecha, '00:00') + n * 86400_000).toISOString().slice(0, 10);
        const ts = t(dia, hora);
        const e = suya || antesDe(ts);
        if (!e || ts <= e.ts || ts - e.ts > max || (suya ? ts >= siguiente(e) : cerrada(e))) continue;
        if (dia === fecha && dia === e.fecha) return '';
        const [, m, d] = dia.split('-').map(Number);
        return `Se guardará como salida del ${d}/${m} a las ${hora}.`;
    }
    return '';
}

function actualizarAviso() {
    const que = document.querySelector('input[name="que"]:checked')?.value;
    const f = que === 'hora-mal' ? datos.fichajes.find((x) => String(x.id) === $('selFichaje').value) : null;
    let aviso = '';
    if (que === 'falta-salida') aviso = avisoSalida(datos.fichajes, $('inFecha').value || diaAbierto, $('inHora').value);
    else if (f?.tipo === 'salida') aviso = avisoSalida(datos.fichajes, f.fecha, $('inHora').value, f);
    $('avisoDia').textContent = aviso;
    $('avisoDia').classList.toggle('hidden', !aviso);
}

// ── Pedir corrección ─────────────────────────────────────────
function abrir(fecha) {
    diaAbierto = fecha;
    $('hoja').reset();
    $('hojaSub').textContent = fechaBonita(fecha);
    $('inFecha').value = fecha;
    const delDia = datos.fichajes.filter((f) => f.fecha === fecha);
    $('selFichaje').innerHTML = delDia.map((f) => `<option value="${f.id}">${TIPO[f.tipo] || f.tipo} · ${f.hora}</option>`).join('');
    // Sin fichajes ese día no hay nada que cambiar ni que quitar.
    for (const v of ['hora-mal', 'sobra']) document.querySelector(`input[value="${v}"]`).closest('label').classList.toggle('hidden', !delDia.length);
    actualizarCampos();
    $('velo').classList.remove('hidden');
}
function cerrar() { $('velo').classList.add('hidden'); }

function actualizarCampos() {
    const que = document.querySelector('input[name="que"]:checked')?.value;
    $('campoFichaje').classList.toggle('hidden', !(que === 'hora-mal' || que === 'sobra'));
    $('campoFecha').classList.toggle('hidden', !que?.startsWith('falta'));
    $('campoHora').classList.toggle('hidden', !que || que === 'sobra');
    actualizarAviso();
}

async function enviar(e) {
    e.preventDefault();
    const que = document.querySelector('input[name="que"]:checked')?.value;
    const motivo = $('inMotivo').value.trim();
    if (!que) return toast('Elige qué no cuadra.');
    if (que !== 'sobra' && !$('inHora').value) return toast('Pon la hora correcta.');
    if (!motivo) return toast('Cuenta en una línea qué pasó.');
    const f = datos.fichajes.find((x) => String(x.id) === $('selFichaje').value);
    const cuerpo = { empleado: datos.nombre, centro: datos.centro, motivo };
    if (que.startsWith('falta')) Object.assign(cuerpo, { tipo_solicitud: 'crear', tipo_fichaje: que === 'falta-entrada' ? 'entrada' : 'salida', fecha: $('inFecha').value || diaAbierto, hora_propuesta: `${$('inHora').value}:00` });
    else if (que === 'hora-mal') Object.assign(cuerpo, { tipo_solicitud: 'modificar', fichaje_id: f?.id, tipo_fichaje: f?.tipo, fecha: f?.fecha, hora_original: f?.hora, hora_propuesta: `${$('inHora').value}:00` });
    else Object.assign(cuerpo, { tipo_solicitud: 'eliminar', fichaje_id: f?.id, tipo_fichaje: f?.tipo, fecha: f?.fecha, hora_original: f?.hora });
    if (!cuerpo.tipo_fichaje) return toast('Elige el fichaje.');
    $('btnEnviar').disabled = true;
    try {
        const r = await fetch('/api/solicitudes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
        const b = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(b.error || 'No se pudo enviar.');
        cerrar();
        toast('Enviada. Te avisamos cuando la revisen.');
        cargar();
    } catch (err) {
        toast(err.message || 'Sin conexión. Prueba otra vez.');
    } finally {
        $('btnEnviar').disabled = false;
    }
}


$('btnAntes').addEventListener('click', () => moverMes(-1));
$('btnDespues').addEventListener('click', () => moverMes(1));
$('dias').addEventListener('click', (e) => { const b = e.target.closest('[data-dia]'); if (b) abrir(b.dataset.dia); });
$('opciones').addEventListener('change', actualizarCampos);
for (const id of ['selFichaje', 'inFecha', 'inHora']) $(id).addEventListener('input', actualizarAviso);
$('btnCancelar').addEventListener('click', cerrar);
$('velo').addEventListener('click', (e) => { if (e.target === $('velo')) cerrar(); });
$('hoja').addEventListener('submit', enviar);

if (!sesion?.sesion) {
    $('contenido').innerHTML = '<div class="card"><div class="vacio">Entra con tu PIN en la pantalla de fichar, en tu móvil, para ver tus horas.</div></div>';
    $('quien').textContent = '';
} else {
    cargar();
}
