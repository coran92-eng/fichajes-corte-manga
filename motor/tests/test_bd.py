"""El motor lee y escribe la base de datos de Fichajes (Turso; en pruebas, sqlite)."""
from datetime import date, timedelta

import pytest

from conftest import DATOS, GENTE, HAY_DATOS_REALES
from esquema import bd_sembrada, crear_esquema
from horarios.bd import BdSqlite, cargar_datos_bd, guardar_resultado_bd, sembrar, semana_iso
from horarios.calendario import minimos_dia
from horarios.carga import cargar_datos
from horarios.generador import generar
from horarios.validador import validar

LUNES = date(2027, 1, 11)
CENTRO = "Corte de Manga"


@pytest.fixture
def bd(tmp_path):
    # Nombres como los escribe la app: con mayúscula y, a veces, un espacio de más («Maikel »).
    return bd_sembrada(tmp_path / "fichajes.db", CENTRO)


def test_semana_iso():
    assert semana_iso(LUNES) == "2027-W02" and semana_iso(date(2026, 12, 28)) == "2026-W53"


def test_sembrar_encuentra_nombres_y_avisa_de_los_que_no_estan(tmp_path):
    b = BdSqlite(tmp_path / "x.db")
    crear_esquema(b)
    b.ejecutar("INSERT INTO empleados (nombre, centro) VALUES (?, ?)", (GENTE["apertura_b"].lower() + " ", CENTRO))
    faltan = sembrar(bd=b, carpeta=DATOS, centro=CENTRO)
    assert GENTE["apertura_b"] not in faltan and GENTE["apertura"] in faltan
    fichas = {r["empleado"] for r in b.ejecutar("SELECT empleado FROM horario_fichas")}
    assert GENTE["apertura_b"].lower() + " " in fichas  # se guarda el nombre exacto que tiene la app


def test_cargar_desde_la_base_igual_que_desde_los_archivos(bd):
    a = cargar_datos(DATOS, LUNES)
    b = cargar_datos_bd(bd, CENTRO, LUNES, DATOS / "dotacion.json")
    assert sorted(t.horas_contrato for t in a.activos()) == sorted(t.horas_contrato for t in b.activos())
    assert {t.id.strip().lower() for t in b.activos()} == {t.id for t in a.activos()}
    jecko = next(t for t in b.trabajadores if t.id == GENTE["produccion"])
    assert jecko.turno_preferido == (5, 21) and jecko.produccion and jecko.areas == frozenset({"cocina"})
    assert b.festivos == a.festivos
    for d in range(7):
        f = LUNES + timedelta(d)
        assert minimos_dia(f, a) == minimos_dia(f, b)
    assert [x.ausente(GENTE["ausente"], LUNES) for x in [b]] == [True]  # ausente esa semana


def test_generar_y_guardar_en_la_tabla_de_horarios(bd):
    datos = cargar_datos_bd(bd, CENTRO, LUNES, DATOS / "dotacion.json")
    r = generar(datos, limite_segundos=20 if HAY_DATOS_REALES else 8)
    guardar_resultado_bd(bd, CENTRO, LUNES, r, datos)
    filas = bd.ejecutar("SELECT * FROM horarios WHERE semana = '2027-W02'")
    assert filas and all(f["estado"] == "pendiente" and f["notas"] == "auto" for f in filas)
    assert {f["rol_primera"] for f in filas} <= {"sala", "cocina"}
    assert all(len(f["hora_entrada"]) == 5 and len(f["hora_salida"]) == 5 for f in filas)
    # Lo guardado, leído de vuelta, es el mismo cuadrante y cumple todo.
    from horarios.bd import cuadrante_de_bd
    c = cuadrante_de_bd(bd, CENTRO, LUNES)
    assert len(c.turnos) == len(r.cuadrante.turnos) and len(c.huecos) == len(r.cuadrante.huecos)
    # La plantilla inventada no llega a cubrir la cocina: de ella solo se exigen las reglas de cada persona.
    mal = validar(c, datos)
    assert (mal if HAY_DATOS_REALES else [i for i in mal if i.trabajador_id and i.codigo != "HORAS_POR_DEBAJO"]) == []
    semana = bd.ejecutar("SELECT estado, resumen FROM horario_semanas WHERE lunes = ?", (LUNES.isoformat(),))
    assert semana[0]["estado"] == "generada" and '"horas"' in semana[0]["resumen"]


