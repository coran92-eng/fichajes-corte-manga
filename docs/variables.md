# Variables de entorno y secretos

Se ponen en Vercel: proyecto → **Settings → Environment Variables** (entorno *Production*).
Después de cambiar una hay que volver a publicar: **Deployments → el último → ⋯ → Redeploy**.

Nunca escribas un valor real en este repositorio: es público.

Para inventar una cadena larga y aleatoria:

    node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"

## Imprescindibles

| Variable | Si falta | Cómo se consigue |
|---|---|---|
| `TURSO_DATABASE_URL` | No funciona nada (error 500 al fichar y al entrar). | Turso → tu base → URL (`libsql://…`). |
| `TURSO_AUTH_TOKEN` | Igual que la anterior. | Turso → tu base → crear token. |
| `AUTH_SECRET` | Nadie entra como gerencia ni como encargado. | Cadena aleatoria. |
| `QR_SECRET` | Los móviles no guardan la sesión del PIN y no hay código del bar. | Cadena aleatoria. Cambiarla cierra la sesión de todos los móviles. |
| `ADMIN_PASSWORD` | No se puede entrar con la contraseña de gerencia. | La eliges tú. Larga y que no uses en otro sitio. |
| `CRON_SECRET` | Cualquiera puede lanzar el aviso diario desde fuera. | Cadena aleatoria. Vercel la usa sola. |

## Según lo que uses

| Variable | Si falta | Cómo se consigue |
|---|---|---|
| `ENCARGADO_USER` | El encargado no entra con su usuario. | Lo eliges tú. |
| `ENCARGADO_PASSWORD` | El encargado no entra con contraseña ni puede autorizar un fichaje fuera del local. | La eliges tú. |
| `TELEGRAM_BOT_TOKEN` | No llegan avisos de gerencia por Telegram. | Telegram → @BotFather → `/newbot`. |
| `TELEGRAM_CHAT_ID` | Igual que la anterior. | Escribe al bot y mira `https://api.telegram.org/bot<TOKEN>/getUpdates` → `chat.id`. |
| `TELEGRAM_WEBHOOK_SECRET` | Los botones y órdenes del bot de gerencia no responden. | Cadena aleatoria, la misma que se da a Telegram en `setWebhook` (ver `.env.example`). |
| `TELEGRAM_EMPLEADOS_BOT_TOKEN` | El bot del equipo no responde. | Otro bot nuevo en @BotFather. |
| `TELEGRAM_EMPLEADOS_WEBHOOK_SECRET` | Igual que la anterior. | Cadena aleatoria, como la del otro bot. |
| `GITHUB_DISPATCH_TOKEN` | «Generar ahora» espera a la siguiente pasada del generador (sin hora fija). | GitHub → Settings → Developer settings → Fine-grained tokens: solo este repositorio, *Actions: Read and write*. Caduca: hay que renovarlo. |

## Opcionales (normalmente vacías)

| Variable | Si falta | Para qué sirve |
|---|---|---|
| `APP_URL` | Se usa la dirección por defecto escrita en el código. | Enlaces de los avisos si cambia el dominio. |
| `GITHUB_REPO` | Se usa el repositorio actual. | Si cambia de nombre o de dueño. |
| `GITHUB_REF_HORARIOS` | Se usa `main`. | Rama desde la que se lanza el generador. |
| `HORARIOS_RAMAS` | Solo se acepta `main`. | Ramas que pueden hablar con la app como generador. |
| `MOTOR_SECRET` | El generador se identifica con la firma de GitHub (lo normal). | Alternativa a esa firma. Cadena aleatoria. |
| `VAPID_PUBLIC_KEY` | La app crea sus llaves y las guarda en la base. | Avisos al móvil con llaves propias: `npx web-push generate-vapid-keys`. |
| `VAPID_PRIVATE_KEY` | Igual que la anterior. | Va siempre junto con la pública. |
| `VAPID_SUBJECT` | Se usa un correo por defecto escrito en el código. | Contacto de los avisos (`mailto:…`). |

## En GitHub (generador de horarios)

Repositorio → **Settings → Secrets and variables → Actions**. No hace falta ninguno.

| Nombre | Tipo | Si falta |
|---|---|---|
| `TURSO_DATABASE_URL` y `TURSO_AUTH_TOKEN` | secreto | El generador trabaja a través de la app (lo normal). |
| `MOTOR_SECRET` | secreto | Se usa la firma de GitHub. |
| `APP_URL` | variable | Se usa la dirección por defecto. |
