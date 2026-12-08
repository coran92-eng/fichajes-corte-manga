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
    const TIPO = { inicial: 'Saldo de partida', festivo: 'Festivo trabajado', compensacion: 'Día de compensación', parcial: 'Compensación de unas horas', ajuste: 'Ajuste', aviso: 'Ojo' };

    async function api(metodo, url, cuerpo) {
        try {
            const r = await fetch(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
            return { ok: r.ok, datos: await r.json().catch(() => ({})) };
        } catch { return { ok: false, datos: { error: 'Sin conexión.' } }; }
    }

    window.pintarBolsa = function (cont, b, { gerencia = false, alCambiar = () => {}, aviso = (t) => alert(t) } = {}) {
        const movs = [...b.movimientos].reverse();
        cont.innerHTML = `
            <div class="bolsa-resumen">
                <div><span>Saldo hoy</span><b class="${b.saldo_h < 0 ? 'bolsa-menos' : ''}">${n(b.saldo_h)}</b></div>
                <div><span>Ya planificado</span><b>${n(b.planificado_h)}</b></div>
                <div><span>Quedará</span><b class="${b.saldo_tras_planificado_h < 0 ? 'bolsa-menos' : ''}">${n(b.saldo_tras_planificado_h)}</b></div>
                <div><span>Generadas en festivos</span><b>${n(b.generado_h)}</b></div>
            </div>
            <p style="font-size:12px;color:#6b7280;margin-bottom:6px">Cuenta desde el ${esc(dia(b.inicio))}. Un día de compensación gasta las horas de su turno de ese día (si no tiene, ${esc(n(b.horas_dia_contrato))}).</p>
            <div>${movs.length ? movs.map((m) => `<div class="bolsa-mov ${m.planificado ? 'plan' : ''} ${m.tipo === 'aviso' ? 'aviso' : ''}">
                <div class="q"><b>${esc(TIPO[m.tipo] || m.tipo)}</b>${m.planificado ? ' · planificado' : ''}<small>${esc(dia(m.fecha))} · ${esc(m.detalle || '')}</small></div>
                ${m.tipo === 'aviso' ? '' : `<span class="h ${m.horas >= 0 ? 'bolsa-mas' : 'bolsa-menos'}">${h(m.horas)}</span>`}
                ${gerencia && m.id ? `<button class="bolsa-quitar" type="button" data-quitar="${m.id}">Quitar</button>` : ''}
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
