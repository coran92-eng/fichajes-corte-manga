# Plan 2 — Creador de horarios dentro de Fichajes

> **Para agentes:** SUB-SKILL OBLIGATORIA: superpowers:executing-plans (Coran: «avanza con todo lo posible»; ejecución en esta sesión). Los pasos usan casillas (`- [ ]`).

**Objetivo:** que el horario de Corte de Manga salga solo cada semana desde la app de Fichajes: el equipo pide días y dice sus preferencias, el motor genera, el encargado valida y a cada uno le llega un aviso.

**Arquitectura:** el motor (Python + OR-Tools, ya hecho) se copia a `motor/` dentro del repositorio `coran92-eng/fichajes-corte-manga` y corre en GitHub Actions (cada hora y a demanda). Lee y escribe la misma base de datos Turso que la app. La app (HTML + JS sin compilación, funciones de Vercel) gana pantallas y rutas `?modulo=` dentro de `api/horarios.js`. Avisos por web push y por el bot de Telegram que ya existe.

**Tecnología:** Python 3.12, OR-Tools, pytest · Node 20 (`node --test`), `@libsql/client`, `web-push` · Vercel Hobby · GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-07-app-horarios-en-fichajes-design.md` (aprobado). Base: `Diseño - Generador de horarios` (aprobado) y el motor del Plan 1.

## Restricciones globales
- Vercel Hobby: **12 funciones y ya hay 12**. Ningún archivo nuevo en `api/` sin `_` delante. Lo nuevo entra por `api/horarios.js?modulo=…`.
- Funciones de Vercel: máx. 30 s (`vercel.json`). Nada pesado en Vercel; el motor solo en GitHub Actions.
- Esquema con `CREATE TABLE IF NOT EXISTS`, preparado una vez por instancia (patrón `prepararEsquema` de `api/horarios.js`).
- Empleado = `empleados.nombre`, comparado con `LOWER(TRIM())`. Sesión de empleado: `validarSesionEmpleado(db, testigo)` con el testigo en la cabecera `x-sesion-empleado`. Responsables: `esEncargadoOSuperior(req)`; la ficha de contrato solo `nivelDesdeReq(req) === 'ADMIN'`.
- `horarios.semana` = semana ISO `YYYY-Www` (como `getISOWeek` de `horario-encargado.js`). Turno → `hora_entrada`, `hora_salida` `HH:MM`, `rol_primera` `sala|cocina`, `hora_cambio` y `rol_segunda` si cambia de área. Las filas del motor llevan `notas = 'auto'`.
- El motor **nunca** borra ni cambia filas `validado`, ni filas `pendiente` sin `notas = 'auto'`.
- Todo lo que piden los empleados es **blando** (Coran, 7 dic): el horario se genera siempre.
- Textos de pantalla en castellano, tono de la app actual. Sin dependencias nuevas salvo `web-push` (Node) y `ortools` (ya en el motor).
- Trabajo en la rama `horarios-automaticos`; a `main` solo con el visto bueno de Coran.

## Review Focus
1. Dos empleados reservan la última plaza a la vez → solo uno la consigue (transacción de escritura).
2. Regenerar una semana con filas ya validadas o hechas a mano → intactas; solo se sustituyen las `pendiente` + `auto`.
3. Nombre de la ficha escrito distinto que en `empleados` (mayúsculas, espacios) → se encuentra igual; si no existe, se avisa al sembrar, no se rompe.
4. Petición fuera de plazo, segundo día libre en la misma semana, o segundo fin de semana pedido en el mes → rechazada con motivo claro.
5. Suscripción push caducada (404/410) → se borra y el aviso sigue con los demás.

---

### Task 1: Repositorio, motor dentro y pruebas que corren solas

**Files:**
- Clonar `coran92-eng/fichajes-corte-manga` con permiso de escritura en `/home/claude/fichajes-corte-manga`, rama `horarios-automaticos`.
- Create: `motor/` (copia de `horarios-corte/motor` sin `salida/`), `.vercelignore` (`motor/`, `docs/`, `tests/`), `.github/workflows/pruebas.yml`, `tests/` (Node), `docs/superpowers/{specs,plans}/` (copia del diseño y de este plan).
- Modify: `package.json` → `"test": "node --test tests/"`.

- [ ] Clonar, crear rama. Copiar motor; `pip install -e motor` y `pytest motor/tests -m "not lento"` → Expected: 57 passed.
- [ ] `tests/humo.test.mjs`: `import handler from '../api/horarios.js'` no lanza al importar. `npm test` → PASS.
- [ ] `pruebas.yml`: en push/PR corre `npm ci && npm test` y `pip install -e motor[dev] && pytest motor/tests -m "not lento"`.
- [ ] Commit «Motor de horarios dentro de Fichajes (sin tocar la app)».

### Task 2: Esquema de las tablas nuevas

**Files:** Create `api/_horarios-esquema.js`, `tests/esquema.test.mjs`.

**Interfaces — Produces:** `ESQUEMA_HORARIOS: string[]` (solo DDL entre comillas invertidas, sin interpolación) y `async prepararEsquemaHorarios(db)`.

Tablas (columnas exactas):
- `horario_fichas(empleado TEXT PRIMARY KEY, centro TEXT, areas TEXT /* 'sala', 'cocina' o 'sala,cocina' */, horas_contrato REAL, horas_max REAL /* NULL = igual al contrato */, produccion INTEGER, puede_abrir INTEGER, puede_cerrar INTEGER, turno_fijo TEXT /* 'HH:MM-HH:MM' o '' */, preferencia TEXT /* 'manana'|'tarde'|'' */, alta TEXT, baja TEXT, activo INTEGER DEFAULT 1, actualizado_en INTEGER)`
- `horario_preferencias(empleado TEXT, dia INTEGER /* 1=lunes..7 */, valor TEXT /* 'manana'|'tarde'|'librar'|'igual' */, PRIMARY KEY(empleado, dia))`
- `horario_festivos(fecha TEXT PRIMARY KEY, nombre TEXT, modo TEXT DEFAULT 'fuerte')`
- `horario_especiales(fecha TEXT PRIMARY KEY, plantilla TEXT, refuerzos TEXT DEFAULT '[]', notas TEXT DEFAULT '')`
- `horario_ausencias(id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, desde TEXT, hasta TEXT, tipo TEXT)`
- `horario_semanas(centro TEXT, lunes TEXT, abre_en INTEGER, cierra_en INTEGER, estado TEXT /* programada|abierta|cerrada|generando|generada|publicada */, resumen TEXT DEFAULT '{}', actualizado_en INTEGER, PRIMARY KEY(centro, lunes))`
- `horario_plazas(centro TEXT, fecha TEXT, area TEXT, plazas INTEGER, PRIMARY KEY(centro, fecha, area))`
- `horario_peticiones(id INTEGER PRIMARY KEY AUTOINCREMENT, centro TEXT, lunes TEXT, empleado TEXT, fecha TEXT, tipo TEXT /* libre|manana|tarde */, area TEXT, creado_en INTEGER, UNIQUE(empleado, fecha))`
- `horario_huecos(id INTEGER PRIMARY KEY AUTOINCREMENT, centro TEXT, lunes TEXT, fecha TEXT, area TEXT, inicio TEXT, fin TEXT, quien TEXT DEFAULT '')`
- `push_suscripciones(endpoint TEXT PRIMARY KEY, empleado TEXT, p256dh TEXT, auth TEXT, creado_en INTEGER)`

- [ ] Prueba: con `createClient({ url: 'file:' + tmp })`, `prepararEsquemaHorarios` dos veces seguidas no falla y crea las 10 tablas (`sqlite_master`). RED → GREEN.
- [ ] Commit.

### Task 3: El motor lee y escribe la base de datos

**Files:** Create `motor/src/horarios/bd.py`, `motor/tests/test_bd.py`, `motor/tests/esquema.py` (extrae el DDL de `api/_horarios-esquema.js` con una expresión regular sobre las comillas invertidas; añade la tabla `horarios` y `empleados` tal como las crea la app).

**Interfaces — Produces:**
- `class Bd(Protocol): def ejecutar(self, sql: str, args: Sequence = ()) -> list[dict]`
- `BdSqlite(ruta)`, `BdTurso(url, token)` (HTTP `POST {url}/v2/pipeline`, `Authorization: Bearer`; `libsql://` → `https://`).
- `cargar_datos_bd(bd, centro, lunes, dotacion_json: Path) -> DatosSemana` — fichas activas en la semana → `Trabajador` (id = nombre); festivos (con modo), especiales, ausencias, peticiones de esa semana, preferencias habituales, historial = filas `validado` de la semana anterior (turnos del domingo para el descanso de 12 h) y fines de semana trabajados en las 4 anteriores.
- `guardar_resultado_bd(bd, centro, lunes, resultado, datos) -> None` — borra `pendiente`+`auto` de esa semana y centro y los huecos de esa semana; inserta turnos y huecos; `horario_semanas.estado='generada'`, `resumen` = JSON con `horas`, `horas_sobrantes`, `horas_que_faltan`, `podrian_hacerlas`, `incidencias`, `estado_solver`, `segundos`.

