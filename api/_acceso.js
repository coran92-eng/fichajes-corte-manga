/**
 * Quién pide los datos. Antes, fichajes, horarios, correcciones y la lista de
 * empleados se devolvían a cualquiera que tuviera la dirección de la API:
 * datos personales de toda la plantilla sin contraseña. Aquí se decide quién es
 * cada petición, y cada API decide qué le enseña.
 *
 *  - responsable: encargado o gerencia, con su testigo firmado (x-auth-token).
 *  - empleado: sesión firmada del móvil (x-sesion-empleado, o x-sesion en el fichaje).
 *  - local: el iPad del bar (dispositivo de confianza) o la red configurada del
 *    centro. Solo para lo que enseña la pantalla del bar: el equipo de hoy.
 *    Una red SIN configurar no cuenta como «el local»: si contara, cualquiera
 *    desde cualquier sitio lo sería.
 */
import {
  esEncargadoOSuperior, nivelDesdeReq, validarSesionEmpleado, getCentroCfg,
  esDispositivoConfianza, esRedAutorizada,
} from './_tareas-lib.js';

export const VENTANA_EQUIPO_MS = 3 * 86400_000;
const CAMPOS_SENSIBLES = ['device_id', 'motivo', 'qr_ventana'];

const mismo = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
export { mismo as mismoNombre };

export async function quienPide(db, req, centro = '') {
  if (esEncargadoOSuperior(req)) return { rol: 'responsable', nivel: nivelDesdeReq(req) };
  const testigo = req.headers?.['x-sesion-empleado'] || req.headers?.['x-sesion'] || '';
  if (testigo) {
    const e = await validarSesionEmpleado(db, testigo);
    if (e) return { rol: 'empleado', nombre: e.nombre, centro: e.centro || '' };
  }
  if (centro) {
    try {
      const cfg = await getCentroCfg(db, centro);
      const red = esRedAutorizada(req, cfg);
      if (esDispositivoConfianza(req, cfg) || (red.permitido && !red.sinConfigurar)) return { rol: 'local', centro };
    } catch { /* sin tabla de centros todavía: no es «el local» */ }
  }
  return null;
}

/** Respuesta estándar cuando no hay nadie o no le toca. */
export const sinAcceso = (res, quien) => res.status(quien ? 403 : 401)
  .json({ error: quien ? 'No tienes acceso a esto.' : 'Entra con tu PIN.' });

/** Quita a los demás lo que no les hace falta ver de un compañero. */
export function sinSensibles(filas, salvoDe = '') {
  return filas.map((f) => {
    if (salvoDe && mismo(f.empleado, salvoDe)) return f;
    const copia = { ...f };
    for (const c of CAMPOS_SENSIBLES) delete copia[c];
    return copia;
  });
}

/** ¿Es la ventana del «equipo de hoy»? Como mucho 3 días hacia atrás. */
export function ventanaDeEquipo(desde, hasta, ahora = Date.now()) {
  const d = Number(desde);
  const h = hasta ? Number(hasta) : ahora;
  return Number.isFinite(d) && d >= ahora - VENTANA_EQUIPO_MS && h - d <= VENTANA_EQUIPO_MS + 86400_000;
}
