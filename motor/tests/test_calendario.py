from dataclasses import replace
from datetime import date

from horarios.calendario import minimos_dia, plantilla_del_dia, tipo_dia
from horarios.modelo import DiaEspecial, Refuerzo

V, FS, FAL, LAB = "vispera", "festivo_seguido", "festivo_antes_laborable", "laborable"


def test_tipos_2027(datos):
    esperado = {
        date(2026, 12, 31): V, date(2027, 1, 1): FS, date(2027, 1, 5): V, date(2027, 1, 6): FAL,
        date(2027, 3, 25): V, date(2027, 3, 26): FS, date(2027, 3, 28): FS, date(2027, 3, 29): FAL,
        date(2027, 5, 16): FS, date(2027, 5, 17): FAL, date(2027, 6, 23): V, date(2027, 6, 24): FAL,
        date(2027, 9, 23): V, date(2027, 9, 24): FS, date(2027, 10, 11): V, date(2027, 10, 12): FAL,
        date(2027, 10, 31): FS, date(2027, 11, 1): FAL, date(2027, 12, 5): FS, date(2027, 12, 6): FAL,
        date(2027, 12, 7): V, date(2027, 12, 8): FAL,
        date(2027, 1, 11): LAB, date(2027, 1, 15): V, date(2027, 1, 16): FS, date(2027, 1, 17): FAL,
    }
    # La regla general, con todos los festivos «fuertes» (Semana Santa 2027 está marcada «normal»).
    fuertes = datos.festivos | {date(2027, 3, 26), date(2027, 3, 29)}
    assert {f: tipo_dia(f, fuertes) for f in esperado} == esperado


def test_31_dic_2026_es_vispera(datos):
    assert tipo_dia(date(2026, 12, 31), datos.festivos) == "vispera"


def test_domingo_antes_de_festivo_como_sabado(datos):
    # Regla general (domingo con lunes festivo fuerte). Semana Santa 2027 va «normal» (ver test_carga).
    d = replace(datos, festivos=datos.festivos | {date(2027, 3, 29)})
    assert plantilla_del_dia(date(2027, 3, 28), d.festivos) == "S"
    assert minimos_dia(date(2027, 3, 28), d).cierre == 36


def test_cierre_lunes_23h(datos):
    assert minimos_dia(date(2027, 1, 11), datos).cierre == 31


def test_refuerzo_suma(datos):
    d = replace(datos, especiales=(DiaEspecial(date(2027, 1, 15), None, (Refuerzo(25, 31, "sala", 1),)),))
    assert minimos_dia(date(2027, 1, 15), d).sala[25] == 5


def test_cocina_sin_relevo_desde_que_empieza_el_servicio_de_noche():
    from conftest import DATOS
    from horarios.carga import cargar_datos
    enero, santa = cargar_datos(DATOS, date(2027, 1, 11)), cargar_datos(DATOS, date(2027, 3, 22))
    assert minimos_dia(date(2027, 1, 15), enero).cocina_sin_relevo == (21, 33)  # 18:00 a 00:00
    assert minimos_dia(date(2027, 1, 14), enero).cocina_sin_relevo == (23, 33)  # jueves: 19:00 a 00:00
    assert minimos_dia(date(2027, 1, 13), enero).cocina_sin_relevo == (23, 31)  # miércoles: 19:00 a 23:00
    assert minimos_dia(date(2027, 1, 16), enero).cocina_sin_relevo == (21, 35)  # sábado: 18:00 a 01:00
    assert minimos_dia(date(2027, 1, 17), enero).cocina_sin_relevo == (21, 33)  # domingo: 18:00 a 00:00
    assert minimos_dia(date(2027, 3, 26), santa).cocina_sin_relevo == (21, 33)  # Viernes Santo, como viernes
