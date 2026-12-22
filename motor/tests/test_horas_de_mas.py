"""Horas de más (Coran, 22 dic 2026): quien se ofrece al pedir sus días puede hacer horas por encima de su
contrato para cubrir huecos, antes que llamar a un extra.

- Solo dentro de lo que marcó: días y franjas, y como mucho las horas que dijo esa semana.
- Nunca más del tope de su ficha (lo pone gerencia). Sin tope en la ficha, no se puede ofrecer.
- Jornada completa (40 h): horas extraordinarias; como mucho 80 al año (ET art. 35.2).
- Media jornada: horas complementarias; contrato + complementarias no llegan a 40 h (ET art. 12.5.c).
- Siguen valiendo el resto de reglas: 9 h al día, 12 h de descanso y 2 días libres seguidos.
"""
from dataclasses import replace
from datetime import date, timedelta

from horarios.bd import _trabajador
from horarios.generador import generar
from horarios.informe import informe_jornadas
from horarios.modelo import Cuadrante, Disponibilidad, Turno
from horarios.validador import horas_mas_permitidas, validar

from fabricas import LUNES, codigos, dotacion, perfil, semana, trabajador

TODO_EL_DIA = (0, 31)  # 07:30 a 23:00


def _uno_que_no_llega(horas=40.0, **ficha):
    """Una persona sola y sala abierta 10 h al día los 7 días: con 40 h no llega ni de lejos."""
    a = replace(trabajador("a", horas=horas), **ficha)
    return semana([a], dotacion(todas={"sala": perfil(0, 20)}))


def _ofrece(d, dias, desde=TODO_EL_DIA[0], hasta=TODO_EL_DIA[1], maximo=None, quien="a"):
    disp = tuple(Disponibilidad(quien, LUNES + timedelta(i), desde, hasta) for i in dias)
    pedidas = {} if maximo is None else {quien: maximo}
    return replace(d, disponibilidad=d.disponibilidad + disp, horas_mas_pedidas={**d.horas_mas_pedidas, **pedidas})


def _horas(r, quien="a"):
    return sum(t.horas for t in r.cuadrante.turnos if t.trabajador_id == quien)


def _fuera(r, d, quien="a"):
    """Horas trabajadas fuera de lo que ofreció."""
    franjas = 0
    for t in r.cuadrante.turnos:
        if t.trabajador_id != quien:
            continue
        for s in range(t.inicio, t.fin):
            if not any(x.trabajador_id == quien and x.fecha == t.fecha and x.desde <= s < x.hasta
                       for x in d.disponibilidad):
                franjas += 1
    return franjas / 2


def test_sin_ofrecerse_no_pasa_de_su_contrato():
    r = generar(_uno_que_no_llega(horas_mas_max=8.0), limite_segundos=20)
    assert _horas(r) == 40


def test_sin_tope_en_la_ficha_no_hace_horas_de_mas_aunque_se_ofrezca():
    d = _ofrece(_uno_que_no_llega(), range(7))
    assert horas_mas_permitidas(d.trabajadores[0], d) == 0
    assert _horas(generar(d, limite_segundos=20)) == 40


def test_quien_se_ofrece_cubre_huecos_hasta_su_tope():
    d = _ofrece(_uno_que_no_llega(horas_mas_max=5.0), range(7))
    r = generar(d, limite_segundos=30)
    assert _horas(r) == 45
    assert not [i for i in validar(r.cuadrante, d) if i.codigo in {"HORAS_EXCEDE", "MAS_DE_40", "HORAS_DE_MAS_FUERA"}]


def test_las_horas_de_mas_van_solo_donde_se_ofrecio():
    # Solo el martes por la tarde (desde las 15:30): lo que pase de 40 tiene que caer ahí.
    d = _ofrece(_uno_que_no_llega(horas_mas_max=8.0), [1], desde=16, hasta=31)
    r = generar(d, limite_segundos=30)
    assert _horas(r) > 40
    assert _fuera(r, d) <= 40


def test_como_mucho_lo_que_dijo_esa_semana():
    d = _ofrece(_uno_que_no_llega(horas_mas_max=8.0), range(7), maximo=2.0)
    assert horas_mas_permitidas(d.trabajadores[0], d) == 2
    assert _horas(generar(d, limite_segundos=30)) == 42


