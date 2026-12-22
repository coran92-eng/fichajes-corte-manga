"""La pasada atiende primero lo más urgente y no empieza semanas nuevas cuando se le acaba el tiempo."""
from datetime import date, timedelta

from horarios import ciclo
from horarios.modelo import Turno

from test_revision_ciclo import AHORA, LUNES, base, dot, fila, pasar, semana_en_bd, uno  # noqa: F401  (fixtures)

L2, L3 = LUNES + timedelta(7), LUNES + timedelta(14)


def reloj_de(minutos_por_semana, monkeypatch):
    """Un reloj que solo avanza al generar; devuelve (reloj, semanas generadas en orden)."""
    ahora, hechas = [0.0], []

    def generar(datos, segundos):
        hechas.append(datos.lunes)
        ahora[0] += 60 * minutos_por_semana
        return uno(Turno("a", datos.lunes, 0, 16, ("sala",) * 16))

    monkeypatch.setattr(ciclo, "generar_semana", generar)
    return (lambda: ahora[0]), hechas


def pedir(b, lunes, accion="generar", creado=1):
    b.ejecutar("INSERT INTO horario_solicitudes (centro, lunes, accion, creado_en) VALUES ('Corte de Manga',?,?,?)",
               (lunes.isoformat(), accion, creado))


def test_primero_la_semana_mas_cercana(base, dot, monkeypatch):  # noqa: F811
    reloj, hechas = reloj_de(1, monkeypatch)
    semana_en_bd(base, L2, "cerrada")
    semana_en_bd(base, LUNES - timedelta(35), "cerrada")  # ya pasada: la última
    pedir(base, L3)                                       # pedida desde la app, pero es la más lejana
    semana_en_bd(base, LUNES, "cerrada")
    pasar(base, dot, reloj=reloj)
    assert hechas == [LUNES, L2, L3, LUNES - timedelta(35)]


def test_sin_tiempo_lo_demas_se_queda_en_cola(base, dot, monkeypatch):  # noqa: F811
    reloj, hechas = reloj_de(8, monkeypatch)
    semana_en_bd(base, LUNES, "cerrada")
    semana_en_bd(base, L2, "cerrada")
    pedir(base, L3)
    pasar(base, dot, reloj=reloj)
    assert hechas == [LUNES, L2]
    assert base.ejecutar("SELECT lunes FROM horario_solicitudes") == [{"lunes": L3.isoformat()}]
    pasar(base, dot, reloj=reloj)  # la pasada siguiente empieza de cero
    assert hechas == [LUNES, L2, L3] and base.ejecutar("SELECT * FROM horario_solicitudes") == []


def test_una_semana_pedida_y_cerrada_se_genera_una_vez(base, dot, monkeypatch):  # noqa: F811
    reloj, hechas = reloj_de(1, monkeypatch)
    semana_en_bd(base, LUNES, "cerrada")
    pedir(base, LUNES)
    assert pasar(base, dot, reloj=reloj) == [f"generado {LUNES}"] and hechas == [LUNES]
    assert fila(base)[0] == "generada"
