"""El generador cuenta con los turnos que se quedan (a mano o publicados), no pasa de 6 días seguidos y
avisa de todo lo que incumple. Con datos inventados."""
import json
from dataclasses import replace
from datetime import date, timedelta

import pytest
from ortools.sat.python import cp_model

from esquema import crear_esquema
from fabricas import LUNES, codigos, dotacion, perfil, semana, trabajador
from horarios import generador
from horarios.bd import BdSqlite, cargar_datos_bd, guardar_resultado_bd, semana_iso
from horarios.generador import Modelo, Resultado, generar
from horarios.modelo import Cuadrante, Historial, Peticion, Turno
from horarios.validador import validar

DIA = [LUNES + timedelta(i) for i in range(7)]
CENTRO = "Corte de Manga"


def turno(w, d, ini, fin, area="sala", extra=False):
    return Turno(w, d, ini, fin, (area,) * (fin - ini), extra)


def sala(trabajadores="ab", desde=0, hasta=16, n=1, **k):
    d = semana([trabajador(i) for i in trabajadores], dotacion(todas={"sala": perfil(desde, hasta, n)}))
    return replace(d, **k)


def con_tope(d):
    return replace(d, dotacion=replace(d.dotacion, topes={k: {"sala": (0, 36)} for k in "LMXJVSD"}))


def resolver(datos):
    r = generar(datos, 10)
    assert r.estado in ("optimo", "factible"), r.estado
    return r


def de(r, w):
    return [t for t in r.cuadrante.turnos if t.trabajador_id == w]


def test_lo_que_ya_esta_puesto_cubre_el_minimo():
    d = con_tope(sala(fijos=(turno("a", DIA[0], 0, 16),)))
    r = resolver(d)
    assert [t for t in r.cuadrante.turnos if t.fecha == DIA[0]] == []
    assert [h for h in r.cuadrante.huecos if h.fecha == DIA[0]] == []


def test_lo_puesto_cuenta_para_las_horas_de_la_semana():
    d = sala("a", fijos=tuple(turno("a", DIA[i], 0, 18) for i in range(4)))  # 36 h de 40
    r = resolver(d)
    assert sum(t.horas for t in de(r, "a")) <= 4
    assert "HORAS_EXCEDE" not in codigos(r.incidencias)


def test_descanso_de_12h_con_un_turno_puesto():
    d = sala("a", 0, 31, fijos=(turno("a", DIA[1], 0, 16),))  # martes 07:30
    r = resolver(d)
    assert all(t.fin <= 24 for t in de(r, "a") if t.fecha == DIA[0])


@pytest.mark.parametrize("fijos", [
    [turno("a", DIA[i], 0, 18) for i in range(5)],          # 45 h: pasa de su contrato
    [turno("a", DIA[i], 0, 18) for i in (0, 2, 4, 6)],      # sin dos libres seguidos
    [turno("a", DIA[0], 0, 22)],                            # 11 h en un día
    [turno("a", DIA[0], 16, 36), turno("a", DIA[1], 0, 16)],  # sin 12 h de descanso
    [turno("a", DIA[0], 0, 16), turno("b", DIA[0], 0, 16)],   # dos donde solo cabe uno
])
def test_lo_puesto_que_incumple_no_deja_la_semana_sin_horario(fijos):
    d = sala(fijos=tuple(fijos))
    d = replace(d, dotacion=replace(d.dotacion, topes={k: {"sala": (0, 36)} for k in "LMXJVSD"}))
    r = resolver(d)
    assert not {(t.trabajador_id, t.fecha) for t in r.cuadrante.turnos} & {(t.trabajador_id, t.fecha) for t in fijos}


def test_un_turno_puesto_en_medio_de_la_tarde_con_tope_no_deja_la_semana_sin_solucion():
    # Lo que queda antes y después no lo puede cubrir un solo extra (turnos seguidos de 3 h como mínimo).
    d = con_tope(sala("a", 16, 31, fijos=tuple(turno("a", DIA[i], 20, 26) for i in range(7))))
    r = resolver(d)
    assert "SIN_SOLUCION" not in codigos(r.incidencias)