def test_regenerar_no_toca_lo_validado_ni_lo_hecho_a_mano(bd):
    for estado, notas, empleado in (("validado", "", GENTE["apertura"]), ("pendiente", "", GENTE["mixto"])):
        bd.ejecutar("INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado,"
                    " creado_en, notas, rol_primera) VALUES (?, ?, '2027-01-11', '07:30', '15:30', '2027-W02', ?, 1,"
                    " ?, 'sala')", (empleado, CENTRO, estado, notas))
    datos = cargar_datos_bd(bd, CENTRO, LUNES, DATOS / "dotacion.json")
    for _ in range(2):
        guardar_resultado_bd(bd, CENTRO, LUNES, generar(datos, limite_segundos=6), datos)
    a_mano = bd.ejecutar("SELECT empleado, estado FROM horarios WHERE notas = '' ORDER BY empleado")
    assert [(f["empleado"], f["estado"]) for f in a_mano] == [(GENTE["apertura"], "validado"), (GENTE["mixto"], "pendiente")]
    # Y no se duplica nadie ese día: donde hay fila a mano, el motor no pone otra.
    dobles = bd.ejecutar("SELECT empleado, fecha, COUNT(*) n FROM horarios GROUP BY empleado, fecha HAVING n > 1")
    assert dobles == []


def test_historial_sale_de_la_semana_anterior_validada(bd):
    bd.ejecutar("INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado,"
                " creado_en, notas, rol_primera) VALUES (?, ?, '2027-01-10', '17:30', '01:30', '2027-W01',"
                " 'validado', 1, '', 'sala')", (GENTE["mixto"], CENTRO))
    datos = cargar_datos_bd(bd, CENTRO, LUNES, DATOS / "dotacion.json")
    t = datos.historial.turnos_semana_anterior
    assert len(t) == 1 and (t[0].trabajador_id, t[0].inicio, t[0].fin) == (GENTE["mixto"], 20, 36)


def test_turso_por_http_manda_y_lee_bien():
    import io
    import json as _json
    from horarios.bd import BdTurso
    enviado = {}

    class Resp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def abrir(req, timeout):
        enviado["url"], enviado["auth"] = req.full_url, req.headers["Authorization"]
        enviado["cuerpo"] = _json.loads(req.data)
        res = {"type": "ok", "response": {"type": "execute", "result": {
            "cols": [{"name": "nombre"}, {"name": "horas"}, {"name": "baja"}, {"name": "h"}],
            "rows": [[{"type": "text", "value": "Paola"}, {"type": "integer", "value": "30"},
                      {"type": "null"}, {"type": "float", "value": 7.5}]]}}}
        return Resp(_json.dumps({"results": [res, {"type": "ok", "response": {"type": "close"}}]}).encode())

    bd = BdTurso("libsql://cdm-x.turso.io", "tk", abrir=abrir)
    filas = bd.ejecutar("SELECT ? AS a, ? AS b, ? AS c", ("x", 3, None))
    assert enviado["url"] == "https://cdm-x.turso.io/v2/pipeline" and enviado["auth"] == "Bearer tk"
    args = enviado["cuerpo"]["requests"][0]["stmt"]["args"]
    assert args == [{"type": "text", "value": "x"}, {"type": "integer", "value": "3"}, {"type": "null"}]
    assert filas == [{"nombre": "Paola", "horas": 30, "baja": None, "h": 7.5}]


def test_preferencias_habituales_y_informe_en_el_resumen(bd):
    for dia, valor in ((1, "tarde"), (2, "librar"), (3, "igual")):
        bd.ejecutar("INSERT INTO horario_preferencias (empleado, dia, valor) VALUES (?, ?, ?)", (GENTE["solo_sala"], dia, valor))
    datos = cargar_datos_bd(bd, CENTRO, LUNES, DATOS / "dotacion.json")
    paola = next(t for t in datos.trabajadores if t.id == GENTE["solo_sala"])
    assert dict(paola.preferencias_dia) == {1: "tarde", 2: "librar"}
    resumen = guardar_resultado_bd(bd, CENTRO, LUNES, generar(datos, limite_segundos=10), datos)
    assert {"horas_que_faltan", "podrian_hacerlas", "horas_sobrantes", "horas_le_tocan"} <= set(resumen)
    assert set(resumen["horas_motivo"]) == set(resumen["horas_sobrantes"])   # de cada uno, por qué


