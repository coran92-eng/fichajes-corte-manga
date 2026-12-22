"""Hallazgos de la revisión de guardar y del ciclo. Con datos inventados: corren también en GitHub."""
import json
from datetime import date, datetime, timedelta

import pytest

from esquema import crear_esquema
from horarios import ciclo
from horarios.bd import BdSqlite, cargar_datos_bd, cuadrante_de_bd, guardar_resultado_bd, semana_iso
from horarios.ciclo import MADRID, ejecutar_ciclo
from horarios.generador import Resultado, generar
from horarios.modelo import Cuadrante, Hueco, Turno
from horarios.validador import validar

CENTRO = "Corte de Manga"
LUNES = date(2027, 1, 11)
OTRO_LUNES = date(2027, 1, 18)
AHORA = datetime(2026, 12, 22, 12, 0, tzinfo=MADRID)


@pytest.fixture
def base(tmp_path):
    b = BdSqlite(tmp_path / "r.db")
    crear_esquema(b)
    for n in "abcd":
        b.ejecutar("INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES (?,?,'sala',40)",
                   (n, CENTRO))
    return b


@pytest.fixture
def dot(tmp_path):
    sala = [1] * 36
    ruta = tmp_path / "dotacion.json"
    ruta.write_text(json.dumps({"plantillas": {k: {"sala": sala, "cocina": [0] * 36} for k in "LMXJVSD"},
                                "franjas_produccion": [5, 6], "extras": {"areas": ["sala"], "desde": "15:30"}}))
    return ruta


def poner(b, empleado, fecha, entrada, salida, estado="pendiente", notas=""):
    b.ejecutar("INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en,"
               " notas, rol_primera) VALUES (?,?,?,?,?,?,?,0,?,'sala')",
               (empleado, CENTRO, fecha.isoformat(), entrada, salida,
                semana_iso(fecha - timedelta(fecha.weekday())), estado, notas))


def semana_en_bd(b, lunes, estado, resumen="{}"):
    b.ejecutar("INSERT OR REPLACE INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, resumen, actualizado_en)"
               " VALUES (?,?,0,0,?,?,0)", (CENTRO, lunes.isoformat(), estado, resumen))


def fila(b, lunes=LUNES):
    f = b.ejecutar("SELECT * FROM horario_semanas WHERE lunes = ?", (lunes.isoformat(),))
    return (f[0]["estado"], json.loads(f[0]["resumen"])) if f else None


def turnos(b):
    return b.ejecutar("SELECT empleado, fecha, hora_entrada, hora_salida, estado, notas FROM horarios ORDER BY fecha, empleado")


def uno(*t, huecos=()):
    return Resultado(Cuadrante(LUNES, tuple(t), tuple(huecos)), [], "optimo", 0.1)


def pasar(b, dot, ahora=AHORA, avisos=None, **k):
    return ejecutar_ciclo(b, CENTRO, ahora, (avisos if avisos is not None else []).append, dot, 1, **k)


def sin_solver(monkeypatch):
    monkeypatch.setattr(ciclo, "generar_semana", lambda d, s: uno(Turno("a", d.lunes, 0, 16, ("sala",) * 16)))


# 1 — el descanso desde la semana anterior cuenta aunque esa semana siga sin publicar
def test_historial_incluye_la_semana_anterior_pendiente(base, dot):
    domingo = LUNES - timedelta(1)
    poner(base, "a", domingo, "16:30", "01:30", notas="auto")
    poner(base, "b", domingo, "16:30", "01:30", estado="rechazado")
    poner(base, "c", domingo - timedelta(7), "16:30", "01:30", notas="auto")  # borrador más antiguo: no cuenta
    d = cargar_datos_bd(base, CENTRO, LUNES, dot)
    assert [(t.trabajador_id, t.fecha) for t in d.historial.turnos_semana_anterior] == [("a", domingo)]
    assert d.historial.fines_trabajados == {"a": 1}


# 2 — sin solución no se toca lo que había
def test_sin_solucion_no_guarda_nada(base, dot):
    poner(base, "a", LUNES, "07:30", "15:30", notas="auto")
    semana_en_bd(base, LUNES, "generada", '{"horas": {"a": 8}}')
    d = cargar_datos_bd(base, CENTRO, LUNES, dot)
    r = generar(d, limite_segundos=0.001)
    assert "SIN_SOLUCION" in [i.codigo for i in r.incidencias]
    antes = turnos(base), fila(base)
    with pytest.raises(Exception, match="no se ha cambiado nada"):
        guardar_resultado_bd(base, CENTRO, LUNES, r, d)
    assert (turnos(base), fila(base)) == antes


