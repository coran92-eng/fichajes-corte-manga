"""Comprueba un cuadrante contra la ley, el convenio y las reglas de la casa."""
from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta

from .calendario import minimos_dia
from .modelo import AREAS, N_FRANJAS, Cuadrante, DatosSemana, Trabajador, Turno, franja_a_hora

MAX_SEMANA = 40.0
MAX_HORAS_MAS_ANIO = 80.0  # horas extraordinarias al año (ET art. 35.2)
MAX_DIA = 9.0
MIN_TURNO = 3.0
DESCANSO_FRANJAS = 24  # 12 h
# Días trabajados seguidos como mucho, contando la semana anterior (api/_reglas-semana.js usa el mismo).
MAX_DIAS_SEGUIDOS = 6
FRANJAS_DIA = 48       # 24 h


@dataclass(frozen=True)
class Incidencia:
    codigo: str
    trabajador_id: str | None
    fecha: date | None
    detalle: str


def _media_hora(x: float) -> float:
    return math.floor(x * 2 + 0.5) / 2


def horas_objetivo(t: Trabajador, datos: DatosSemana) -> tuple[float, float]:
    """(mínimo, máximo) de horas de la semana.

    Vacaciones, baja y días sin estar de alta van por días naturales (contrato ÷ 7 cada uno). Un día de
    compensación de festivo resta su jornada, lo mismo que gasta de la bolsa (contrato ÷ 5, o las horas
    puestas a mano): Jacko, 40 h y dos días de compensación, trabaja 24 h (Coran, 9 dic 2026).
    """
    naturales = 0
    compensadas = 0.0
    for d in datos.dias:
        if not datos.ausente(t.id, d):
            continue
        fuera = d < t.alta or (t.baja is not None and d > t.baja)
        comp = None if fuera else next((a for a in datos.ausencias if a.trabajador_id == t.id and a.cubre(d)
                                        and a.tipo == "compensacion"), None)
        if comp is None:
            naturales += 1
        else:
            compensadas += comp.horas_dia if comp.horas_dia is not None else t.horas_contrato / 5
    factor = (7 - naturales) / 7
    minimo = _media_hora(max(0.0, t.horas_contrato * factor - compensadas))
    maximo = _media_hora(max(0.0, min(t.horas_max or t.horas_contrato, MAX_SEMANA) * factor - compensadas))
    return minimo, maximo


def se_ofrecio(t: Trabajador, datos: DatosSemana) -> bool:
    """Gerencia le ha puesto tope en la ficha y se ha ofrecido algún día esta semana."""
    return t.horas_mas_max > 0 and any(x.trabajador_id == t.id for x in datos.disponibilidad)


def horas_mas_permitidas(t: Trabajador, datos: DatosSemana) -> float:
    """Horas de más que puede hacer esta semana, por encima de su máximo de horas (Coran, 22 dic 2026).

    Solo si gerencia le ha puesto tope en la ficha y se ha ofrecido algún día. Como mucho lo que dijo esa
    semana. Jornada completa: no pasa de 80 extraordinarias en el año. Media jornada: contrato más
    complementarias tienen que quedar por debajo de la jornada completa (ET art. 12.5.c): 39,5 h."""
    if not se_ofrecio(t, datos):
        return 0.0
    tope = t.horas_mas_max
    if t.id in datos.horas_mas_pedidas:
        tope = min(tope, datos.horas_mas_pedidas[t.id])
    if t.horas_contrato >= MAX_SEMANA:
        tope = min(tope, MAX_HORAS_MAS_ANIO - datos.horas_mas_anio.get(t.id, 0.0))
    else:
        tope = min(tope, MAX_SEMANA - 0.5 - horas_objetivo(t, datos)[1])
    return math.floor(max(0.0, tope) * 2) / 2


def tipo_horas_mas(t: Trabajador) -> str:
    return "extraordinarias" if t.horas_contrato >= MAX_SEMANA else "complementarias"


