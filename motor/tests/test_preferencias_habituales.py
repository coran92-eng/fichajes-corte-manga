"""Coran (7 dic): cada uno dice qué horario le va mejor; todo lo que piden es deseo, no garantía."""
from dataclasses import replace
from datetime import timedelta

from fabricas import LUNES, dotacion, perfil, semana, trabajador
from horarios.generador import generar
from horarios.modelo import Peticion
from horarios.validador import validar


def _con_tope(dot):
    return replace(dot, topes={"L": {"sala": (0, 36)}})  # ni uno más que el mínimo


def test_quien_prefiere_librar_el_lunes_no_lo_trabaja_si_hay_otro():
    a = replace(trabajador("a", horas=8), preferencias_dia=((1, "librar"),))
    b = trabajador("b", horas=8)
    d = semana([a, b], _con_tope(dotacion({"L": {"sala": perfil(0, 16)}})))
    r = generar(d, limite_segundos=10)
    assert {t.trabajador_id for t in r.cuadrante.turnos if t.fecha == LUNES} == {"b"}


def test_quien_prefiere_tarde_va_de_tarde():
    a = replace(trabajador("a", horas=8), preferencias_dia=((1, "tarde"),))
    b = trabajador("b", horas=8)
    d = semana([a, b], _con_tope(dotacion({"L": {"sala": perfil(0, 32)}})))
    r = generar(d, limite_segundos=10)
    turno_a = next(t for t in r.cuadrante.turnos if t.trabajador_id == "a")
    assert turno_a.inicio >= 16


def test_un_libre_imposible_no_impide_el_horario():
    # Un solo trabajador y el lunes hace falta alguien: pide librar el lunes. El horario se hace igual.
    d = semana([trabajador("a", horas=8)], dotacion({"L": {"sala": perfil(0, 16)}}),
               peticiones=[Peticion("a", LUNES, "libre")])
    r = generar(d, limite_segundos=10)
    assert any(t.fecha == LUNES for t in r.cuadrante.turnos)
    assert r.estado != "horas_relajadas"
    assert "LIBRE_RESERVADO_TRABAJADO" in {i.codigo for i in validar(r.cuadrante, d)}
