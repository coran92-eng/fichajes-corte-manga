"""El ciclo de cada semana (lo lanza GitHub Actions cada hora, o la app a demanda).

Semana del lunes S (decidido con Coran, P1):
- el plazo de peticiones abre el lunes S − 4 semanas a las 10:00 (hora de Madrid);
- cierra el domingo siguiente a las 23:59;
- al cerrar se genera, y el horario queda «pendiente» para que se valide en la app.
"""
from __future__ import annotations

import json
import time as _time
import traceback
import urllib.request
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Callable
from zoneinfo import ZoneInfo

from .bd import Bd, cargar_datos_bd, guardar_resultado_bd
from .generador import generar as generar_semana
from .plazas import plazas_libranza

MADRID = ZoneInfo("Europe/Madrid")
SEMANAS_VISTA = 10          # cuántas semanas por delante se programan
PLAZO_MINIMO = timedelta(days=2)  # una semana abierta tarde a mano tiene al menos 2 días de plazo


def fechas_de_plazo(lunes: date) -> tuple[datetime, datetime]:
    abre = datetime.combine(lunes - timedelta(28), time(10, 0), MADRID)
    cierra = datetime.combine(lunes - timedelta(22), time(23, 59, 59), MADRID)
    return abre, cierra


def _ms(dt: datetime) -> int:
    return int(dt.timestamp() * 1000)


def _lunes_de(dt: datetime) -> date:
    d = dt.astimezone(MADRID).date()
    return d - timedelta(d.weekday())


def _estado(bd: Bd, centro: str, lunes: date, estado: str, resumen: dict | None = None) -> None:
    if resumen is None:
        bd.ejecutar("UPDATE horario_semanas SET estado = ?, actualizado_en = ? WHERE centro = ? AND lunes = ?",
                    (estado, int(_time.time() * 1000), centro, lunes.isoformat()))
    else:
        bd.ejecutar("UPDATE horario_semanas SET estado = ?, resumen = ?, actualizado_en = ? WHERE centro = ? AND lunes = ?",
                    (estado, json.dumps(resumen, ensure_ascii=False), int(_time.time() * 1000), centro, lunes.isoformat()))


def _programar(bd: Bd, centro: str, ahora: datetime) -> None:
    """Crea las semanas que vienen si faltan, solo si su plazo aún no ha empezado."""
    base = _lunes_de(ahora)
    for i in range(SEMANAS_VISTA + 5):
        lunes = base + timedelta(7 * i)
        abre, cierra = fechas_de_plazo(lunes)
        if abre > ahora:
            bd.ejecutar("INSERT OR IGNORE INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, resumen,"
                        " actualizado_en) VALUES (?, ?, ?, ?, 'programada', '{}', ?)",
                        (centro, lunes.isoformat(), _ms(abre), _ms(cierra), _ms(ahora)))


def _abrir(bd: Bd, centro: str, lunes: date, ahora: datetime, avisar, dotacion_json) -> None:
    datos = cargar_datos_bd(bd, centro, lunes, dotacion_json)
    plazas = plazas_libranza(datos)
    sentencias = [("DELETE FROM horario_plazas WHERE centro = ? AND fecha BETWEEN ? AND ?",
                   (centro, lunes.isoformat(), (lunes + timedelta(6)).isoformat()))]
    for fecha, por_area in plazas.items():
        for area, n in por_area.items():
            sentencias.append(("INSERT INTO horario_plazas (centro, fecha, area, plazas) VALUES (?, ?, ?, ?)",
                               (centro, fecha.isoformat(), area, int(n))))
    bd.lote(sentencias)
    fila = bd.ejecutar("SELECT cierra_en FROM horario_semanas WHERE centro = ? AND lunes = ?", (centro, lunes.isoformat()))
    cierra = max(fila[0]["cierra_en"], _ms(ahora + PLAZO_MINIMO))
    bd.ejecutar("UPDATE horario_semanas SET estado = 'abierta', abre_en = MIN(abre_en, ?), cierra_en = ?, actualizado_en = ?"
                " WHERE centro = ? AND lunes = ?", (_ms(ahora), cierra, _ms(ahora), centro, lunes.isoformat()))
    avisar({"tipo": "plazo_abierto", "centro": centro, "lunes": lunes.isoformat(), "cierra_en": cierra})