def test_sin_solucion_la_semana_generada_sigue_y_se_avisa(base, dot, monkeypatch):
    poner(base, "a", LUNES, "07:30", "15:30", notas="auto")
    semana_en_bd(base, LUNES, "generada", '{"horas": {"a": 8}}')
    monkeypatch.setattr(ciclo, "generar_semana", lambda d, s: generar(d, limite_segundos=0.001))
    antes, avisos = turnos(base), []
    assert pasar(base, dot, avisos=avisos, generar=LUNES) == []
    estado, resumen = fila(base)
    assert turnos(base) == antes and estado == "generada"
    assert resumen["horas"] == {"a": 8} and "no se ha cambiado nada" in resumen["error"]
    assert [a["tipo"] for a in avisos] == ["error"]


# 3 — las reglas se comprueban sobre la semana entera tal como queda guardada
def test_incidencias_cuentan_los_turnos_puestos_a_mano(base, dot):
    for i in range(3):
        poner(base, "a", LUNES + timedelta(i), "16:30", "01:30")
    d = cargar_datos_bd(base, CENTRO, LUNES, dot)
    nuevos = [Turno("a", LUNES + timedelta(i), 0, 16, ("sala",) * 16) for i in (3, 4, 5, 6)]
    resumen = guardar_resultado_bd(base, CENTRO, LUNES, uno(*nuevos), d)
    codigos = {(i["codigo"], i["empleado"]) for i in resumen["incidencias"]}
    assert ("MAS_DE_40", "a") in codigos and ("SIN_2_DIAS_SEGUIDOS", "a") in codigos
    assert resumen["horas"]["a"] == 59
    assert len(resumen["incidencias"]) == len(validar(cuadrante_de_bd(base, CENTRO, LUNES), d))
    assert fila(base)[1]["incidencias"] == resumen["incidencias"]


def test_un_turno_rechazado_no_cuenta(base, dot):
    poner(base, "a", LUNES, "07:30", "16:30", estado="rechazado")
    d = cargar_datos_bd(base, CENTRO, LUNES, dot)
    resumen = guardar_resultado_bd(base, CENTRO, LUNES, uno(), d)
    assert resumen["horas"] == {}


# 4 — ni las semanas publicadas ni las pasadas se vuelven a hacer
@pytest.mark.parametrize("accion", ["generar", "abrir"])
def test_una_semana_publicada_no_se_toca(base, dot, monkeypatch, accion):
    sin_solver(monkeypatch)
    poner(base, "b", LUNES, "07:30", "15:30", estado="validado")
    semana_en_bd(base, LUNES, "publicada")
    antes, avisos = turnos(base), []
    base.ejecutar("INSERT INTO horario_solicitudes VALUES (?,?,?,1)", (CENTRO, LUNES.isoformat(), accion))
    assert pasar(base, dot, avisos=avisos) == []
    assert pasar(base, dot, avisos=avisos, **{accion: LUNES}) == []
    assert fila(base)[0] == "publicada" and turnos(base) == antes
    assert [a["tipo"] for a in avisos] == ["error", "error"] and "publicada" in avisos[0]["error"]
    assert base.ejecutar("SELECT * FROM horario_solicitudes") == []


def test_una_semana_pasada_no_se_genera(base, dot, monkeypatch):
    sin_solver(monkeypatch)
    avisos = []
    pasada = date(2026, 12, 14)
    assert pasar(base, dot, avisos=avisos, generar=pasada) == []
    assert fila(base, pasada) is None and turnos(base) == []
    assert [a["tipo"] for a in avisos] == ["error"]


def test_una_semana_generada_sin_publicar_se_puede_volver_a_generar(base, dot, monkeypatch):
    sin_solver(monkeypatch)
    semana_en_bd(base, LUNES, "generada")
    assert pasar(base, dot, generar=LUNES) == [f"generado {LUNES}"]
    assert fila(base)[0] == "generada" and len(turnos(base)) == 1


