"""Lectura y escritura de los datos en JSON."""
from __future__ import annotations

import json
from datetime import date, time, timedelta
from pathlib import Path

from .modelo import (
    Ausencia, Cuadrante, DatosSemana, DiaEspecial, Dotacion, Historial, Hueco,
    Peticion, Refuerzo, Trabajador, Turno, hora_a_franja,
)


def _leer(ruta: Path, defecto=None):
    if not ruta.exists():
        return defecto
    return json.loads(ruta.read_text(encoding="utf-8"))


def _fecha(s: str | None) -> date | None:
    return date.fromisoformat(s) if s else None


def _trabajador(d: dict, local: str) -> Trabajador:
    tp = d.get("turno_preferido")
    return Trabajador(
        id=d["id"], nombre=d["nombre"], areas=frozenset(d["areas"]),
        horas_contrato=float(d["horas_contrato"]),
        horas_max=float(d["horas_max"]) if d.get("horas_max") is not None else None,
        produccion=bool(d.get("produccion", False)),
        puede_abrir=bool(d.get("puede_abrir", True)),
        puede_cerrar=bool(d.get("puede_cerrar", True)),
        preferencia=d.get("preferencia"),
        turno_preferido=tuple(tp) if tp else None,
        alta=date.fromisoformat(d["alta"]), baja=_fecha(d.get("baja")),
        local=d.get("local", local), solo=d.get("solo"),
    )


def _turno(d: dict) -> Turno:
    return Turno(d["trabajador_id"], date.fromisoformat(d["fecha"]), d["inicio"], d["fin"],
                 tuple(d["areas"]), bool(d.get("extra", False)))


def _turno_json(t: Turno) -> dict:
    return {"trabajador_id": t.trabajador_id, "fecha": t.fecha.isoformat(), "inicio": t.inicio,
            "fin": t.fin, "areas": list(t.areas), "extra": t.extra}


def dotacion_de_json(dot: dict) -> Dotacion:
    """Mínimos por franja, topes y reglas de extras tal como están en `dotacion.json`."""
    extras = dot.get("extras", {})
    return Dotacion(
        plantillas={k: {a: tuple(v) for a, v in cols.items()} for k, cols in dot["plantillas"].items()},
        franjas_produccion=frozenset(dot["franjas_produccion"]),
        extras_areas=frozenset(extras.get("areas", ["sala"])),
        extras_desde=hora_a_franja(time.fromisoformat(extras.get("desde", "15:30"))),
        cocina_sin_relevo={k: hora_a_franja(time.fromisoformat(v))
                           for k, v in dot.get("cocina_sin_relevo", {}).items()},
        topes={k: ({a: (0, 36) for a in v} if isinstance(v, list) else {a: tuple(r) for a, r in v.items()})
               for k, v in dot.get("topes", {}).items()},
    )


def cargar_datos(carpeta: Path, lunes: date) -> DatosSemana:
    carpeta = Path(carpeta)
    plantilla = _leer(carpeta / "plantilla.json")
    local = plantilla["local"]
    dotacion = dotacion_de_json(_leer(carpeta / "dotacion.json"))
    # Solo cuentan para la gente los festivos «fuertes»; uno «normal» se cubre como un día cualquiera
    # (Coran, 7 dic 2026: se elige en cada festivo).
    festivos = frozenset(date.fromisoformat(f["fecha"]) for f in _leer(carpeta / "festivos.json")
                         if f.get("modo", "fuerte") != "normal")
    ausencias = tuple(
        Ausencia(a["trabajador_id"], date.fromisoformat(a["desde"]), _fecha(a.get("hasta")), a["tipo"], a.get("horas_dia"))
        for a in _leer(carpeta / "ausencias.json", [])
    )
    especiales = tuple(
        DiaEspecial(date.fromisoformat(e["fecha"]), e.get("plantilla"),
                    tuple(Refuerzo(r["desde"], r["hasta"], r["area"], r["personas"])
                          for r in e.get("refuerzos", [])))
        for e in _leer(carpeta / "especiales.json", [])
    )
    domingo = lunes + timedelta(6)
    peticiones = tuple(
        p for p in (Peticion(x["trabajador_id"], date.fromisoformat(x["fecha"]), x["tipo"])
                    for x in _leer(carpeta / "peticiones.json", []))
        if lunes <= p.fecha <= domingo
    )
    h = _leer(carpeta / "historial" / f"{lunes.isoformat()}.json", {})
    historial = Historial(
        turnos_semana_anterior=tuple(_turno(t) for t in h.get("turnos_semana_anterior", [])),
        fines_trabajados=dict(h.get("fines_trabajados", {})),
        domingos_libres_3_semanas=dict(h.get("domingos_libres_3_semanas", {})),
    )
    return DatosSemana(
        lunes=lunes, local=local,
        trabajadores=tuple(_trabajador(t, local) for t in plantilla["trabajadores"]),
        dotacion=dotacion, festivos=festivos, especiales=especiales, ausencias=ausencias,
        peticiones=peticiones, historial=historial,
    )


def cargar_cuadrante(ruta: Path) -> Cuadrante:
    d = _leer(Path(ruta))
    return Cuadrante(
        lunes=date.fromisoformat(d["lunes"]),
        turnos=tuple(_turno(t) for t in d["turnos"]),
        huecos=tuple(Hueco(date.fromisoformat(h["fecha"]), h["area"], h["inicio"], h["fin"])
                     for h in d.get("huecos", [])),
    )


def guardar_cuadrante(c: Cuadrante, ruta: Path) -> None:
    d = {
        "lunes": c.lunes.isoformat(),
        "turnos": [_turno_json(t) for t in c.turnos],
        "huecos": [{"fecha": h.fecha.isoformat(), "area": h.area, "inicio": h.inicio, "fin": h.fin}
                   for h in c.huecos],
    }
    Path(ruta).write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
