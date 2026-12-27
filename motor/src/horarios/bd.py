"""El motor contra la base de datos de Fichajes (Turso en producción, sqlite en pruebas).

Tablas: las de `api/_horarios-esquema.js` más `empleados` y `horarios`, que son de la app.
El empleado se identifica por su nombre tal como está en `empleados.nombre`.
Reglas de convivencia con la app:
- Las filas que escribe el motor van a `horarios` como `pendiente` con `notas = 'auto'`.
- Nunca se borra ni se cambia una fila `validado` ni una `pendiente` hecha a mano.
- Donde ya hay una fila a mano para esa persona y ese día, el motor no añade otra.
"""
from __future__ import annotations

import json
from dataclasses import replace
import math
import sqlite3
import time as _time
import urllib.error
import urllib.request
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Protocol, Sequence

from .carga import dotacion_de_json
from .informe import informe_jornadas
from .modelo import (
    N_FRANJAS, Ausencia, Cuadrante, DatosSemana, DiaEspecial, Disponibilidad, Historial, Hueco, Peticion, Refuerzo,
    Restriccion, Trabajador, Turno, franja_a_hora,
)
from .motivos import motivos_de_horas
from .validador import MAX_SEMANA, horas_objetivo, validar


# --- conexión -------------------------------------------------------------------------------
class Bd(Protocol):
    def ejecutar(self, sql: str, args: Sequence = ()) -> list[dict]: ...

    def lote(self, sentencias: list[tuple[str, Sequence]]) -> None: ...


class BdSqlite:
    def __init__(self, ruta: str | Path) -> None:
        self.con = sqlite3.connect(str(ruta))
        self.con.row_factory = sqlite3.Row

    def ejecutar(self, sql: str, args: Sequence = ()) -> list[dict]:
        cur = self.con.execute(sql, tuple(args))
        filas = [dict(f) for f in cur.fetchall()] if cur.description else []
        self.con.commit()
        return filas

    def lote(self, sentencias: list[tuple[str, Sequence]]) -> None:
        with self.con:
            for sql, args in sentencias:
                self.con.execute(sql, tuple(args))


def _arg(v) -> dict:
    if v is None:
        return {"type": "null"}
    if isinstance(v, bool):
        return {"type": "integer", "value": str(int(v))}
    if isinstance(v, int):
        return {"type": "integer", "value": str(v)}
    if isinstance(v, float):
        return {"type": "float", "value": v}
    return {"type": "text", "value": str(v)}


def _valor(c: dict):
    t = c.get("type")
    if t == "null":
        return None
    if t == "integer":
        return int(c["value"])
    if t == "float":
        return float(c["value"])
    return c.get("value")


class BdTurso:
    """Turso por HTTP (protocolo Hrana, `/v2/pipeline`), sin dependencias."""

    def __init__(self, url: str, token: str, abrir=urllib.request.urlopen) -> None:
        self.url = url.replace("libsql://", "https://").rstrip("/") + "/v2/pipeline"
        self.token = token
        self._abrir = abrir

    def _pipeline(self, sentencias: list[tuple[str, Sequence]]) -> list[dict]:
        reqs = [{"type": "execute", "stmt": {"sql": sql, "args": [_arg(a) for a in args]}}
                for sql, args in sentencias] + [{"type": "close"}]
        peticion = urllib.request.Request(
            self.url, data=json.dumps({"requests": reqs}).encode(), method="POST",
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"})
        with self._abrir(peticion, timeout=60) as r:
            cuerpo = json.loads(r.read())
        salida = []
        for res in cuerpo["results"][:len(sentencias)]:
            if res.get("type") != "ok":
                raise RuntimeError(f"Turso: {res.get('error')}")
            salida.append(res["response"]["result"])
        return salida

    def ejecutar(self, sql: str, args: Sequence = ()) -> list[dict]:
        res = self._pipeline([(sql, args)])[0]
        nombres = [c["name"] for c in res["cols"]]
        return [{n: _valor(v) for n, v in zip(nombres, fila)} for fila in res["rows"]]

    def lote(self, sentencias: list[tuple[str, Sequence]]) -> None:
        if sentencias:
            self._pipeline([("BEGIN", ())] + list(sentencias) + [("COMMIT", ())])


class BdApp:
    """La base de datos a través de la app (`/api/horarios?modulo=motor`), con el token OIDC de GitHub
    Actions: así el motor no necesita la llave de la base. La app solo deja tocar tablas de horarios."""

    def __init__(self, app_url: str, token, abrir=urllib.request.urlopen) -> None:
        self.url = app_url.rstrip("/") + "/api/horarios?modulo=motor"
        self._token = token
        self._abrir = abrir

    def _post(self, cuerpo: dict) -> dict:
        req = urllib.request.Request(self.url, data=json.dumps(cuerpo).encode(), method="POST", headers={
            "Authorization": f"Bearer {self._token()}", "Content-Type": "application/json"})
        try:
            with self._abrir(req, timeout=60) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"La app ha dicho {e.code}: {e.read()[:300]!r}") from e

    @staticmethod
    def _sentencia(sql: str, args: Sequence) -> dict:
        return {"sql": sql, "args": list(args)}

    def ejecutar(self, sql: str, args: Sequence = ()) -> list[dict]:
        return self._post({"op": "sql", "sentencias": [self._sentencia(sql, args)]})["filas"]

    def lote(self, sentencias: list[tuple[str, Sequence]]) -> None:
        if sentencias:
            self._post({"op": "sql", "lote": True, "sentencias": [self._sentencia(s, a) for s, a in sentencias]})

    def descifrar(self, sobre: dict) -> str:
        return self._post({"op": "descifrar", "sobre": sobre})["texto"]