def test_media_jornada_nunca_llega_a_40():
    # ET art. 12.5.c: contrato más complementarias no pueden alcanzar la jornada completa.
    d = _ofrece(_uno_que_no_llega(horas=30.0, horas_mas_max=15.0), range(7))
    assert horas_mas_permitidas(d.trabajadores[0], d) == 9.5
    assert _horas(generar(d, limite_segundos=30)) == 39.5


def test_jornada_completa_como_mucho_80_al_anio():
    d = replace(_ofrece(_uno_que_no_llega(horas_mas_max=8.0), range(7)), horas_mas_anio={"a": 78.0})
    assert horas_mas_permitidas(d.trabajadores[0], d) == 2
    assert _horas(generar(d, limite_segundos=30)) == 42


def test_antes_la_plantilla_que_un_extra():
    # Dos personas; sala con 1 de 7:30 a 23:00 y 2 desde las 15:30, los 7 días: con 80 h no llegan.
    ts = [replace(trabajador(i), horas_mas_max=8.0) for i in "ab"]
    sala = tuple(x + y for x, y in zip(perfil(0, 31), perfil(16, 31)))
    d = semana(ts, dotacion(todas={"sala": sala}))
    sin = generar(d, limite_segundos=30)
    con = generar(_ofrece(_ofrece(d, range(7), quien="a"), range(7), quien="b"), limite_segundos=30)
    horas_extra = lambda r: sum((h.fin - h.inicio) / 2 for h in r.cuadrante.huecos)
    assert horas_extra(con) < horas_extra(sin)
    assert _horas(con, "a") + _horas(con, "b") > 80


def test_las_reglas_de_siempre_siguen_valiendo():
    d = _ofrece(_uno_que_no_llega(horas_mas_max=8.0), range(7))
    r = generar(d, limite_segundos=30)
    graves = {"JORNADA_MAS_9H", "DESCANSO_12H", "SIN_2_DIAS_SEGUIDOS", "TURNO_PARTIDO"}
    assert not (codigos(validar(r.cuadrante, d)) & graves)


def test_el_validador_avisa_de_horas_de_mas_donde_no_se_ofrecio():
    d = _ofrece(_uno_que_no_llega(horas_mas_max=8.0), [5], desde=16, hasta=31)
    # 5 días de 8 h + el lunes, que no ofreció, con 9 h: 41 h, la de más fuera de lo ofrecido.
    turnos = [Turno("a", LUNES, 0, 18, ("sala",) * 18)] + [
        Turno("a", LUNES + timedelta(i), 0, 16, ("sala",) * 16) for i in range(1, 5)]
    inc = validar(Cuadrante(LUNES, tuple(turnos)), d)
    assert "HORAS_DE_MAS_FUERA" in codigos(inc)


def test_el_validador_avisa_si_pasa_de_lo_permitido():
    d = _uno_que_no_llega(horas_mas_max=8.0)  # sin ofrecerse: 40 como siempre
    turnos = [Turno("a", LUNES + timedelta(i), 0, 18, ("sala",) * 18) for i in range(5)]  # 45 h
    assert "HORAS_EXCEDE" in codigos(validar(Cuadrante(LUNES, tuple(turnos)), d))


def test_el_informe_dice_las_horas_de_mas_y_de_que_tipo():
    d = semana([replace(trabajador("a"), horas_mas_max=8.0), replace(trabajador("p", horas=30.0), horas_mas_max=6.0)],
               dotacion())
    turnos = [Turno("a", LUNES + timedelta(i), 0, 18, ("sala",) * 18) for i in range(5)]
    turnos += [Turno("p", LUNES + timedelta(i), 0, 14, ("sala",) * 14) for i in range(5)]
    d = _ofrece(_ofrece(d, [0], quien="a"), [0], quien="p")
    inf = informe_jornadas(Cuadrante(LUNES, tuple(turnos)), d)
    assert inf["horas_de_mas"] == {"a": {"horas": 5.0, "tipo": "extraordinarias"},
                                   "p": {"horas": 5.0, "tipo": "complementarias"}}
    # El contador del año es solo de jornada completa (las 80 h son de extraordinarias).
    con_anio = informe_jornadas(Cuadrante(LUNES, tuple(turnos)), replace(d, horas_mas_anio={"a": 12.0}))
    assert con_anio["extraordinarias_anio"] == {"a": {"horas": 17.0, "tope": 80.0}}


