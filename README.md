# Fichajes Corte de Manga

App interna de un grupo de bares: fichar desde el móvil, registro de jornada, horarios, vacaciones y festivos, propinas, caja y tareas.

## Guías
- [Publicar y volver a la versión anterior](docs/publicar-y-volver-atras.md)
- [Qué hacer cuando «fichar da error»](docs/si-fichar-da-error.md)
- [Copia de seguridad](docs/copia-de-seguridad.md)
- [Registro de jornada: qué entregar a Inspección](docs/registro-de-jornada.md)
- [Variables de entorno y secretos](docs/variables.md)
- [Montarla desde cero](SETUP.md)
- [Generador de horarios](SETUP-HORARIOS.md)

## Cómo está hecha
| Parte | Dónde |
|---|---|
| Pantallas | páginas `.html` y `.js` en la raíz (se instalan como app en el móvil) |
| Servidor | `api/`, funciones de Vercel |
| Datos | base de datos Turso (SQLite) |
| Generador de horarios | `motor/` (Python), lo ejecuta GitHub Actions |

Los fichajes se guardan en la base de datos, no en el móvil. Sin conexión, el móvil guarda el fichaje y lo envía al volver la red.

## Seguridad
- Cada persona ficha con su PIN; gerencia y encargado entran con contraseña o PIN, con sesiones firmadas de 30 días.
- Los intentos de PIN y contraseña tienen un límite.
- Cada corrección y cada borrado de un fichaje queda apuntado.
- Pendiente: cabeceras de seguridad del navegador (CSP y contra incrustar la página).
- **El repositorio es público**: nada personal, ningún secreto y ninguna copia de datos.

## Para programar
    npm ci
    npm test          # pruebas de la app
    npm run arranca   # ¿arranca cada función como en Vercel?
    cd motor && pip install -e ".[dev]" && pytest

Vercel convierte `api/*.js` a CommonJS: no uses `import.meta` ni `await` suelto. Vercel admite como mucho 12 funciones: los archivos nuevos de `api/` empiezan por `_`.
