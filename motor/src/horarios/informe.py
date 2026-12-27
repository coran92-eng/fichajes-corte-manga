"""Informe de horas de una semana generada (Coran, 7 dic 2026: avisar si a alguien le sobran o le
faltan horas, para ajustar jornadas y optimizar nóminas)."""
from __future__ import annotations

from .modelo import Cuadrante, DatosSemana
from .validador import MAX_HORAS_MAS_ANIO, MAX_SEMANA, horas_objetivo, se_ofrecio, tipo_horas_mas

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
    # Con vacaciones, baja o compensación no le tocan las de su contrato: 30 h con tres días de vacaciones, 17.
    le_tocan = {w.id: horas_objetivo(w, datos)[0] for w in datos.activos()
                if horas_objetivo(w, datos)[0] < w.horas_contrato and horas.get(w.id)}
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
    # Horas por encima de su máximo (Coran, 22 dic 2026): se pagan; extraordinarias o complementarias.
    de_mas = {}
    excesos = {w.id: max(0.0, horas.get(w.id, 0.0) - horas_objetivo(w, datos)[1]) for w in datos.activos()}
    for w in datos.activos():
        exceso = excesos[w.id]
        if exceso > 0 and se_ofrecio(w, datos):
            de_mas[w.id] = {"horas": exceso, "tipo": tipo_horas_mas(w)}
    # Extraordinarias que lleva en el año quien es de jornada completa, contando esta semana (tope: 80).
    anio = {}
    for w in datos.activos():
        if w.horas_contrato < MAX_SEMANA:
            continue
        llevan = datos.horas_mas_anio.get(w.id, 0.0) + excesos[w.id]
        if llevan > 0:
            anio[w.id] = {"horas": llevan, "tope": MAX_HORAS_MAS_ANIO}
    return {"horas": horas, "horas_le_tocan": le_tocan, "horas_sobrantes": sobrantes, "horas_que_faltan": faltan, "podrian_hacerlas": podrian,
            "horas_de_mas": de_mas, "extraordinarias_anio": anio}
