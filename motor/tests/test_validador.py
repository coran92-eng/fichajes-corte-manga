from datetime import date, timedelta

from horarios.carga import cargar_cuadrante, cargar_datos
from horarios.modelo import Turno
from horarios.validador import validar

import pytest

from conftest import DATOS, REF
from fabricas import LUNES, codigos


@pytest.mark.datos_reales
def test_semana_referencia():
    datos = cargar_datos(DATOS, date(2026, 11, 16))
    got = {(i.codigo, i.trabajador_id, i.fecha) for i in validar(cargar_cuadrante(REF), datos)}
    L = date(2026, 11, 16)
    dia = lambda n: L + timedelta(n)  # noqa: E731
    assert got == {("MAS_DE_40", "albert", None), ("HORAS_EXCEDE", "albert", None),
                   ("TURNO_PARTIDO", "albert", L), ("JORNADA_MAS_9H", "albert", L),
                   ("DESCANSO_12H", "albert", dia(1)), ("DESCANSO_12H", "carlos", dia(5)),
                   ("DESCANSO_12H", "victor", dia(6)),
                   ("EXCESO_DE_PERSONAL", None, dia(2)), ("EXCESO_DE_PERSONAL", None, dia(3)),
                   ("EXCESO_DE_PERSONAL", None, dia(4)), ("EXCESO_DE_PERSONAL", None, dia(5)),
                   ("EXCESO_DE_PERSONAL", None, dia(6)),  # domingo: 3 en sala de 19 a 23 (ahora máximo 2)
                   ("COBERTURA_INSUFICIENTE", None, dia(4)),  # viernes: 2 en sala desde las 17:30
                   ("COBERTURA_INSUFICIENTE", None, dia(5)),  # sábado: ahora 2 seguidos de 9:00 a 17:30
                   ("SIN_2_DIAS_SEGUIDOS", "paola", None), ("HORAS_EXCEDE", "paola", None),
                   ("SIN_2_DIAS_SEGUIDOS", "maikel", None), ("HORAS_POR_DEBAJO", "maikel", None)}


def test_turno_cruza_medianoche(fabrica):
    t1 = Turno("a", LUNES, 21, 36, ("sala",) * 15)  # 18:00-01:30
    assert t1.horas == 7.5
    ok = fabrica.validar_turnos([t1, Turno("a", LUNES + timedelta(1), 12, 20, ("sala",) * 8)])
    mal = fabrica.validar_turnos([t1, Turno("a", LUNES + timedelta(1), 11, 19, ("sala",) * 8)])
    assert "DESCANSO_12H" not in codigos(ok) and "DESCANSO_12H" in codigos(mal)


def test_cocina_sin_produccion_abre_a_las_11(fabrica):
    assert "COBERTURA_INSUFICIENTE" not in codigos(fabrica.dia_cocina_desde(7, con_produccion=False))
    assert "COBERTURA_INSUFICIENTE" in codigos(fabrica.dia_cocina_desde(7, con_produccion=True))


def test_extra_fuera_de_horario(fabrica):
    from horarios.modelo import Cuadrante, Hueco
    fabrica.validar_turnos([])
    d = fabrica.datos
    def inc(h):
        return {i.codigo for i in validar(Cuadrante(LUNES, (), (h,)), d)}
    assert "EXTRA_FUERA_DE_HORARIO" in inc(Hueco(LUNES, "cocina", 20, 26))
    assert "EXTRA_FUERA_DE_HORARIO" in inc(Hueco(LUNES, "sala", 10, 16))
    assert "EXTRA_FUERA_DE_HORARIO" not in inc(Hueco(LUNES, "sala", 20, 26))


def test_exceso_de_personal(fabrica):
    from horarios.modelo import Cuadrante, Dotacion
    from dataclasses import replace
    from fabricas import perfil, dotacion
    fabrica.validar_turnos([])
    dot = dotacion({"L": {"sala": perfil(0, 16)}})
    d = replace(fabrica.datos, dotacion=replace(dot, topes={"L": {"sala": (0, 36)}}))
    dos = (Turno("a", LUNES, 0, 16, ("sala",) * 16), Turno("Extra", LUNES, 0, 16, ("sala",) * 16, extra=True))
    assert "EXCESO_DE_PERSONAL" in {i.codigo for i in validar(Cuadrante(LUNES, dos), d)}
    assert "EXCESO_DE_PERSONAL" not in {i.codigo for i in validar(Cuadrante(LUNES, dos[:1]), d)}


def test_exceso_cuenta_los_extras(fabrica):
    # Un hueco para extra también es una persona en sala: no puede pasar del tope.
    from dataclasses import replace
    from horarios.modelo import Cuadrante, Hueco
    from fabricas import perfil, dotacion
    fabrica.validar_turnos([])
    dot = dotacion({"L": {"sala": perfil(0, 16)}})
    d = replace(fabrica.datos, dotacion=replace(dot, topes={"L": {"sala": (0, 36)}}))
    c = Cuadrante(LUNES, (Turno("a", LUNES, 0, 16, ("sala",) * 16),), (Hueco(LUNES, "sala", 10, 16),))
    assert "EXCESO_DE_PERSONAL" in {i.codigo for i in validar(c, d)}


def test_viernes_cocina_sin_relevo_desde_las_18():
    # Coran (7 dic, 5ª revisión): «no es viable que los viernes haya un corte en cocina a mitad del servicio».
    from dataclasses import replace
    from fabricas import LUNES, codigos, dotacion, perfil, semana, trabajador
    from horarios.modelo import Cuadrante, Turno
    viernes = LUNES + timedelta(4)
    dot = replace(dotacion({"V": {"cocina": perfil(21, 33)}}), cocina_sin_relevo={"V": 21})
    datos = semana([trabajador("a", areas=("cocina",)), trabajador("b", areas=("cocina",))], dot)
    corte = (Turno("a", viernes, 21, 27, ("cocina",) * 6), Turno("b", viernes, 27, 33, ("cocina",) * 6))
    seguido = (Turno("a", viernes, 21, 33, ("cocina",) * 12),)
    assert "RELEVO_EN_COCINA" in codigos(validar(Cuadrante(LUNES, corte), datos))
    assert "RELEVO_EN_COCINA" not in codigos(validar(Cuadrante(LUNES, seguido), datos))
