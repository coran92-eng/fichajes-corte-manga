/* Días en que lo fichado no cuadra con el horario: cómo se enseñan y cómo se deciden. Lo usan «Hoy» y Nóminas.
 * Cuentan las horas del turno salvo que gerencia diga otra cosa (api/_horas-contadas.js). */
(function () {
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const horas = (min) => `${(Math.round(min / 6) / 10).toLocaleString('es-ES')} h`;
    const ddmm = (f) => String(f).split('-').reverse().slice(0, 2).join('/');
    const AUSENCIA = { vacaciones: 'vacaciones', baja: 'baja', compensacion: 'día de compensación' };

    function boton(d, clase, texto, min) {
        return `<button class="${clase}" type="button" data-accion="horas" data-quien="${esc(d.empleado)}" data-fecha="${esc(d.fecha)}" data-min="${min}">${texto}</button>`;
    }

    /** Lo fichado al cuarto de hora: «Contar 6 h» son 6 horas, no 6:02. */
    const redondo = (min) => Math.round(min / 15) * 15;
    const contar = (d, clase) => boton(d, clase, `Contar ${(redondo(d.fichado_min) / 60).toLocaleString('es-ES')} h`, redondo(d.fichado_min));

    /** { que, detalle, acciones } en HTML ya escapado. */
    function describir(d) {
        const quien = `${esc(d.empleado)} · ${ddmm(d.fecha)}`;
        const local = d.centro ? ` · ${esc(d.centro)}` : '';
        const otras = boton(d, 'gris', 'Otras horas', 'otras');
        if (d.ajuste) {
            const dicho = d.ajuste.minutos === null ? `Vale el horario: ${horas(d.cuenta_min)}` : `Cuentan ${horas(d.ajuste.minutos)}`;
            const partes = [d.horario ? `Turno ${esc(d.horario)}` : 'Sin turno', d.fichado ? `fichado ${esc(d.fichado)}` : 'sin fichar'];
            return {
                que: `${quien}: ${dicho}`, detalle: `${partes.join(' · ')}${d.ajuste.nota ? ` · «${esc(d.ajuste.nota)}»` : ''} · lo decidió ${esc(d.ajuste.por || 'gerencia')}`,
                acciones: `<button class="gris" type="button" data-accion="horas-quitar" data-quien="${esc(d.empleado)}" data-fecha="${esc(d.fecha)}">Deshacer</button>`,
            };
        }
        if (d.tipo === 'sin_fichar') {
            return { que: `${quien}: no fichó nada`, detalle: `Turno ${esc(d.horario)}${local}. Cuentan sus ${horas(d.horario_min)}.`,
                acciones: boton(d, 'verde', 'Sí vino', '') + boton(d, 'rojo', 'No vino', 0) + otras };
        }
        if (d.tipo === 'diferencia') {
            return { que: `${quien}: fichó ${horas(d.fichado_min)} y su turno era de ${horas(d.horario_min)}`,
                detalle: `Turno ${esc(d.horario)} · fichado ${esc(d.fichado)}${local}. Cuenta el turno.`,
                acciones: boton(d, 'verde', 'Dejar el turno', '') + contar(d, 'gris') + otras };
        }
        return { que: `${quien}: fichó ${horas(d.fichado_min)} sin tener turno`,
            detalle: `Fichado ${esc(d.fichado)}${d.ausencia ? ` · ese día tenía ${esc(AUSENCIA[d.ausencia] || d.ausencia)}` : ''}${local}. No cuentan hasta que decidas.`,
            acciones: contar(d, 'verde') + boton(d, 'rojo', 'No cuentan', 0) + otras };
    }

    async function pedir(metodo, url, cuerpo) {
        try {
            const r = await fetch(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
            return { ok: r.ok, datos: await r.json().catch(() => ({})) };
        } catch { return { ok: false, datos: { error: 'Sin conexión' } }; }
    }

    /** Lo que hay que mandar al pulsar un botón. null: ha cancelado. */
    async function decidir(b, aviso) {
        const { quien, fecha, min } = b.dataset;
        if (b.dataset.accion === 'horas-quitar') {
            return pedir('DELETE', `/api/horarios?modulo=horas&empleado=${encodeURIComponent(quien)}&fecha=${encodeURIComponent(fecha)}`);
        }
        let minutos = min === '' ? null : Number(min);
        if (min === 'otras') {
            const x = prompt(`¿Cuántas horas cuentan para ${quien} el ${ddmm(fecha)}?`);
            if (x === null) return null;
            const n = Number(x.trim().replace(',', '.'));
            if (!x.trim() || !(n >= 0 && n <= 16)) { aviso('Pon un número entre 0 y 16.'); return null; }
            minutos = Math.round(n * 60);
        }
        let nota = '';
        if (minutos !== null) {
            nota = prompt(`¿Por qué? Lo verá ${quien} (opcional).`, '');
            if (nota === null) return null;
        }
        return pedir('POST', '/api/horarios?modulo=horas', { empleado: quien, fecha, minutos, nota });
    }

    window.DiasHorario = { describir, decidir };
})();
