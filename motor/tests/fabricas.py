"""Datos de semana pequeños para las pruebas."""
from __future__ import annotations

from dataclasses import replace
from datetime import date, timedelta

import pytest

from horarios.modelo import (
    N_FRANJAS, Cuadrante, DatosSemana, Dotacion, Historial, Trabajador, Turno,
)
from horarios.validador import validar

LUNES = date(2027, 1, 11)
SABADO = LUNES + timedelta(5)
CERO = (0,) * N_FRANJAS


def codigos(incidencias) -> set[str]:
    return {i.codigo for i in incidencias}


def trabajador(id: str, areas=("sala",), horas=40.0, **k) -> Trabajador:
    return Trabajador(
        id=id, nombre=id.capitalize(), areas=frozenset(areas), horas_contrato=horas,
        horas_max=k.get("horas_max"), produccion=k.get("produccion", False),
        puede_abrir=k.get("puede_abrir", True), puede_cerrar=k.get("puede_cerrar", True),
        preferencia=k.get("preferencia"), turno_preferido=k.get("turno_preferido"),
        alta=date(2025, 1, 1), baja=None, local="prueba",
    )


def perfil(desde: int, hasta: int, n: int = 1) -> tuple[int, ...]:
    return tuple(n if desde <= s < hasta else 0 for s in range(N_FRANJAS))


def dotacion(columnas: dict[str, dict[str, tuple[int, ...]]] | None = None, todas=None) -> Dotacion:
    """`todas` = {"sala": perfil, "cocina": perfil} para los 7 días; `columnas` por letra."""
    base = {k: {"sala": CERO, "cocina": CERO} for k in "LMXJVSD"}
    if todas:
        base = {k: {"sala": todas.get("sala", CERO), "cocina": todas.get("cocina", CERO)} for k in "LMXJVSD"}
    for k, v in (columnas or {}).items():
        base[k] = {"sala": v.get("sala", CERO), "cocina": v.get("cocina", CERO)}
    return Dotacion(plantillas=base, franjas_produccion=frozenset({5, 6}))


def semana(trabajadores, dot: Dotacion, **k) -> DatosSemana:
    return DatosSemana(
        lunes=LUNES, local="prueba", trabajadores=tuple(trabajadores), dotacion=dot,
        festivos=frozenset(), especiales=(), ausencias=tuple(k.get("ausencias", ())),
        peticiones=tuple(k.get("peticiones", ())), historial=k.get("historial", Historial()),
    )


class Fabrica:
    def __init__(self) -> None:
        self.datos: DatosSemana | None = None

    def t(self, id: str) -> Trabajador:
        return next(x for x in self.datos.trabajadores if x.id == id)

    @staticmethod
    def horas(resultado, id: str) -> float:
        return sum(t.horas for t in resultado.cuadrante.turnos if t.trabajador_id == id)

    @staticmethod
    def dias_finde(resultado, id: str) -> int:
        return len({t.fecha for t in resultado.cuadrante.turnos
                    if t.trabajador_id == id and t.fecha.weekday() >= 5})

    def validar_turnos(self, turnos) -> list:
        self.datos = semana([trabajador("a")], dotacion())
        return validar(Cuadrante(LUNES, tuple(turnos)), self.datos)

    def dia_cocina_desde(self, franja: int, con_produccion: bool) -> list:
        self.datos = semana([trabajador("c", areas=("cocina",), produccion=con_produccion)],
                            dotacion({"L": {"cocina": perfil(5, 20)}}))
        turno = Turno("c", LUNES, franja, 20, ("cocina",) * (20 - franja))
        return validar(Cuadrante(LUNES, (turno,)), self.datos)


@pytest.fixture
def fabrica() -> Fabrica:
    return Fabrica()


# --- Task 4: semanas para el generador -------------------------------------------------
from horarios.modelo import Ausencia  # noqa: E402

IDS = "abcdefgh"


def _sala(desde: int, hasta: int, n: int, dias: int = 7) -> Dotacion:
    cols = {k: {"sala": perfil(desde, hasta, n)} for k in "LMXJVSD"[:dias]}
    return dotacion(cols)


def _fab_semana(self, trabajadores=3, minimo_sala=1, abierto=(0, 16), dias=7, horas=40.0, **k):
    ts = [trabajador(IDS[i], horas=horas) for i in range(trabajadores)]
    self.datos = semana(ts, _sala(*abierto, minimo_sala, dias), **k)
    return self.datos


