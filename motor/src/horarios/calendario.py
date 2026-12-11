"""Tipo de cada día y mínimos de gente que le corresponden."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal

from .modelo import N_FRANJAS, DatosSemana

TipoDia = Literal["laborable", "vispera", "festivo_seguido", "festivo_antes_laborable"]
_LETRAS = "LMXJVSD"


def _no_se_trabaja(fecha: date, festivos: frozenset[date]) -> bool:
    return fecha.weekday() >= 5 or fecha in festivos


def tipo_dia(fecha: date, festivos: frozenset[date]) -> TipoDia:
    hoy = _no_se_trabaja(fecha, festivos)
    manana = _no_se_trabaja(fecha + timedelta(1), festivos)
    if not hoy:
        return "vispera" if manana else "laborable"
    return "festivo_seguido" if manana else "festivo_antes_laborable"


def dias_fuertes(datos: DatosSemana) -> frozenset[date]:
    """Festivos «fuertes» de la semana y la víspera laborable de cada uno (24 y 31 de diciembre, 5 de enero…).

    Son los días en que la plantilla no libra y los extras se evitan (Coran, 10 dic 2026). En `datos.festivos`
    solo están los fuertes: un festivo «normal» se cubre como un día cualquiera.
    """
    fuertes = set(datos.festivos)
    for f in datos.festivos:
        vispera = f - timedelta(1)
        if vispera.weekday() < 5 and vispera not in datos.festivos:
            fuertes.add(vispera)
    return frozenset(d for d in fuertes if d in datos.dias)


def plantilla_del_dia(fecha: date, festivos: frozenset[date]) -> str:
    tipo = tipo_dia(fecha, festivos)
    if tipo == "laborable":
        return _LETRAS[fecha.weekday()]
    return {"vispera": "V", "festivo_seguido": "S", "festivo_antes_laborable": "D"}[tipo]


@dataclass(frozen=True)
class MinimosDia:
    fecha: date
    sala: tuple[int, ...]
    cocina: tuple[int, ...]
    franjas_produccion: frozenset[int]
    cierre: int
    topes: dict[str, tuple[int, int]] | None = None  # área → franjas donde el mínimo es el máximo
    cocina_sin_relevo: tuple[int, int] | None = None  # franjas [desde, hasta) con una sola persona en cocina

    def con_tope(self, area: str, franja: int) -> bool:
        rango = (self.topes or {}).get(area)
        return rango is not None and rango[0] <= franja < rango[1]

    def de(self, area: str) -> tuple[int, ...]:
        return self.sala if area == "sala" else self.cocina

    @property
    def apertura(self) -> int:
        """Primera franja con algún mínimo (la hora a la que entra el primero)."""
        return next((s for s in range(N_FRANJAS) if self.sala[s] > 0 or self.cocina[s] > 0), 0)


def minimos_dia(fecha: date, datos: DatosSemana) -> MinimosDia:
    especial = next((e for e in datos.especiales if e.fecha == fecha), None)
    letra = (especial.plantilla if especial and especial.plantilla
             else plantilla_del_dia(fecha, datos.festivos))
    base = datos.dotacion.plantillas[letra]
    sala, cocina = list(base["sala"]), list(base["cocina"])
    if especial:
        for r in especial.refuerzos:
            destino = sala if r.area == "sala" else cocina
            for s in range(r.desde, r.hasta):
                destino[s] += r.personas
    abiertas = [s for s in range(N_FRANJAS) if sala[s] > 0 or cocina[s] > 0]
    cierre = abiertas[-1] + 1 if abiertas else 0
    sin_relevo = None
    desde = datos.dotacion.cocina_sin_relevo.get(letra)
    con_cocina = [s for s in range(N_FRANJAS) if cocina[s] > 0]
    if desde is not None and con_cocina and con_cocina[-1] + 1 > desde:
        sin_relevo = (desde, con_cocina[-1] + 1)
    return MinimosDia(fecha, tuple(sala), tuple(cocina), datos.dotacion.franjas_produccion, cierre,
                      dict(datos.dotacion.topes.get(letra, {})), sin_relevo)
