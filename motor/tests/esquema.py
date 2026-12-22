"""Esquema de pruebas: el de la app (api/_horarios-esquema.js) más las tablas `empleados` y `horarios`
tal como las deja la app después de sus migraciones."""
from __future__ import annotations

import re
from pathlib import Path

ESQUEMA_JS = Path(__file__).resolve().parents[2] / "api" / "_horarios-esquema.js"

TABLAS_APP = [
    """CREATE TABLE IF NOT EXISTS empleados (
        id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT NOT NULL, centro TEXT NOT NULL DEFAULT '',
        rol TEXT NOT NULL DEFAULT '', pin_hash TEXT NOT NULL DEFAULT '',
        telegram_chat_id TEXT NOT NULL DEFAULT '', horario_habitual TEXT NOT NULL DEFAULT '')""",
    """CREATE TABLE IF NOT EXISTS horarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, centro TEXT NOT NULL DEFAULT '',
        fecha TEXT NOT NULL, hora_entrada TEXT NOT NULL, hora_salida TEXT NOT NULL, semana TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'pendiente', creado_en INTEGER NOT NULL, notas TEXT NOT NULL DEFAULT '',
        rol_primera TEXT NOT NULL DEFAULT '', hora_cambio TEXT NOT NULL DEFAULT '',
        rol_segunda TEXT NOT NULL DEFAULT '', hora_descanso TEXT NOT NULL DEFAULT '')""",
]


def ddl_horarios() -> list[str]:
    return re.findall(r"`(CREATE [^`]+)`", ESQUEMA_JS.read_text(encoding="utf-8"))


def crear_esquema(bd) -> None:
    for sql in TABLAS_APP + ddl_horarios():
        bd.ejecutar(sql)


def empleados() -> list[str]:
    from conftest import GENTE, HAY_DATOS_REALES
    return list(GENTE.values()) + (["Victor", "Cyrus"] if HAY_DATOS_REALES else ["Epsilon"])


def bd_sembrada(ruta, centro: str = "Corte de Manga"):
    """Base sqlite con el esquema, los empleados como los tiene la app y la plantilla sembrada."""
    from conftest import DATOS
    from horarios.bd import BdSqlite, sembrar
    b = BdSqlite(ruta)
    crear_esquema(b)
    from conftest import GENTE
    for n in empleados():
        # Uno con un espacio de más, como a veces lo escribe la app.
        b.ejecutar("INSERT INTO empleados (nombre, centro) VALUES (?, ?)", (n + (" " if n == GENTE["apertura_b"] else ""), centro))
    sembrar(bd=b, carpeta=DATOS, centro=centro)
    return b
