# Copia de seguridad

## Hacerla (una vez al mes, y antes de cambios grandes)
1. Entra como gerencia → **Horas** → **Arreglar** → **Copia de seguridad** → **Descargar**.
2. Se guarda `copia-fichajes-AAAA-MM-DD.json` en tu aparato. Si no salta sola, pulsa «Guardar».
3. Guárdala en un sitio privado (ordenador con contraseña o disco cifrado). **Lleva datos personales de toda la plantilla**: no la envíes por chat y nunca la subas a GitHub.

Hazla en un momento tranquilo: lo que se fiche mientras se descarga puede no entrar.

**No van en la copia:** los PIN, las llaves de los avisos, los móviles apuntados a los avisos ni los identificadores de aparatos.

## Restaurarla (solo si se ha perdido la base)
Lo hace alguien con un ordenador y Node 22. Solo funciona sobre una base **vacía**: nunca pisa datos.

1. Crea una base nueva en Turso y apunta su URL y su token.
2. En una copia del proyecto: `npm ci`
3. Ejecuta:

       TURSO_DATABASE_URL=libsql://… TURSO_AUTH_TOKEN=… node scripts/restaurar-copia.mjs copia-fichajes-AAAA-MM-DD.json

4. En Vercel, cambia `TURSO_DATABASE_URL` y `TURSO_AUTH_TOKEN` por los nuevos y vuelve a publicar.
5. En la app: genera de nuevo los PIN (equipo, cuentas de gerencia y PIN de gerencia), vuelve a marcar el iPad del bar y que cada persona active los avisos.

Si se corta a medias, borra esa base, crea otra y repite.