- [ ] Pruebas (sqlite en un archivo temporal, sembrado con `datos/plantilla.json`, `festivos.json`, `ausencias.json` de la semana del 11 ene):
  - `cargar_datos_bd` devuelve los mismos `minimos_dia` y trabajadores activos que `cargar_datos(carpeta)`.
  - Generar (20 s) y guardar → hay filas `pendiente`/`auto` con `semana='2027-W02'`, `rol_primera` en {sala, cocina}, y `validar()` del cuadrante recargado = [].
  - Una fila `validado` y una `pendiente` hecha a mano de esa semana siguen intactas tras guardar dos veces.
- [ ] Commit.

### Task 4: Lo nuevo que pidió Coran en el motor

**Files:** Modify `modelo.py` (`Trabajador.preferencias_dia: dict[int, str] = {}`), `generador.py`, `pesos.py`, `__main__.py`; Create `motor/src/horarios/informe.py`; Test `motor/tests/test_preferencias_habituales.py`, `motor/tests/test_informe.py`.

- Preferencia habitual: `manana` → penaliza turno que acaba después de las 23:00 (como `preferencia`); `tarde` → penaliza turno que empieza antes de las 16:00; `librar` → penaliza trabajar ese día. Peso `PESO_PREFERENCIA_HABITUAL = 40` (por debajo de `PESO_PETICION_TURNO = 50`).
- Día libre reservado: pasa a blando con `PESO_PETICION_LIBRE = 20000` (antes duro). El «pegado» del segundo día libre, también blando con el mismo peso.
- `informe_jornadas(c, datos) -> dict`: `horas` por persona; `horas_sobrantes` (ya existe); `horas_que_faltan` = suma de huecos por área; `podrian_hacerlas` = quien tiene esa área, contrato < 40 h y no está de baja, con sus horas libres hasta 40.

