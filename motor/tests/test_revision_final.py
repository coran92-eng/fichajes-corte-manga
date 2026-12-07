"""Pruebas de los hallazgos de la revisión final."""
from dataclasses import replace
from datetime import timedelta
from pathlib import Path

import pytest

from horarios.generador import alargar_huecos, generar
from horarios.modelo import Hueco
from horarios.salidas import fuente
from horarios.validador import horas_objetivo

from fabricas import LUNES


def test_huecos_cortos_se_alargan_a_3h():
    h = alargar_huecos([Hueco(LUNES, "sala", 21, 22)], apertura=0, cierre=31)
    assert [(x.inicio, x.fin) for x in h] == [(21, 27)]
    h = alargar_huecos([Hueco(LUNES, "sala", 29, 30)], apertura=0, cierre=31)
    assert [(x.inicio, x.fin) for x in h] == [(25, 31)]


def test_sin_tiempo_no_lanza_excepcion(fabrica):
    r = generar(fabrica.semana_normal_pequena(), limite_segundos=0.001)
    assert r.cuadrante.huecos and r.estado == "horas_relajadas"


def test_alta_a_mitad_de_semana(fabrica):
    d = fabrica.semana(trabajadores=2, minimo_sala=1, abierto=(0, 16))
    t = replace(d.trabajadores[0], alta=LUNES + timedelta(2))
    d = replace(d, trabajadores=(t,) + d.trabajadores[1:])
    assert d.ausente("a", LUNES) and not d.ausente("a", LUNES + timedelta(2))
    assert horas_objetivo(t, d) == (28.5, 28.5)
    r = generar(d)
    assert all(x.fecha >= LUNES + timedelta(2) for x in r.cuadrante.turnos if x.trabajador_id == "a")


@pytest.mark.skipif(not Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf").exists(), reason="sin DejaVu")
def test_fuente_con_acentos():
    # La fuente por defecto de Pillow no tiene «é» (salía «mi?rcoles»); se usa DejaVu Sans.
    assert getattr(fuente(), "path", "").endswith("DejaVuSans.ttf")
