"""Los mismos casos que tests/reglas-semana.test.mjs: el validador y api/_reglas-semana.js dicen lo mismo."""
import json
from datetime import date, timedelta
from pathlib import Path

import pytest

from esquema import crear_esquema
from horarios.bd import BdSqlite, cargar_datos_bd, cuadrante_de_bd, semana_iso
from horarios.validador import MAX_DIAS_SEGUIDOS, validar

COMUN = json.loads((Path(__file__).parent / "casos_reglas.json").read_text(encoding="utf-8"))
LUNES = date.fromisoformat(COMUN["lunes"])
CENTRO = "Corte de Manga"
# Las reglas que también se comprueban al publicar.
DE_PERSONAS = {"MAS_DE_40", "HORAS_EXCEDE", "HORAS_DE_MAS_FUERA", "TURNO_SOLAPADO", "JORNADA_MAS_9H", "AUSENCIA_TRABAJADA",
               "LIBRE_RESERVADO_TRABAJADO", "FUERA_DE_FRANJA", "DESCANSO_12H", "DIAS_SEGUIDOS", "SIN_2_DIAS_SEGUIDOS"}


def test_el_limite_de_dias_seguidos_es_el_mismo():
    assert MAX_DIAS_SEGUIDOS == COMUN["max_dias_seguidos"]


@pytest.mark.parametrize("caso", COMUN["casos"], ids=[c["nombre"] for c in COMUN["casos"]])
def test_caso(caso, tmp_path):
    b = BdSqlite(tmp_path / "c.db")
    crear_esquema(b)
    def meter(tabla, fila):
        b.ejecutar(f"INSERT INTO {tabla} ({', '.join(fila)}) VALUES ({', '.join('?' * len(fila))})", tuple(fila.values()))
    for f in caso["fichas"]:
        meter("horario_fichas", {"centro": CENTRO} | f)
    for t in caso["turnos"]:
        d = date.fromisoformat(t["fecha"])
        meter("horarios", {"centro": CENTRO, "semana": semana_iso(d - timedelta(d.weekday())), "creado_en": 0,
                           "rol_primera": "sala"} | t)
    for a in caso.get("ausencias", []):
        meter("horario_ausencias", a)
    for p in caso.get("peticiones", []):
        meter("horario_peticiones", {"centro": CENTRO, "lunes": LUNES.isoformat(), "creado_en": 0} | p)
    for x in caso.get("disponibilidad", []):
        meter("horario_disponibilidad", {"centro": CENTRO, "lunes": LUNES.isoformat(), "creado_en": 0} | x)
    for x in caso.get("pedidas", []):
        meter("horario_disponibilidad_semana", {"centro": CENTRO, "lunes": LUNES.isoformat()} | x)
    (tmp_path / "d.json").write_text(json.dumps({"plantillas": {k: {"sala": [0] * 36, "cocina": [0] * 36} for k in "LMXJVSD"},
                                                 "franjas_produccion": [5, 6]}))
    datos = cargar_datos_bd(b, CENTRO, LUNES, tmp_path / "d.json")
    obtenido = [[i.codigo, i.trabajador_id, i.fecha and i.fecha.isoformat()]
                for i in validar(cuadrante_de_bd(b, CENTRO, LUNES), datos) if i.codigo in DE_PERSONAS]
    orden = lambda x: tuple(str(v) for v in x)  # noqa: E731
    assert sorted(obtenido, key=orden) == sorted(caso["esperado"], key=orden)
