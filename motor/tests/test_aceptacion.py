from datetime import date

import pytest

from horarios.carga import cargar_datos
from horarios.generador import generar
from horarios.validador import validar

from conftest import DATOS

pytestmark = [pytest.mark.lento, pytest.mark.datos_reales]


def test_semana_normal_11_enero():
    datos = cargar_datos(DATOS, date(2027, 1, 11))
    r = generar(datos)
    assert validar(r.cuadrante, datos) == [] and r.segundos < 150 and r.estado != "horas_relajadas"
    assert {(t.inicio, t.fin) for t in r.cuadrante.turnos if t.trabajador_id == "jecko"} == {(5, 21)}
    _reglas_de_coran(r)


def test_semana_santa_22_marzo():
    datos = cargar_datos(DATOS, date(2027, 3, 22))
    r = generar(datos)
    assert validar(r.cuadrante, datos) == [] and r.segundos < 150
    # Coran (7 dic, 4ª revisión): el domingo de Semana Santa cierra a las 00:00, como un domingo normal.
    assert max(t.fin for t in r.cuadrante.turnos if t.fecha == date(2027, 3, 28)) == 33
    _reglas_de_coran(r)


def _reglas_de_coran(r):
    """Revisión de Coran del 7 dic: abren Albert, Maikel o Carlos; extras solo sala por la tarde."""
    assert {t.trabajador_id for t in r.cuadrante.turnos if t.inicio == 0} <= {"albert", "carlos", "maikel"}
    assert all(h.area == "sala" and h.inicio >= 16 for h in r.cuadrante.huecos)
