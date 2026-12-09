from dataclasses import replace
from datetime import timedelta

from horarios.generador import generar, perfil_a_huecos
from horarios.modelo import Ausencia, Turno
from horarios.validador import horas_objetivo, validar

from fabricas import LUNES, codigos


def test_perfil_a_huecos():
    assert [(h.inicio, h.fin) for h in perfil_a_huecos(LUNES, "sala", [0, 1, 2, 2, 1, 0])] == [(1, 5), (2, 4)]


def test_cubre_minimos_y_pasa_validador(fabrica):
    d = fabrica.semana(trabajadores=3, minimo_sala=1, abierto=(0, 16))
    r = generar(d)
    assert r.cuadrante.huecos == () and validar(r.cuadrante, d) == []


def test_maximo_9h_crea_hueco(fabrica):
    r = generar(fabrica.semana(trabajadores=1, minimo_sala=1, abierto=(0, 20), dias=1, horas=9))
    assert max(t.horas for t in r.cuadrante.turnos) <= 9
    assert sum(h.fin - h.inicio for h in r.cuadrante.huecos) >= 2


def test_dos_libres_seguidos_y_12h(fabrica):
    d = fabrica.semana_normal_pequena()
    r = generar(d)
    assert not {"SIN_2_DIAS_SEGUIDOS", "DESCANSO_12H"} & codigos(validar(r.cuadrante, d))


def test_descanso_entre_semanas(fabrica):
    datos = fabrica.con_historial(Turno("a", LUNES - timedelta(1), 21, 36, ("sala",) * 15))
    lunes = [t for t in generar(datos).cuadrante.turnos if t.trabajador_id == "a" and t.fecha == LUNES]
    assert all(t.inicio >= 12 for t in lunes)


def test_ausencia_parcial_prorratea_horas(fabrica):
    datos = fabrica.con_ausencia("a", LUNES + timedelta(5), LUNES + timedelta(6), horas_contrato=40)
    r = generar(datos)
    assert horas_objetivo(fabrica.t("a"), datos) == (28.5, 28.5)
    assert sum(t.horas for t in r.cuadrante.turnos if t.trabajador_id == "a") == 28.5
    assert r.estado != "horas_relajadas"


def test_semana_imposible_devuelve_huecos(fabrica):
    r = generar(fabrica.todos_ausentes_menos_uno())
    assert r.cuadrante.huecos and r.cuadrante.turnos


def test_horas_sobrantes_se_informan(fabrica):
    # Coran (7 dic): si a alguien le sobran horas, se le dice y se cambia su contrato con su acuerdo.
    from dataclasses import replace
    d = fabrica.semana(trabajadores=1, minimo_sala=1, abierto=(0, 8))  # 4 h al día = 20 h de 40
    d = replace(d, dotacion=replace(d.dotacion, topes={k: {"sala": (0, 36)} for k in "LMXJVSD"}))
    r = generar(d)
    assert r.estado != "horas_relajadas"
    assert sum(t.horas for t in r.cuadrante.turnos) == 20 and r.horas_sobrantes == {"a": 20.0}


def test_generador_no_corta_la_cocina_del_viernes():
    # Sin la regla, lo más barato sería partir la cocina: «a» no puede cerrar y «b» solo tiene 3 h.
    from dataclasses import replace
    from datetime import timedelta
    from fabricas import LUNES, dotacion, perfil, semana, trabajador
    viernes = LUNES + timedelta(4)
    dot = replace(dotacion({"V": {"cocina": perfil(21, 33)}}), cocina_sin_relevo={"V": 21},
                  topes={"V": {"cocina": (0, 36)}})
    d = semana([trabajador("a", areas=("cocina",), horas=6, puede_cerrar=False),
                trabajador("b", areas=("cocina",), horas=3)], dot)
    r = generar(d, limite_segundos=20)
    en_cocina = {t.trabajador_id for t in r.cuadrante.turnos
                 if t.fecha == viernes and "cocina" in t.areas}
    assert len(en_cocina) <= 1


def test_extras_repartidos_mejor_uno_por_dia():
    # Claude (7 dic, 5ª revisión): con las mismas horas de extra, mejor 1 extra cada día que 2 el mismo día
    # (Coran se quejó dos veces de «2 extras el jueves»). Aquí a «a» y «b» les cuesta trabajar el domingo.
    from collections import Counter
    from fabricas import dotacion, perfil, semana, trabajador
    from horarios.modelo import Historial
    dot = dotacion({"S": {"sala": perfil(17, 31, 3)}, "D": {"sala": perfil(17, 31, 3)}})
    hist = Historial(domingos_libres_3_semanas={"a": 0, "b": 0})
    d = semana([trabajador("a", horas=7), trabajador("b", horas=7), trabajador("c", horas=14)], dot,
               historial=hist)
    r = generar(d, limite_segundos=20)
    assert sum(t.horas for t in r.cuadrante.turnos) == 28
    assert max(Counter(h.fecha for h in r.cuadrante.huecos).values()) == 1


def test_dias_de_compensacion_cuentan_su_jornada(fabrica):
    # Coran, 9 dic 2026: Jacko (40 h) con dos días de compensación salía «por debajo de sus horas».
    # Cada día de compensación gasta de su bolsa su jornada (contrato ÷ 5 = 8 h, api/_festivos.js):
    # le tocan 40 − 16 = 24 h trabajadas, no 40 × 5/7 = 28,5.
    datos = fabrica.con_ausencia("a", LUNES + timedelta(4), LUNES + timedelta(4), horas_contrato=40, tipo="compensacion")
    datos = replace(datos, ausencias=datos.ausencias + (Ausencia("a", LUNES + timedelta(6), LUNES + timedelta(6), "compensacion"),))
    assert horas_objetivo(fabrica.t("a"), datos) == (24.0, 24.0)
    r = generar(datos)
    assert sum(t.horas for t in r.cuadrante.turnos if t.trabajador_id == "a") == 24.0
    from horarios.informe import informe_jornadas
    assert "a" not in informe_jornadas(r.cuadrante, datos)["horas_sobrantes"]


def test_compensacion_con_horas_puestas_a_mano(fabrica):
    datos = fabrica.con_ausencia("a", LUNES + timedelta(4), LUNES + timedelta(4), horas_contrato=40, tipo="compensacion")
    datos = replace(datos, ausencias=tuple(replace(a, horas_dia=6.0) for a in datos.ausencias))
    assert horas_objetivo(fabrica.t("a"), datos) == (34.0, 34.0)


def test_vacaciones_siguen_por_dias_naturales(fabrica):
    datos = fabrica.con_ausencia("a", LUNES + timedelta(5), LUNES + timedelta(6), horas_contrato=40, tipo="vacaciones")
    assert horas_objetivo(fabrica.t("a"), datos) == (28.5, 28.5)
