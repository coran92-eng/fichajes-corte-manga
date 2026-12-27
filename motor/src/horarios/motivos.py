"""Por qué a alguien le salen menos horas que su contrato, y qué lo arregla (Coran, 26 dic 2026).

A alguien le pueden salir 36 h de 40 sin haber pedido nada: por ejemplo, si solo esa persona puede abrir los
días que libra otra. Se mira quitando cosas de una en una y preguntando al mismo modelo si
entonces cabe su contrato, sin empeorar lo que no se puede tocar (aperturas, cocina, libres reservados):

- «cabe»    : cabía tal cual; no se encontró a tiempo o salía más caro en extras. Volver a generar o a mano.
- «suya»    : por lo que pidió esa persona (día libre o restricción «la pidió él»).
- «marcado» : por una restricción suya que gerencia no ha marcado como pedida por él.
- «otro»    : por lo que pidió o tiene marcado otra persona.
- «reglas»  : por los descansos, las bajas y vacaciones de los demás y los turnos de la semana.
- «sin_saber»: no ha dado tiempo a comprobarlo.
"""
from __future__ import annotations

import time as _time
from dataclasses import replace

from ortools.sat.python import cp_model

from . import pesos
from .generador import Modelo
from .modelo import DatosSemana
from .validador import horas_objetivo

SEGUNDOS_PRUEBA = 10.0    # cada pregunta al modelo; casi todas tardan menos de uno
SEGUNDOS_TOTAL = 60.0     # para toda la semana
PESO_INTOCABLE = pesos.PESO_PETICION_LIBRE  # desde aquí: libres reservados, aperturas y cierres, cocina sin cubrir


class _Reloj:
    def __init__(self, segundos: float) -> None:
        self.fin = _time.monotonic() + segundos

    def queda(self) -> float:
        return self.fin - _time.monotonic()


def _intocable(modelo: Modelo):
    return sum(p * e for p, e in modelo.terminos if p >= PESO_INTOCABLE)


def _solver(segundos: float) -> cp_model.CpSolver:
    s = cp_model.CpSolver()
    s.parameters.max_time_in_seconds = max(0.1, segundos)
    s.parameters.num_workers = 8
    s.parameters.random_seed = 0
    return s


def _minimo_intocable(datos: DatosSemana, reloj: _Reloj) -> int | None:
    """Lo que ya hay que incumplir en esta semana pase lo que pase (casi siempre, 0)."""
    m = Modelo(datos)
    coste = _intocable(m)
    if isinstance(coste, int):
        return coste
    m.m.Minimize(coste)
    s = _solver(min(SEGUNDOS_PRUEBA, reloj.queda()))
    return round(s.ObjectiveValue()) if s.Solve(m.m) in (cp_model.OPTIMAL, cp_model.FEASIBLE) else None


def _cabe(datos: DatosSemana, persona: str, horas: float, tope: int, reloj: _Reloj) -> bool | None:
    """¿Hay algún horario de la semana en que esa persona llegue a `horas`? None: no ha dado tiempo."""
    if reloj.queda() <= 0:
        return None
    m = Modelo(datos)
    m.m.Add(m._total_franjas(persona) >= int(horas * 2))
    coste = _intocable(m)
    if isinstance(coste, int):
        if coste > tope:
            return False
    else:
        m.m.Add(coste <= tope)
    estado = _solver(min(SEGUNDOS_PRUEBA, reloj.queda())).Solve(m.m)
    if estado in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return True
    return False if estado == cp_model.INFEASIBLE else None


def _sin(datos: DatosSemana, quitar) -> DatosSemana:
    fuera = {id(x) for x in quitar}
    return replace(datos, peticiones=tuple(p for p in datos.peticiones if id(p) not in fuera),
                   restricciones=tuple(r for r in datos.restricciones if id(r) not in fuera))


def _dias(cosas) -> list[str]:
    return sorted({x.fecha.isoformat() for x in cosas})


def _los_que_bastan(datos, cosas, cabe) -> list:
    """De lo que ha pedido, los días que por sí solos lo explican; si ninguno basta solo, todos."""
    if len(cosas) == 1:
        return list(cosas)
    return [x for x in cosas if cabe(_sin(datos, [x]))] or list(cosas)


def motivos_de_horas(datos: DatosSemana, faltan: dict[str, float], segundos: float = SEGUNDOS_TOTAL) -> dict[str, dict]:
    """{persona: {horas, objetivo, causa, dias, otros, abrir}} de quien se queda por debajo de su contrato."""
    if not faltan:
        return {}
    reloj = _Reloj(segundos)
    tope = _minimo_intocable(datos, reloj)
    trabajadores = {w.id: w for w in datos.activos()}
    enlaces = {}
    for x in tuple(p for p in datos.peticiones if p.tipo == "libre") + tuple(datos.restricciones):
        if datos.lunes <= x.fecha <= datos.dias[-1] and x.trabajador_id in trabajadores:
            enlaces.setdefault(x.trabajador_id, []).append(x)
    res = {}
    for persona, horas in faltan.items():
        objetivo = horas_objetivo(trabajadores[persona], datos)[0]
        motivo = {"horas": horas, "objetivo": objetivo, "causa": "sin_saber", "dias": [], "otros": [], "abrir": []}
        res[persona] = motivo
        if tope is None:
            continue
        cabe = lambda d: _cabe(d, persona, objetivo, tope, reloj)  # noqa: E731, B023
        tal_cual = cabe(datos)
        if tal_cual is None:
            continue
        if tal_cual:
            motivo["causa"] = "cabe"
            continue
        suyo = enlaces.get(persona, [])
        pedido = [x for x in suyo if getattr(x, "de_su_parte", True)]
        if pedido and cabe(_sin(datos, pedido)):
            motivo |= {"causa": "suya", "dias": _dias(_los_que_bastan(datos, pedido, cabe))}
        elif len(suyo) > len(pedido) and cabe(_sin(datos, suyo)):
            motivo |= {"causa": "marcado", "dias": _dias([x for x in suyo if x not in pedido])}
        for otro, cosas in enlaces.items():
            if otro != persona and cabe(_sin(datos, cosas)):
                motivo["otros"].append({"empleado": otro, "dias": _dias(_los_que_bastan(datos, cosas, cabe))})
        for w in trabajadores.values():
            if w.id == persona or w.puede_abrir or "sala" not in w.areas or all(datos.ausente(w.id, f) for f in datos.dias):
                continue
            con = tuple(replace(t, puede_abrir=True) if t.id == w.id else t for t in datos.trabajadores)
            if cabe(replace(datos, trabajadores=con)):
                motivo["abrir"].append(w.id)
        if motivo["causa"] == "sin_saber":
            motivo["causa"] = "otro" if motivo["otros"] else "reglas" if reloj.queda() > 0 else "sin_saber"
    return res


__all__ = ["motivos_de_horas"]
