"""Festivos con la plantilla, extras nunca solos en sala y cierre con llave (Coran, 10 dic 2026)."""
from dataclasses import replace
from datetime import timedelta

from horarios.calendario import dias_fuertes
from horarios.generador import generar
from horarios.modelo import Cuadrante, Hueco, Turno
from horarios.plazas import plazas_libranza
from horarios.validador import validar

from fabricas import LUNES, codigos, dotacion, perfil, semana, trabajador

MIERCOLES = LUNES + timedelta(2)


def _con_festivos(datos, *fechas):
    return replace(datos, festivos=frozenset(fechas))


def test_dias_fuertes_son_el_festivo_y_su_vispera_laborable():
    d = semana([trabajador("a")], dotacion())
    assert dias_fuertes(_con_festivos(d, MIERCOLES)) == {MIERCOLES - timedelta(1), MIERCOLES}
    # Lunes festivo: la víspera es domingo (fin de semana y además de la semana anterior).
    assert dias_fuertes(_con_festivos(d, LUNES)) == {LUNES}
    # Dos festivos seguidos (25 y 26): la víspera es solo la del primero.
    jueves, viernes = LUNES + timedelta(3), LUNES + timedelta(4)
    assert dias_fuertes(_con_festivos(d, jueves, viernes)) == {MIERCOLES, jueves, viernes}


def test_no_se_puede_pedir_librar_un_dia_fuerte():
    d = semana([trabajador(i) for i in "abc"], dotacion(todas={"sala": perfil(0, 16)}))
    plazas = plazas_libranza(_con_festivos(d, MIERCOLES))
    assert plazas[MIERCOLES] == {"sala": 0, "cocina": 0}
    assert plazas[MIERCOLES - timedelta(1)] == {"sala": 0, "cocina": 0}
    assert plazas[LUNES]["sala"] > 0


def test_la_plantilla_trabaja_el_festivo_y_su_vispera():
    d = semana([trabajador("a", horas=37.5)], dotacion(todas={"sala": perfil(16, 31)}))
    r = generar(_con_festivos(d, MIERCOLES), 30)
    dias = {t.fecha for t in r.cuadrante.turnos if t.trabajador_id == "a"}
    assert {MIERCOLES - timedelta(1), MIERCOLES} <= dias


def test_si_la_plantilla_llega_ningun_extra_se_queda_solo():
    ts = [trabajador("a", horas=37.5), trabajador("b", horas=37.5)]
    d = semana(ts, dotacion(todas={"sala": perfil(16, 31, 2)}))
    r = generar(d, 30)
    assert "EXTRA_SOLO_EN_SALA" not in codigos(validar(r.cuadrante, d))
    assert sum(h.fin - h.inicio for h in r.cuadrante.huecos) == 60  # 30 h de extra: lo justo


def test_validador_avisa_del_extra_solo_en_sala(fabrica):
    d = semana([trabajador("a")], dotacion({"L": {"sala": perfil(0, 31)}}))
    a = Turno("a", LUNES, 0, 17, ("sala",) * 17)              # 07:30-16:00
    solo = Cuadrante(LUNES, (a,), (Hueco(LUNES, "sala", 17, 31),))  # extra 16:00-23:00, solo
    inc = [i for i in validar(solo, d) if i.codigo == "EXTRA_SOLO_EN_SALA"]
    assert len(inc) == 1 and "16:00-23:00" in inc[0].detalle
    acompanado = Cuadrante(LUNES, (Turno("a", LUNES, 14, 31, ("sala",) * 17),), (Hueco(LUNES, "sala", 17, 31),))
    assert "EXTRA_SOLO_EN_SALA" not in codigos(validar(acompanado, d))


def test_validador_avisa_si_cierran_solo_extras():
    d = semana([trabajador("a")], dotacion({"L": {"sala": perfil(0, 31)}}))
    c = Cuadrante(LUNES, (Turno("a", LUNES, 0, 17, ("sala",) * 17),), (Hueco(LUNES, "sala", 17, 31),))
    assert "CIERRE_SIN_PERMISO" in codigos(validar(c, d))