def token_oidc(audiencia: str = "fichajes-horarios"):
    """Token de GitHub Actions para la app (vale unos minutos; se pide de nuevo cada 4)."""
    import os
    cache = {"valor": None, "hasta": 0.0}

    def obtener() -> str:
        if cache["valor"] and _time.time() < cache["hasta"]:
            return cache["valor"]
        url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"] + "&audience=" + audiencia
        req = urllib.request.Request(url, headers={"Authorization": "bearer " + os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]})
        with urllib.request.urlopen(req, timeout=30) as r:
            cache["valor"], cache["hasta"] = json.loads(r.read())["value"], _time.time() + 240
        return cache["valor"]
    return obtener


# --- utilidades -----------------------------------------------------------------------------
def semana_iso(lunes: date) -> str:
    a, s, _ = lunes.isocalendar()
    return f"{a}-W{s:02d}"


def _norm(nombre: str) -> str:
    return " ".join(str(nombre).split()).lower()


def _hhmm(franja: int) -> str:
    return franja_a_hora(franja).strftime("%H:%M")


def _franja(hhmm: str, hacia_arriba: bool) -> int:
    """'HH:MM' → franja; si no cae en media hora exacta se redondea (inicio abajo, fin arriba)."""
    h, m = (int(x) for x in str(hhmm)[:5].split(":"))
    minutos = h * 60 + m - (7 * 60 + 30)
    if minutos < 0:
        minutos += 24 * 60
    f = (math.ceil if hacia_arriba else math.floor)(minutos / 30)
    return max(0, min(N_FRANJAS, f))


def _franja_entrada(hhmm: str) -> int:
    """Como `_franja` para una hora de entrada: quien entra antes de las 07:30 (a partir de la 01:30, cuando
    ya se ha cerrado) cuenta desde las 07:30; si no, caería al final del día y el turno se perdería."""
    h, m = (int(x) for x in str(hhmm)[:5].split(":"))
    return 0 if 90 <= h * 60 + m < 7 * 60 + 30 else _franja(hhmm, False)


def _rango(entrada: str, salida: str) -> tuple[int, int]:
    """Franjas [inicio, fin) de un turno guardado. Si acaba antes de las 07:30 sin haber pasado por la
    rejilla (05:00-07:00), queda vacío."""
    ini = _franja_entrada(entrada)
    if ini == 0 and str(entrada)[:5] < str(salida)[:5] <= "07:30":
        return 0, 0
    return ini, _franja(salida, True)


def _area(rol: str) -> str:
    return "cocina" if str(rol).strip().lower() == "cocina" else "sala"


def _fecha(s) -> date | None:
    return date.fromisoformat(s) if s else None


