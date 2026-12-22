// Qué botones de fichar se encienden, a partir de lo último que se sabe de la persona y de lo que
// está guardado en el móvil sin enviar. Puro, para probarlo sin navegador (tests/estado-fichaje.test.mjs).
// app.js lo importa con ?v=: si se cambia, se sube ese número y el de la precarga de sw.js.

/** Sin poder preguntar al servidor, lo de hace más de esto no sirve para apagar botones. */
export const HORAS_FIABLE = 16;
export const NOTA_DUDOSO = 'Sin conexión: no sabemos tu último fichaje';

/** El último registro: el que sabe el servidor, salvo que haya en la cola uno más nuevo. */
export function ultimoRegistro(conocido, cola, empleado) {
    const pendiente = (cola || []).filter((f) => f.empleado === empleado)
        .reduce((a, f) => (!a || Number(f.timestamp) >= Number(a.timestamp) ? f : a), null);
    if (pendiente && !(Number(conocido?.timestamp) >= Number(pendiente.timestamp))) return { ...pendiente, enCola: true };
    return conocido || null;
}

/** true = encendido. `dudoso`: entrada y salida, y el servidor juzgará lo que llegue. */
export function botonesDe(tipo, { dudoso = false, enCurso = false, olvidado = false } = {}) {
    const b = { entrada: false, salida: false, inicio_descanso: false, fin_descanso: false };
    if (enCurso || (olvidado && !dudoso)) return b;
    if (dudoso) return { ...b, entrada: true, salida: true };
    if (tipo === 'entrada' || tipo === 'fin_descanso') return { ...b, salida: true, inicio_descanso: true };
    if (tipo === 'inicio_descanso') return { ...b, fin_descanso: true };
    return { ...b, entrada: true };
}

/**
 * `sinServidor`: no se ha podido preguntar. Entonces, sin ningún registro o con uno de hace más de
 * 16 h, el estado es dudoso: nadie se puede quedar sin fichar la salida por falta de cobertura.
 */
export function estadoDeFichar({ conocido = null, cola = [], empleado, ahora = Date.now(), sinServidor = false, enCurso = false, olvidado = false }) {
    const ultimo = ultimoRegistro(conocido, cola, empleado);
    const dudoso = sinServidor && !(ultimo && ahora - Number(ultimo.timestamp) <= HORAS_FIABLE * 3600000);
    const tipo = dudoso ? null : ultimo?.tipo || null;
    return { ultimo, tipo, dudoso, botones: botonesDe(tipo, { dudoso, enCurso, olvidado }) };
}