def _absoluta(datos: DatosSemana, fecha: date, franja: int) -> int:
    return (fecha - datos.lunes).days * FRANJAS_DIA + franja


def hay_produccion(datos: DatosSemana, turnos: list[Turno], fecha: date) -> bool:
    prod = {t.id for t in datos.trabajadores if t.produccion}
    return any(x.fecha == fecha and x.trabajador_id in prod and not x.extra for x in turnos)


def validar(c: Cuadrante, datos: DatosSemana) -> list[Incidencia]:
    inc: list[Incidencia] = []
    turnos = list(c.turnos)
    por_persona: dict[str, list[Turno]] = defaultdict(list)
    for x in turnos:
        if not x.extra:
            por_persona[x.trabajador_id].append(x)
    libres_pedidos = {(p.trabajador_id, p.fecha) for p in datos.peticiones if p.tipo == "libre"}
    anteriores: dict[str, list[Turno]] = defaultdict(list)
    for x in datos.historial.turnos_semana_anterior:
        anteriores[x.trabajador_id].append(x)
    siguientes: dict[str, list[Turno]] = defaultdict(list)
    for x in datos.historial.turnos_semana_siguiente:
        siguientes[x.trabajador_id].append(x)

    for t in datos.activos():
        propios = por_persona.get(t.id, [])
        total = sum(x.horas for x in propios)
        minimo, maximo = horas_objetivo(t, datos)
        de_mas = horas_mas_permitidas(t, datos)
        if total > MAX_SEMANA and total > maximo + de_mas:
            inc.append(Incidencia("MAS_DE_40", t.id, None, f"{total} h"))
        if total > maximo + de_mas:
            inc.append(Incidencia("HORAS_EXCEDE", t.id, None, f"{total} h de {maximo} h"
                                  + (f" y {de_mas} h de más" if de_mas else "")))
        # Turnos a mano de quien no se ofreció: se avisa con las reglas de siempre, no como horas de más.
        if total > maximo and se_ofrecio(t, datos):
            fuera = sum(1 for x in propios for s in range(x.inicio, x.fin) if not datos.ofrecido(t.id, x.fecha, s)) / 2
            if fuera > maximo:
                inc.append(Incidencia("HORAS_DE_MAS_FUERA", t.id, None,
                                      f"{fuera - maximo} h de más fuera de los días y horas que ofreció"))
        if total < minimo:
            inc.append(Incidencia("HORAS_POR_DEBAJO", t.id, None, f"{total} h de {minimo} h"))

        por_dia: dict[date, list[Turno]] = defaultdict(list)
        for x in propios:
            por_dia[x.fecha].append(x)
        for fecha, lista in sorted(por_dia.items()):
            if len(lista) > 1:
                inc.append(Incidencia("TURNO_PARTIDO", t.id, fecha, f"{len(lista)} turnos"))
            orden = sorted(lista, key=lambda x: x.inicio)
            if any(b.inicio < max(a.fin for a in orden[:i + 1]) for i, b in enumerate(orden[1:])):
                inc.append(Incidencia("TURNO_SOLAPADO", t.id, fecha, "dos turnos a la misma hora"))
            suma = sum(x.horas for x in lista)
            if suma > MAX_DIA:
                inc.append(Incidencia("JORNADA_MAS_9H", t.id, fecha, f"{suma} h"))
            if any(x.horas < MIN_TURNO for x in lista):
                inc.append(Incidencia("TURNO_CORTO", t.id, fecha, "turno de menos de 3 h"))
            if datos.ausente(t.id, fecha):
                inc.append(Incidencia("AUSENCIA_TRABAJADA", t.id, fecha, "trabaja un día de ausencia"))
            if (t.id, fecha) in libres_pedidos:
                inc.append(Incidencia("LIBRE_RESERVADO_TRABAJADO", t.id, fecha, "trabaja un día libre reservado"))
            if any(a not in t.areas for x in lista for a in x.areas):
                inc.append(Incidencia("AREA_NO_PERMITIDA", t.id, fecha, "área no permitida"))
            if t.solo == "tarde" and any(x.inicio < 16 for x in lista):
                inc.append(Incidencia("FUERA_DE_FRANJA", t.id, fecha, "solo puede ir de tarde (desde las 15:30)"))
            if t.solo == "mañana" and any(x.fin > 23 for x in lista):
                inc.append(Incidencia("FUERA_DE_FRANJA", t.id, fecha, "solo puede ir de mañana (hasta las 19:00)"))
            for r in datos.restricciones_de(t.id, fecha):
                if any(r.prohibe(s) for x in lista for s in range(x.inicio, x.fin)):
                    inc.append(Incidencia("RESTRICCION", t.id, fecha, r.texto()))

        # Descanso de 12 h entre jornadas (incluido el salto desde la semana anterior)
        jornadas: dict[date, tuple[int, int]] = {}
        for x in anteriores.get(t.id, []) + propios + siguientes.get(t.id, []):
            ini, fin = _absoluta(datos, x.fecha, x.inicio), _absoluta(datos, x.fecha, x.fin)
            if x.fecha in jornadas:
                ini, fin = min(ini, jornadas[x.fecha][0]), max(fin, jornadas[x.fecha][1])
            jornadas[x.fecha] = (ini, fin)
        fechas = sorted(jornadas)
        for a, b in zip(fechas, fechas[1:]):
            if (b - a).days == 1 and b >= datos.lunes and a <= datos.dias[-1]:
                descanso = jornadas[b][0] - jornadas[a][1]
                if descanso < DESCANSO_FRANJAS:
                    inc.append(Incidencia("DESCANSO_12H", t.id, b, f"{descanso / 2} h de descanso"))

        trabajados = {x.fecha for x in anteriores.get(t.id, [])} | set(por_dia)
        seguidos = 0
        for dia in (datos.lunes + timedelta(i) for i in range(-MAX_DIAS_SEGUIDOS, 7)):
            seguidos = seguidos + 1 if dia in trabajados else 0
            if seguidos > MAX_DIAS_SEGUIDOS and dia >= datos.lunes:
                inc.append(Incidencia("DIAS_SEGUIDOS", t.id, dia,
                                      f"más de {MAX_DIAS_SEGUIDOS} días seguidos contando la semana anterior"))
                break

        libre = [d not in por_dia or datos.ausente(t.id, d) for d in datos.dias]
        if not any(libre[i] and libre[i + 1] for i in range(6)):
            inc.append(Incidencia("SIN_2_DIAS_SEGUIDOS", t.id, None, "no tiene 2 días libres seguidos"))

    inc += _cobertura(c, datos, turnos)
    for h in c.huecos:
        if not all(datos.dotacion.extra_permitido(h.area, s) for s in range(h.inicio, h.fin)):
            inc.append(Incidencia("EXTRA_FUERA_DE_HORARIO", None, h.fecha,
                                  f"hueco de {h.area} en franjas {h.inicio}-{h.fin}: los extras solo van a sala por la tarde"))
    return inc