def _ms(dt: datetime) -> int:
    return int(dt.timestamp() * 1000)


# --- sembrar (una vez, desde los JSON del motor) --------------------------------------------
def sembrar(bd: Bd, carpeta: Path, centro: str) -> list[str]:
    """Copia plantilla, festivos, especiales y ausencias de los JSON a las tablas.

    Cada persona se guarda con el nombre exacto que tiene en `empleados`. Devuelve los nombres de
    la plantilla que no aparecen en `empleados` (se guardan igual, con el nombre del JSON).
    """
    carpeta = Path(carpeta)
    leer = lambda n, d=None: json.loads((carpeta / n).read_text(encoding="utf-8")) if (carpeta / n).exists() else d  # noqa: E731
    en_app = {_norm(r["nombre"]): r["nombre"] for r in bd.ejecutar("SELECT nombre FROM empleados")}
    faltan, nombre_de = [], {}
    sentencias = []
    for t in leer("plantilla.json")["trabajadores"]:
        nombre = en_app.get(_norm(t["nombre"]))
        if nombre is None:
            faltan.append(t["nombre"])
            nombre = t["nombre"]
        nombre_de[t["id"]] = nombre
        tp = t.get("turno_preferido")
        sentencias.append((
            "INSERT OR REPLACE INTO horario_fichas (empleado, centro, areas, horas_contrato, horas_max, produccion,"
            " puede_abrir, puede_cerrar, turno_fijo, preferencia, alta, baja, activo, actualizado_en)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?)",
            (nombre, centro, ",".join(sorted(t["areas"], key=["sala", "cocina"].index)), float(t["horas_contrato"]),
             t.get("horas_max"), int(bool(t.get("produccion"))), int(t.get("puede_abrir", True)),
             int(t.get("puede_cerrar", True)), f"{_hhmm(tp[0])}-{_hhmm(tp[1])}" if tp else "",
             {"mañana": "solo_manana", "tarde": "solo_tarde"}.get(t.get("solo") or "")
             or {"mañana": "manana", "tarde": "tarde"}.get(t.get("preferencia") or "", ""),
             t["alta"], t.get("baja") or "", int(_time.time() * 1000))))
    for f in leer("festivos.json", []):
        sentencias.append(("INSERT OR REPLACE INTO horario_festivos (fecha, nombre, modo) VALUES (?,?,?)",
                           (f["fecha"], f.get("nombre", ""), f.get("modo", "fuerte"))))
    for e in leer("especiales.json", []):
        sentencias.append(("INSERT OR REPLACE INTO horario_especiales (fecha, plantilla, refuerzos, notas)"
                           " VALUES (?,?,?,?)", (e["fecha"], e.get("plantilla") or "",
                                                 json.dumps(e.get("refuerzos", [])), e.get("motivo", ""))))
    sentencias.append(("DELETE FROM horario_ausencias", ()))
    for a in leer("ausencias.json", []):
        sentencias.append(("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES (?,?,?,?)",
                           (nombre_de.get(a["trabajador_id"], a["trabajador_id"]), a["desde"],
                            a.get("hasta") or "", a["tipo"])))
    bd.lote(sentencias)
    return faltan


def asegurar_plantilla(bd: Bd, carpeta: Path, centro: str, descifrador=None) -> str:
    """La primera vez (sin fichas en la base) siembra la plantilla: de `plantilla.json` si está, o de
    `plantilla.cifrada.json` descifrada por la app. Devuelve 'ya estaba', 'sembrada' o 'sin datos'."""
    import shutil
    import tempfile
    if bd.ejecutar("SELECT COUNT(*) AS n FROM horario_fichas")[0]["n"]:
        return "ya estaba"
    carpeta = Path(carpeta)
    if (carpeta / "plantilla.json").exists():
        sembrar(bd, carpeta, centro)
        return "sembrada"
    cifrada = carpeta / "plantilla.cifrada.json"
    if not cifrada.exists() or descifrador is None:
        return "sin datos"
    datos = json.loads(descifrador(json.loads(cifrada.read_text(encoding="utf-8"))))
    with tempfile.TemporaryDirectory() as tmp:
        for n in ("festivos.json", "especiales.json"):
            if (carpeta / n).exists():
                shutil.copy(carpeta / n, Path(tmp) / n)
        (Path(tmp) / "plantilla.json").write_text(json.dumps(datos["plantilla"], ensure_ascii=False), encoding="utf-8")
        (Path(tmp) / "ausencias.json").write_text(json.dumps(datos.get("ausencias", []), ensure_ascii=False), encoding="utf-8")
        sembrar(bd, Path(tmp), centro)
    return "sembrada"


