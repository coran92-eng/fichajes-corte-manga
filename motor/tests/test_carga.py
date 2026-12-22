from datetime import date

from horarios.carga import cargar_cuadrante, cargar_datos, guardar_cuadrante

import pytest

from conftest import GENTE, REF


def test_dotacion_valores_clave(datos):
    d = datos.dotacion.plantillas
    assert all(len(d[k][a]) == 36 for k in "LMXJVSD" for a in ("sala", "cocina"))
    assert d["V"]["sala"][25] == 4 and d["S"]["cocina"][34] == 1 and d["D"]["sala"][34] == 0
    assert d["J"]["sala"][32] == 2 and d["J"]["cocina"][33] == 0  # jueves cierra a las 00:00
    assert d["L"]["cocina"][5] == 1 and datos.dotacion.franjas_produccion == {5, 6}


@pytest.mark.datos_reales
def test_plantilla_actual(datos):
    t = {x.id: x for x in datos.trabajadores}
    assert t["jecko"].produccion and t["jecko"].turno_preferido == (5, 21)
    # Experimento de Coran (7 dic): a Victor se le ponen las horas que hagan falta (0-40).
    assert (t["victor"].horas_contrato, t["victor"].horas_max) == (0, 40)
    assert t["niko"].preferencia == "tarde" and t["niko"].areas == {"cocina"}
    assert datos.ausente("niko", date(2027, 1, 11)) and datos.ausente("noelia", date(2027, 1, 11))


def test_cuadrante_referencia_ida_y_vuelta(tmp_path):
    c = cargar_cuadrante(REF)
    guardar_cuadrante(c, tmp_path / "c.json")
    assert cargar_cuadrante(tmp_path / "c.json") == c


@pytest.mark.datos_reales
def test_cuadrante_referencia_real():
    c = cargar_cuadrante(REF)
    assert len(c.turnos) == 44 and sum(t.horas for t in c.turnos if t.extra) == 48.5


@pytest.mark.datos_reales
def test_abren_solo_albert_carlos_maikel(datos):
    # Coran (7 dic): por las mañanas abren siempre Albert, Maikel o Carlos.
    assert {t.id for t in datos.trabajadores if t.puede_abrir} == {"albert", "carlos", "maikel"}


def test_extras_solo_sala_por_la_tarde_en_datos(datos):
    # Coran (7 dic): los extras siempre por la tarde; la cocina siempre con gente de plantilla.
    assert datos.dotacion.extras_areas == {"sala"} and datos.dotacion.extras_desde == 16


def test_lunes_a_jueves_1_en_sala_hasta_las_19_y_2_hasta_el_cierre(datos):
    # Coran (7 dic): de lunes a jueves, 1 en sala hasta las 19:00 y 2 desde las 19:00 hasta el cierre.
    d = datos.dotacion.plantillas
    for k in "LMXJ":
        sala = d[k]["sala"]
        abierto = [s for s in range(36) if sala[s] > 0]
        assert all(sala[s] == 1 for s in abierto if s < 23)
        assert all(sala[s] == 2 for s in abierto if s >= 23)
    assert datos.dotacion.topes["X"] == {"sala": (0, 36), "cocina": (0, 36)}


def test_cocina_sin_solapes(datos):
    # Coran (7 dic): que no se solapen en cocina; el relevo de V-S a las 17:30 pasa a 1.
    d = datos.dotacion.plantillas
    assert max(max(d[k]["cocina"]) for k in "LMXJVSD") == 1


def test_jueves_cierra_a_las_12(datos):
    # Coran (7 dic, 3ª revisión): el jueves se cierra a las 00:00.
    from datetime import date
    from horarios.calendario import minimos_dia
    assert datos.dotacion.plantillas["J"]["sala"][33] == 0
    assert minimos_dia(date(2027, 1, 14), datos).cierre == 33


