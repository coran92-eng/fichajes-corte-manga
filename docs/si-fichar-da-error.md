# Qué hacer cuando «fichar da error»

**Primero, que no se pierda la hora:** que la persona la apunte (papel o mensaje). Después la pide en la app como corrección («No fiché este registro») y gerencia o el encargado la aprueban. Queda constancia de todo.

## Si le pasa a una persona
| Lo que dice la app | Qué hacer |
|---|---|
| Que solo se puede fichar desde el local, o pide la ubicación | Conectarse a la wifi del local o permitir la ubicación. |
| Código caducado o que lea el código | Volver a leer el código de la tablet del bar. |
| Que no tiene PIN, o PIN incorrecto | Gerencia le genera uno en **Equipo**. |
| Demasiados intentos | Esperar unos minutos. |
| «Sin conexión» / fichaje guardado | No hacer nada más: se envía solo al volver la red. |

Si no es nada de eso: cerrar la app del todo y abrirla de nuevo; comprobar que el móvil tiene internet.

## Si le pasa a todo el mundo
1. ¿Se ha publicado algo hoy? Si es así, [vuelve a la versión anterior](publicar-y-volver-atras.md) primero y pregunta después.
2. Si no, mira en Vercel → **Logs** (errores 500 de `/api/fichajes`) y en [status.vercel.com](https://www.vercel-status.com) y el estado de Turso.
3. ¿Ha cambiado alguna [variable de entorno](variables.md) o ha caducado el token de Turso?
4. Mientras tanto, anotad las horas en papel y pasadlas como correcciones cuando vuelva.