# --- leer una semana ------------------------------------------------------------------------
def _trabajador(f: dict, centro: str, preferencias: tuple = ()) -> Trabajador:
    tp = None
    if f.get("turno_fijo"):
        a, b = f["turno_fijo"].split("-")
        tp = (_franja(a, False), _franja(b, True))
    pref = {"manana": "mañana", "tarde": "tarde"}.get(f.get("preferencia") or "")
    solo = {"solo_manana": "mañana", "solo_tarde": "tarde"}.get(f.get("preferencia") or "")
    return Trabajador(
        id=f["empleado"], nombre=f["empleado"].strip(),
        areas=frozenset(a.strip() for a in str(f["areas"]).split(",") if a.strip()),
        horas_contrato=float(f["horas_contrato"]),
        horas_max=float(f["horas_max"]) if f.get("horas_max") is not None else None,
        produccion=bool(f["produccion"]), puede_abrir=bool(f["puede_abrir"]), puede_cerrar=bool(f["puede_cerrar"]),
        preferencia=pref, turno_preferido=tp,
        alta=_fecha(f.get("alta")) or date(2000, 1, 1), baja=_fecha(f.get("baja")), local=centro,
        preferencias_dia=preferencias, solo=solo, horas_mas_max=float(f.get("horas_mas_max") or 0),
    )


def _turnos_de_filas(filas: list[dict], ids: dict[str, str], areas_de: dict[str, str] | None = None,
                     ajenos: bool = False) -> list[Turno]:
    """`areas_de`: área de quien solo tiene una, para las filas sin rol. Con `ajenos`, quien no está en
    la plantilla entra como extra en vez de perderse."""
    turnos = []
    for f in filas:
        wid = ids.get(_norm(f["empleado"]))
        extra = wid is None
        if extra and not ajenos:
            continue
        wid = wid or f["empleado"]
        ini, fin = _rango(f["hora_entrada"], f["hora_salida"])
        if fin <= ini:
            continue
        cambio = _franja_entrada(f["hora_cambio"]) if f.get("hora_cambio") and f.get("rol_segunda") else fin
        cambio = max(ini, min(fin, cambio))
        rol = lambda v: _area(v or (areas_de or {}).get(wid, ""))  # noqa: E731
        areas = tuple(rol(f.get("rol_primera")) for _ in range(ini, cambio)) + \
            tuple(rol(f.get("rol_segunda")) for _ in range(cambio, fin))
        turnos.append(Turno(wid, date.fromisoformat(f["fecha"]), ini, fin, areas, extra))
    return turnos


def _historial(bd: Bd, centro: str, lunes: date, ids: dict[str, str]) -> Historial:
    """Semana anterior (descanso de 12 h) y fines de semana y domingos de las 4 anteriores. La semana anterior
    cuenta aunque siga sin publicar: se genera con semanas de antelación y el descanso tiene que salir igual."""
    desde = lunes - timedelta(28)
    filas = bd.ejecutar(
        "SELECT empleado, fecha, hora_entrada, hora_salida, rol_primera, hora_cambio, rol_segunda FROM horarios"
        " WHERE (estado = 'validado' OR (estado = 'pendiente' AND fecha >= ?))"
        " AND LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha < ?",
        ((lunes - timedelta(7)).isoformat(), centro, desde.isoformat(), lunes.isoformat()))
    turnos = _turnos_de_filas(filas, ids)
    anterior = tuple(t for t in turnos if t.fecha >= lunes - timedelta(7))
    # El lunes siguiente, si ya está decidido (publicado o a mano; un borrador del motor se rehará).
    siguiente = tuple(_turnos_de_filas(bd.ejecutar(
        "SELECT empleado, fecha, hora_entrada, hora_salida, rol_primera, hora_cambio, rol_segunda FROM horarios"
        " WHERE (estado = 'validado' OR (estado = 'pendiente' AND notas != 'auto'))"
        " AND LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha = ?", (centro, (lunes + timedelta(7)).isoformat())), ids))
    if not turnos:
        return Historial(turnos_semana_anterior=anterior, turnos_semana_siguiente=siguiente)
    fines: dict[str, set] = {}
    domingos: dict[str, int] = {}
    for t in turnos:
        if t.fecha.weekday() >= 5:
            fines.setdefault(t.trabajador_id, set()).add(t.fecha - timedelta(t.fecha.weekday()))
        if t.fecha.weekday() == 6 and t.fecha >= lunes - timedelta(21):
            domingos[t.trabajador_id] = domingos.get(t.trabajador_id, 0) + 1
    return Historial(
        turnos_semana_anterior=anterior,
        turnos_semana_siguiente=siguiente,
        fines_trabajados={w: len(s) for w, s in fines.items()},
        domingos_libres_3_semanas={w: 3 - n for w, n in domingos.items()},
    )