def test_viernes_1_en_sala_hasta_las_1730(datos):
    # Coran (7 dic, 3ª revisión): los viernes por la mañana solo 1 en sala hasta las 17:30.
    v = datos.dotacion.plantillas["V"]["sala"]
    assert v[19] == 1 and v[20] == 2
    assert datos.dotacion.topes["V"] == {"sala": (0, 36), "cocina": (0, 36)}


def test_domingo_2_en_sala_de_9_a_00_y_cierra_a_las_00(datos):
    # Coran (7 dic, 4ª revisión): el domingo solo 2 en sala desde las 9 hasta las 00:00, y cierra a las 00:00.
    d = datos.dotacion.plantillas["D"]["sala"]
    assert d[0] == 1 and all(d[s] == 2 for s in range(3, 33)) and d[33] == 0
    assert datos.dotacion.topes["D"]["sala"] == (0, 36)


def test_viernes_escalera_completa(datos):
    # Coran: viernes 1 hasta las 17:30, +1 a las 17:30, +1 a las 19:00, +1 a las 20:00; sin más gente.
    v = datos.dotacion.plantillas["V"]["sala"]
    assert (v[19], v[20], v[22], v[23], v[24], v[25]) == (1, 2, 2, 3, 3, 4)
    assert datos.dotacion.topes["V"]["sala"] == (0, 36)


def test_semana_santa_como_semana_normal():
    # Coran revisó Semana Santa 2027 con el patrón de un jueves, viernes y domingo normales.
    from datetime import date
    from horarios.calendario import minimos_dia
    from conftest import DATOS
    d = cargar_datos(DATOS, date(2027, 3, 22))
    normal = cargar_datos(DATOS, date(2027, 1, 11))
    for santo, igual in ((date(2027, 3, 25), date(2027, 1, 14)), (date(2027, 3, 26), date(2027, 1, 15)),
                         (date(2027, 3, 28), date(2027, 1, 17))):
        a, b = minimos_dia(santo, d), minimos_dia(igual, normal)
        assert (a.sala, a.cocina, a.cierre) == (b.sala, b.cocina, b.cierre)


def test_paola_solo_sala_y_viernes_sin_relevo_en_cocina(datos):
    # Coran (7 dic, 5ª revisión): Paola no puede entrar en cocina; viernes sin corte en cocina desde las 18:00.
    paola = next(t for t in datos.trabajadores if t.id == GENTE["solo_sala"].lower())
    assert paola.areas == frozenset({"sala"})
    # Claude lo extiende (mismo problema: relevos a las 21:00 del domingo, 23:30 del sábado y 20:00 del miércoles
    # en pruebas): de viernes a domingo desde las 18:00; de lunes a jueves desde las 19:00 (el relevo de las 19:00
    # Coran ya lo dio por bueno).
    assert datos.dotacion.cocina_sin_relevo == {"L": 23, "M": 23, "X": 23, "J": 23, "V": 21, "S": 21, "D": 21}


def test_festivo_se_marca_fuerte_o_normal(datos):
    # Coran (7 dic): en cada festivo elige si va fuerte (víspera como viernes, festivo como sábado/domingo)
    # o normal (cada día con su propia plantilla). Semana Santa 2027 va normal.
    import json
    from conftest import DATOS
    modos = {f["fecha"]: f.get("modo", "fuerte") for f in json.loads((DATOS / "festivos.json").read_text())}
    assert modos["2027-03-26"] == modos["2027-03-29"] == "normal" and modos["2026-12-25"] == "fuerte"
    assert not [e for e in datos.especiales if (e.fecha.year, e.fecha.month) == (2027, 3)]


def test_sabado_2_en_sala_seguidos_de_9_a_1730(datos):
    # Coran (7 dic): el sábado, 2 en sala seguidos de 9:00 a 17:30 (antes bajaba a 1 a las 15:30 y a las 17:00).
    s = datos.dotacion.plantillas["S"]["sala"]
    assert all(s[k] == 2 for k in range(3, 20))
