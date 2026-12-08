# Gerencia · Fase 1: avisos por gravedad

> Ejecutado en línea (superpowers:executing-plans).

**Objetivo:** de un Telegram por cada cosa a tres niveles: al momento (push a gerencia, con Telegram de respaldo si gerencia aún no tiene push), en el resumen, sin aviso. Un reloj que mira cada 5–15 min quién no ha fichado y quién no ha cerrado. Avisos nuevos al equipo.

**Spec:** doc «Gerencia en la app de fichajes: auditoría y propuesta», sección «Avisos». Decisiones por defecto (Coran no eligió): avisos de gerencia por push de la app; lo operativo solo a gerencia.

## Interfaces

- `api/_avisos.js`
  - `GERENCIA = '__gerencia__'` (nombre de suscripción push de gerencia).
  - `prepararAvisos(db)`: tablas `avisos_gerencia(id, creado_en, nivel, tipo, centro, titulo, texto, url, clave UNIQUE, resumido_en)` y `avisos_hechos(clave PK, creado_en)`.
  - `avisarGerencia(db, { nivel: 'momento'|'resumen'|'silencio', tipo, centro, titulo, texto, url, clave, telegram: { html, opciones } }, deps)` → `{ guardado, push, telegram, repetido }`. `silencio` no guarda nada. `momento` sin suscripciones de gerencia → Telegram.
  - `avisarPersona(db, nombre, { titulo, cuerpo, url }, clave, deps)` → push a un empleado, una sola vez por clave.
  - `pendientesDeResumen(db, desdeTs)` / `marcarResumidos(db, ids)`.
- `api/_reloj.js`: `revisarReloj(db, ahoraMs, deps)` → `{ noFichados, sinSalidaPersona, sinSalidaGerencia }`.
- Módulos nuevos en `api/horarios.js?modulo=`: `push-gerencia` (solo ADMIN) y `reloj` (motor, responsable, empleado o iPad de confianza; como mucho una pasada cada 4 min).

## Reparto de avisos

| Origen | Nivel |
| --- | --- |
| Entrada con más de 10 min de retraso | resumen |
| Resto de entradas y salidas, tareas hechas | silencio |
| Tarea vencida | momento si es bloqueante, si no resumen |
| Corrección pedida (app o Telegram) | momento |
| Incidencia o falta: prioridad alta (o por Telegram) | momento; resto, resumen |
| Caja naranja/rojo | momento; verde, silencio; reabierta, resumen |
| Fuera del local, sin PIN, móvil compartido, fichaje por Telegram | resumen |
| Horario generado o error del motor | momento |
| Reloj: no ha fichado 15 min después de su hora | momento a gerencia + push a la persona |
| Reloj: sin salida 30 min después / 3 h después | push a la persona / momento a gerencia |

## Tareas

- [ ] 1. Pruebas de `_avisos` y `_reloj` (rojo) → implementar (verde).
- [ ] 2. Módulos `push-gerencia` y `reloj` con pruebas.
- [ ] 3. Cambiar cada `avisarTelegram` de gerencia por `avisarGerencia` con su nivel.
- [ ] 4. Push a la persona: corrección resuelta; turno cambiado en una semana validada.
- [ ] 5. Resumen diario con «Para revisar» y push corto.
- [ ] 6. Cliente: tarjeta «Avisos en este móvil» de gerencia; latido del reloj en la app; workflow cada 15 min.
- [ ] 7. `npm test`, revisión, PR.