def test_lo_que_incumple_lo_puesto_se_avisa():
    r = resolver(sala(fijos=tuple(turno("a", DIA[i], 0, 18) for i in range(5))))
    assert "HORAS_EXCEDE" in codigos(r.incidencias)


def test_libre_pedido_con_turno_puesto_ese_dia():
    d = sala(fijos=(turno("a", DIA[1], 0, 16),), peticiones=(Peticion("a", DIA[1], "libre"),))
    assert "LIBRE_RESERVADO_TRABAJADO" in codigos(resolver(d).incidencias)


def test_alguien_de_fuera_cubre_pero_no_se_queda_solo_ni_abre():
    d = sala(fijos=(turno("EXTRA Zoe", DIA[0], 0, 16, extra=True),))
    r = resolver(d)
    lunes = [t for t in r.cuadrante.turnos if t.fecha == DIA[0]]
    assert lunes and "EXTRA_SOLO_EN_SALA" not in codigos(r.incidencias)
    assert "EXTRA_SOLO_EN_SALA" in codigos(validar(Cuadrante(LUNES, d.fijos), d))


def test_cocinero_puesto_a_media_tarde_no_rompe_la_cocina_sin_relevo():
    d = semana([trabajador(i, areas=("cocina",)) for i in "abc"], dotacion(todas={"cocina": perfil(16, 31)}))
    d = replace(d, dotacion=replace(d.dotacion, topes={k: {"cocina": (0, 36)} for k in "LMXJVSD"},
                                    cocina_sin_relevo={k: 21 for k in "LMXJVSD"}),
                fijos=(turno("a", DIA[0], 16, 25, "cocina"),))
    r = resolver(d)
    assert [h for h in r.cuadrante.huecos if h.fecha == DIA[0]] == []


def test_sin_turnos_puestos_el_modelo_es_el_mismo():
    d = sala(peticiones=(Peticion("a", DIA[1], "libre"),))
    fuera = replace(d, fijos=(turno("a", LUNES + timedelta(7), 0, 16),), vetados=frozenset())
    assert str(Modelo(d).m.Proto()) == str(Modelo(fuera).m.Proto())


# --- 6 días seguidos como mucho ---------------------------------------------------------------
def anterior(w, n):
    """Trabajó los n últimos días de la semana anterior."""
    return Historial(turnos_semana_anterior=tuple(turno(w, LUNES - timedelta(i), 0, 16) for i in range(1, n + 1)))


def test_no_mas_de_6_dias_seguidos_contando_la_semana_anterior():
    d = sala("a", historial=anterior("a", 5))
    dias = {t.fecha for t in de(resolver(d), "a")}
    assert not {DIA[0], DIA[1]} <= dias and dias


def test_6_dias_seguidos_con_lo_puesto_a_mano():
    d = sala(historial=anterior("a", 5), fijos=(turno("a", DIA[1], 0, 16),))
    r = resolver(d)
    assert DIA[0] not in {t.fecha for t in de(r, "a")}
    d2 = sala(historial=anterior("a", 6), fijos=(turno("a", DIA[0], 0, 16),))
    assert "DIAS_SEGUIDOS" in codigos(resolver(d2).incidencias)


def test_el_validador_cuenta_los_dias_seguidos():
    d = sala("a", historial=anterior("a", 5))
    c = lambda n: Cuadrante(LUNES, tuple(turno("a", DIA[i], 0, 16) for i in range(n)))  # noqa: E731
    assert "DIAS_SEGUIDOS" not in codigos(validar(c(1), d))
    assert [(i.codigo, i.fecha) for i in validar(c(3), d) if i.codigo == "DIAS_SEGUIDOS"] == [("DIAS_SEGUIDOS", DIA[1])]


def test_descanso_con_el_lunes_siguiente_y_turnos_solapados():
    siguiente = Historial(turnos_semana_siguiente=(turno("a", LUNES + timedelta(7), 0, 16),))
    d = sala("a", 0, 31, historial=siguiente)
    mal = validar(Cuadrante(LUNES, (turno("a", DIA[6], 20, 31),)), d)
    assert "DESCANSO_12H" in codigos(mal)
    assert all(t.fin <= 24 for t in de(resolver(d), "a") if t.fecha == DIA[6])
    dobles = Cuadrante(LUNES, (turno("a", DIA[0], 0, 10), turno("a", DIA[0], 8, 16)))
    assert "TURNO_SOLAPADO" in codigos(validar(dobles, d))