- [ ] RED: con dos trabajadores iguales y uno con `preferencias_dia={1: 'librar'}`, el lunes trabaja el otro. Con una petición de libre imposible (único trabajador, mínimo 1), el resultado no es `_sin_turnos` y trae una incidencia `PETICION_NO_CUMPLIDA`. El informe de la semana del 11 ene: `horas_que_faltan['sala'] == 32` y Paola aparece en `podrian_hacerlas` con 10 h.
- [ ] GREEN, suite completa (`pytest motor/tests`), commit.

### Task 5: El ciclo de la semana (plazos, plazas, generar, avisar)

**Files:** Create `motor/src/horarios/ciclo.py`, `motor/tests/test_ciclo.py`; Modify `__main__.py` (subcomandos `ciclo`, `generar-bd`, `sembrar`).

**Interfaces — Produces:** `ejecutar_ciclo(bd, centro, ahora: datetime, avisar: Callable[[dict], None], dotacion_json, limite_segundos=180) -> list[str]` (acciones hechas).

Fechas (P1): semana del lunes S → `abre_en` = lunes S−28 días 10:00 (Europe/Madrid), `cierra_en` = domingo S−22 días 23:59, objetivo de publicación S−14 días. El ciclo crea las filas `programada` de las próximas 6 semanas si faltan, **solo si su `abre_en` aún no ha pasado** (al ponerlo en marcha no se abre de golpe una semana ya cercana; esas se abren a mano desde gerencia).

