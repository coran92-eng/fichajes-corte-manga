# Datos de horarios (cifrados)

Plantilla de Corte de Manga cifrada con la llave pública de la app de Fichajes. Solo la app puede descifrarla.
La usa el motor (`.github/workflows/horarios.yml` de main) para cargar la plantilla la primera vez.
Para regenerarla: `cd motor && python -m horarios cifrar --datos <carpeta con plantilla.json y ausencias.json>`.
