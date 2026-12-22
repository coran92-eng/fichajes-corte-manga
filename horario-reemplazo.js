// Importar el Excel encima de una semana guardada: qué turnos viejos sobran (horario-encargado.js).
// Sin DOM, para probarlo en node (tests/horario-reemplazo.test.mjs).

export const clave = (nombre) => String(nombre || '').trim().toUpperCase();

/**
 * La semana del archivo SUSTITUYE a la guardada para quien sale en él y está dado de alta.
 * @param dias      lo que devuelve leeXlsx
 * @param guardadas turnos guardados de las semanas del archivo (GET /api/horarios)
 * @param empleados nombres dados de alta en el local
 * @returns quitar: turnos suyos que ya no tocan (libran o vacaciones);
 *          ausentes: quién tiene turnos y no sale en el archivo (lo decide quien importa);
 *          sinDia: turnos de días que el archivo no trae (se dejan).
 */
export function cambiosAlImportar(dias, guardadas, empleados) {
    const alta = new Map(empleados.map((n) => [clave(n), n]));
    const enArchivo = new Map();   // clave → nombre en la app
    const fechas = new Set();
    const turnos = new Set();      // «clave|fecha» con turno nuevo
    for (const dia of dias) {
        if (!dia.fecha) continue;
        fechas.add(dia.fecha);
        for (const p of dia.personas) {
            const k = clave(p.nombre);
            if (!alta.has(k)) continue;
            enArchivo.set(k, alta.get(k));
            if (p.estado === 'turno') turnos.add(`${k}|${dia.fecha}`);
        }
    }

    const quitar = [], sinDia = [], ausentes = new Map();
    for (const h of guardadas) {
        const k = clave(h.empleado);
        if (!enArchivo.has(k)) {
            if (!ausentes.has(k)) ausentes.set(k, { nombre: h.empleado, turnos: [] });
            ausentes.get(k).turnos.push(h);
        } else if (!fechas.has(h.fecha)) {
            sinDia.push(h);
        // Con otra grafía, guardar el nuevo no lo pisa: también sobra.
        } else if (!turnos.has(`${k}|${h.fecha}`) || h.empleado !== enArchivo.get(k)) {
            quitar.push(h);
        }
    }
    return { quitar, sinDia, ausentes: [...ausentes.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')) };
}
