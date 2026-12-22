import atexit
import shutil
import tempfile
from datetime import date
from pathlib import Path

import pytest

from horarios.carga import cargar_datos

REALES = Path(__file__).resolve().parent.parent / "datos"

# La plantilla real (nombres, horas, vacaciones, bajas) y la semana de referencia no se suben al
# repositorio: son datos personales. Sin ellas (por ejemplo, en GitHub Actions) las pruebas corren con una
# plantilla inventada de la misma forma (datos_inventados/); solo se saltan las marcadas `datos_reales`,
# que comprueban hechos de la plantilla de verdad.
HAY_DATOS_REALES = (REALES / "plantilla.json").exists() and (REALES / "ausencias.json").exists()
if HAY_DATOS_REALES:
    DATOS = REALES
else:
    DATOS = Path(tempfile.mkdtemp(prefix="plantilla-inventada-"))
    atexit.register(shutil.rmtree, DATOS, ignore_errors=True)
    shutil.copytree(Path(__file__).resolve().parent / "datos_inventados", DATOS, dirs_exist_ok=True)
    for n in ("dotacion.json", "festivos.json", "especiales.json"):
        shutil.copy(REALES / n, DATOS / n)
REF = DATOS / "referencia" / "semana_2026-11-16.json"

# Quién hace de qué en las pruebas, con la plantilla real o la inventada (nombre como lo tiene la app).
_PAPELES = ("apertura", "mixto", "apertura_b", "solo_sala", "produccion", "ausente", "ausente_b")
_REALES = ("Albert", "Carlos", "Maikel", "Paola", "Jecko", "Niko", "Noelia")
_INVENTADOS = ("Alfa", "Beta", "Gamma", "Delta", "Zeta", "Eta", "Theta")
GENTE = dict(zip(_PAPELES, _REALES if HAY_DATOS_REALES else _INVENTADOS))


def pytest_collection_modifyitems(config, items):
    if HAY_DATOS_REALES:
        return
    saltar = pytest.mark.skip(reason="comprueba hechos de la plantilla real (no se publica)")
    for item in items:
        if item.get_closest_marker("datos_reales"):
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
        Turno(GENTE["apertura"].lower(), lunes, 0, 16, ("sala",) * 16),
        Turno(GENTE["produccion"].lower(), lunes, 5, 21, ("cocina",) * 16),
        Turno(GENTE["mixto"].lower(), lunes, 16, 31, ("sala",) * 6 + ("cocina",) * 9),
    ), (Hueco(lunes, "sala", 23, 31),))