def _generar(bd: Bd, centro: str, lunes: date, avisar, dotacion_json, limite_segundos: float) -> bool:
    _estado(bd, centro, lunes, "generando")
    try:
        datos = cargar_datos_bd(bd, centro, lunes, dotacion_json)
        resumen = guardar_resultado_bd(bd, centro, lunes, generar_semana(datos, limite_segundos), datos)
    except Exception as e:  # el ciclo sigue con las demás semanas; gerencia recibe el error
        _estado(bd, centro, lunes, "cerrada", {"error": f"{type(e).__name__}: {e}", "traza": traceback.format_exc()[-2000:]})
        avisar({"tipo": "error", "centro": centro, "lunes": lunes.isoformat(), "error": str(e)})
        return False
    avisar({"tipo": "horario_generado", "centro": centro, "lunes": lunes.isoformat(), "resumen": resumen})
    return True


def ejecutar_ciclo(bd: Bd, centro: str, ahora: datetime, avisar: Callable[[dict], None], dotacion_json: Path,
                   limite_segundos: float = 180, abrir: date | None = None, generar: date | None = None) -> list[str]:
    """Hace lo que toque a esta hora. Devuelve lo hecho («abierto AAAA-MM-DD», «cerrado …», «generado …»)."""
    hechas: list[str] = []
    _programar(bd, centro, ahora)
    for lunes in (abrir, generar):
        if lunes is not None:
            abre, cierra = fechas_de_plazo(lunes)
            bd.ejecutar("INSERT OR IGNORE INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, resumen,"
                        " actualizado_en) VALUES (?, ?, ?, ?, 'programada', '{}', ?)",
                        (centro, lunes.isoformat(), _ms(min(abre, ahora)), _ms(cierra), _ms(ahora)))
    if abrir is not None:
        _abrir(bd, centro, abrir, ahora, avisar, dotacion_json)
        hechas.append(f"abierto {abrir}")
    if generar is not None:
        if _generar(bd, centro, generar, avisar, dotacion_json, limite_segundos):
            hechas.append(f"generado {generar}")
        return hechas

    # Lo que se pidió desde la app («Abrir plazo ya», «Generar ahora») sin llave de GitHub.
    for sol in bd.ejecutar("SELECT * FROM horario_solicitudes WHERE centro = ? ORDER BY creado_en", (centro,)):
        lunes = date.fromisoformat(sol["lunes"])
        bd.ejecutar("DELETE FROM horario_solicitudes WHERE centro = ? AND lunes = ? AND accion = ?",
                    (centro, sol["lunes"], sol["accion"]))
        hechas += ejecutar_ciclo(bd, centro, ahora, avisar, dotacion_json, limite_segundos,
                                 **{("abrir" if sol["accion"] == "abrir" else "generar"): lunes})

    filas = bd.ejecutar("SELECT * FROM horario_semanas WHERE centro = ? ORDER BY lunes", (centro,))
    for f in filas:
        lunes = date.fromisoformat(f["lunes"])
        estado = f["estado"]
        if estado == "programada" and _ms(ahora) >= f["abre_en"] and lunes != abrir:
            _abrir(bd, centro, lunes, ahora, avisar, dotacion_json)
            hechas.append(f"abierto {lunes}")
            continue
        if estado == "abierta" and _ms(ahora) >= f["cierra_en"]:
            _estado(bd, centro, lunes, "cerrada")
            hechas.append(f"cerrado {lunes}")
            estado = "cerrada"
        if estado == "cerrada" and not json.loads(f["resumen"] or "{}").get("error"):
            if _generar(bd, centro, lunes, avisar, dotacion_json, limite_segundos):
                hechas.append(f"generado {lunes}")
    return hechas


def avisador_http(app_url: str | None, clave: str | None, token=None) -> Callable[[dict], None]:
    """Manda cada aviso a la app (`/api/horarios?modulo=avisos`), con el token de GitHub o la clave
    MOTOR_SECRET; sin APP_URL solo lo escribe."""
    def avisar(aviso: dict) -> None:
        print("aviso:", json.dumps(aviso, ensure_ascii=False)[:500])
        if not app_url:
            return
        cab = {"Content-Type": "application/json", "x-motor-clave": clave or ""}
        if token is not None:
            cab["Authorization"] = f"Bearer {token()}"
        req = urllib.request.Request(
            app_url.rstrip("/") + "/api/horarios?modulo=avisos", data=json.dumps(aviso).encode(), method="POST",
            headers=cab)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                r.read()
        except Exception as e:  # un aviso que falla no para el ciclo
            print("aviso no enviado:", e)
    return avisar
