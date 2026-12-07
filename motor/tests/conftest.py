from datetime import date
from pathlib import Path

import pytest

from horarios.carga import cargar_datos

DATOS = Path(__file__).resolve().parent.parent / "datos"
REF = DATOS / "referencia" / "semana_2026-11-16.json"

# La plantilla real (nombres, horas, vacaciones, bajas) y la semana de referencia no se suben al
# repositorio: son datos personales. Sin ellas (por ejemplo, en GitHub Actions) se saltan las
# pruebas que las usan; las demás corren igual.
HAY_DATOS_REALES = (DATOS / "plantilla.json").exists() and (DATOS / "ausencias.json").exists()


def pytest_collection_modifyitems(config, items):
    if HAY_DATOS_REALES:
        return
    saltar = pytest.mark.skip(reason="sin los datos reales de la plantilla (no se publican)")
    textos: dict = {}
    for item in items:
        ruta = Path(str(item.fspath))
        if ruta not in textos:
            textos[ruta] = ruta.read_text(encoding="utf-8")
        usa = {"datos", "bd"} & set(getattr(item, "fixturenames", ()))
        if usa or "DATOS" in textos[ruta] or "REF" in textos[ruta]:
            item.add_marker(saltar)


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
