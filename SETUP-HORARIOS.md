# Creador de horarios automático: cómo está montado

**No hay que configurar nada.** Todo se pone en marcha solo al juntar esta rama con `main`.
Diseño y plan: `docs/superpowers/specs/` y `docs/superpowers/plans/`.

## Cómo funciona
1. **Cada hora** (a y 7), GitHub ejecuta el motor (`.github/workflows/horarios.yml`): abre los plazos que tocan, cierra los vencidos, genera y avisa.
2. El plazo de la semana del lunes S abre el **lunes S − 4 semanas a las 10:00** y cierra el **domingo siguiente a las 23:59**. Al abrir, aviso a todo el equipo; al generar, aviso a gerencia por Telegram con el informe de horas.
3. El horario generado aparece en **Horario de turno** como pendiente (el encargado lo puede retocar). Gerencia lo valida en **Administración → Horarios**, como siempre, y a cada uno le llega «Ya está tu horario».
4. Gerencia y encargado: **Horario de turno → Automático**. Empleados: **Pedir días y preferencias** en la pantalla principal.
5. «Abrir plazo ya» y «Generar ahora» se hacen en la siguiente pasada del motor (como mucho, una hora).

## Por qué no hacen falta secretos
- **Base de datos:** el motor no tiene la llave de Turso. Habla con la app (`/api/horarios?modulo=motor`) con el token que GitHub da a cada ejecución; la app comprueba la firma de GitHub y solo acepta este workflow en `main` de este repositorio, y solo le deja tocar las tablas de horarios (`api/_horarios-motor.js`).
- **Avisos del móvil:** las llaves las crea la app la primera vez y las guarda en la base.
- **Plantilla** (nombres, horas, vacaciones, bajas): va **cifrada** con la llave pública de la app (en `motor/datos/plantilla.cifrada.json` o en la rama `datos-horarios`); solo la app puede descifrarla. Se carga sola en la base la primera vez.

## Lo que se puede hacer (opcional)
- **Repositorio privado**: Settings → General → abajo del todo → Change repository visibility → Make private. Mira antes el aviso de los minutos de Actions, más abajo.
- **Generar al momento** (muy recomendable): crear un token de GitHub (Fine-grained, solo este repositorio, permiso *Actions: Read and write*) y ponerlo en Vercel como `GITHUB_DISPATCH_TOKEN` (Production), y volver a desplegar. Con él:
  - «Generar ahora» y «Abrir plazo ya» lanzan el motor al instante (1-2 minutos hasta tener el horario).
  - El reloj (el iPad del bar y la pantalla «Hoy») despierta al motor si un plazo o un horario se ha quedado atrás, o si el motor lleva más de una hora sin pasar, porque GitHub no garantiza la hora de sus pasadas programadas (a veces se salta horas o días).
  - Lo pedido se apunta siempre en la base: si GitHub pierde la orden, la siguiente pasada lo hace.
  - Cuando caduque, la app lo dice al pulsar «Generar»: se crea otro igual y se cambia en Vercel.
- **Ojo si el repositorio pasa a privado:** GitHub cobra los minutos de Actions en privados (2.000 gratis al mes) y la pasada cada 15 minutos ya gasta unos 2.900. Si se hace privado, bajar el `cron` de `.github/workflows/horarios.yml` a una vez por hora (con la llave de arriba, el reloj cubre el resto).
- **Cambiar la plantilla:** en la app, **Automático → Plantilla** (lo que manda es la base de datos; el archivo cifrado solo se usa la primera vez). Para volver a cargarla desde el archivo: GitHub → Actions → Horarios automáticos → Run workflow → `sembrar`.
- **Actualizar el archivo cifrado** (con los JSON de `motor/datos/` en local): `cd motor && python -m horarios cifrar`.

## Al equipo
1. Abrir la app de Fichajes en el móvil y **añadirla a la pantalla de inicio** (en iPhone: Safari → Compartir → Añadir a pantalla de inicio).
2. Entrar con su PIN → **Pedir días y preferencias** → rellenar **Mis preferencias** y tocar **Activar avisos**.

## Si algo falla
- Registro de cada pasada: GitHub → **Actions** → **Horarios automáticos**. Si la app rechaza el token, sale «No autorizado» con el motivo.
- No llegan avisos al móvil: la persona no los ha activado, o en iPhone la app no está en la pantalla de inicio.
- GitHub solo ejecuta lo programado desde `main`.