def _festivo_del_centro(centros: str | None, centro: str) -> bool:
    lista = [_norm(c) for c in (centros or "").split(",") if c.strip()]
    return not lista or _norm(centro) in lista


def _restricciones(bd: Bd, centro: str, lunes: date, domingo: date, ids: dict[str, str]) -> tuple[Restriccion, ...]:
    """Restricciones de gerencia de la semana (obligatorias para el generador)."""
    try:
        filas = bd.ejecutar("SELECT * FROM horario_restricciones WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))"
                            " AND fecha BETWEEN ? AND ?", (centro, lunes.isoformat(), domingo.isoformat()))
    except (RuntimeError, sqlite3.OperationalError) as e:
        # Solo justo después de publicar: el motor ya es nuevo y la app aún no ha creado la tabla.
        if "no such table" not in str(e):
            raise
        filas = []
    return tuple(
        Restriccion(ids[_norm(r["empleado"])], date.fromisoformat(r["fecha"]), r["tipo"],
                    None if r["tipo"] == "dia" else time.fromisoformat(r["hora"]), bool(r.get("de_su_parte")))
        for r in filas
        if _norm(r["empleado"]) in ids and (r["tipo"] == "dia" or (r["tipo"] in ("desde", "antes") and r["hora"])))


def _filas_si_hay(bd: Bd, sql: str, args: Sequence) -> list[dict]:
    """Como `ejecutar`, pero sin tabla devuelve nada: justo después de publicar, el motor ya es nuevo y la
    app aún no ha creado las tablas nuevas."""
    try:
        return bd.ejecutar(sql, args)
    except (RuntimeError, sqlite3.OperationalError) as e:
        if "no such table" not in str(e):
            raise
        return []


def _horas_de_mas(bd: Bd, centro: str, lunes: date, ids: dict[str, str]):
    """Lo que cada uno se ofrece a hacer de más esta semana: días y franjas, y como mucho cuántas horas."""
    domingo = lunes + timedelta(6)
    disp = tuple(
        Disponibilidad(ids[_norm(f["empleado"])], date.fromisoformat(f["fecha"]),
                       _franja(f["desde"], True), _franja(f["hasta"], False))  # redondeo a favor de la persona
        for f in _filas_si_hay(bd, "SELECT * FROM horario_disponibilidad WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))"
                               " AND fecha BETWEEN ? AND ? ORDER BY empleado, fecha", (centro, lunes.isoformat(), domingo.isoformat()))
        if _norm(f["empleado"]) in ids and f["desde"] and f["hasta"])
    pedidas = {ids[_norm(f["empleado"])]: float(f["max_horas"])
               for f in _filas_si_hay(bd, "SELECT * FROM horario_disponibilidad_semana WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))"
                                      " AND lunes = ?", (centro, lunes.isoformat()))
               if _norm(f["empleado"]) in ids and f.get("max_horas") not in (None, "")}
    return tuple(x for x in disp if x.desde < x.hasta), pedidas


