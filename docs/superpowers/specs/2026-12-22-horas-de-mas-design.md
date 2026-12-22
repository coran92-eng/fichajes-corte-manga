# Horas de más — diseño (22 dic 2026)

**Qué pidió Coran:** que al rellenar las preferencias de la semana cada empleado pueda decir que puede
hacer horas de más, qué días y a qué horas, para cubrir con plantilla los huecos que hoy van a extras.

**Decidido con él (22 dic):** antes la plantilla que un extra de fuera; los de jornada completa pueden
pasar de 40 h; las horas se pagan (precio y forma, pendiente de la gestoría).

## Cómo funciona
1. **Gerencia** pone en la ficha de cada persona su tope de «Horas de más» por semana. Vacío o 0: no
   puede ofrecerse (así empieza todo el mundo).
2. **El empleado**, en «Pedir días», abre «Horas de más» y marca cada día: No, Mañana (7:30–15:30),
   Tarde (desde 15:30), Todo u Horas (su tramo), y cuántas como mucho esa semana. Se puede cambiar hasta
   que cierra el plazo. Un día pedido libre no se puede ofrecer.
3. **El generador** puede darle horas por encima de su máximo solo si en la semana trabaja al menos esas
   horas dentro de lo que ofreció. Cuesta menos que un hueco para extra y más que usar horas de contrato
   que sobran, y a partir de 2 h se reparte entre quienes se ofrecen.
4. **Gerencia** ve en la semana quién se ofrece y, ya generada, cuántas horas de más tiene cada uno y de
   qué tipo. En «Horas» (cierre del mes) sale la columna «Por encima del contrato», también en el CSV.
5. **El empleado** ve en «Mi semana» sus horas de más de la semana publicada.

**El cierre del mes compara contra las horas de CONTRATO** (no contra el máximo de la ficha), redondeadas
a media hora como en el generador. Cada semana cuenta en el mes de su jueves en cuanto pasa su domingo;
si aún no ha terminado, se avisa de que falta. En «Mi semana», en el informe de la semana y en el aviso
«fuera de lo ofrecido» solo hay horas de más para quien tiene tope y se ofreció esa semana.

## Límites
| Regla | Valor | De dónde sale |
|---|---|---|
| Jornada completa (40 h) | extraordinarias; tope de ficha hasta 5 h/semana | 9 h al día × 5 días (2 libres seguidos) |
| Extraordinarias al año | 80 h; el generador deja de dárselas al llegar | ET art. 35.2 |
| Media jornada | complementarias; contrato + de más por debajo de 40 h (como mucho 39,5) | ET art. 12.5.c |
| 9 h al día, 12 h de descanso, 2 días libres seguidos | sin cambios | reglas de siempre |
| Voluntario | solo quien se ofrece esa semana, y solo en lo que marcó | ET art. 35.4 |

El contador de las 80 h cuenta los horarios validados de las semanas anteriores del año (no los fichajes).

## Pendiente (no va en esta fase)
- Precio de la hora y si alguna se compensa con descanso: lo que diga la gestoría según el convenio.
- Tope de cada persona de media jornada según su pacto de complementarias (lo pone gerencia en la ficha).
- Permitir turnos de más de 9 h para que jornada completa pueda hacer más de 5 h de más.
- Aviso al equipo de que pueden ofrecerse; marcar las horas de más en el PDF del cuadrante.

## Datos
- `horario_fichas.horas_mas_max` (tope semanal; 0 = no puede).
- `horario_disponibilidad` (empleado, fecha, desde, hasta) y `horario_disponibilidad_semana` (máximo de la semana).
- Resumen de la semana: `horas_de_mas` y `extraordinarias_anio`.
