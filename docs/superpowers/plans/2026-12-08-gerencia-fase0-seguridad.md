# Gerencia · Fase 0: cerrar los fallos de seguridad

> Ejecutado en línea (superpowers:executing-plans). Pasos con casillas.

**Objetivo:** que ninguna lectura de datos personales responda sin sesión, que el registro de jornada no se pueda borrar entero y que cada borrado suelto quede auditado; fuera las dos pantallas rotas.

**Spec:** propuesta «Gerencia en la app de fichajes: auditoría y propuesta» (doc de Claude, 8 dic 2026), sección «Fallos y riesgos» puntos 1, 2 y 4. Aprobada por Coran («Empieza con todo»).

## Restricciones

- Las pantallas del equipo y del iPad del bar tienen que seguir funcionando igual.
- El borrado de fichajes deja copia completa de la fila en `evento_auditoria`.
- Sin dependencias nuevas.

## Reglas de lectura (api/_acceso.js · `quienPide(db, req, centro?)`)

| Quién | Cómo se reconoce | fichajes | horarios | solicitudes | empleados |
| --- | --- | --- | --- | --- | --- |
| Responsable | `x-auth-token` válido | todo | todo | todo | todo |
| Empleado | `x-sesion-empleado` o `x-sesion` válido | lo suyo; su centro solo ventana ≤ 3 días y sin `device_id`/`motivo`/`qr_ventana` de otros | lo suyo; su centro | solo lo suyo | nombre, centro y rol de su centro |
| Local | iPad de confianza (`x-device-id`) o red configurada del centro pedido | su centro, ventana ≤ 3 días, sin campos sensibles | su centro, solo con `fecha` | — | nombre, centro y rol |
| Nadie | — | 401 | 401 | 401 | 401 |

`?resumen=panel` y `?diagnostico=1`: solo responsable.

## Borrado de fichajes

- Sin `id`: 400 siempre (no hay borrado total).
- Con `id` + `empleado`: gerencia (ADMIN) sí; el propio empleado solo si el fichaje tiene ≤ 2 min («Deshacer»); encargado no.
- Cada borrado: `auditar(... tipo_evento 'FICHAJE_BORRADO', payload: fila completa)`.

## Cliente

- `api-cliente.js`: envuelve `fetch` y añade a las llamadas `/api/` `X-Auth-Token`, `X-Sesion-Empleado` y `X-Device-Id` si no vienen. Se carga en el `<head>` de todas las páginas.
- Fuera `horas-semana.html`, `test-data.html`, el botón «Horas Semana» y «Eliminar datos».
- `sw.js`: caché v32 y `api-cliente.js` en la lista.

## Tareas

- [ ] 1. `tests/acceso.test.mjs` con los casos de la tabla y del borrado (rojo).
- [ ] 2. `api/_acceso.js` + uso en fichajes, horarios, solicitudes y empleados (verde).
- [ ] 3. Borrado: sin total, gerencia o deshacer en 2 min, auditado (verde).
- [ ] 4. `api-cliente.js` en todas las páginas; quitar pantallas y botones; sw v32.
- [ ] 5. `npm test` completo; revisión del diff; PR.