def test_sin_haberse_ofrecido_los_turnos_a_mano_no_son_horas_de_mas():
    # Turnos puestos a mano por encima de su máximo: se avisa como siempre, pero no «se ofrecieron».
    turnos = tuple(Turno("a", LUNES + timedelta(i), 0, 18, ("sala",) * 18) for i in range(5))  # 45 h
    sin_tope = _ofrece(_uno_que_no_llega(), [0])
    sin_oferta = _uno_que_no_llega(horas_mas_max=8.0)
    for d in (sin_tope, sin_oferta):
        c = Cuadrante(LUNES, turnos)
        cods = codigos(validar(c, d))
        assert "HORAS_DE_MAS_FUERA" not in cods
        assert "HORAS_EXCEDE" in cods
        assert informe_jornadas(c, d)["horas_de_mas"] == {}
        # Las extraordinarias del año sí las suman: se han hecho igual.
        assert informe_jornadas(c, d)["extraordinarias_anio"]["a"]["horas"] == 5.0


def test_la_ficha_de_la_app_trae_el_tope():
    base = {"empleado": "Carlos", "areas": "sala", "horas_contrato": 40, "horas_max": None, "produccion": 0,
            "puede_abrir": 1, "puede_cerrar": 1, "turno_fijo": "", "preferencia": "", "alta": "2025-01-01", "baja": ""}
    assert _trabajador({**base, "horas_mas_max": 6}, "Corte de Manga").horas_mas_max == 6
    assert _trabajador(base, "Corte de Manga").horas_mas_max == 0  # ficha de antes de la columna
    assert date(2025, 1, 1) == _trabajador(base, "Corte de Manga").alta


def test_la_base_trae_lo_ofrecido_y_lo_hecho_en_el_anio(tmp_path):
    from pathlib import Path

    from esquema import crear_esquema
    from horarios.bd import BdSqlite, cargar_datos_bd
    b = BdSqlite(tmp_path / "h.db")
    crear_esquema(b)
    centro = "Corte de Manga"
    b.ejecutar("INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, horas_mas_max) VALUES (?,?,?,?,?)",
               ("Carlos", centro, "sala", 40, 8))
    b.ejecutar("INSERT INTO horario_disponibilidad (centro, lunes, empleado, fecha, desde, hasta, creado_en)"
               " VALUES (?,?,?,?,?,?,0)", (centro, "2027-01-11", "Carlos", "2027-01-12", "15:30", "23:00"))
    b.ejecutar("INSERT INTO horario_disponibilidad_semana (centro, lunes, empleado, max_horas) VALUES (?,?,?,?)",
               (centro, "2027-01-11", "Carlos", 3))
    # La semana del 4 de enero hizo 45 h validadas: 5 de más en lo que va de año.
    for i in range(5):
        b.ejecutar("INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en)"
                   " VALUES (?,?,?,?,?,?,?,0)", ("Carlos", centro, f"2027-01-0{4 + i}", "09:00", "18:00", "2027-W01", "validado"))
    # La de diciembre es de otro año: no cuenta.
    b.ejecutar("INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en)"
               " VALUES (?,?,?,?,?,?,?,0)", ("Carlos", centro, "2026-12-14", "08:00", "23:00", "2026-W51", "validado"))
    d = cargar_datos_bd(b, centro, date(2027, 1, 11), Path(__file__).resolve().parents[1] / "datos" / "dotacion.json")
    assert d.disponibilidad == (Disponibilidad("Carlos", date(2027, 1, 12), 16, 31),)
    assert d.horas_mas_pedidas == {"Carlos": 3.0}
    assert d.horas_mas_anio == {"Carlos": 5.0}
    assert horas_mas_permitidas(d.trabajadores[0], d) == 3
