"""Plazas para pedir día libre: cuántas personas pueden librar cada día sin dejar huecos."""
from __future__ import annotations

from dataclasses import replace
from datetime import date

from .calendario import dias_fuertes, minimos_dia
from .generador import generar
from .modelo import Area, DatosSemana, Peticion


def plazas_libranza(datos: DatosSemana) -> dict[date, dict[Area, int]]:
    activos = datos.activos()
    fuertes = dias_fuertes(datos)
    plazas: dict[date, dict[Area, int]] = {}
    for fecha in datos.dias:
        if fecha in fuertes:
            # Festivo fuerte y su víspera: no se pide librar, los cubre la plantilla (Coran, 10 dic 2026).
            plazas[fecha] = {"sala": 0, "cocina": 0}
            continue
        m = minimos_dia(fecha, datos)
        presentes = [t for t in activos if not datos.ausente(t.id, fecha)]
        sala = sum(1 for t in presentes if "sala" in t.areas)
        cocina = sum(1 for t in presentes if t.areas == {"cocina"})
        produccion = any(t.produccion for t in presentes)
        pico_sala = max(m.sala, default=0)
        pico_cocina = max((v for s, v in enumerate(m.cocina)
                           if produccion or s not in m.franjas_produccion), default=0)
        plazas[fecha] = {"sala": max(0, sala - pico_sala),
                         "cocina": max(0, min(1, cocina - pico_cocina))}
    return plazas


def _franjas_hueco(datos: DatosSemana, limite_segundos: float):
    r = generar(datos, limite_segundos)
    return sum(h.fin - h.inicio for h in r.cuadrante.huecos), r.cuadrante


def reserva_viable(datos: DatosSemana, nueva: Peticion, limite_segundos: float = 10) -> bool:
    """La reserva cabe si se puede cumplir sin crear más huecos para extras que los que ya habría.

    El día libre reservado es blando en el generador (el horario se hace siempre), así que además
    de contar huecos se mira que de verdad lo libre.
    """
    sin, _ = _franjas_hueco(datos, limite_segundos)
    con, c = _franjas_hueco(replace(datos, peticiones=datos.peticiones + (nueva,)), limite_segundos)
    cumplida = not any(t.trabajador_id == nueva.trabajador_id and t.fecha == nueva.fecha for t in c.turnos)
    return cumplida and con <= sin
