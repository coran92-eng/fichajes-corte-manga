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
        .bolsa-form textarea { font: inherit; font-size: 15px; padding: 7px; border: 1px solid #d1d5db; border-radius: 8px; width: 100%; background: white; resize: vertical; }
        .bolsa-fest { border: 1px solid #e5e7eb; border-radius: 10px; padding: 10px 12px; margin-bottom: 8px; font-size: 14px; }
        .bolsa-fest.gastado { background: #f9fafb; color: #6b7280; }
        .bolsa-fest .arriba { display: flex; justify-content: space-between; gap: 8px; }
        .bolsa-fest .queda { font-weight: 700; white-space: nowrap; }
        .bolsa-fest small { display: block; color: #6b7280; font-size: 13px; line-height: 1.45; }
        .bolsa-det summary { cursor: pointer; font-size: 14px; font-weight: 600; padding: 8px 0; }
        .bolsa-linea { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap: 6px; background: white; border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px; }
        .bolsa-linea .todo { grid-column: 1 / -1; }
        .bolsa-linea .cab { grid-column: 1 / -1; display: flex; justify-content: space-between; align-items: center; font-size: 14px; }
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
    const lineaDecl = (d) => (d.tipo === 'devuelto' ? `Día recuperado · ${dia(d.fecha)} · ${n(d.horas)}`
        : `${d.festivo || 'Festivo trabajado'} · ${dia(d.fecha)}${d.desde ? ` · ${d.desde}–${d.hasta}` : ''} · ${n(d.horas)}`);
    const deDonde = (d) => (d.tipo !== 'devuelto' ? '' : d.origen ? `Sale del festivo del ${dia(d.origen)}.` : 'No dice de qué festivo sale.');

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
            : 'La app no tiene fichajes ni horario de ese día.';
        /** Pide otras horas que las que ponía el horario de ese día: que se vea antes de aprobar. */
        const noCuadra = (d) => (d.tipo !== 'devuelto' && d.horario_h && Math.abs(d.horario_h - d.horas) >= 0.25
            ? `<small style="color:#b91c1c;font-weight:600">No coincide: pide ${esc(n(d.horas))} y su horario era de ${esc(n(d.horario_h))}.</small>` : '');
        const bloqueRevisar = gerencia && pend.length ? `
            <div style="border:2px solid #f59e0b;border-radius:12px;padding:10px;margin-bottom:12px">
                <b style="font-size:14px">Declarado por ${esc(b.nombre)}, para revisar (${pend.length})</b>
                ${pend.map((d) => `<div class="bolsa-mov" style="flex-wrap:wrap">
                    <div class="q" style="flex-basis:100%"><b>${esc(lineaDecl(d))}</b>${d.nota ? `<small style="color:#1f2937">«${esc(d.nota)}»</small>` : ''}<small>${esc([deDonde(d), evidencia(d)].filter(Boolean).join(' '))}</small>${noCuadra(d)}
                    ${d.cubierto_por_saldo ? '<small style="color:#b91c1c">Ojo: es anterior a su saldo de partida; si lo apruebas, contaría dos veces.</small>' : ''}</div>
                    <div style="display:flex;gap:6px;align-items:center">
                        <input type="number" step="0.25" min="0.5" max="16" value="${d.horas}" data-horas="${d.id}" style="width:70px;font:inherit;padding:6px;border:1px solid #d1d5db;border-radius:8px" aria-label="Horas">
                        <button class="bolsa-btn" type="button" data-revisar="${d.id}" data-aprobar="1">Aprobar</button>
                        <button class="bolsa-quitar" type="button" data-revisar="${d.id}" data-aprobar="0" style="padding:8px 10px !important;font-size:13px !important">Rechazar</button>
                    </div></div>`).join('')}
            </div>` : '';
        const bloqueMio = empleado ? `
            <div style="margin:12px 0">
                ${decl.length ? `<b style="font-size:14px">Lo que has declarado</b>${decl.map((d) => `<div class="bolsa-mov" style="flex-wrap:wrap;justify-content:flex-start"><div class="q" style="flex-basis:100%"><b>${esc(lineaDecl(d))}</b>
                    <small>${esc([d.estado === 'aprobada' && d.horas_aprobadas !== d.horas ? `Aprobadas ${n(d.horas_aprobadas)}.` : '', deDonde(d), d.nota_gerencia || d.nota || ''].filter(Boolean).join(' '))}</small></div>${chip(d.estado)}${d.estado === 'pendiente' ? `<button class="bolsa-quitar" type="button" data-retirar="${d.id}">Quitar</button>` : ''}</div>`).join('')}` : ''}
                <p style="font-size:13px;color:#4b5563;margin:8px 0 0">Los festivos de 2025 y 2026 los metes tú: qué día y de qué hora a qué hora trabajaste. Suman cuando gerencia los aprueba. Desde el 1 de enero de 2027 se suman solos con tu horario.</p>
                <button class="bolsa-btn" type="button" data-abrir-declarar style="width:100%;margin-top:8px;padding:11px">Meter mis festivos de 2025 y 2026</button>
                ${decl.some((d) => d.tipo === 'trabajado' && d.estado !== 'rechazada') ? '' : b.sin_festivos_por_meter
        ? '<p style="font-size:13px;color:#065f46;font-weight:600;margin:10px 0 0;text-align:center">Has dicho que no te queda ninguno. <button type="button" data-ninguno="quitar" style="background:none;border:none;color:#2563eb;font:inherit;text-decoration:underline;cursor:pointer;padding:4px">Deshacer</button></p>'
        : '<button type="button" data-ninguno="poner" style="width:100%;margin-top:8px;padding:11px;background:#e5e7eb;color:#1f2937;border:none;border-radius:8px;font:inherit;font-size:13px;font-weight:600;cursor:pointer">No me queda ninguno por meter</button>'}
                <form class="bolsa-form" data-form="declarar" style="display:none">
                    <b>Pon solo los festivos que trabajaste y aún no has recuperado. Gerencia lo comprueba antes de sumarlo.</b>
                    <div data-lineas style="grid-column:1/-1;display:grid;gap:8px"></div>
                    <button type="button" data-mas="trabajado" style="background:#e5e7eb;color:#1f2937">+ Festivo que trabajé</button>
                    <button type="button" data-mas="devuelto" style="background:#e5e7eb;color:#1f2937">+ Día que ya recuperé</button>
                    <button class="bolsa-btn" type="submit" style="grid-column:1/-1;padding:11px">Enviar a gerencia</button>
                    <div data-resultado style="grid-column:1/-1;font-size:13px"></div>
                </form>
            </div>` : '';
        const fest = b.festivos_generados || [];
        const uso = (u) => `${n(u.horas)} ${u.planificado ? 'planificadas para' : 'recuperadas'} el ${dia(u.fecha)}${u.tipo === 'restriccion' ? ' (por lo que pidió)' : ''}`;
        const bloqueFestivos = fest.length ? `<b style="font-size:14px">Festivo a festivo</b>
            <div style="margin:6px 0 10px">${[...fest].sort((x, y) => (y.queda_h > 0) - (x.queda_h > 0) || x.fecha.localeCompare(y.fecha)).map((g) => `<div class="bolsa-fest ${g.queda_h ? '' : 'gastado'}">
                <div class="arriba"><b>${esc(g.nombre)} · ${esc(dia(g.fecha))}</b><span class="queda">${g.queda_h ? `quedan ${esc(n(g.queda_h))}` : 'gastado'}</span></div>
                <small>Generó ${esc(n(g.horas))}${g.usos.length ? '' : '. Sin recuperar todavía.'}</small>
                ${g.usos.map((u) => `<small>↳ ${esc(uso(u))}</small>`).join('')}
                ${g.por_revisar_h ? `<small>↳ ${esc(n(g.por_revisar_h))} declaradas como recuperadas, por revisar</small>` : ''}</div>`).join('')}</div>` : '';
        const sinOrigen = b.sin_origen_h ? `<div class="bolsa-mov aviso" style="margin-bottom:10px"><div class="q"><b>${esc(n(b.sin_origen_h))} recuperadas sin ningún festivo detrás</b>
            <small>${empleado ? 'Has recuperado más de lo que consta que generaste: mete los festivos que falten.' : 'Ha recuperado más de lo que consta que generó.'}</small></div></div>` : '';
        const opcionesOrigen = (m) => `<label style="font-size:12px;color:#6b7280;display:block;margin-top:4px">Sale de <select data-origen="${esc(m.fecha)}" style="font:inherit;padding:4px;border:1px solid #d1d5db;border-radius:6px;max-width:100%">
            <option value="">${esc((m.origenes || []).map((o) => `${o.nombre} ${dia(o.fecha)}`).join(' + ') || 'ninguno')} (automático)</option>
            ${fest.map((g) => `<option value="${esc(g.fecha)}" ${m.elegido === g.fecha ? 'selected' : ''}>${esc(g.nombre)} ${esc(dia(g.fecha))}</option>`).join('')}</select></label>`;
        cont.innerHTML = `
            <div class="bolsa-resumen">
                <div><span>Saldo hoy</span><b class="${b.saldo_h < 0 ? 'bolsa-menos' : ''}">${n(b.saldo_h)}</b></div>
                <div><span>Ya planificado</span><b>${n(b.planificado_h)}</b></div>
                <div><span>Quedará</span><b class="${b.saldo_tras_planificado_h < 0 ? 'bolsa-menos' : ''}">${n(b.saldo_tras_planificado_h)}</b></div>
                <div><span>Generadas</span><b>${n(fest.reduce((t, g) => t + g.horas, 0))}</b></div>
            </div>
            ${bloqueRevisar}${bloqueMio}
            ${sinOrigen}${bloqueFestivos}
            <details class="bolsa-det" ${gerencia ? 'open' : ''}><summary>Todos los movimientos</summary>
            <p style="font-size:12px;color:#6b7280;margin-bottom:6px">Solo generan bolsa los festivos trabajados: los de 2025 y 2026, los que declara cada uno y aprueba gerencia; desde el 1 de enero de 2027, solos con el horario. Lo que pasa del contrato se paga aparte. Cuenta desde el ${esc(dia(b.inicio))}. Un día de compensación gasta las horas de su turno de ese día (si no tiene, ${esc(n(b.horas_dia_contrato))}).</p>
            <div>${movs.length ? movs.map((m) => `<div class="bolsa-mov ${m.planificado ? 'plan' : ''} ${m.tipo === 'aviso' ? 'aviso' : ''}">
                <div class="q"><b>${esc(TIPO[m.tipo] || m.tipo)}</b>${m.planificado ? ' · planificado' : ''}<small>${esc(dia(m.fecha))} · ${esc(m.detalle || '')}</small>${gerencia && m.horas < 0 && m.tipo !== 'declarado_devuelto' && fest.length ? opcionesOrigen(m) : ''}</div>
                ${m.tipo === 'aviso' ? '' : `<span class="h ${m.horas >= 0 ? 'bolsa-mas' : 'bolsa-menos'}">${h(m.horas)}</span>`}
                ${gerencia && m.id && m.tipo !== 'restriccion' ? `<button class="bolsa-quitar" type="button" data-quitar="${m.id}">Quitar</button>` : ''}
            </div>`).join('') : '<div class="bolsa-mov"><div class="q"><small>Sin movimientos todavía.</small></div></div>'}</div></details>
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
        cont.querySelector('[data-ninguno]')?.addEventListener('click', async (e) => {
            const quitar = e.target.dataset.ninguno === 'quitar';
            if (!quitar && !confirm('¿Seguro que no te queda ningún festivo de 2025 o 2026 por recuperar?')) return;
            const r = await api('POST', '/api/horarios?modulo=personal&accion=sin-festivos', { quitar });
            if (!r.ok) return aviso(r.datos.error || 'No se ha podido guardar.');
            aviso(quitar ? 'Deshecho.' : 'Apuntado: no te queda ninguno.');
            alCambiar();
        });
        cont.querySelectorAll('[data-retirar]').forEach((bt) => bt.addEventListener('click', async () => {
            if (!confirm('¿Quitar esta línea? Gerencia aún no la ha revisado.')) return;
            const r = await api('DELETE', `/api/horarios?modulo=festivos&accion=declaracion&id=${bt.dataset.retirar}`);
            aviso(r.ok ? 'Quitada.' : (r.datos.error || 'No se ha podido.'));
            if (r.ok) alCambiar();
        }));
        cont.querySelectorAll('[data-origen]').forEach((sel) => sel.addEventListener('change', async () => {
            const r = await api('POST', '/api/horarios?modulo=festivos&accion=origen', { empleado: b.nombre, fecha: sel.dataset.origen, origen: sel.value });
            aviso(r.ok ? 'Guardado.' : (r.datos.error || 'No se ha podido.'));
            alCambiar();
        }));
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
    const declarables = b.festivos_declarables || [];
    const nombreDe = new Map([...declarables, ...(b.festivos_generados || []), ...(b.declaraciones || []).filter((d) => d.tipo === 'trabajado').map((d) => ({ fecha: d.fecha, nombre: d.festivo || 'Festivo' }))].map((f) => [f.fecha, f.nombre]));
    const n = (x) => `${(Math.round(x * 100) / 100).toLocaleString('es-ES')} h`;
    const horasDe = (d, h) => {
        if (!d || !h || d === h) return 0;
        const m = (x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
        const t = m(h) - m(d);
        return (t <= 0 ? t + 1440 : t) / 60;
    };
    const v = (fila, c) => fila.querySelector(`[data-c="${c}"]`)?.value || '';
    /** De qué festivos puede salir un día recuperado: los que ya constan, los declarados y los de este mismo formulario. */
    const origenes = () => {
        const m = new Map();
        const suma = (f, h) => m.set(f, (m.get(f) || 0) + h);
        for (const g of b.festivos_generados || []) suma(g.fecha, g.horas - (g.elegidas_h || 0));
        for (const d of (b.declaraciones || []).filter((x) => x.estado === 'pendiente')) {
            if (d.tipo === 'trabajado') suma(d.fecha, d.horas); else if (d.origen) suma(d.origen, -d.horas);
        }
        for (const f of lineas.querySelectorAll('[data-tipo="trabajado"]')) if (v(f, 'festivo')) suma(v(f, 'festivo'), horasDe(v(f, 'desde'), v(f, 'hasta')));
        return [...m].filter(([, h]) => h > 0).sort(([x], [y]) => x.localeCompare(y));
    };
    const refrescar = () => {
        for (const f of lineas.querySelectorAll('[data-tipo="trabajado"]')) {
            const h = horasDe(v(f, 'desde'), v(f, 'hasta'));
            f.querySelector('[data-total]').textContent = h ? `Son ${n(h)}` : '';
        }
        const lista = origenes();
        for (const sel of lineas.querySelectorAll('[data-c="origen"]')) {
            const antes = sel.value;
            sel.innerHTML = `<option value="">${lista.length ? 'Elige el festivo…' : 'Mete antes el festivo que trabajaste'}</option>`
                + lista.map(([f, h]) => `<option value="${f}">${esc(nombreDe.get(f) || 'Festivo')} · ${esc(dia(f))} (${n(h)})</option>`).join('');
            sel.value = antes;
        }
    };
    const nueva = (tipo) => {
        const fila = document.createElement('div');
        fila.className = 'bolsa-linea';
        fila.dataset.tipo = tipo;
        const cab = (t) => `<div class="cab"><b>${t}</b><button type="button" class="bolsa-quitar" data-fuera>Quitar</button></div>`;
        fila.innerHTML = tipo === 'trabajado' ? `${cab('Festivo que trabajé')}
            <label class="todo">Qué festivo<select data-c="festivo">${declarables.length ? `<option value="">Elige el festivo…</option>${declarables.map((f) => `<option value="${f.fecha}">${esc(dia(f.fecha))} · ${esc(f.nombre)}</option>`).join('')}` : '<option value="">No te queda ninguno por meter</option>'}</select></label>
            <label>De<input type="time" data-c="desde"></label>
            <label>A<input type="time" data-c="hasta"></label>
            <small class="todo" data-total style="color:#047857;font-weight:600;font-size:13px"></small>
            <label class="todo">Explícalo: qué turno hiciste y en qué puesto<textarea data-c="nota" rows="2" maxlength="300" placeholder="Turno de noche en sala. Me quedé a cerrar."></textarea></label>`
            : `${cab('Día que ya recuperé')}
            <label>Qué día libraste<input type="date" data-c="fecha"></label>
            <label>Cuántas horas<input type="number" data-c="horas" min="0.5" max="16" step="0.25" inputmode="decimal" placeholder="8"></label>
            <label class="todo">De qué festivo salen<select data-c="origen"></select></label>
            <label class="todo">Nota (opcional)<input data-c="nota" maxlength="300"></label>`;
        fila.querySelector('[data-fuera]').addEventListener('click', () => { fila.remove(); refrescar(); });
        fila.addEventListener('change', refrescar);
        lineas.appendChild(fila);
        refrescar();
    };
    cont.querySelector('[data-abrir-declarar]').addEventListener('click', (e) => {
        e.target.style.display = 'none';
        form.style.display = '';
        if (!lineas.children.length) nueva('trabajado');
    });
    form.querySelectorAll('[data-mas]').forEach((bt) => bt.addEventListener('click', () => nueva(bt.dataset.mas)));
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const enviadas = [...lineas.children].filter((f) => ['festivo', 'fecha', 'horas', 'desde', 'hasta', 'nota'].some((c) => v(f, c)));
        const datos = enviadas.map((f) => (f.dataset.tipo === 'devuelto'
            ? { tipo: 'devuelto', fecha: v(f, 'fecha'), horas: Number(v(f, 'horas')), origen: v(f, 'origen'), nota: v(f, 'nota') }
            : { tipo: 'trabajado', fecha: v(f, 'festivo'), desde: v(f, 'desde'), hasta: v(f, 'hasta'), nota: v(f, 'nota') }));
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
        // Lo enviado sale del formulario; lo que falla se queda, con el motivo al lado, para corregirlo.
        const motivos = new Map(errores.map((x) => [x.linea, x.motivo]));
        enviadas.forEach((fila, k) => {
            fila.querySelector('[data-motivo]')?.remove();
            if (motivos.has(k)) {
                fila.insertAdjacentHTML('beforeend', `<div class="todo" data-motivo style="color:#991b1b;font-size:13px;font-weight:600">${esc(motivos.get(k))}</div>`);
                return;
            }
            const d = datos[k];
            b.declaraciones.push({ ...d, estado: 'pendiente', festivo: nombreDe.get(d.fecha), horas: d.tipo === 'devuelto' ? d.horas : horasDe(d.desde, d.hasta) });
            fila.remove();
        });
        refrescar();
        form.querySelector('[data-resultado]').innerHTML = `<b>${aceptadas ? `Enviadas ${aceptadas}. ` : ''}${errores.length === 1 ? 'Falta una por corregir' : `Faltan ${errores.length} por corregir`}: mira el aviso en rojo.</b>`;
    });
}