def _extraordinarias_del_anio(bd: Bd, centro: str, datos: DatosSemana, ids: dict[str, str]) -> dict[str, float]:
    """Horas por encima de su máximo que lleva en el año cada uno de jornada completa, según los horarios
    validados de las semanas anteriores (las que empiezan en lunes de ese año). Para no pasar de 80."""
    completas = [t for t in datos.trabajadores if t.horas_contrato >= MAX_SEMANA]
    if not completas:
        return {}
    lunes = datos.lunes
    primero = date(lunes.year, 1, 1)
    primer_lunes = primero + timedelta((7 - primero.weekday()) % 7)
    if primer_lunes >= lunes:
        return {}
    filas = bd.ejecutar(
        "SELECT empleado, fecha, hora_entrada, hora_salida FROM horarios WHERE estado = 'validado'"
        " AND LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha >= ? AND fecha < ?",
        (centro, primer_lunes.isoformat(), lunes.isoformat()))
    horas: dict[tuple[str, date], float] = {}
    for f in filas:
        wid = ids.get(_norm(f["empleado"]))
        if wid is None:
            continue
        ini, fin = _rango(f["hora_entrada"], f["hora_salida"])
        if fin > ini:
            d = date.fromisoformat(f["fecha"])
            semana = d - timedelta(d.weekday())
            horas[wid, semana] = horas.get((wid, semana), 0.0) + (fin - ini) / 2
    total: dict[str, float] = {}
    for t in completas:
        for (wid, semana), h in horas.items():
            if wid != t.id:
                continue
            exceso = h - horas_objetivo(t, replace(datos, lunes=semana))[1]
            if exceso > 0:
                total[t.id] = total.get(t.id, 0.0) + exceso
    return total


def _puesto(bd: Bd, centro: str, lunes: date, trabajadores) -> tuple[tuple[Turno, ...], list[dict]]:
    """Las filas de la semana que no se rehacen (todo menos los borradores del motor y sus propuestas
    rechazadas) y los turnos que de ellas cuentan (los rechazados no)."""
    filas = bd.ejecutar(
        "SELECT empleado, fecha, hora_entrada, hora_salida, estado, rol_primera, hora_cambio, rol_segunda FROM horarios"
        " WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha BETWEEN ? AND ?"
        " AND NOT (estado IN ('pendiente', 'rechazado') AND notas = 'auto') ORDER BY fecha, hora_entrada, empleado",
        (centro, lunes.isoformat(), (lunes + timedelta(6)).isoformat()))
    ids = {_norm(t.id): t.id for t in trabajadores}
    areas_de = {t.id: next(iter(t.areas)) for t in trabajadores if len(t.areas) == 1}
    turnos = _turnos_de_filas([f for f in filas if f["estado"] != "rechazado"], ids, areas_de, ajenos=True)
    return tuple(turnos), filas


