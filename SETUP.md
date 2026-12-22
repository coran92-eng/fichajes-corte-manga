# Montar la app desde cero

1. **Base de datos:** crea una en [Turso](https://turso.tech) y apunta su URL y un token.
2. **Vercel:** importa el repositorio de GitHub como proyecto nuevo (no hay que compilar nada).
3. **Variables:** pon las [imprescindibles](docs/variables.md) en Vercel y publica.
4. **Locales:** la lista está en `config.json` (y en `api/fichajes.js`; las pruebas comprueban que coinciden).
5. **Personas:** entra como gerencia, da de alta a cada una en **Equipo** y genera su PIN.
6. **En cada local**, estando allí y entrando como gerencia: autoriza su wifi, marca la tablet del bar como aparato de confianza y, si quieres fichar por ubicación, guarda dónde está.
7. **Móviles del equipo:** abrir la app y añadirla a la pantalla de inicio (iPhone: Safari → Compartir → Añadir a pantalla de inicio).
8. Haz la primera [copia de seguridad](docs/copia-de-seguridad.md).

Las tablas de la base se crean solas.

## En tu ordenador (solo para programar)
Copia `.env.example` a `.env` con valores de una base de pruebas (nunca la de verdad) y usa `npx vercel dev`.