def _fab_semana_normal_pequena(self):
    return self.semana(trabajadores=3, minimo_sala=1, abierto=(0, 31))


def _fab_con_historial(self, turno_anterior):
    from horarios.modelo import Historial
    return self.semana(trabajadores=2, minimo_sala=1, abierto=(0, 31),
                       historial=Historial(turnos_semana_anterior=(turno_anterior,)))


def _fab_con_ausencia(self, id, desde, hasta, horas_contrato=40.0, tipo="vacaciones"):
    ts = [trabajador(id, horas=horas_contrato)]
    self.datos = semana(ts, _sala(0, 16, 1), ausencias=[Ausencia(id, desde, hasta, tipo)])
    return self.datos


def _fab_todos_ausentes_menos_uno(self):
    ts = [trabajador(i) for i in "abc"]
    aus = [Ausencia(i, LUNES, LUNES + timedelta(6), "baja") for i in "bc"]
    self.datos = semana(ts, _sala(0, 31, 2), ausencias=aus)
    return self.datos


Fabrica.semana = _fab_semana
Fabrica.semana_normal_pequena = _fab_semana_normal_pequena
Fabrica.con_historial = _fab_con_historial
Fabrica.con_ausencia = _fab_con_ausencia
Fabrica.todos_ausentes_menos_uno = _fab_todos_ausentes_menos_uno


# --- Task 5: preferencias y reglas de la casa -------------------------------------------
from horarios.modelo import Historial, Peticion  # noqa: E402


def _fab_hueco_que_cubre_victor(self):
    ts = [trabajador("a"), trabajador("victor", horas=30, horas_max=39)]
    cols = {k: {"sala": perfil(0, 16, 2 if k in "LM" else 1)} for k in "LMXJVSD"}
    self.datos = semana(ts, dotacion(cols))
    return self.datos


def _fab_sin_huecos_con_victor(self):
    ts = [trabajador("a"), trabajador("victor", horas=30, horas_max=39)]
    self.datos = semana(ts, _sala(0, 16, 1))
    return self.datos


def _fab_con_jecko(self):
    ts = [trabajador("jecko", areas=("cocina",), produccion=True, turno_preferido=(5, 21)),
          trabajador("c", areas=("cocina",)), trabajador("d", areas=("cocina",))]
    self.datos = semana(ts, dotacion(todas={"cocina": perfil(5, 31)}))
    return self.datos


def _fab_con_peticion(self, peticion):
    ts = [trabajador(i) for i in "abc"]
    self.datos = semana(ts, _sala(0, 16, 1), peticiones=[peticion])
    return self.datos


def _fab_dos_trabajadores(self, puede_abrir):
    ts = [trabajador(i, puede_abrir=i in puede_abrir) for i in "ab"]
    self.datos = semana(ts, _sala(0, 16, 1))
    return self.datos


def _fab_con_preferencia(self, id, pref):
    ts = [trabajador(i, preferencia=pref if i == id else None) for i in "abcd"]
    self.datos = semana(ts, _sala(0, 33, 1))
    return self.datos


def _fab_dos_iguales(self, fines_trabajados):
    ts = [trabajador(i) for i in "ab"]
    self.datos = semana(ts, _sala(0, 16, 1), historial=Historial(fines_trabajados=fines_trabajados))
    return self.datos


Fabrica.hueco_que_cubre_victor = _fab_hueco_que_cubre_victor
Fabrica.sin_huecos_con_victor = _fab_sin_huecos_con_victor
Fabrica.con_jecko = _fab_con_jecko
Fabrica.con_peticion = _fab_con_peticion
Fabrica.dos_trabajadores = _fab_dos_trabajadores
Fabrica.con_preferencia = _fab_con_preferencia
Fabrica.dos_iguales = _fab_dos_iguales


# --- Task 6: plazas de libranza ----------------------------------------------------------
def _fab_justo_sin_holgura_el_sabado(self):
    ts = [trabajador(i) for i in "ab"]
    cols = {k: {"sala": perfil(0, 16, 2 if k == "S" else 1)} for k in "LMXJVSD"}
    self.datos = semana(ts, dotacion(cols))
    return self.datos


Fabrica.justo_sin_holgura_el_sabado = _fab_justo_sin_holgura_el_sabado
