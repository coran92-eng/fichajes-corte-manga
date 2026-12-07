# Puesta en marcha del creador de horarios automático

Lo que hay que hacer **una sola vez** para que funcione. Unos 20 minutos.
Diseño y plan: `docs/superpowers/specs/` y `docs/superpowers/plans/`.

## Cómo funciona (resumen)
1. Cada hora, GitHub ejecuta el motor (`.github/workflows/horarios.yml`): abre los plazos que tocan, cierra los vencidos, genera y avisa.
2. El plazo de la semana del lunes S abre el lunes S − 4 semanas a las 10:00 y cierra el domingo siguiente a las 23:59. Al abrir, aviso a todo el equipo; al generar, aviso a gerencia por Telegram con el informe de horas.
3. El horario generado aparece en **Horario de turno** como pendiente (el encargado lo puede retocar). Gerencia lo valida en **Administración → Horarios**, como siempre, y a cada uno le llega «Ya está tu horario».
4. Gerencia y encargado: **Horario de turno → Automático**. Empleados: **Pedir días y preferencias** en la pantalla principal.

## 0. Datos personales
La plantilla real (nombres, horas, vacaciones y bajas) **no está en el repositorio**, que es público: solo se carga una vez en la base de datos con dos secretos (paso 5). Las pruebas que la usan se saltan en GitHub y corren en local.
Aun así, conviene hacer **privado** el repositorio (Settings → General → abajo del todo, Change repository visibility → Make private): Vercel sigue igual y GitHub Actions da 2.000 minutos al mes gratis (esto gasta unos 800).

## 1. Generar las claves (en el Mac, en la carpeta del proyecto)
```bash
# Clave entre el motor y la app (cópiala, se usa en GitHub y en Vercel)
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"

# Llaves de los avisos del móvil (salen dos: Public Key y Private Key)
npx web-push generate-vapid-keys
```

## 2. Secretos en GitHub
GitHub → `fichajes-corte-manga` → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**:

| Nombre | Valor |
|---|---|
| `TURSO_DATABASE_URL` | el mismo que tiene Vercel |
| `TURSO_AUTH_TOKEN` | el mismo que tiene Vercel |
| `APP_URL` | `https://fichaje-corte-manga.vercel.app` |
| `MOTOR_SECRET` | la clave del paso 1 |

## 3. Llave para que la app pueda lanzar el motor
GitHub → tu foto → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**:
- Nombre: `horarios-fichajes`. Caducidad: 1 año (apúntate renovarla).
- **Repository access** → *Only select repositories* → `fichajes-corte-manga`.
- **Permissions** → **Actions** → *Read and write*. Nada más.
- Copia el token (empieza por `github_pat_`).

## 4. Variables en Vercel
Vercel → proyecto de Fichajes → **Settings** → **Environment Variables** (Production):

| Nombre | Valor |
|---|---|
| `MOTOR_SECRET` | la clave del paso 1 (la misma que en GitHub) |
| `GITHUB_DISPATCH_TOKEN` | el token del paso 3 |
| `GITHUB_REPO` | `coran92-eng/fichajes-corte-manga` |
| `VAPID_PUBLIC_KEY` | la Public Key del paso 1 |
| `VAPID_PRIVATE_KEY` | la Private Key del paso 1 |
| `VAPID_SUBJECT` | `mailto:` + tu correo de gerencia |

Después: **Deployments** → el último → **Redeploy**.

## 5. Cargar la plantilla en la base de datos (una vez)
1. En GitHub, dos secretos más (como en el paso 2), con el contenido de los archivos que están en el baúl, carpeta `07 Diseño/Datos para sembrar`:
   - `PLANTILLA_JSON` → todo el texto de `plantilla.json`
   - `AUSENCIAS_JSON` → todo el texto de `ausencias.json`
2. GitHub → **Actions** → **Horarios automáticos** → **Run workflow** → acción **sembrar** → Run.
3. Después puedes borrar esos dos secretos: ya no hacen falta (los cambios se hacen en la app).
En el registro del paso «Ejecutar» sale si algún nombre de `motor/datos/plantilla.json` no está igual en Fichajes. Si sale alguno, corrígelo en **Automático → Plantilla**.

## 6. Repasar en la app (Horario de turno → Automático)
- **Plantilla**: horas de cada uno, sala/cocina, quién abre y cierra, turno fijo (Jecko `10:00-18:00`).
- **Festivos**: marca cada uno *fuerte* o *normal*.
- **Vacaciones y bajas**: que estén todas.

## 7. Primer ciclo
Sin hacer nada, el plazo de la semana del **18 de enero** se abre solo el **lunes 21 de diciembre a las 10:00** (ese día llegará el aviso).
Para empezar antes: **Automático → Semanas → Abrir plazo ya** en la semana que quieras.

## 8. Al equipo
1. Abrir la app de Fichajes en el móvil y **añadirla a la pantalla de inicio** (en iPhone: Safari → Compartir → Añadir a pantalla de inicio).
2. Entrar con su PIN → **Pedir días y preferencias** → rellenar **Mis preferencias** y tocar **Activar avisos**.

## Si algo falla
- *«Falta configurar GITHUB_DISPATCH_TOKEN»* al tocar Generar: falta el paso 3 o 4.
- No llegan avisos al móvil: faltan las llaves VAPID (paso 4) o la persona no los ha activado; en iPhone, la app tiene que estar en la pantalla de inicio.
- El motor no hace nada cada hora: faltan los secretos de GitHub (paso 2), o la rama aún no está en `main` (GitHub solo ejecuta lo programado desde `main`).
- Registro de cada ejecución: GitHub → **Actions** → **Horarios automáticos**.
