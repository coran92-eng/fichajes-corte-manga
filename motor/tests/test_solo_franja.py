"""«Solo tardes» / «Solo mañanas» en la ficha: obligatorio, no una preferencia (Coran, 8 dic 2026: Cyrus solo de tardes).

Mismas fronteras que el resto del motor: la tarde empieza a las 15:30 (franja 16, como los extras) y la
mañana acaba como tarde a las 19:00 (franja 23).
"""
from dataclasses import replace
from datetime import date

from horarios.bd import _trabajador
from horarios.generador import generar
from horarios.modelo import Cuadrante, Turno
from horarios.validador import validar

from fabricas import LUNES, codigos, dotacion, semana, trabajador


def _con(fabrica, **cambios):
    # Dos personas y abierto de 7:30 a 23:00: con «prefiere tardes», «a» acaba haciendo mañanas el fin de semana.
    d = fabrica.semana(trabajadores=2, minimo_sala=1, abierto=(0, 31))
    return replace(d, trabajadores=tuple(replace(t, **cambios) if t.id == "a" else t for t in d.trabajadores))


def test_solo_tardes_es_obligatorio(fabrica):
    r = generar(_con(fabrica, solo="tarde"))
    propios = [t for t in r.cuadrante.turnos if t.trabajador_id == "a"]
    assert propios and all(t.inicio >= 16 for t in propios)


def test_solo_mananas_es_obligatorio(fabrica):
    r = generar(_con(fabrica, solo="mañana"))
    propios = [t for t in r.cuadrante.turnos if t.trabajador_id == "a"]
    assert propios and all(t.fin <= 23 for t in propios)


def test_el_validador_avisa_si_se_pone_a_mano_fuera_de_su_franja():
    datos = semana([replace(trabajador("a"), solo="tarde")], dotacion())
    mal = validar(Cuadrante(LUNES, (Turno("a", LUNES, 0, 16, ("sala",) * 16),)), datos)
    bien = validar(Cuadrante(LUNES, (Turno("a", LUNES, 16, 31, ("sala",) * 15),)), datos)
    assert "FUERA_DE_FRANJA" in codigos(mal) and "FUERA_DE_FRANJA" not in codigos(bien)


def test_la_ficha_de_la_app_se_lee_bien():
    base = {"empleado": "Cyrus", "areas": "cocina", "horas_contrato": 20, "horas_max": None, "produccion": 0,
            "puede_abrir": 1, "puede_cerrar": 1, "turno_fijo": "", "alta": "2025-01-01", "baja": ""}
    solo = _trabajador({**base, "preferencia": "solo_tarde"}, "Corte de Manga")
    assert (solo.solo, solo.preferencia) == ("tarde", None)
    assert _trabajador({**base, "preferencia": "solo_manana"}, "Corte de Manga").solo == "mañana"
    pref = _trabajador({**base, "preferencia": "tarde"}, "Corte de Manga")
    assert (pref.solo, pref.preferencia) == (None, "tarde")
    assert date(2025, 1, 1) == solo.alta
