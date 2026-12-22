"""El ciclo de cada semana: se programa, abre el plazo, lo cierra, genera y avisa."""
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from conftest import DATOS
from esquema import bd_sembrada
from horarios.ciclo import ejecutar_ciclo, fechas_de_plazo

MADRID = ZoneInfo("Europe/Madrid")
CENTRO = "Corte de Manga"
LUNES = date(2027, 1, 11)


def hora(*a):
    return datetime(*a, tzinfo=MADRID)


@pytest.fixture
def bd(tmp_path):
    return bd_sembrada(tmp_path / "f.db", CENTRO)


def test_fechas_de_plazo():
    abre, cierra = fechas_de_plazo(LUNES)
    assert abre == hora(2026, 12, 14, 10, 0) and cierra == hora(2026, 12, 20, 23, 59, 59)


def test_semana_completa(bd):
    avisos = []
    pasar = lambda ahora, **k: ejecutar_ciclo(bd, CENTRO, ahora, avisos.append, DATOS / "dotacion.json",  # noqa: E731
                                             limite_segundos=10, **k)
    pasar(hora(2026, 12, 8, 9, 0))  # puesta en marcha: la semana del 4 ene ya no se programa
    semana = lambda: bd.ejecutar("SELECT * FROM horario_semanas WHERE lunes = ?", (LUNES.isoformat(),))[0]  # noqa: E731
    assert semana()["estado"] == "programada" and avisos == []

    hechas = pasar(hora(2026, 12, 14, 10, 7))
    assert semana()["estado"] == "abierta" and hechas == [f"abierto {LUNES}"]
    plazas = bd.ejecutar("SELECT * FROM horario_plazas WHERE fecha BETWEEN '2027-01-11' AND '2027-01-17'")
    assert len(plazas) == 14 and all(p["plazas"] >= 0 for p in plazas)
    assert [a["tipo"] for a in avisos] == ["plazo_abierto"]
    assert pasar(hora(2026, 12, 14, 10, 7)) == [] and len(avisos) == 1  # nada se repite

    hechas = pasar(hora(2026, 12, 21, 0, 7))
    assert hechas == [f"cerrado {LUNES}", f"generado {LUNES}"]
    assert semana()["estado"] == "generada"
    assert avisos[-1]["tipo"] == "horario_generado" and "horas_que_faltan" in avisos[-1]["resumen"]
    assert bd.ejecutar("SELECT COUNT(*) n FROM horarios WHERE semana = '2027-W02'")[0]["n"] > 0


def test_no_se_abre_de_golpe_una_semana_ya_cercana(bd):
    # Se pone en marcha el 10 dic: la semana del 4 ene (su plazo abría el 7 dic) no se programa sola.
    ejecutar_ciclo(bd, CENTRO, hora(2026, 12, 10, 12, 0), lambda a: None, DATOS / "dotacion.json")
    lunes = {r["lunes"] for r in bd.ejecutar("SELECT lunes FROM horario_semanas")}
    assert "2027-01-04" not in lunes and "2027-01-11" in lunes


def test_abrir_y_generar_a_mano(bd):
    avisos = []
    hechas = ejecutar_ciclo(bd, CENTRO, hora(2026, 12, 10, 12, 0), avisos.append, DATOS / "dotacion.json",
                            limite_segundos=10, abrir=date(2027, 1, 4))
    fila = bd.ejecutar("SELECT * FROM horario_semanas WHERE lunes = '2027-01-04'")[0]
    assert fila["estado"] == "abierta" and hechas == ["abierto 2027-01-04"]
    # El plazo de una semana abierta tarde dura al menos 2 días.
    assert fila["cierra_en"] >= int(hora(2026, 12, 12, 12, 0).timestamp() * 1000)
    hechas = ejecutar_ciclo(bd, CENTRO, hora(2026, 12, 10, 12, 5), avisos.append, DATOS / "dotacion.json",
                            limite_segundos=10, generar=date(2027, 1, 4))
    assert hechas == ["generado 2027-01-04"]


def test_ordenes_de_consola(tmp_path, capsys):
    from esquema import crear_esquema
    from horarios.__main__ import main
    from horarios.bd import BdSqlite
    ruta = tmp_path / "c.db"
    crear_esquema(BdSqlite(ruta))
    assert main(["sembrar", "--sqlite", str(ruta), "--centro", CENTRO, "--datos", str(DATOS)]) == 0
    assert "No están en Fichajes" in capsys.readouterr().out  # la base no tiene empleados
    assert main(["ciclo", "--sqlite", str(ruta), "--centro", CENTRO, "--abrir", "2027-01-11",
                 "--ahora", "2026-12-10T12:00"]) == 0
    assert "abierto 2027-01-11" in capsys.readouterr().out


def test_abrir_a_mano_una_semana_ya_programada_la_deja_abierta_desde_ahora(bd):
    # Fallo visto en la prueba de pantallas: la semana estaba programada para abrir el 14 dic y, abierta a mano
    # el 7 dic, la app la daba por cerrada porque su apertura seguía siendo el 14.
    ahora = hora(2026, 12, 7, 23, 50)
    ejecutar_ciclo(bd, CENTRO, ahora, lambda a: None, DATOS / "dotacion.json")
    ejecutar_ciclo(bd, CENTRO, ahora, lambda a: None, DATOS / "dotacion.json", abrir=LUNES)
    fila = bd.ejecutar("SELECT * FROM horario_semanas WHERE lunes = ?", (LUNES.isoformat(),))[0]
    assert fila["estado"] == "abierta" and fila["abre_en"] <= int(ahora.timestamp() * 1000) < fila["cierra_en"]
