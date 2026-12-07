from datetime import date
from pathlib import Path

import pytest

from horarios.carga import cargar_datos

DATOS = Path(__file__).resolve().parent.parent / "datos"
REF = DATOS / "referencia" / "semana_2026-11-16.json"


@pytest.fixture
def datos():
    return cargar_datos(DATOS, date(2027, 1, 11))

from fabricas import fabrica  # noqa: E402,F401  (fixture compartida)


@pytest.fixture
def cuadrante_ejemplo():
    from horarios.modelo import Cuadrante, Hueco, Turno
    lunes = date(2027, 1, 11)
    return Cuadrante(lunes, (
        Turno("albert", lunes, 0, 16, ("sala",) * 16),
        Turno("jecko", lunes, 5, 21, ("cocina",) * 16),
        Turno("carlos", lunes, 16, 31, ("sala",) * 6 + ("cocina",) * 9),
    ), (Hueco(lunes, "sala", 23, 31),))
