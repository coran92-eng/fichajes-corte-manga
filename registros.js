// Registros de fichaje (admin.js): rango de fechas, filtros y carga por páginas.
// Sin DOM, para poder probarlo en node (tests/registros.test.mjs).

export const DIAS_POR_DEFECTO = 60;
export const TAM_PAGINA = 2000;

const dia = (fecha, n = 0) => {
    const [a, m, d] = fecha.split('-').map(Number);
    return new Date(a, m - 1, d + n);
};
const iso = (f) => `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;

/** Los últimos 60 días, hoy incluido. «Hasta» va vacío: con la pantalla abierta toda la noche, lo de mañana también entra. */
export function rangoPorDefecto(ahora = new Date()) {
    return { desde: iso(dia(iso(ahora), 1 - DIAS_POR_DEFECTO)), hasta: '' };
}

/** Lo que dejan ver los filtros: lo mismo para la pantalla y para el Excel. */
export function filtrar(filas, { centro = '', empleado = '', desde = '', hasta = '' } = {}) {
    const c = centro.trim().toLowerCase();
    const e = empleado.trim().toLowerCase();
    return filas.filter((f) =>
        (!c || String(f.centro || '').trim().toLowerCase() === c)
        && (!e || String(f.empleado || '').toLowerCase().includes(e))
        && (!desde || f.fecha >= desde)
        && (!hasta || f.fecha <= hasta));
}

/**
 * Todos los registros del rango, página a página (de más nuevo a más viejo).
 * `pedir(parametros)` devuelve las filas de GET /api/fichajes. `cortado`: se llegó al tope y quedan más.
 * Se pide con un día de margen por cada lado; el corte exacto lo hace `filtrar` por la fecha.
 */
export async function cargarPaginas(pedir, { desde = '', hasta = '', tope = Infinity, tam = TAM_PAGINA } = {}) {
    const base = { limit: tam };
    if (desde) base.desde = dia(desde, -1).getTime();
    if (hasta) base.hasta = dia(hasta, 2).getTime();
    const filas = [];
    const vistos = new Set();
    let cursor = {};
    for (;;) {
        const pagina = await pedir({ ...base, ...cursor });
        const nuevas = pagina.filter((f) => !vistos.has(f.id));
        for (const f of nuevas) { vistos.add(f.id); filas.push(f); }
        if (pagina.length < tam || !nuevas.length) return { filas, cortado: false };
        if (filas.length >= tope) return { filas, cortado: true };
        const ultima = pagina[pagina.length - 1];
        cursor = { antes_de: ultima.timestamp, antes_id: ultima.id };
    }
}
