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
# Pasado este tiempo no se empieza otra semana (cada una puede tardar 6 min y el workflow se corta a los 25):
# lo demás queda en cola para la pasada siguiente, que la lanzan el cron o el reloj de la app.
PRESUPUESTO_SEGUNDOS = 14 * 60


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


def _semana(bd: Bd, centro: str, lunes: date) -> tuple[str, dict]:
    """(estado, resumen) de la semana; ('', {}) si aún no existe."""
    f = bd.ejecutar("SELECT estado, resumen FROM horario_semanas WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?",
                    (centro, lunes.isoformat()))
    return (f[0]["estado"], json.loads(f[0]["resumen"] or "{}")) if f else ("", {})


def _generar(bd: Bd, centro: str, lunes: date, avisar, dotacion_json, limite_segundos: float) -> bool:
    estado, anterior = _semana(bd, centro, lunes)
    _estado(bd, centro, lunes, "generando")
    try:
        datos = cargar_datos_bd(bd, centro, lunes, dotacion_json)
        resumen = guardar_resultado_bd(bd, centro, lunes, generar_semana(datos, limite_segundos), datos)
    except Exception as e:  # el ciclo sigue con las demás semanas; gerencia recibe el error
        fallo = {"error": f"{type(e).__name__}: {e}", "traza": traceback.format_exc()[-2000:]}
        # Si ya había horario, se queda como estaba (con su informe) y se le añade el error.
        if estado == "generada":
            _estado(bd, centro, lunes, "generada", anterior | fallo)
        else:
            _estado(bd, centro, lunes, "cerrada", fallo)
        avisar({"tipo": "error", "centro": centro, "lunes": lunes.isoformat(), "error": str(e)})
        return False
    avisar({"tipo": "horario_generado", "centro": centro, "lunes": lunes.isoformat(), "resumen": resumen})
    return True


def _atender(bd: Bd, centro: str, lunes: date, accion: str, ahora: datetime, avisar, dotacion_json,
             limite_segundos: float) -> str | None:
    """Abre o genera una semana pedida a mano. Devuelve lo hecho, o None si no se ha podido."""
    # Rehacer una semana publicada pondría turnos nuevos encima de los que el equipo ya tiene; una que ya
    # ha pasado entera no tiene sentido. La que está en marcha y sin publicar sí se puede generar (por
    # ejemplo, si falló el domingo), pero ya no se le abre plazo.
    estado, resumen = _semana(bd, centro, lunes)
    hoy = ahora.astimezone(MADRID).date()
    motivo = None
    if estado == "publicada":
        motivo = "esa semana ya está publicada: no se vuelve a hacer. Los cambios se hacen a mano"
    elif lunes + timedelta(days=6) < hoy:
        motivo = "esa semana ya ha pasado: no se vuelve a hacer"
    elif accion == "abrir" and lunes <= hoy:
        motivo = "esa semana ya ha empezado: no se le puede abrir el plazo"
    if motivo:
        avisar({"tipo": "error", "centro": centro, "lunes": lunes.isoformat(), "error": motivo})
        return None
    abre, cierra = fechas_de_plazo(lunes)
    bd.ejecutar("INSERT OR IGNORE INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, resumen,"
                " actualizado_en) VALUES (?, ?, ?, ?, 'programada', '{}', ?)",
                (centro, lunes.isoformat(), _ms(min(abre, ahora)), _ms(cierra), _ms(ahora)))
    if accion == "abrir":
        return f"abierto {lunes}" if _abrir_o_avisar(bd, centro, lunes, ahora, avisar, dotacion_json) else None
    return f"generado {lunes}" if _generar(bd, centro, lunes, avisar, dotacion_json, limite_segundos) else None


def _abrir_o_avisar(bd: Bd, centro: str, lunes: date, ahora: datetime, avisar, dotacion_json) -> bool:
    """`_abrir` sin tumbar el ciclo: el error queda en la semana (con «fase», para que no impida generar
    al cerrar el plazo) y le llega a gerencia."""
    try:
        _abrir(bd, centro, lunes, ahora, avisar, dotacion_json)
    except Exception as e:
        estado, resumen = _semana(bd, centro, lunes)
        texto = f"No se pudo abrir el plazo: {type(e).__name__}: {e}"
        _estado(bd, centro, lunes, estado, resumen | {"error": texto, "fase": "abrir", "traza": traceback.format_exc()[-2000:]})
        avisar({"tipo": "error", "centro": centro, "lunes": lunes.isoformat(), "error": texto})
        return False
    resumen = _semana(bd, centro, lunes)[1]
    if resumen.get("error"):  # ya ha salido bien: fuera el error de antes
        _estado(bd, centro, lunes, "abierta", {k: v for k, v in resumen.items() if k not in ("error", "fase", "traza")})
    return True


