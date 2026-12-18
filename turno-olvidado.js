// ¿Es una entrada olvidada? De otra jornada (corta a las 07:00) y de hace más de 12 h.
// La misma regla está en api/_turnos-sin-cerrar.js: si se cambia una, se cambia la otra.
// Menos de 12 h puede ser un turno largo de verdad; de la misma jornada, una noche que
// cruza la medianoche. Ninguno de los dos es un olvido.
(function () {
    const HORA = 3600000;
    const HORAS_OLVIDADO = 12;
    const CORTE = 7;

    function jornadaDe(ms) {
        const d = new Date(ms);
        if (d.getHours() < CORTE) d.setDate(d.getDate() - 1);
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    function esTurnoOlvidado(tsEntrada, ahora) {
        const ts = Number(tsEntrada);
        const ya = ahora == null ? Date.now() : ahora;
        if (!Number.isFinite(ts)) return false;
        return ya - ts > HORAS_OLVIDADO * HORA && jornadaDe(ts) !== jornadaDe(ya);
    }

    globalThis.TurnoOlvidado = { esTurnoOlvidado, HORAS_OLVIDADO };
})();