def cargar_datos_bd(bd: Bd, centro: str, lunes: date, dotacion_json: Path) -> DatosSemana:
    domingo = lunes + timedelta(6)
    fichas = bd.ejecutar("SELECT * FROM horario_fichas WHERE activo = 1 AND LOWER(TRIM(centro)) = LOWER(TRIM(?))",
                         (centro,))
    prefs: dict[str, list] = {}
    for p in bd.ejecutar("SELECT empleado, dia, valor FROM horario_preferencias ORDER BY dia"):
        if p["valor"] in ("manana", "tarde", "librar"):
            prefs.setdefault(_norm(p["empleado"]), []).append((int(p["dia"]), p["valor"]))
    trabajadores = tuple(_trabajador(f, centro, tuple(prefs.get(_norm(f["empleado"]), ()))) for f in fichas)
    ids = {_norm(t.id): t.id for t in trabajadores}
    # «centros» vacío: festivo de todos los locales; si no, solo de los que lista (Barcelona y Madrid
    # no tienen los mismos). SELECT * para no fallar si la app aún no ha añadido la columna.
    festivos = frozenset(date.fromisoformat(f["fecha"]) for f in bd.ejecutar("SELECT * FROM horario_festivos")
                         if (f["modo"] or "fuerte") != "normal" and _festivo_del_centro(f.get("centros"), centro))
    especiales = tuple(
        DiaEspecial(date.fromisoformat(e["fecha"]), e["plantilla"] or None,
                    tuple(Refuerzo(r["desde"], r["hasta"], r["area"], r["personas"])
                          for r in json.loads(e["refuerzos"] or "[]")))
        for e in bd.ejecutar("SELECT * FROM horario_especiales WHERE fecha BETWEEN ? AND ?",
                             (lunes.isoformat(), domingo.isoformat())))
    ausencias = tuple(
        Ausencia(ids[_norm(a["empleado"])], date.fromisoformat(a["desde"]), _fecha(a["hasta"]), a["tipo"],
                 float(a["horas_dia"]) if a.get("horas_dia") not in (None, "") else None)
        for a in bd.ejecutar("SELECT * FROM horario_ausencias") if _norm(a["empleado"]) in ids)
    tipos = {"libre": "libre", "manana": "mañana", "tarde": "tarde"}
    peticiones = tuple(
        Peticion(ids[_norm(p["empleado"])], date.fromisoformat(p["fecha"]), tipos[p["tipo"]])
        for p in bd.ejecutar("SELECT * FROM horario_peticiones WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))"
                             " AND fecha BETWEEN ? AND ? ORDER BY creado_en", (centro, lunes.isoformat(), domingo.isoformat()))
        if _norm(p["empleado"]) in ids and p["tipo"] in tipos)
    restricciones = _restricciones(bd, centro, lunes, domingo, ids)
    fijos, quedan = _puesto(bd, centro, lunes, trabajadores)
    disponibilidad, pedidas = _horas_de_mas(bd, centro, lunes, ids)
    datos = DatosSemana(
        lunes=lunes, local=centro, trabajadores=trabajadores,
        dotacion=dotacion_de_json(json.loads(Path(dotacion_json).read_text(encoding="utf-8"))),
        festivos=festivos, especiales=especiales, ausencias=ausencias, peticiones=peticiones,
        historial=_historial(bd, centro, lunes, ids), restricciones=restricciones,
        disponibilidad=disponibilidad, horas_mas_pedidas=pedidas,
        fijos=fijos,
        vetados=frozenset((ids[_norm(f["empleado"])], date.fromisoformat(f["fecha"])) for f in quedan
                          if f["estado"] == "rechazado" and _norm(f["empleado"]) in ids),
    )
    return replace(datos, horas_mas_anio=_extraordinarias_del_anio(bd, centro, datos, ids))


# --- escribir el resultado ------------------------------------------------------------------
class SinSolucion(RuntimeError):
    """El generador no ha encontrado horario: no hay nada que guardar."""



def _fila_de_turno(t: Turno) -> tuple[str, str, str, str, str]:
    cambio = next((k for k in range(1, len(t.areas)) if t.areas[k] != t.areas[0]), None)
    if cambio is None:
        return _hhmm(t.inicio), _hhmm(t.fin), t.areas[0], "", ""
    return _hhmm(t.inicio), _hhmm(t.fin), t.areas[0], _hhmm(t.inicio + cambio), t.areas[cambio]


def resumen_resultado(resultado, datos: DatosSemana, conflictos: list[str]) -> dict:
    return informe_jornadas(resultado.cuadrante, datos) | {
        "estado_solver": resultado.estado,
        "segundos": round(resultado.segundos, 1),
        "incidencias": [{"codigo": i.codigo, "empleado": i.trabajador_id,
                         "fecha": i.fecha.isoformat() if i.fecha else None, "detalle": i.detalle}
                        for i in (resultado.incidencias or validar(resultado.cuadrante, datos))],
        "conflictos": conflictos,
    }


