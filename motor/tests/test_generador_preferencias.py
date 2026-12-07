from datetime import timedelta

from horarios.generador import generar
from horarios.modelo import Peticion

from fabricas import LUNES


def test_flexible_antes_que_extras(fabrica):
    r = generar(fabrica.hueco_que_cubre_victor())
    assert r.cuadrante.huecos == () and fabrica.horas(r, "victor") > 30


def test_flexible_no_sube_sin_necesidad(fabrica):
    assert fabrica.horas(generar(fabrica.sin_huecos_con_victor()), "victor") == 30


def test_produccion_10_a_18(fabrica):
    r = generar(fabrica.con_jecko())
    assert {(t.inicio, t.fin) for t in r.cuadrante.turnos if t.trabajador_id == "jecko"} == {(5, 21)}


def test_libre_reservado_y_pegado(fabrica):
    mie = LUNES + timedelta(2)
    r = generar(fabrica.con_peticion(Peticion("a", mie, "libre")))
    dias = {t.fecha for t in r.cuadrante.turnos if t.trabajador_id == "a"}
    assert mie not in dias and (mie - timedelta(1) not in dias or mie + timedelta(1) not in dias)


def test_apertura_solo_con_permiso(fabrica):
    r = generar(fabrica.dos_trabajadores(puede_abrir={"b"}))
    assert all(t.trabajador_id == "b" for t in r.cuadrante.turnos if t.inicio == 0)


def test_preferencia_tarde(fabrica):
    r = generar(fabrica.con_preferencia("a", "tarde"))
    assert all(t.inicio >= 16 for t in r.cuadrante.turnos if t.trabajador_id == "a")


def test_reparto_fines(fabrica):
    r = generar(fabrica.dos_iguales(fines_trabajados={"a": 3, "b": 0}))
    assert fabrica.dias_finde(r, "a") <= fabrica.dias_finde(r, "b")


def test_extras_solo_sala_por_la_tarde(fabrica):
    # Los dos prefieren tarde: sin la regla, el generador dejaría las mañanas para extras.
    from dataclasses import replace
    d = fabrica.semana(trabajadores=2, minimo_sala=1, abierto=(0, 31))
    d = replace(d, trabajadores=tuple(replace(t, preferencia="tarde") for t in d.trabajadores))
    r = generar(d)
    assert r.cuadrante.huecos
    assert all(h.area == "sala" and h.inicio >= 16 for h in r.cuadrante.huecos)


def test_sin_exceso_donde_hay_tope(fabrica):
    from dataclasses import replace
    d = fabrica.semana(trabajadores=2, minimo_sala=1, abierto=(0, 16))
    d = replace(d, dotacion=replace(d.dotacion, topes={k: {"sala": (0, 36)} for k in "LMXJ"}))
    r = generar(d)
    for i in range(4):
        dia = LUNES + timedelta(i)
        for s in range(16):
            assert sum(1 for t in r.cuadrante.turnos if t.fecha == dia and t.inicio <= s < t.fin) <= 1


def test_un_solo_extra_si_basta(fabrica):
    # Coran (7 dic): «has puesto 2 extras el jueves que no eran necesarios». Si un extra
    # puede cubrir toda la tarde (máx. 9 h), no se parte en dos personas.
    from fabricas import dotacion, perfil, semana, trabajador
    sala = tuple(a + b for a, b in zip(perfil(0, 31), perfil(23, 31)))  # 1 hasta las 19, 2 hasta las 23
    d = semana([trabajador("a", horas=8)], dotacion({"L": {"sala": sala}}))
    r = generar(d)
    assert len([h for h in r.cuadrante.huecos if h.fecha == LUNES]) == 2
