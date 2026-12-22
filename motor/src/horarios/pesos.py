"""Pesos del objetivo del generador (cuanto más alto, más importa cumplirlo)."""

PESO_HUECO = 1000          # por franja-persona sin cubrir (hueco para extra)
PESO_TURNO_EXTRA = 2000    # por cada extra que hay que llamar (mejor 1 extra largo que 2 cortos)
PESO_HUECO_PROHIBIDO = 50000  # hueco donde no puede ir un extra (cocina o por la mañana)
PESO_SEGUNDO_EXTRA_DIA = 500  # cada extra a partir del 2º del mismo día: mejor repartirlos
PESO_HORA_SOBRANTE = 300   # por franja de contrato que no se usa (se informa como hora sobrante)
PESO_HORAS_BLANDAS = 2000  # por franja de desviación de horas, solo en el reintento
# Día sin nadie de contrato con permiso para abrir o cerrar. Coran (10 dic 2026): tan grave como dejar la
# cocina sin cubrir; con 5000 el motor prefería que el 25 de diciembre cerrasen solo extras.
PESO_APERTURA_CIERRE = 50000
PESO_EXTRA_SOLO = 4000           # por media hora con extras en sala y nadie de contrato en sala (Coran, 10 dic 2026)
PESO_EXTRA_DIA_FUERTE = 1500     # por media hora de extra en festivo o víspera, además de PESO_HUECO: los extras
                                 # no se pueden obligar a venir y en festivo cuesta encontrarlos (Coran, 10 dic 2026)
PESO_LIBRA_DIA_FUERTE = 3000     # por persona de contrato que libra un festivo o su víspera (sin contar vacaciones,
                                 # baja ni compensación): la plantilla cubre los festivos (Coran, 10 dic 2026)
PESO_TURNO_PREFERIDO = 300       # por día trabajado fuera de `turno_preferido`
PESO_PREFERENCIA_FIJA = 200      # por día trabajado fuera de la preferencia fija (mañana/tarde)
PESO_HORAS_EXTRA_FLEXIBLE = 100  # por franja sobre `horas_contrato` de quien tiene `horas_max`
# Horas de más de quien se ofrece (Coran, 22 dic 2026: «prefiero plantilla a extras»): menos que un hueco
# (PESO_HUECO) y que llamar a un extra, más que usar horas de contrato que sobran (PESO_HORA_SOBRANTE).
PESO_HORA_DE_MAS = 400           # por franja por encima de su máximo de horas
PESO_HORA_DE_MAS_REPARTO = 200   # por franja de más a partir de la 2.ª hora: que no se las lleve siempre el mismo
PESO_DOMINGO_MES = 150           # trabajar el domingo sin haber librado ninguno en 3 semanas
PESO_PETICION_LIBRE = 20000      # día libre reservado que se trabaja, o sin el 2º libre pegado (casi nunca)
PESO_PETICION_TURNO = 300        # por petición de mañana/tarde no cumplida (Coran: respetarlas al máximo)
PESO_PREFERENCIA_HABITUAL = 150  # por día que no va como dice su preferencia habitual
PESO_FIN_SEMANA = 20             # × fines de semana trabajados, por sábado o domingo trabajado
PESO_CAMBIO_AREA = 10            # por cambio sala ↔ cocina dentro de un turno
PESO_CONTINUIDAD = 1             # por día que empieza a otra hora que el mismo día de la semana anterior