# 5 — un turno a mano que empieza antes de las 07:30 cuenta desde las 07:30
def test_turno_a_mano_antes_de_las_siete_y_media(base, dot):
    poner(base, "a", LUNES, "07:00", "15:00")
    poner(base, "b", LUNES, "17:00", "02:00")
    poner(base, "c", LUNES, "05:00", "07:00")  # entero fuera de la rejilla: como antes, no cuenta
    poner(base, "d", LUNES, "00:30", "01:30")  # de madrugada, dentro de la rejilla
    c = cuadrante_de_bd(base, CENTRO, LUNES)
    assert sorted((t.trabajador_id, t.inicio, t.fin) for t in c.turnos) == [("a", 0, 15), ("b", 19, 36), ("d", 34, 36)]


# 6 — una semana que falla no para las demás ni pierde la petición sin avisar
def estropear(b):
    b.ejecutar("UPDATE horario_fichas SET turno_fijo = '10:00' WHERE empleado = 'a'")


def test_peticion_de_abrir_que_falla_avisa_y_no_para_las_demas(base, dot):
    estropear(base)
    for i, lunes in enumerate((LUNES, OTRO_LUNES)):
        semana_en_bd(base, lunes, "programada")
        base.ejecutar("INSERT INTO horario_solicitudes VALUES (?,?,'abrir',?)", (CENTRO, lunes.isoformat(), i))
    avisos = []
    assert pasar(base, dot, avisos=avisos) == []
    assert [(a["tipo"], a["lunes"]) for a in avisos] == [("error", LUNES.isoformat()), ("error", OTRO_LUNES.isoformat())]
    for lunes in (LUNES, OTRO_LUNES):
        estado, resumen = fila(base, lunes)
        assert estado == "programada" and "abrir el plazo" in resumen["error"]
    assert base.ejecutar("SELECT * FROM horario_solicitudes") == []
    assert pasar(base, dot, avisos=avisos) == [] and len(avisos) == 2  # no se repite cada pasada
    # Arreglada la ficha, «Abrir plazo ya» funciona y el error desaparece.
    base.ejecutar("UPDATE horario_fichas SET turno_fijo = ''")
    assert pasar(base, dot, abrir=LUNES)[0] == f"abierto {LUNES}"
    assert fila(base) == ("abierta", {})


def test_un_fallo_al_abrir_no_impide_generar_al_cerrar(base, dot, monkeypatch):
    sin_solver(monkeypatch)
    semana_en_bd(base, LUNES, "abierta", '{"error": "No se pudo abrir el plazo: x", "fase": "abrir"}')
    assert pasar(base, dot) == [f"cerrado {LUNES}", f"generado {LUNES}"]


class Caida:
    """La app deja de responder al leer las fichas y ya no vuelve en toda la pasada."""

    def __init__(self, b):
        self.b, self.caida = b, False

    def ejecutar(self, sql, args=()):
        self.caida = self.caida or "FROM horario_fichas WHERE activo" in sql
        if self.caida:
            raise RuntimeError("La app ha dicho 503")
        return self.b.ejecutar(sql, args)

    def lote(self, sentencias):
        return self.b.lote(sentencias)


def test_una_semana_colgada_en_generando_se_recupera(base, dot, monkeypatch):
    sin_solver(monkeypatch)
    semana_en_bd(base, LUNES, "cerrada")
    pasar(Caida(base), dot)
    assert fila(base)[0] == "generando"  # sin app no hay forma de apuntar nada
    assert pasar(base, dot) == [f"generado {LUNES}"]
    assert fila(base)[0] == "generada"


def test_la_peticion_se_conserva_si_no_se_puede_ni_apuntar_el_fallo(base, dot):
    semana_en_bd(base, LUNES, "programada")
    base.ejecutar("INSERT INTO horario_solicitudes VALUES (?,?,'generar',1)", (CENTRO, LUNES.isoformat()))
    with pytest.raises(RuntimeError, match="503"):  # con la app caída la pasada acaba en rojo
        pasar(Caida(base), dot)
    assert len(base.ejecutar("SELECT * FROM horario_solicitudes")) == 1


def test_la_semana_en_marcha_sin_publicar_si_se_puede_generar(base, dot, monkeypatch):
    # AHORA es martes 22 dic: la semana del 21 ya ha empezado, pero si no está publicada gerencia aún
    # puede necesitar generarla (por ejemplo, si falló el domingo).
    sin_solver(monkeypatch)
    en_marcha = date(2026, 12, 21)
    assert pasar(base, dot, generar=en_marcha) == [f"generado {en_marcha}"]