def guardar_resultado_bd(bd: Bd, centro: str, lunes: date, resultado, datos: DatosSemana,
                         extra_resumen: dict | None = None) -> dict:
    if any(i.codigo == "SIN_SOLUCION" for i in resultado.incidencias):
        # Guardarlo dejaría la semana sin ningún turno: se queda lo que había (ciclo.py avisa).
        raise SinSolucion("no se ha encontrado horario en el tiempo dado; no se ha cambiado nada. Vuelve a generar")
    domingo = lunes + timedelta(6)
    rango = (lunes.isoformat(), domingo.isoformat())
    fijos, quedan = _puesto(bd, centro, lunes, datos.trabajadores)
    a_mano = {(_norm(f["empleado"]), f["fecha"]) for f in quedan}
    semana = semana_iso(lunes)
    ahora = int(_time.time() * 1000)
    sentencias: list[tuple[str, Sequence]] = [
        ("DELETE FROM horarios WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha BETWEEN ? AND ?"
         " AND estado IN ('pendiente', 'rechazado') AND notas = 'auto'", (centro,) + rango),
        ("DELETE FROM horario_huecos WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND lunes = ?",
         (centro, lunes.isoformat())),
    ]
    conflictos = sorted({f"{f['empleado'].strip()} {f['fecha']}: ya tenía un turno puesto a mano" for f in quedan})
    nuevos = []
    for t in sorted(resultado.cuadrante.turnos, key=lambda t: (t.fecha, t.inicio, t.trabajador_id)):
        if (_norm(t.trabajador_id), t.fecha.isoformat()) in a_mano:
            continue
        nuevos.append(t)
        entrada, salida, rol1, cambio, rol2 = _fila_de_turno(t)
        sentencias.append((
            "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en,"
            " notas, rol_primera, hora_cambio, rol_segunda, hora_descanso) VALUES (?,?,?,?,?,?,'pendiente',?,'auto',?,?,?,'')",
            (t.trabajador_id, centro, t.fecha.isoformat(), entrada, salida, semana, ahora, rol1, cambio, rol2)))
    for h in resultado.cuadrante.huecos:
        sentencias.append(("INSERT INTO horario_huecos (centro, lunes, fecha, area, inicio, fin) VALUES (?,?,?,?,?,?)",
                           (centro, lunes.isoformat(), h.fecha.isoformat(), h.area, _hhmm(h.inicio), _hhmm(h.fin))))
    # El informe y las reglas van sobre la semana entera tal como queda (lo que se queda más lo nuevo).
    completa = replace(resultado, incidencias=[],
                       cuadrante=replace(resultado.cuadrante, turnos=fijos + tuple(nuevos)))
    resumen = resumen_resultado(completa, replace(datos, fijos=fijos), conflictos) | (extra_resumen or {})
    # A quién le faltan horas de contrato y por qué. Si esto falla, el horario se guarda igual.
    try:
        resumen["horas_motivo"] = motivos_de_horas(replace(datos, fijos=fijos), resumen["horas_sobrantes"])
    except Exception as e:
        print("motivos de las horas que faltan:", e)
    sentencias.append((
        "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, resumen, actualizado_en)"
        " VALUES (?, ?, 0, 0, 'generada', ?, ?) ON CONFLICT (centro, lunes) DO UPDATE SET estado = 'generada',"
        " resumen = excluded.resumen, actualizado_en = excluded.actualizado_en",
        (centro, lunes.isoformat(), json.dumps(resumen, ensure_ascii=False), ahora)))
    bd.lote(sentencias)
    return resumen


def cuadrante_de_bd(bd: Bd, centro: str, lunes: date) -> Cuadrante:
    """El cuadrante de la semana tal como está en la base (turnos del motor y a mano, sin los rechazados, y huecos)."""
    domingo = lunes + timedelta(6)
    filas = bd.ejecutar(
        "SELECT * FROM horarios WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?)) AND fecha BETWEEN ? AND ?"
        " AND estado != 'rechazado'", (centro, lunes.isoformat(), domingo.isoformat()))
    ids = {_norm(f["empleado"]): f["empleado"] for f in filas}
    ids |= {_norm(f["empleado"]): f["empleado"] for f in bd.ejecutar("SELECT empleado FROM horario_fichas")}
    huecos = tuple(Hueco(date.fromisoformat(h["fecha"]), h["area"], _franja(h["inicio"], False), _franja(h["fin"], True))
                   for h in bd.ejecutar("SELECT * FROM horario_huecos WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))"
                                        " AND lunes = ?", (centro, lunes.isoformat())))
    return Cuadrante(lunes, tuple(_turnos_de_filas(filas, ids)), huecos)


__all__ = ["Bd", "BdSqlite", "BdTurso", "BdApp", "token_oidc", "asegurar_plantilla", "semana_iso", "sembrar", "cargar_datos_bd", "guardar_resultado_bd",
           "cuadrante_de_bd", "resumen_resultado", "SinSolucion"]
