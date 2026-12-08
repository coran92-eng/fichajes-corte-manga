# Fase 3 de gerencia: horas para nóminas

**Objetivo:** que gerencia tenga, sin hacer cuentas, las horas de cada persona del mes frente a su contrato, y un archivo listo para el gestor.

**Arquitectura:** `api/_nominas.js` calcula todo en el servidor (una sola fuente de verdad para la pantalla, el Excel, el aviso del día 25 y el resumen de los lunes). Se expone como `?modulo=nominas` (solo gerencia, nivel ADMIN), dentro de `api/horarios.js` por el límite de 12 funciones de Vercel.

## Reglas decididas

- **Trabajado:** entrada → salida, menos descansos. El turno cuenta en el día en que se entró, aunque acabe pasada la medianoche. Una entrada sin salida (o con la salida a más de 16 h) no suma: sale como «turno sin cerrar».
- **Esperado:** horas de contrato a la semana × días del periodo ÷ 7, sin contar los días de ausencia (vacaciones, baja, permiso) ni los días fuera de alta/baja de la ficha.
- **Mes en curso:** se cuenta hasta ayer, para no comparar un día a medias.
- **Diferencia:** trabajado − esperado. Quien no tiene ficha (sin contrato) no suma ni resta en la diferencia total.
- **Aviso:** del día 25 en adelante, una vez al mes, push «momento» a gerencia con quién se va del contrato (≥ 1 h) y cuántos turnos quedan sin cerrar. Lo dispara el reloj de avisos (cada 5 min).
- **Resumen de los lunes:** añade «Horas por persona» (hechas frente a las que tocan) al resumen semanal de Telegram.
- **Archivo para el gestor:** CSV con BOM, punto y coma y coma decimal (Excel en español lo abre directamente).

## Tareas

1. `tests/nominas.test.mjs`: mes con descansos y turno que cruza medianoche; mes en curso hasta ayer; CSV; rango semanal; líneas del lunes; aviso del 25 (una vez); acceso (sin sesión y encargado → 403, gerencia → 200 y CSV).
2. `api/_nominas.js`: `horasDeRango`, `horasDelMes`, `aCsv`, `lineasSemana`, `revisarNominas`.
3. `api/_horarios-modulos.js`: `?modulo=nominas` (GET, `formato=csv`) y `revisarNominas` en el reloj.
4. `api/aviso-diario.js`: horas por persona en el resumen de los lunes.
5. `nominas.html` + `nominas.js`: mes (‹ ›), centro, aviso de turnos sin cerrar, resumen, tabla y «Descargar para el gestor».
6. Menú: «Horas» lleva a `nominas.html` con sesión de gerencia y a `horas-mes.html` con la de encargado. En «Hoy», del 25 al 5, tarjeta «Horas para nóminas».

- **Sin ficha:** en pantalla y en el CSV, contrato y diferencia quedan en blanco («—» en pantalla).
