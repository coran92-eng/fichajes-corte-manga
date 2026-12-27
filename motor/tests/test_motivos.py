"""Por qué a alguien le faltan horas de contrato (Coran, 26 dic 2026). Gente inventada."""
from dataclasses import replace
from datetime import timedelta

from fabricas import LUNES, dotacion, perfil, semana, trabajador
from horarios.modelo import Ausencia, Historial, Peticion, Restriccion, Turno
from horarios.motivos import motivos_de_horas

L, M, X, J, V, S, D = (LUNES + timedelta(i) for i in range(7))
TODO_EL_DIA = {"sala": perfil(0, 32)}


def cuatro_dias_antes(*quienes):
    """Trabajaron de jueves a domingo la semana anterior: con 6 días seguidos como mucho, libran uno de lunes a miércoles."""
    return Historial(turnos_semana_anterior=tuple(
        Turno(q, LUNES - timedelta(i), 0, 16, ("sala",) * 16) for q in quienes for i in range(1, 5)))


def test_le_faltan_por_lo_que_pidio_otro_y_dice_quien_podria_abrir():
    datos = semana([trabajador("ana"), trabajador("bruno"), trabajador("carla", puede_abrir=False),
                    trabajador("dario", areas=("cocina",), puede_abrir=False)], dotacion(todas=TODO_EL_DIA),
                   peticiones=[Peticion("bruno", M, "libre"), Peticion("ana", V, "mañana")], historial=cuatro_dias_antes("ana"))
    datos = replace(datos, restricciones=(Restriccion("bruno", X, "dia"),))
    m = motivos_de_horas(datos, {"ana": 4.0})["ana"]
    assert m["causa"] == "otro" and m["dias"] == []
    assert m["objetivo"] == 40.0 and m["horas"] == 4.0
    assert [o["empleado"] for o in m["otros"]] == ["bruno"]
    assert M.isoformat() in m["otros"][0]["dias"]
    assert m["abrir"] == ["carla"]          # dario es de cocina: no abre la sala


def test_le_faltan_por_lo_que_pidio_ella():
    datos = semana([trabajador("ana"), trabajador("bruno"), trabajador("carla")], dotacion(todas=TODO_EL_DIA),
                   historial=cuatro_dias_antes("ana"))
    pedidas = (Restriccion("ana", J, "dia", None, True), Restriccion("ana", S, "dia", None, True))
    m = motivos_de_horas(replace(datos, restricciones=pedidas), {"ana": 4.0})["ana"]
    assert m["causa"] == "suya"
    # El jueves lo puede juntar con el miércoles, que tenía que librar igual; es el sábado el que le quita un día.
    assert m["dias"] == [S.isoformat()]
    assert m["otros"] == []
    # Lo mismo sin marcar «la pidió él»: se dice, pero no se le achaca.
    sin_marcar = tuple(replace(r, de_su_parte=False) for r in pedidas)
    assert motivos_de_horas(replace(datos, restricciones=sin_marcar), {"ana": 4.0})["ana"]["causa"] == "marcado"


def test_si_cabia_o_no_depende_de_nadie_tambien_lo_dice():
    libre = semana([trabajador("ana"), trabajador("bruno")], dotacion(todas=TODO_EL_DIA),
                   peticiones=[Peticion("ana", M, "libre")])
    assert motivos_de_horas(libre, {"ana": 4.0})["ana"]["causa"] == "cabe"   # pedir un día libre no quita horas
    # Turno fijo de 6 h: cinco días son 30 h, pida lo que pida quien sea.
    corto = semana([trabajador("ana", turno_preferido=(0, 12)), trabajador("bruno")], dotacion(todas=TODO_EL_DIA),
                   peticiones=[Peticion("bruno", M, "libre")])
    m = motivos_de_horas(corto, {"ana": 10.0})["ana"]
    assert m["causa"] == "reglas" and m["otros"] == [] and m["abrir"] == []


def test_sin_tiempo_o_sin_nadie_a_quien_le_falte_no_inventa():
    datos = semana([trabajador("ana")], dotacion(todas=TODO_EL_DIA), ausencias=[Ausencia("ana", V, None, "vacaciones")])
    assert motivos_de_horas(datos, {}) == {}
    assert motivos_de_horas(datos, {"ana": 4.0}, segundos=0)["ana"]["causa"] == "sin_saber"