Por orden, en cada pasada:
1. `programada` y `ahora ≥ abre_en` → calcula `plazas_libranza` → `horario_plazas` → `abierta` → `avisar({'tipo': 'plazo_abierto', 'centro', 'lunes', 'cierra_en'})`.
2. `abierta` y `ahora ≥ cierra_en` → `cerrada`.
3. `cerrada`, o petición manual (`--generar LUNES`) → `generando` → genera → `guardar_resultado_bd` → `generada` → `avisar({'tipo': 'horario_generado', …, 'resumen'})`.

`avisar` real: `POST {APP_URL}/api/horarios?modulo=avisos` con cabecera `x-motor-clave: MOTOR_SECRET`.

- [ ] RED con reloj falso y `avisar` falso: una semana pasa programada → abierta (plazas escritas, 1 aviso) → cerrada → generada (aviso con resumen). Una segunda pasada a la misma hora no repite nada.
- [ ] `sembrar`: carga `plantilla.json`, `festivos.json`, `ausencias.json` en las tablas; devuelve los nombres que no están en `empleados` (prueba: «Maikel» frente a «maikel » se encuentra; «Nadie» se informa).
- [ ] Commit.

### Task 6: Reglas de las peticiones (Node, funciones puras)

**Files:** Create `api/_horarios-reglas.js`, `tests/reglas.test.mjs`.

**Interfaces — Produces:**
- `areaDePlaza(ficha) -> 'sala'|'cocina'` (solo cocina → cocina; si no, sala).
- `comprobarPeticion({ tipo, fecha, ficha, semana, ahora, misPeticiones, ocupadasDia, plazasDia, festivos, ausencias, finesPedidosMes }) -> { ok: true } | { ok: false, motivo }`.

Motivos (texto que verá el empleado): plazo cerrado o no abierto; fecha fuera de la semana; ya tienes un día libre pedido esta semana; ese día ya estás de vacaciones o de baja; no quedan plazas ese día; ya has pedido un sábado, domingo o festivo este mes. `manana`/`tarde`: sin cupo, uno por día.

- [ ] Una prueba por motivo + un caso válido. RED → GREEN → commit.

### Task 7: Rutas nuevas en `api/horarios.js`

**Files:** Create `api/_horarios-modulos.js` (lógica), `tests/modulos.test.mjs`; Modify `api/horarios.js` (al principio del handler: `if (req.query.modulo) return atenderModulo(db, req, res)`).

Módulos:
- `mis-dias` (empleado con sesión): `GET` → `{ semana, plazas: {fecha: {sala, cocina}}, libres: {fecha: {area: restantes}}, mias: [...], preferencias: {dia: valor} }`; `POST {fecha, tipo}` → reserva en **transacción de escritura** (vuelve a contar ocupadas dentro); `DELETE ?id=` solo suya y con plazo abierto.
- `preferencias` (empleado): `PUT {1..7: valor}`.
- `gestion` (encargado o más; fichas y ausencias solo ADMIN): `GET ?que=semanas|fichas|festivos|especiales|ausencias|peticiones&lunes=`; `PUT/POST/DELETE` de cada una; `POST ?accion=generar&lunes=` y `?accion=abrir&lunes=` → `workflow_dispatch` en GitHub (`GITHUB_DISPATCH_TOKEN`, `GITHUB_REPO`) o 503 con mensaje si no está configurado.
- `avisos` (solo con `x-motor-clave` correcta): envía push + Telegram a todos los activos (`plazo_abierto`) o a gerencia (`horario_generado`).
- `push`: `GET` → clave pública VAPID; `POST` suscribir (empleado); `DELETE` borrar.
- Al validar una semana (el `PUT` que ya existe): aviso push «Ya está tu horario» a cada empleado con turnos esa semana (Telegram ya lo tiene por turno).