# --- el segundo intento avisa de todo ----------------------------------------------------------
def test_al_relajar_las_horas_se_avisa_de_todo(monkeypatch):
    original = Modelo.resolver

    def falla_el_primero(self, limite):
        if not self.horas_blandas:
            return None, cp_model.UNKNOWN
        return original(self, limite)

    monkeypatch.setattr(generador.Modelo, "resolver", falla_el_primero)
    d = semana([trabajador(i, puede_abrir=False) for i in "ab"], dotacion(todas={"sala": perfil(0, 16)}))
    r = generar(d, 10)
    assert r.estado == "horas_relajadas" and "APERTURA_SIN_PERMISO" in codigos(r.incidencias)


# --- contra la base ------------------------------------------------------------------------------
@pytest.fixture
def base(tmp_path):
    b = BdSqlite(tmp_path / "f.db")
    crear_esquema(b)
    for n, areas in (("Ana", "sala"), ("Berta", "cocina")):
        b.ejecutar("INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES (?,?,?,40)",
                   (n, CENTRO, areas))
    return b


@pytest.fixture
def dot(tmp_path):
    ruta = tmp_path / "dot.json"
    ruta.write_text(json.dumps({"plantillas": {k: {"sala": list(perfil(0, 16)), "cocina": [0] * 36} for k in "LMXJVSD"},
                                "franjas_produccion": [5, 6]}))
    return ruta


def poner(b, empleado, fecha, entrada, salida, estado="pendiente", notas="", rol="sala"):
    b.ejecutar("INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en,"
               " notas, rol_primera) VALUES (?,?,?,?,?,?,?,0,?,?)",
               (empleado, CENTRO, fecha.isoformat(), entrada, salida,
                semana_iso(fecha - timedelta(fecha.weekday())), estado, notas, rol))


def test_se_cargan_los_turnos_que_se_quedan(base, dot):
    poner(base, "Ana", DIA[0], "08:10", "15:20")                       # a mano, fuera de la media hora
    poner(base, "Berta", DIA[1], "12:00", "16:00", "validado", "auto", rol="")
    poner(base, "Zoe de fuera", DIA[2], "16:00", "20:00")
    poner(base, "Ana", DIA[3], "08:00", "12:00", notas="auto")         # borrador: se rehace
    poner(base, "Ana", DIA[4], "08:00", "12:00", "rechazado", "auto")  # propuesta rechazada
    poner(base, "Ana", DIA[5], "08:00", "12:00", "rechazado")          # puesto a mano y rechazado
    poner(base, "Ana", LUNES + timedelta(7), "08:00", "12:00", "validado")
    d = cargar_datos_bd(base, CENTRO, LUNES, dot)
    assert [(t.trabajador_id, t.fecha, t.inicio, t.fin, t.areas[0], t.extra) for t in d.fijos] == [
        ("Ana", DIA[0], 1, 16, "sala", False), ("Berta", DIA[1], 9, 17, "cocina", False),
        ("Zoe de fuera", DIA[2], 17, 25, "sala", True)]
    assert d.vetados == {("Ana", DIA[5])}
    assert [t.fecha for t in d.historial.turnos_semana_siguiente] == [LUNES + timedelta(7)]
    r = generar(d, 10)
    assert ("Ana", DIA[5]) not in {(t.trabajador_id, t.fecha) for t in r.cuadrante.turnos}
    resumen = guardar_resultado_bd(base, CENTRO, LUNES, r, d)
    fila = base.ejecutar("SELECT hora_entrada, hora_salida FROM horarios WHERE notas = '' AND fecha = ?", (DIA[0].isoformat(),))
    assert (fila[0]["hora_entrada"], fila[0]["hora_salida"]) == ("08:10", "15:20")  # no se toca
    assert base.ejecutar("SELECT COUNT(*) AS n FROM horarios WHERE estado = 'rechazado' AND notas = 'auto'")[0]["n"] == 0
    assert any(c.startswith("Ana") for c in resumen["conflictos"])