def ejecutar_ciclo(bd: Bd, centro: str, ahora: datetime, avisar: Callable[[dict], None], dotacion_json: Path,
                   limite_segundos: float = 180, abrir: date | None = None, generar: date | None = None,
                   reloj: Callable[[], float] = _time.monotonic) -> list[str]:
    """Hace lo que toque a esta hora. Devuelve lo hecho («abierto AAAA-MM-DD», «cerrado …», «generado …»).
    Cada semana va por separado: la que falla no para las demás. Primero lo rápido (abrir y cerrar plazos) y
    después las semanas por generar, de la más urgente a la menos, mientras quede tiempo."""
    empieza = reloj()
    hechas: list[str] = []
    _programar(bd, centro, ahora)
    pedido = lambda lunes, accion: _atender(bd, centro, lunes, accion, ahora, avisar, dotacion_json,  # noqa: E731
                                            limite_segundos)
    for lunes, accion in ((abrir, "abrir"), (generar, "generar")):
        if lunes is not None:
            hechas += [h for h in [pedido(lunes, accion)] if h]
    if generar is not None:
        return hechas

    sin_atender: list = []

    def atender_solicitud(sol: dict) -> None:
        try:
            hecho = pedido(date.fromisoformat(sol["lunes"]), "abrir" if sol["accion"] == "abrir" else "generar")
            # Se borra al terminar: si la app se cae a medias, la petición sigue para la próxima pasada.
            bd.ejecutar("DELETE FROM horario_solicitudes WHERE centro = ? AND lunes = ? AND accion = ? AND creado_en = ?",
                        (centro, sol["lunes"], sol["accion"], sol["creado_en"]))
        except Exception as e:
            print(f"petición {sol['accion']} {sol['lunes']} sin atender:", e)
            sin_atender.append(sol)
            return
        hechas.extend([hecho] if hecho else [])

    # Lo que se pidió desde la app («Abrir plazo ya», «Generar ahora») sin llave de GitHub.
    por_generar: dict[str, dict | None] = {}  # lunes → petición pendiente, o None si le toca sola
    for sol in bd.ejecutar("SELECT * FROM horario_solicitudes WHERE centro = ? ORDER BY creado_en", (centro,)):
        if sol["accion"] == "abrir":
            atender_solicitud(sol)
        else:
            por_generar[sol["lunes"]] = sol

    for f in bd.ejecutar("SELECT * FROM horario_semanas WHERE centro = ? ORDER BY lunes", (centro,)):
        try:
            lunes = date.fromisoformat(f["lunes"])
            estado = f["estado"]
            resumen = json.loads(f["resumen"] or "{}")
            if estado == "programada" and _ms(ahora) >= f["abre_en"] and not resumen.get("error"):
                if _abrir_o_avisar(bd, centro, lunes, ahora, avisar, dotacion_json):
                    hechas.append(f"abierto {lunes}")
                continue
            if estado == "abierta" and _ms(ahora) >= f["cierra_en"]:
                _estado(bd, centro, lunes, "cerrada")
                hechas.append(f"cerrado {lunes}")
                estado = "cerrada"
            # «generando» al empezar una pasada es una que se cortó (nunca hay dos a la vez): se repite.
            if estado == "generando" or (estado == "cerrada" and (not resumen.get("error") or resumen.get("fase") == "abrir")):
                por_generar.setdefault(f["lunes"], None)
        except Exception as e:  # ni siquiera se ha podido apuntar el fallo (la app no responde)
            print(f"semana {f['lunes']} sin terminar:", e)

    # Lo más urgente, lo que antes empieza; las semanas que ya han pasado, al final.
    hoy = ahora.astimezone(MADRID).date()
    ha_pasado = lambda t: (date.fromisoformat(t) + timedelta(6) < hoy, t)  # noqa: E731
    for texto in sorted(por_generar, key=ha_pasado):
        if reloj() - empieza >= PRESUPUESTO_SEGUNDOS:
            print(f"sin tiempo en esta pasada: {texto} y las siguientes quedan en cola")
            break
        if por_generar[texto] is not None:
            atender_solicitud(por_generar[texto])
            continue
        try:
            if _generar(bd, centro, date.fromisoformat(texto), avisar, dotacion_json, limite_segundos):
                hechas.append(f"generado {texto}")
        except Exception as e:
            print(f"semana {texto} sin terminar:", e)
    if sin_atender:  # con la app caída la pasada tiene que acabar en rojo (y el workflow lo intenta avisar)
        bd.ejecutar("SELECT COUNT(*) AS n FROM horario_semanas")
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