def _tramos(franjas: list[int]) -> str:
    """[17, 18, 19, 25] → «16:00-17:30, 20:00-20:30» (horas, que es lo que lee gerencia)."""
    tramos: list[list[int]] = []
    for s in sorted(franjas):
        if tramos and tramos[-1][1] == s:
            tramos[-1][1] = s + 1
        else:
            tramos.append([s, s + 1])
    return ", ".join(f"{franja_a_hora(a):%H:%M}-{franja_a_hora(b):%H:%M}" for a, b in tramos)


def _presentes(c: Cuadrante, del_dia: list[Turno], fecha: date, area: str, s: int) -> int:
    en_turnos = sum(1 for x in del_dia if x.inicio <= s < x.fin and x.areas[s - x.inicio] == area)
    en_extras = sum(1 for h in c.huecos if h.fecha == fecha and h.area == area and h.inicio <= s < h.fin)
    return en_turnos + en_extras


def _exigido(m, area: str, s: int, produccion: bool) -> int:
    if area == "cocina" and s in m.franjas_produccion and not produccion:
        return 0
    return m.de(area)[s]


def _cobertura(c: Cuadrante, datos: DatosSemana, turnos: list[Turno]) -> list[Incidencia]:
    inc: list[Incidencia] = []
    por_id = {t.id: t for t in datos.trabajadores}
    for fecha in datos.dias:
        m = minimos_dia(fecha, datos)
        del_dia = [x for x in turnos if x.fecha == fecha]
        produccion = hay_produccion(datos, turnos, fecha)
        for area in AREAS:
            faltan = []
            for s in range(N_FRANJAS):
                req = m.de(area)[s]
                if area == "cocina" and s in m.franjas_produccion and not produccion:
                    req = 0
                if not req:
                    continue
                hay = sum(1 for x in del_dia if x.inicio <= s < x.fin and x.areas[s - x.inicio] == area)
                hay += sum(1 for h in c.huecos if h.fecha == fecha and h.area == area and h.inicio <= s < h.fin)
                if hay < req:
                    faltan.append(s)
            if faltan:
                inc.append(Incidencia("COBERTURA_INSUFICIENTE", None, fecha, f"{area}: franjas {faltan}"))
            sobran = [s for s in range(N_FRANJAS) if m.con_tope(area, s) and _presentes(c, del_dia, fecha, area, s)
                      > _exigido(m, area, s, produccion)]
            if sobran:
                inc.append(Incidencia("EXCESO_DE_PERSONAL", None, fecha, f"{area}: franjas {sobran}"))

        if m.cocina_sin_relevo:
            a, b = m.cocina_sin_relevo
            quienes = {x.trabajador_id for x in del_dia for s in range(max(a, x.inicio), min(b, x.fin))
                       if x.areas[s - x.inicio] == "cocina"}
            if len(quienes) > 1:
                inc.append(Incidencia("RELEVO_EN_COCINA", None, fecha, f"cocina: {sorted(quienes)}"))

        # Los de fuera puestos a mano cuentan como extras: no hacen compañía.
        ajenos = [x for x in del_dia if x.extra and x in datos.fijos]
        sala = lambda lista, s: any(x.inicio <= s < x.fin and x.areas[s - x.inicio] == "sala" for x in lista)  # noqa: E731
        solos = [s for s in range(N_FRANJAS)
                 if (sala(ajenos, s) or any(h.fecha == fecha and h.area == "sala" and h.inicio <= s < h.fin
                                            for h in c.huecos))
                 and not sala([x for x in del_dia if x not in ajenos], s)]
        if solos:
            inc.append(Incidencia("EXTRA_SOLO_EN_SALA", None, fecha,
                                  f"sala sin nadie de contrato, solo extras: {_tramos(solos)}"))

        for franja, codigo, permiso in ((m.apertura, "APERTURA_SIN_PERMISO", "puede_abrir"),
                                        (m.cierre - 1, "CIERRE_SIN_PERMISO", "puede_cerrar")):
            if franja < 0:
                continue
            presentes = [x for x in del_dia if x.inicio <= franja < x.fin]
            # Si en esa media hora solo hay extras también falta alguien con permiso (25 dic 2026: cerraban extras).
            hay_alguien = presentes or any(h.fecha == fecha and h.inicio <= franja < h.fin for h in c.huecos)
            if hay_alguien and not any(
                not x.extra and x.trabajador_id in por_id and getattr(por_id[x.trabajador_id], permiso)
                for x in presentes
            ):
                inc.append(Incidencia(codigo, None, fecha, "nadie con permiso"))
    return inc
