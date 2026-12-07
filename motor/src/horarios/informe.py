"""Informe de horas de una semana generada (Coran, 7 dic 2026: avisar si a alguien le sobran o le
faltan horas, para ajustar jornadas y optimizar nóminas)."""
from __future__ import annotations

from .modelo import Cuadrante, DatosSemana
from .validador import horas_objetivo

TOPE_SEMANAL = 40.0


def informe_jornadas(c: Cuadrante, datos: DatosSemana) -> dict:
    horas: dict[str, float] = {}
    for t in c.turnos:
        if not t.extra:
            horas[t.trabajador_id] = horas.get(t.trabajador_id, 0.0) + t.horas
    sobrantes = {}
    for w in datos.activos():
        minimo = horas_objetivo(w, datos)[0]
        if horas.get(w.id, 0.0) < minimo:
            sobrantes[w.id] = minimo - horas.get(w.id, 0.0)
    faltan: dict[str, float] = {}
    for h in c.huecos:
        faltan[h.area] = faltan.get(h.area, 0.0) + (h.fin - h.inicio) / 2
    podrian = []
    for area in sorted(faltan):
        for w in datos.activos():
            if area not in w.areas or all(datos.ausente(w.id, f) for f in datos.dias):
                continue
            libres = TOPE_SEMANAL - max(horas.get(w.id, 0.0), w.horas_contrato)
            if libres > 0:
                podrian.append({"empleado": w.id, "area": area, "horas_hasta_40": libres})
    return {"horas": horas, "horas_sobrantes": sobrantes, "horas_que_faltan": faltan, "podrian_hacerlas": podrian}
