/* Bolsa de horas de festivos: resumen y movimientos. Lo usan Vacaciones, la ficha de cada persona y «Mis horas».
 * pintarBolsa(contenedor, bolsa, { gerencia, alCambiar, aviso }) */
(function () {
    const estilo = document.createElement('style');
    estilo.textContent = `
        .bolsa-resumen { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; margin-bottom: 10px; }
        .bolsa-resumen div { background: #f9fafb; border-radius: 10px; padding: 8px 12px; }
        .bolsa-resumen span { display: block; font-size: 12px; color: #6b7280; }
        .bolsa-resumen b { font-size: 18px; }
        .bolsa-mov { display: flex; justify-content: space-between; gap: 8px; padding: 8px 0; border-top: 1px solid #f3f4f6; font-size: 14px; align-items: center; }
        .bolsa-mov:first-child { border-top: none; }
        .bolsa-mov .q { flex: 1; min-width: 0; }
        .bolsa-mov .q small { display: block; color: #6b7280; font-size: 12px; }
        .bolsa-mov .h { font-weight: 700; white-space: nowrap; font-variant-numeric: tabular-nums; }
        .bolsa-mov.plan { opacity: .6; }
        .bolsa-mov.aviso { background: #fffbeb; border-radius: 8px; padding: 8px; }
        .bolsa-mas { color: #047857; } .bolsa-menos { color: #b91c1c; }
        .bolsa-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; align-items: end; margin-top: 10px;
            background: #f9fafb; border-radius: 10px; padding: 10px; }
        .bolsa-form label { font-size: 12px; color: #6b7280; display: grid; gap: 4px; }
        .bolsa-form input, .bolsa-form select { font: inherit; font-size: 15px; padding: 7px; border: 1px solid #d1d5db; border-radius: 8px; width: 100%; min-width: 0; background: white; }
        .bolsa-form b { grid-column: 1 / -1; font-size: 13px; }
        .bolsa-form button, .bolsa-mov button { font: inherit; border: none; border-radius: 8px; padding: 8px 10px; font-weight: 600; cursor: pointer; font-size: 13px; }
        .bolsa-btn { background: #2563eb; color: white; } .bolsa-quitar { background: #fee2e2; color: #991b1b; padding: 3px 8px !important; font-size: 11px !important; }`;
    document.head.appendChild(estilo);

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const h = (x) => `${x > 0 ? '+' : ''}${(Math.round(x * 100) / 100).toLocaleString('es-ES', { maximumFractionDigits: 2 })} h`;
    const n = (x) => `${(Math.round(x * 100) / 100).toLocaleString('es-ES', { maximumFractionDigits: 2 })} h`;
    const dia = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', year: '2-digit' });
    const TIPO = { inicial: 'Saldo de partida', festivo: 'Festivo trabajado', compensacion: 'Día de compensación', parcial: 'Compensación de unas horas', ajuste: 'Ajuste', aviso: 'Ojo',
        declarado: 'Festivo declarado', declarado_devuelto: 'Devuelto (declarado)', restriccion: 'Por lo que pidió' };
    const ESTADO = { pendiente: ['Pendiente de revisar', '#1e40af', '#dbeafe'], aprobada: ['Aprobada', '#065f46', '#d1fae5'], rechazada: ['Rechazada', '#991b1b', '#fee2e2'] };
    const chip = (e) => { const [t, c, f] = ESTADO[e] || [e, '#4b5563', '#f3f4f6']; return `<span style="background:${f};color:${c};border-radius:999px;padding:1px 8px;font-size:11px;font-weight:600;white-space:nowrap">${t}</span>`; };
    const lineaDecl = (d) => `${d.tipo === 'devuelto' ? 'Día devuelto' : (d.festivo || 'Festivo trabajado')} · ${dia(d.fecha)} · ${n(d.horas)}`;

    async function api(metodo, url, cuerpo) {
        try {
            const r = await fetch(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
            return { ok: r.ok, datos: await r.json().catch(() => ({})) };
        } catch { return { ok: false, datos: { error: 'Sin conexión.' } }; }
    }

    window.pintarBolsa = function (cont, b, { gerencia = false, empleado = false, alCambiar = () => {}, aviso = (t) => alert(t) } = {}) {
        const movs = [...b.movimientos].reverse();
        const decl = b.declaraciones || [];
        const pend = decl.filter((d) => d.estado === 'pendiente');
        const evidencia = (d) => d.fichado_h || d.horario_h
            ? `La app tiene ese día: ${d.fichado_h ? `${n(d.fichado_h)} fichadas` : 'sin fichajes'}${d.horario_h ? ` · ${n(d.horario_h)} en el horario` : ''}`
            : 'La app no tiene fichajes ni horario de ese día (antes de la app).';
        const bloqueRevisar = gerencia && pend.length ? `
            <div style="border:2px solid #f59e0b;border-radius:12px;padding:10px;margin-bottom:12px">
                <b style="font-size:14px">Declarado por ${esc(b.nombre)}, para revisar (${pend.length})</b>
                ${pend.map((d) => `<div class="bolsa-mov" style="flex-wrap:wrap">
                    <div class="q"><b>${esc(lineaDecl(d))}</b><small>${esc(evidencia(d))}${d.nota ? ` · «${esc(d.nota)}»` : ''}</small>
                    ${d.cubierto_por_saldo ? '<small style="color:#b91c1c">Ojo: es anterior a su saldo de partida; si lo apruebas, contaría dos veces.</small>' : ''}</div>
                    <div style="display:flex;gap:6px;align-items:center">
                        <input type="number" step="0.25" min="0.5" max="16" value="${d.horas}" data-horas="${d.id}" style="width:70px;font:inherit;padding:6px;border:1px solid #d1d5db;border-radius:8px" aria-label="Horas">
                        <button class="bolsa-btn" type="button" data-revisar="${d.id}" data-aprobar="1">Aprobar</button>
                        <button class="bolsa-quitar" type="button" data-revisar="${d.id}" data-aprobar="0" style="padding:8px 10px !important;font-size:13px !important">Rechazar</button>
                    </div></div>`).join('')}
            </div>` : '';
        const bloqueMio = empleado ? `
            <div style="margin:12px 0">
                ${decl.length ? `<b style="font-size:14px">Lo que has declarado</b>${decl.map((d) => `<div class="bolsa-mov"><div class="q"><b>${esc(lineaDecl(d))}</b>
                    <small>${d.estado === 'aprobada' && d.horas_aprobadas !== d.horas ? `Aprobadas ${esc(n(d.horas_aprobadas))}. ` : ''}${esc(d.nota_gerencia || d.nota || '')}</small></div>${chip(d.estado)}</div>`).join('')}` : ''}
                <button class="bolsa-btn" type="button" data-abrir-declarar style="width:100%;margin-top:8px;padding:11px">Declarar horas de festivos de antes de la app</button>
                <form class="bolsa-form" data-form="declarar" style="display:none">
                    <b>Una línea por día. Gerencia lo revisa antes de sumarlo.</b>
                    <div data-lineas style="grid-column:1/-1;display:grid;gap:8px"></div>
                    <button type="button" data-mas-linea style="background:#e5e7eb;color:#1f2937">+ Otra línea</button>
                    <button class="bolsa-btn" type="submit">Enviar a gerencia</button>
                    <div data-resultado style="grid-column:1/-1;font-size:13px"></div>
                </form>
            </div>` : '';
        cont.innerHTML = `
            <div class="bolsa-resumen">
                <div><span>Saldo hoy</span><b class="${b.saldo_h < 0 ? 'bolsa-menos' : ''}">${n(b.saldo_h)}</b></div>
                <div><span>Ya planificado</span><b>${n(b.planificado_h)}</b></div>
                <div><span>Quedará</span><b class="${b.saldo_tras_planificado_h < 0 ? 'bolsa-menos' : ''}">${n(b.saldo_tras_planificado_h)}</b></div>
                <div><span>Generadas en festivos</span><b>${n(b.generado_h)}</b></div>
            </div>
            ${bloqueRevisar}${bloqueMio}
            <p style="font-size:12px;color:#6b7280;margin-bottom:6px">Cuenta desde el ${esc(dia(b.inicio))}. Un día de compensación gasta las horas de su turno de ese día (si no tiene, ${esc(n(b.horas_dia_contrato))}).</p>
            <div>${movs.length ? movs.map((m) => `<div class="bolsa-mov ${m.planificado ? 'plan' : ''} ${m.tipo === 'aviso' ? 'aviso' : ''}">
                <div class="q"><b>${esc(TIPO[m.tipo] || m.tipo)}</b>${m.planificado ? ' · planificado' : ''}<small>${esc(dia(m.fecha))} · ${esc(m.detalle || '')}</small></div>
                ${m.tipo === 'aviso' ? '' : `<span class="h ${m.horas >= 0 ? 'bolsa-mas' : 'bolsa-menos'}">${h(m.horas)}</span>`}
                ${gerencia && m.id && m.tipo !== 'restriccion' ? `<button class="bolsa-quitar" type="button" data-quitar="${m.id}">Quitar</button>` : ''}
            </div>`).join('') : '<div class="bolsa-mov"><div class="q"><small>Sin movimientos todavía.</small></div></div>'}</div>
            ${gerencia ? `
            <form class="bolsa-form" data-form="mov">
                <b>Apuntar a mano</b>
                <label>Qué<select name="tipo"><option value="parcial">Compensación de unas horas (resta)</option><option value="ajuste">Ajuste (+ o −)</option></select></label>
                <label>Día<input type="date" name="fecha" required></label>
                <label>Horas<input type="number" name="horas" step="0.25" required placeholder="3"></label>
                <label>Nota<input name="nota" maxlength="200" placeholder="Salió 3 h antes"></label>
                <button class="bolsa-btn" type="submit">Apuntar</button>
            </form>
            <form class="bolsa-form" data-form="inicio">
                <b>Saldo de partida (lo que traía antes)</b>
                <label>A fecha de<input type="date" name="inicio" value="${esc(b.inicio)}" required></label>
                <label>Horas<input type="number" name="saldo_inicial_h" step="0.25" value="${b.saldo_inicial_h || ''}" placeholder="0"></label>
                <label>Nota<input name="nota" maxlength="200" placeholder="12 días pendientes"></label>
                <button class="bolsa-btn" type="submit">Guardar</button>
            </form>` : ''}`;

        if (empleado) prepararDeclarar(cont, b, alCambiar, aviso);
        cont.querySelectorAll('[data-revisar]').forEach((bt) => bt.addEventListener('click', async () => {
            const aprobar = bt.dataset.aprobar === '1';
            const nota = aprobar ? '' : prompt('¿Por qué? (lo verá la persona, opcional)');
            if (nota === null) return;
            const horas = Number(cont.querySelector(`[data-horas="${bt.dataset.revisar}"]`)?.value);
            bt.disabled = true;
            const r = await api('POST', '/api/horarios?modulo=festivos&accion=revisar', { id: Number(bt.dataset.revisar), aprobar, horas, nota });
            aviso(r.ok ? (aprobar ? 'Aprobada: ya está en su bolsa.' : 'Rechazada.') : (r.datos.error || 'No se ha podido.'));
            if (r.ok) alCambiar(); else bt.disabled = false;
        }));
        if (!gerencia) return;
        cont.querySelector('[data-form="mov"]').addEventListener('submit', async (e) => {
            e.preventDefault();
            const f = Object.fromEntries(new FormData(e.target));
            const r = await api('POST', '/api/horarios?modulo=festivos&accion=movimiento', { empleado: b.nombre, ...f, horas: Number(f.horas) });
            aviso(r.ok ? 'Apuntado.' : (r.datos.error || 'No se ha podido.'));
            if (r.ok) alCambiar();
        });
        cont.querySelector('[data-form="inicio"]').addEventListener('submit', async (e) => {
            e.preventDefault();
            const f = Object.fromEntries(new FormData(e.target));
            const r = await api('PUT', '/api/horarios?modulo=festivos&accion=inicio', { empleado: b.nombre, ...f, saldo_inicial_h: Number(f.saldo_inicial_h || 0) });
            aviso(r.ok ? 'Guardado.' : (r.datos.error || 'No se ha podido.'));
            if (r.ok) alCambiar();
        });
        cont.querySelectorAll('[data-quitar]').forEach((bt) => bt.addEventListener('click', async () => {
            if (!confirm('¿Quitar este movimiento?')) return;
            const r = await api('DELETE', `/api/horarios?modulo=festivos&accion=movimiento&id=${bt.dataset.quitar}`);
            aviso(r.ok ? 'Quitado.' : (r.datos.error || 'No se ha podido.'));
            if (r.ok) alCambiar();
        }));
    };
})();

function prepararDeclarar(cont, b, alCambiar, aviso) {
    const form = cont.querySelector('[data-form="declarar"]');
    const lineas = form.querySelector('[data-lineas]');
    const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const dia = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const opciones = (b.festivos_declarables || []).map((f) => `<option value="${f.fecha}">${esc(dia(f.fecha))} · ${esc(f.nombre)}</option>`).join('');
    const nueva = () => {
        const fila = document.createElement('div');
        // En el móvil, «Qué» y el festivo ocupan todo el ancho: si no, el desplegable corta el nombre del festivo.
        fila.style.cssText = 'display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px;background:white;border-radius:8px;padding:8px';
        fila.innerHTML = `
            <label style="grid-column:1/-1">Qué<select data-c="tipo"><option value="trabajado">Trabajé un festivo</option><option value="devuelto">Me devolvieron un día</option></select></label>
            <label data-c="festivoL" style="grid-column:1/-1">Festivo<select data-c="festivo">${opciones || '<option value="">No te queda ninguno por declarar</option>'}</select></label>
            <label data-c="fechaL" style="display:none;grid-column:1/-1">Día<input type="date" data-c="fecha"></label>
            <label>Horas<input type="number" data-c="horas" min="0.5" max="16" step="0.25" placeholder="8"></label>
            <label>Nota (opcional)<input data-c="nota" maxlength="200" placeholder="Turno de noche"></label>`;
        const tipo = fila.querySelector('[data-c="tipo"]');
        tipo.addEventListener('change', () => {
            const dev = tipo.value === 'devuelto';
            fila.querySelector('[data-c="festivoL"]').style.display = dev ? 'none' : '';
            fila.querySelector('[data-c="fechaL"]').style.display = dev ? '' : 'none';
        });
        lineas.appendChild(fila);
    };
    cont.querySelector('[data-abrir-declarar]').addEventListener('click', (e) => {
        e.target.style.display = 'none';
        form.style.display = '';
        if (!lineas.children.length) nueva();
    });
    form.querySelector('[data-mas-linea]').addEventListener('click', nueva);
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const datos = [...lineas.children].map((f) => {
            const v = (c) => f.querySelector(`[data-c="${c}"]`).value;
            const tipo = v('tipo');
            return { tipo, fecha: tipo === 'devuelto' ? v('fecha') : v('festivo'), horas: Number(v('horas')), nota: v('nota') };
        }).filter((l) => l.fecha || l.horas);
        if (!datos.length) return aviso('Rellena al menos una línea.');
        const enviar = form.querySelector('button[type="submit"]');
        enviar.disabled = true;
        let r;
        try {
            const res = await fetch('/api/horarios?modulo=festivos&accion=declarar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lineas: datos }) });
            r = { ok: res.ok, datos: await res.json().catch(() => ({})) };
        } catch { r = { ok: false, datos: { error: 'Sin conexión.' } }; }
        enviar.disabled = false;
        if (!r.ok) return aviso(r.datos.error || 'No se ha podido enviar.');
        const { aceptadas, errores = [] } = r.datos;
        if (!errores.length) { aviso(`Enviado: ${aceptadas} ${aceptadas === 1 ? 'línea' : 'líneas'}. Gerencia lo revisará.`); alCambiar(); return; }
        form.querySelector('[data-resultado]').innerHTML = `<b>${aceptadas ? `Enviadas ${aceptadas}. ` : ''}Estas no se han podido enviar:</b>`
            + errores.map((x) => `<div style="color:#991b1b">${esc(x.fecha ? dia(x.fecha) : 'Línea')}: ${esc(x.motivo)}</div>`).join('')
            + (aceptadas ? '<div>Corrige las que fallan y vuelve a enviarlas.</div>' : '');
        if (aceptadas) setTimeout(alCambiar, 4000);
    });
}