def test_los_festivos_de_otro_local_no_cuentan(bd):
    # Cada local tiene sus festivos (Barcelona y Madrid no comparten los locales ni algunos autonómicos).
    try:
        bd.ejecutar("ALTER TABLE horario_festivos ADD COLUMN centros TEXT NOT NULL DEFAULT ''")
    except Exception:
        pass
    bd.ejecutar("INSERT INTO horario_festivos (fecha, nombre, modo, centros) VALUES ('2027-01-13', 'Solo Madrid', 'fuerte', 'La Sastreria MDR')")
    bd.ejecutar("INSERT INTO horario_festivos (fecha, nombre, modo, centros) VALUES ('2027-01-14', 'De los dos de Barcelona', 'fuerte', 'Corte de Manga,La Sastreria BCN')")
    datos = cargar_datos_bd(bd, CENTRO, LUNES, DATOS / "dotacion.json")
    assert date(2027, 1, 13) not in datos.festivos
    assert date(2027, 1, 14) in datos.festivos


def test_los_refuerzos_que_pone_la_app_suman_en_el_dia(bd):
    # La app guarda los refuerzos en franjas (17:00 → 19, 23:00 → 31): un día especial con +1 en sala.
    bd.ejecutar("INSERT INTO horario_especiales (fecha, plantilla, refuerzos, notas) VALUES ('2027-01-13', 'D', ?, 'Reyes')",
                ('[{"desde": 19, "hasta": 31, "area": "sala", "personas": 1}]',))
    datos = cargar_datos_bd(bd, CENTRO, LUNES, DATOS / "dotacion.json")
    domingo = minimos_dia(LUNES + timedelta(6), datos)
    dia = minimos_dia(date(2027, 1, 13), datos)
    assert [dia.sala[s] - domingo.sala[s] for s in (18, 19, 30, 31)] == [0, 1, 1, 0]


def test_semana_de_navidad_como_la_escribe_la_app(bd):
    # Coran, 9 dic 2026: el 24 es víspera y tiene que ir muy bien cubierto; el 25 y el 26 (Sant Esteve,
    # solo Barcelona) son festivos. La app los guarda así (api/_festivos.js, cargarFestivosOficiales).
    try:
        bd.ejecutar("ALTER TABLE horario_festivos ADD COLUMN centros TEXT NOT NULL DEFAULT ''")
    except Exception:
        pass
    bd.ejecutar("DELETE FROM horario_festivos WHERE fecha IN ('2026-12-25', '2026-12-26')")
    bd.ejecutar("INSERT INTO horario_festivos (fecha, nombre, modo, centros) VALUES ('2026-12-25', 'Navidad', 'fuerte', '')")
    bd.ejecutar("INSERT INTO horario_festivos (fecha, nombre, modo, centros) VALUES ('2026-12-26', 'Sant Esteve', 'fuerte', 'Corte de Manga,La Sastreria BCN')")
    lunes = date(2026, 12, 21)
    datos = cargar_datos_bd(bd, CENTRO, lunes, DATOS / "dotacion.json")
    from horarios.calendario import plantilla_del_dia
    letras = [plantilla_del_dia(lunes + timedelta(i), datos.festivos) for i in range(7)]
    assert letras == ["L", "M", "X", "V", "S", "S", "D"]
    # El 24 lleva la gente de un viernes (no la de un jueves); el 25, la de un sábado.
    viernes, jueves = minimos_dia(date(2027, 1, 15), datos), minimos_dia(date(2027, 1, 14), datos)
    assert minimos_dia(date(2026, 12, 24), datos).sala == viernes.sala != jueves.sala
    assert minimos_dia(date(2026, 12, 25), datos).sala == minimos_dia(date(2027, 1, 16), datos).sala
