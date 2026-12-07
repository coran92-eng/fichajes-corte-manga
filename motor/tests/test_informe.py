"""Coran (7 dic): avisar si a alguien le sobran o le faltan horas, para ajustar jornadas y nóminas."""
from fabricas import LUNES, dotacion, semana, trabajador
from horarios.informe import informe_jornadas
from horarios.modelo import Cuadrante, Hueco, Turno


def test_informe_de_horas():
    d = semana([trabajador("a", areas=("sala",), horas=30), trabajador("b", areas=("cocina",), horas=20),
                trabajador("c", areas=("sala", "cocina"), horas=40)], dotacion())
    turnos = (Turno("a", LUNES, 0, 16, ("sala",) * 16), Turno("b", LUNES, 0, 8, ("cocina",) * 8),
              Turno("c", LUNES, 0, 16, ("sala",) * 16))
    c = Cuadrante(LUNES, turnos, (Hueco(LUNES, "sala", 16, 24),))
    inf = informe_jornadas(c, d)
    assert inf["horas"] == {"a": 8.0, "b": 4.0, "c": 8.0}
    assert inf["horas_sobrantes"] == {"a": 22.0, "b": 16.0, "c": 32.0}
    assert inf["horas_que_faltan"] == {"sala": 4.0}
    # Quien podría hacer esas horas en vez de un extra: misma área y por debajo de 40 h de contrato.
    assert inf["podrian_hacerlas"] == [{"empleado": "a", "area": "sala", "horas_hasta_40": 10.0}]
