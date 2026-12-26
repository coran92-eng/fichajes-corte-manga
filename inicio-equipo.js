/* «Tu día» en el inicio del móvil de cada uno: el turno de hoy (hora, puesto, horas, descanso y
   con quién coincide) y el siguiente turno. Lee el cuadrante publicado (api/_cuadrante.js), el
   mismo que «Mi semana». En el iPad del bar (sin sesión) no se enseña. */
(function () {
    const caja = document.getElementById('miDia');
    if (!caja) return;
    let sesion = null;
    try { sesion = JSON.parse(localStorage.getItem('sesionEmpleado') || 'null'); } catch { /* sin almacenamiento */ }
    if (!sesion?.sesion) return;

    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const norm = (s) => String(s || '').trim().toLowerCase();
    const corta = (h) => String(h).replace(/^0(\d)/, '$1');
    const horas = (n) => `${String(Math.round(n * 100) / 100).replace('.', ',')} h`;
    const lista = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);
    const AREA = { sala: ['Sala', '#FDE68A', '#78350F'], cocina: ['Cocina', '#BAE6FD', '#0C4A6E'], extra: ['Extra', '#FBCFE8', '#831843'],
        barra: ['Barra', '#E9D5FF', '#581C87'], limpieza: ['Limpieza', '#CCFBF1', '#115E59'], encargado: ['Encargado', '#FDE68A', '#78350F'], mixto: ['Mixto', '#E9D5FF', '#581C87'] };
    const AUSENCIA = { vacaciones: 'Estás de vacaciones', baja: 'Estás de baja', compensacion: 'Día de compensación' };
    const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    const fechaISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const lunesDe = (iso) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return fechaISO(d); };
    const masDias = (iso, n) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return fechaISO(d); };
    const op = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); let x = h * 60 + m; if (x < 7 * 60) x += 24 * 60; return x; };
    const rango = (f) => { const a = op(f.tramos[0].desde); let b = op(f.tramos[f.tramos.length - 1].hasta); if (b <= a) b += 24 * 60; return [a, b]; };

    // La jornada de hoy: hasta las 6:00 sigue siendo la de ayer (quien cierra a la 1 sigue en su turno).
    const ahora = new Date();
    const hoy = ahora.getHours() < 6 ? masDias(fechaISO(ahora), -1) : fechaISO(ahora);
    const yo = norm(sesion.nombre);
    const centro = sesion.centro || '';

    const semanas = {};
    async function semana(lunes) {
        if (!(lunes in semanas)) {
            semanas[lunes] = fetch(`/api/horarios?${new URLSearchParams({ modulo: 'cuadrante', centro, lunes })}`, { cache: 'no-store' })
                .then(async (r) => ({ status: r.status, datos: r.ok ? await r.json() : null }))
                .catch(() => ({ status: 0, datos: null }));
        }
        return semanas[lunes];
    }
    const filaDe = (c, fecha) => c?.dias?.find((d) => d.fecha === fecha)?.filas.find((f) => norm(f.empleado) === yo && !f.por_cubrir) || null;
    const diaDe = (c, fecha) => c?.dias?.find((d) => d.fecha === fecha) || null;
    const textoHora = (f) => `${corta(f.tramos[0].desde)} → ${corta(f.tramos[f.tramos.length - 1].hasta)}`;
    const chips = (f) => [...new Set(f.tramos.map((t) => t.rol))].map((r) => {
        const [t, bg, fg] = AREA[r] || [r, '#E5E7EB', '#374151'];
        return `<span class="chip" style="background:${bg};color:${fg}">${esc(t)}</span>`;
    }).join('');

    async function siguienteTurno(desde) {
        for (let i = 1; i <= 13; i++) {
            const fecha = masDias(desde, i);
            const { datos } = await semana(lunesDe(fecha));
            if (!datos) { if (fecha >= masDias(lunesDe(desde), 7)) return null; continue; }
            const f = filaDe(datos, fecha);
            if (f?.tipo === 'turno') return { fecha, f };
        }
        return null;
    }
    const cuandoTxt = (fecha) => {
        if (fecha === masDias(hoy, 1)) return 'Mañana';
        const d = new Date(`${fecha}T12:00:00`);
        return `El ${DIAS[d.getDay()]} ${d.getDate()}`;
    };

    async function pintar() {
        caja.hidden = false;
        const { status, datos } = await semana(lunesDe(hoy));
        if (status === 401) { caja.hidden = true; return; }
        if (!datos) {
            // Sin horario publicado ni esta semana ni la siguiente (un local sin horarios, o alguien
            // sin horario fijo, como la limpieza de La Sastrería): la tarjeta no aporta nada.
            if (status === 404 && !(await semana(lunesDe(masDias(hoy, 7)))).datos) { caja.hidden = true; return; }
            $('miDiaHora').textContent = status === 404 ? 'Tu horario aún no está publicado' : 'No se ha podido cargar tu horario';
            $('miDiaDet').textContent = status === 404 ? 'Te llegará un aviso cuando lo esté.' : '';
            return;
        }
        const f = filaDe(datos, hoy);
        if (f?.tipo === 'turno') {
            const [a, b] = rango(f);
            const con = diaDe(datos, hoy).filas
                .filter((x) => x !== f && x.tipo === 'turno' && !x.por_cubrir && x.tramos.length)
                .map((x) => ({ x, r: rango(x) })).filter(({ r }) => r[0] < b && a < r[1])
                .sort((p, q) => p.r[0] - q.r[0]).map(({ x }) => x.empleado);
            $('miDiaHora').innerHTML = `<span>${textoHora(f)}</span>${chips(f)}`;
            const partes = [horas(f.horas)];
            if (f.descanso) partes.push(`descanso a las ${corta(f.descanso)}`);
            $('miDiaDet').textContent = `${partes.join(' · ')}${con.length ? ` · Con ${lista(con)}` : ''}`;
        } else if (f?.tipo === 'ausencia') {
            $('miDiaHora').textContent = AUSENCIA[f.ausencia] || 'Hoy no trabajas';
        } else if (f?.tipo === 'revision') {
            $('miDiaHora').textContent = 'Tu turno de hoy está cambiando';
            $('miDiaDet').textContent = 'Te llegará un aviso cuando esté confirmado.';
        } else {
            $('miDiaHora').textContent = 'Hoy libras';
        }
        const sig = await siguienteTurno(hoy);
        $('miDiaSig').innerHTML = sig ? `Siguiente turno: <b>${esc(cuandoTxt(sig.fecha))}</b>, ${esc(textoHora(sig.f))}` : '';
    }

    // En el móvil de cada uno, «Horario» es su semana.
    const boton = document.getElementById('btnVerHorario');
    if (boton) {
        const texto = [...boton.childNodes].reverse().find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
        if (texto) texto.textContent = ' Mi semana ';
    }
    /** Le salen menos horas por lo que pidió: ¿salen de su bolsa? Decide la persona; si no contesta, no se resta nada. */
    function preguntar(p) {
        const n = (x) => String(x).replace('.', ',');
        const dia = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric' });
        const sec = document.createElement('section');
        sec.className = 'mi-dia';
        sec.dataset.pregunta = p.id;
        sec.style.cssText = 'border:2px solid #2563eb;margin-top:14px';
        sec.innerHTML = `<div class="mi-dia-cab"><span>Tu bolsa de horas</span></div>
            <p style="margin:8px 0 4px;font-size:17px;font-weight:700;line-height:1.35;color:#111827">Semana del ${Number(p.lunes.slice(8))}/${p.lunes.slice(5, 7)}: te salen ${n(p.hechas)} h de ${n(p.objetivo)}</p>
            <p style="margin:0 0 12px;font-size:15px;line-height:1.45;color:#374151">Es por lo que pediste (${esc(lista(p.dias.map(dia)))}). ¿Restamos esas ${n(p.horas)} h de tu bolsa? Tienes ${n(p.tiene)} h y te quedarían ${n(p.quedarian)}.</p>
            <div style="display:flex;gap:10px"><button type="button" data-si style="flex:1;min-height:48px;border:0;border-radius:12px;background:#2563eb;color:#fff;font-size:16px;font-weight:700;text-transform:none;letter-spacing:0">Sí, restarlas</button>
            <button type="button" data-no style="flex:1;min-height:48px;border:2px solid #d1d5db;border-radius:12px;background:#fff;color:#111827;font-size:16px;font-weight:700;text-transform:none;letter-spacing:0">No</button></div>`;
        sec.addEventListener('click', async (e) => {
            const b = e.target.closest('button');
            if (!b) return;
            const acepta = b.hasAttribute('data-si');
            sec.querySelectorAll('button').forEach((x) => { x.disabled = true; });
            let r = null; let datos = {};
            try {
                r = await fetch('/api/horarios?modulo=personal&accion=bolsa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: p.id, acepta }) });
                datos = await r.json();
            } catch { /* sin conexión */ }
            const texto = !r?.ok ? (datos.error || 'No se ha podido enviar. Prueba otra vez.')
                : acepta ? `Hecho: se restan ${n(p.horas)} h. Te quedan ${n(datos.quedan)} h en la bolsa.` : 'Vale, tu bolsa no se toca. Gerencia lo verá y lo hablará contigo.';
            const aviso = sec.querySelector('[data-aviso]') || sec.appendChild(document.createElement('p'));
            aviso.dataset.aviso = '';
            aviso.setAttribute('role', 'status');
            aviso.style.cssText = `margin:10px 0 0;font-size:15px;font-weight:600;color:${r?.ok ? '#065f46' : '#b91c1c'}`;
            aviso.textContent = texto;
            if (r?.ok) sec.querySelector('div:last-of-type').remove();
            else sec.querySelectorAll('button').forEach((x) => { x.disabled = false; });
        });
        // Debajo de los botones de fichar, como «Te falta».
        const accesos = document.querySelector('.accesos');
        if (accesos) accesos.before(sec); else caja.after(sec);
    }

    /** Lo que le falta por hacer (elegir vacaciones, meter festivos…), con su plazo. Los avisos no llegan a todos los móviles; esto sí. */
    async function pintarPendiente() {
        const r = await fetch('/api/horarios?modulo=personal', { cache: 'no-store' });
        const d = r.ok ? await r.json() : null;
        (d?.preguntas || []).forEach(preguntar);
        if (!d?.pendiente?.length) return;
        const fecha = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' });
        const sec = document.createElement('section');
        sec.className = 'mi-dia';
        sec.id = 'miPendiente';
        sec.style.cssText = 'border:2px solid #f59e0b';
        sec.innerHTML = `<div class="mi-dia-cab"><span>Te falta</span></div>${d.pendiente.map((p) => `<a href="${esc(p.url)}" style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 0 3px;color:#111827;text-decoration:none">
            <span><b style="font-size:16px;line-height:1.3">${esc(p.texto)}</b><span style="display:block;font-size:14px;color:${p.vencido ? '#b91c1c' : '#92400e'}">${p.vencido ? 'Se ha pasado el plazo' : `Hasta el ${esc(fecha(p.limite))}`}</span></span><b style="font-size:20px;color:#92400e">›</b></a>`).join('')}`;
        // Debajo de los botones de fichar: que nunca los empuje fuera de la pantalla.
        const accesos = document.querySelector('.accesos');
        if (accesos) { sec.style.marginTop = '14px'; accesos.before(sec); } else caja.after(sec);
    }

    pintar();
    pintarPendiente().catch(() => { /* sin conexión: ya saldrá */ });
})();
