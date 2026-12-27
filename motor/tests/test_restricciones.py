"""Restricciones de gerencia: lo que Coran marca es obligatorio, no una petición más (9 dic 2026:
«Carlos, la semana del 11, sí o sí no puede ir de tarde el domingo»).

Tres tipos: no puede en todo el día, no puede a partir de una hora, no puede antes de una hora.
El motor no las rompe nunca; lo que quede sin cubrir va a extras.
"""
from dataclasses import replace
from datetime import date, time, timedelta

from horarios.bd import cargar_datos_bd
from horarios.generador import generar
from horarios.modelo import Cuadrante, Restriccion, Turno
from horarios.validador import validar

from conftest import DATOS, GENTE
from esquema import bd_sembrada
from fabricas import LUNES, codigos, dotacion, semana, trabajador

DIAS = [LUNES + timedelta(i) for i in range(7)]


def _semana(fabrica, restricciones):
    d = fabrica.semana(trabajadores=2, minimo_sala=1, abierto=(0, 31))
    return replace(d, restricciones=tuple(restricciones))


def _de_a(r):
    return [t for t in r.cuadrante.turnos if t.trabajador_id == "a"]


def test_no_puede_a_partir_de_una_hora(fabrica):
    # Hasta las 11:00 (franja 7) todos los días: sin la regla, «a» haría jornadas de 8 h.
    r = generar(_semana(fabrica, [Restriccion("a", f, "desde", time(11, 0)) for f in DIAS]))
    propios = _de_a(r)
    assert propios and all(t.fin <= 7 for t in propios)


def test_no_puede_antes_de_una_hora(fabrica):
    # Desde las 17:00 (franja 19).
    r = generar(_semana(fabrica, [Restriccion("a", f, "antes", time(17, 0)) for f in DIAS]))
    propios = _de_a(r)
    assert propios and all(t.inicio >= 19 for t in propios)


def test_no_puede_en_todo_el_dia(fabrica):
    # De lunes a viernes no: con 40 h de contrato, sin la regla trabajaría alguno de esos días.
    r = generar(_semana(fabrica, [Restriccion("a", f, "dia") for f in DIAS[:5]]))
    assert r.cuadrante.turnos, "el horario se hace igual"
    assert {t.fecha for t in _de_a(r)} <= set(DIAS[5:])


def test_una_hora_que_no_cae_en_media_hora_se_redondea_a_favor_de_la_persona():
    # «No puede desde las 15:15»: la franja de 15:00 a 15:30 ya no; «no puede antes de las 17:10»: la de 17:00 tampoco.
    desde, antes = Restriccion("a", LUNES, "desde", time(15, 15)), Restriccion("a", LUNES, "antes", time(17, 10))
    assert not desde.prohibe(14) and desde.prohibe(15)
    assert antes.prohibe(19) and not antes.prohibe(20)


def test_el_validador_avisa_si_se_pone_a_mano_contra_una_restriccion():
    datos = replace(semana([trabajador("a")], dotacion()),
                    restricciones=(Restriccion("a", LUNES, "desde", time(15, 0)),))
    mal = validar(Cuadrante(LUNES, (Turno("a", LUNES, 8, 24, ("sala",) * 16),)), datos)
    bien = validar(Cuadrante(LUNES, (Turno("a", LUNES, 3, 15, ("sala",) * 12),)), datos)
    assert "RESTRICCION" in codigos(mal) and "RESTRICCION" not in codigos(bien)


def test_se_leen_de_la_base_de_la_app(tmp_path):
    bd = bd_sembrada(tmp_path / "fichajes.db")
    lunes = date(2027, 1, 11)
    fila = ("INSERT INTO horario_restricciones (centro, empleado, fecha, tipo, hora, nota, creado_por, creado_en)"
            " VALUES (?, ?, ?, ?, ?, '', 'ADMIN', 1)")
    bd.ejecutar(fila, ("Corte de Manga", GENTE["mixto"].lower(), "2027-01-17", "desde", "15:00"))
    bd.ejecutar(fila, ("Corte de Manga", GENTE["solo_sala"], "2027-01-12", "dia", ""))
    bd.ejecutar(fila, ("Corte de Manga", GENTE["solo_sala"], "2027-01-19", "dia", ""))           # otra semana
    bd.ejecutar(fila, ("La Sastreria BCN", GENTE["solo_sala"], "2027-01-13", "dia", ""))         # otro local
    bd.ejecutar("UPDATE horario_restricciones SET de_su_parte = 1 WHERE fecha = '2027-01-17'")
    datos = cargar_datos_bd(bd, "Corte de Manga", lunes, DATOS / "dotacion.json")
    assert set(datos.restricciones) == {
        Restriccion(GENTE["mixto"], date(2027, 1, 17), "desde", time(15, 0), True),
        Restriccion(GENTE["solo_sala"], date(2027, 1, 12), "dia"),
    }


def test_si_la_app_aun_no_tiene_la_tabla_genera_igual(tmp_path):
    # Los minutos justo después de publicar: el motor ya es nuevo y la app todavía no ha creado la tabla.
    bd = bd_sembrada(tmp_path / "fichajes.db")
    bd.ejecutar("DROP TABLE horario_restricciones")
    datos = cargar_datos_bd(bd, "Corte de Manga", date(2027, 1, 11), DATOS / "dotacion.json")
    assert datos.restricciones == ()
