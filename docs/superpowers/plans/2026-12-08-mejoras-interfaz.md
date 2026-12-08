# Mejoras de interfaz (después de las fases de gerencia)

Seis mejoras pedidas el 8 de diciembre, cada una con su PR apilada (#116–#121).

## Decisiones

1. **Registro de jornada en PDF** (`api/_registro.js`, `?modulo=registro`)
   - Lo descarga gerencia o la propia persona, nadie más. Como mucho un año por documento.
   - Lleva los días, los tramos, los descansos, el total y las correcciones aprobadas con quién las aprobó. El motivo no sale, porque es personal.
   - Huella SHA-256 de los datos y huecos para las firmas.
   - **Fallo corregido:** las correcciones guardaban la hora como UTC. Se repararon una vez las que tenían esa firma exacta, y queda en la auditoría (`FICHAJES_REPARADOS`).
2. **Mis horas** (`api/_mis-horas.js`)
   - Solo con sesión de PIN, así que en el iPad del bar no sale.
   - Correcciones del mes actual y del anterior.
   - `POST /api/solicitudes` ya no admite peticiones sin sesión ni en nombre de otro.
3. **Fichar sin cobertura**
   - Cola en el móvil. El servidor la acepta si llega en menos de 24 h; no la rechaza por la red, pero la marca.
   - Aviso a gerencia: va al resumen, o es al momento si no trae un código del bar de los 10 minutos anteriores.
   - `id_cliente` evita duplicados.
   - Con red, si el reloj del móvil se desvía más de 2 minutos, manda la hora del servidor.
4. **Cambios de turno** (`api/_cambios.js`)
   - Flujo: pide uno, acepta el compañero y aprueba el encargado o gerencia en «Hoy».
   - Se bloquea si a alguien se le pisan dos turnos. Avisa si quedan menos de 12 h de descanso o si alguien pasa de su máximo semanal.
   - Se vuelve a comprobar al aceptar y al aprobar.
5. **Vacaciones y festivos** (`api/_vacaciones.js`, tabla `horario_saldos`)
   - 30 días por defecto. Se cuentan las semanas completas de lunes a domingo y los días sueltos.
   - Festivos trabajados: los que tienen fichaje ese día. Previstos: los que están en el horario validado.
   - Coincidencias entre vacaciones y compensaciones del mismo local: se apunta igual, pero se avisa.
   - **Fallo corregido:** las bajas sin fecha de vuelta no contaban en las nóminas.
6. **Ficha por persona** (`api/_equipo.js`, `equipo.html`, `persona.html`)
   - Solo gerencia. El encargado sigue con la gestión de empleados de siempre.
   - Reutiliza lo que ya existía: generar PIN, guardar la ficha de contrato, apuntar ausencias y editar el saldo.
   - «Hoy» enseña ahora también los horarios hechos a mano que esperan validación. Por eso el panel antiguo pasa a historial (validados y aprobadas por defecto) sin perder nada.
