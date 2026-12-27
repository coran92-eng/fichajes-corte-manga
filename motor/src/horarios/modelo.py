"""Modelo de datos del motor de horarios.

Franjas de media hora: la franja 0 empieza a las 07:30 y la 35 a la 01:00 del
día siguiente (N_FRANJAS = 36). Una jornada pertenece al día en que empieza.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Literal

Area = Literal["sala", "cocina"]
AREAS: tuple[Area, ...] = ("sala", "cocina")
N_FRANJAS = 36
_INICIO = datetime(2000, 1, 1, 7, 30)


def franja_a_hora(s: int) -> time:
    return (_INICIO + timedelta(minutes=30 * s)).time()


def hora_a_franja(h: time) -> int:
    minutos = h.hour * 60 + h.minute - (7 * 60 + 30)
    if minutos < 0:
        minutos += 24 * 60
    if minutos % 30:
        raise ValueError(f"{h} no cae en una media hora exacta")
    return minutos // 30


@dataclass(frozen=True)
class Trabajador:
    id: str
    nombre: str
    areas: frozenset[Area]
    horas_contrato: float
    horas_max: float | None
    produccion: bool
    puede_abrir: bool
    puede_cerrar: bool
    preferencia: Literal["mañana", "tarde"] | None
    turno_preferido: tuple[int, int] | None
    alta: date
    baja: date | None
    local: str
    # Lo que le va mejor cada día de la semana (1 = lunes … 7 = domingo): 'manana', 'tarde' o 'librar'.
    # Deseo, no garantía (Coran, 7 dic 2026).
    preferencias_dia: tuple[tuple[int, str], ...] = ()
    # «Solo tardes» / «Solo mañanas» en la ficha: obligatorio (Coran, 8 dic 2026). Tarde = desde las 15:30
    # (franja 16); mañana = hasta las 19:00 (franja 23), las mismas fronteras que las preferencias.
    solo: Literal["mañana", "tarde"] | None = None
    # Horas de más por semana que puede ofrecer, como mucho (lo pone gerencia en la ficha; 0 = no puede).
    # Jornada completa: horas extraordinarias; media jornada: complementarias (Coran, 22 dic 2026).
    horas_mas_max: float = 0.0


@dataclass(frozen=True)
class Ausencia:
    trabajador_id: str
    desde: date
    hasta: date | None
    tipo: Literal["vacaciones", "baja", "compensacion"]
    # Compensación de festivo: horas que gasta cada día de la bolsa, si se pusieron a mano
    # (si no, su jornada: contrato ÷ 5, como en api/_festivos.js).
    horas_dia: float | None = None

    def cubre(self, fecha: date) -> bool:
        return self.desde <= fecha and (self.hasta is None or fecha <= self.hasta)


@dataclass(frozen=True)
class Dotacion:
    plantillas: dict[str, dict[Area, tuple[int, ...]]]
    franjas_produccion: frozenset[int]
    # Dónde se pueden usar extras (Coran, 7 dic 2026: solo sala y por la tarde).
    extras_areas: frozenset[Area] = frozenset({"sala"})
    extras_desde: int = 16  # 15:30
    # Por plantilla y área, franjas [desde, hasta) donde no puede haber más gente que el mínimo
    # (Coran, 7 dic 2026: sala L-J todo el día, sala V hasta las 17:30, cocina siempre).
    topes: dict[str, dict[Area, tuple[int, int]]] = field(default_factory=dict)
    # Por plantilla, franja desde la que la cocina la lleva una sola persona hasta que cierra
    # (Coran, 7 dic 2026: «no es viable que los viernes haya un corte en cocina a mitad del servicio»).
    cocina_sin_relevo: dict[str, int] = field(default_factory=dict)

    def con_tope(self, letra: str, area: str, franja: int) -> bool:
        rango = self.topes.get(letra, {}).get(area)
        return rango is not None and rango[0] <= franja < rango[1]

    def extra_permitido(self, area: str, franja: int) -> bool:
        return area in self.extras_areas and franja >= self.extras_desde


@dataclass(frozen=True)
class Refuerzo:
    desde: int
    hasta: int
    area: Area
    personas: int


@dataclass(frozen=True)
class DiaEspecial:
    fecha: date
    plantilla: str | None
    refuerzos: tuple[Refuerzo, ...] = ()


@dataclass(frozen=True)
class Peticion:
    trabajador_id: str
    fecha: date
    tipo: Literal["libre", "mañana", "tarde"]


@dataclass(frozen=True)
class Disponibilidad:
    """Lo que alguien ofrece para hacer horas de más un día: franjas [desde, hasta) (Coran, 22 dic 2026)."""
    trabajador_id: str
    fecha: date
    desde: int
    hasta: int


@dataclass(frozen=True)
class Restriccion:
    """Lo que gerencia marca como obligatorio (Coran, 9 dic 2026): ese día la persona no puede en
    todo el día, a partir de una hora o antes de una hora. El motor no la rompe nunca."""
    trabajador_id: str
    fecha: date
    tipo: Literal["dia", "desde", "antes"]
    hora: time | None = None
    # «La pidió él» en la pantalla de Restricciones: solo sirve para decir por qué le faltan horas (motivos.py).
    de_su_parte: bool = False

    def prohibe(self, s: int) -> bool:
        """¿La franja s choca con la restricción? Una hora que no cae en media hora se redondea a
        favor de la persona: «desde las 15:15» quita la franja de 15:00; «antes de las 17:10», la de 17:00."""
        if self.tipo == "dia" or self.hora is None:
            return True
        m = self.hora.hour * 60 + self.hora.minute - (7 * 60 + 30)
        if m < 0:
            m += 24 * 60
        return 30 * s + 30 > m if self.tipo == "desde" else 30 * s < m

    def texto(self) -> str:
        if self.tipo == "dia" or self.hora is None:
            return "gerencia ha marcado que ese día no puede"
        h = self.hora.strftime("%H:%M")
        return f"gerencia ha marcado que no puede a partir de las {h}" if self.tipo == "desde" \
            else f"gerencia ha marcado que no puede antes de las {h}"


@dataclass(frozen=True)
class Turno:
    trabajador_id: str
    fecha: date
    inicio: int
    fin: int
    areas: tuple[Area, ...]
    extra: bool = False

    def __post_init__(self) -> None:
        if not 0 <= self.inicio < self.fin <= N_FRANJAS:
            raise ValueError(f"turno fuera de rango: {self.inicio}-{self.fin}")
        if len(self.areas) != self.fin - self.inicio:
            raise ValueError("areas debe tener una entrada por franja")

    @property
    def horas(self) -> float:
        return (self.fin - self.inicio) / 2


@dataclass(frozen=True)
class Historial:
    turnos_semana_anterior: tuple[Turno, ...] = ()
    turnos_semana_siguiente: tuple[Turno, ...] = ()  # solo su lunes: descanso de 12 h desde el domingo
    fines_trabajados: dict[str, int] = field(default_factory=dict)
    domingos_libres_3_semanas: dict[str, int] = field(default_factory=dict)


@dataclass(frozen=True)
class DatosSemana:
    lunes: date
    local: str
    trabajadores: tuple[Trabajador, ...]
    dotacion: Dotacion
    festivos: frozenset[date]
    especiales: tuple[DiaEspecial, ...]
    ausencias: tuple[Ausencia, ...]
    peticiones: tuple[Peticion, ...]
    historial: Historial
    restricciones: tuple[Restriccion, ...] = ()
    # Horas de más: dónde se ofrece cada uno, cuántas como mucho esa semana (si lo dijo) y cuántas
    # extraordinarias lleva en el año (para no pasar de 80).
    disponibilidad: tuple[Disponibilidad, ...] = ()
    horas_mas_pedidas: dict[str, float] = field(default_factory=dict)
    horas_mas_anio: dict[str, float] = field(default_factory=dict)
    # Turnos de la semana que no se rehacen (a mano o publicados): el generador cuenta con ellos. Los de
    # alguien que no está en la plantilla van con extra=True.
    fijos: tuple[Turno, ...] = ()
    # (persona, día) con un turno puesto a mano y rechazado: ahí no se le pone otro.
    vetados: frozenset[tuple[str, date]] = frozenset()

    @property
    def dias(self) -> tuple[date, ...]:
        return tuple(self.lunes + timedelta(i) for i in range(7))

    def activos(self) -> tuple[Trabajador, ...]:
        domingo = self.lunes + timedelta(6)
        return tuple(
            t for t in self.trabajadores
            if t.alta <= domingo and (t.baja is None or t.baja >= self.lunes)
        )

    def ofrecido(self, trabajador_id: str, fecha: date, s: int) -> bool:
        """¿Se ofreció para hacer horas de más ese día en la franja s?"""
        return any(x.trabajador_id == trabajador_id and x.fecha == fecha and x.desde <= s < x.hasta
                   for x in self.disponibilidad)

    def restricciones_de(self, trabajador_id: str, fecha: date) -> tuple[Restriccion, ...]:
        return tuple(r for r in self.restricciones if r.trabajador_id == trabajador_id and r.fecha == fecha)

    def ausente(self, trabajador_id: str, fecha: date) -> bool:
        """Ausente por vacaciones, baja o compensación, o porque ese día aún no estaba de alta
        o ya se había ido de la empresa."""
        t = next((x for x in self.trabajadores if x.id == trabajador_id), None)
        if t and (fecha < t.alta or (t.baja is not None and fecha > t.baja)):
            return True
        return any(a.trabajador_id == trabajador_id and a.cubre(fecha) for a in self.ausencias)


@dataclass(frozen=True)
class Hueco:
    """Una persona que falta en [inicio, fin) para cubrir el mínimo."""
    fecha: date
    area: Area
    inicio: int
    fin: int


@dataclass(frozen=True)
class Cuadrante:
    lunes: date
    turnos: tuple[Turno, ...]
    huecos: tuple[Hueco, ...] = ()