- [ ] Pruebas con base sqlite temporal (`file:`), `req`/`res` falsos y la sesión real (`QR_SECRET` de prueba, empleado con `pin_hash`): reservar última plaza dos veces en paralelo → una 200 y una 409; sin sesión → 401; `avisos` sin clave → 403; validar semana dispara el envío falso de push.
- [ ] Commit.

### Task 8: Avisos en el móvil (web push)

**Files:** Create `api/_push.js`, `tests/push.test.mjs`; Modify `sw.js` (`push`, `notificationclick`; `CACHE_NAME` sube a `fichaje-v29`), `package.json` (+`web-push`).

**Interfaces — Produces:** `async enviarPush(db, empleados: string[] | 'todos', { titulo, cuerpo, url })` → `{ enviados, borrados }`; borra suscripciones con 404/410.

- [ ] RED/GREEN con `web-push` sustituido por un envío falso inyectable (una 410 se borra, el resto sigue).
- [ ] Commit.

### Task 9: Pantallas

**Files:** Create `pedir-dias.html` (+ `pedir-dias.js`), `horarios-gestion.html` (+ `horarios-gestion.js`); Modify `app.js` (botón «Pedir días» junto a «Mi horario»), `panel.html` (enlace «Horarios automáticos»), `sw.js` (cachear las dos páginas nuevas).

- **Pedir días:** semana abierta y fecha de cierre; los 7 días con plazas libres de su área («quedan 2» / «completo»); reservar o soltar libre; mañana/tarde por día; «Mis preferencias» (7 filas × 4 opciones); «Activar avisos» con guía para iPhone (Compartir → Añadir a pantalla de inicio) si no está instalada.
- **Horarios automáticos (gerencia):** pestañas Semanas (estado, plazos, peticiones, Generar, informe de horas, huecos para extras con campo «quién»), Plantilla (fichas), Calendario (festivos fuerte/normal, especiales), Ausencias.
- [ ] Comprobación visual con un servidor local, una base sqlite sembrada y Chromium sin cabeza: capturas de las dos pantallas en móvil (390×844) sin errores de consola.
- [ ] Commit.

### Task 10: GitHub Actions y puesta en marcha

**Files:** Create `.github/workflows/horarios.yml`, `SETUP-HORARIOS.md`.

- Workflow: `schedule: '7 * * * *'` y `workflow_dispatch` (`accion: ciclo|generar|abrir`, `lunes`). Python 3.12, `pip install -e motor`, `python -m horarios ciclo` con secretos `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `APP_URL`, `MOTOR_SECRET`. Concurrencia 1 por repositorio.
- `SETUP-HORARIOS.md`: qué pegar en GitHub (secretos) y en Vercel (`MOTOR_SECRET`, `GITHUB_DISPATCH_TOKEN` de grano fino con permiso *Actions: write* solo en este repositorio, `GITHUB_REPO`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`), cómo generar las llaves VAPID y cómo sembrar.
- [ ] `actionlint` (si está) o validación YAML; prueba de humo del ciclo contra sqlite.
- [ ] Commit, push de la rama y PR a `main` (borrador) con la lista de lo que Coran tiene que hacer.

### Task 11: Prueba de punta a punta y revisión final

- [ ] Simulación completa en local (sqlite): sembrar → abrir plazo → 3 peticiones por la API → cerrar → generar → validar → avisos (falsos). Comparar el cuadrante con las reglas de Coran (`/tmp/revisar.py`).
- [ ] Revisión final de toda la rama (autorrevisión, sin subagente), arreglar Critical/Important con prueba RED→GREEN.
- [ ] Actualizar baúl: bitácora, nota del plan, `Cómo funcionará la app`.
