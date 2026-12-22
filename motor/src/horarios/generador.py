"""Genera el cuadrante de una semana con un modelo CP-SAT en franjas de media hora."""
from __future__ import annotations

import time as _time
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Literal, Sequence

from ortools.sat.python import cp_model

from . import pesos
from .calendario import MinimosDia, dias_fuertes, minimos_dia
from .modelo import AREAS, N_FRANJAS, Area, Cuadrante, DatosSemana, Hueco, Trabajador, Turno
from .validador import (
    DESCANSO_FRANJAS, FRANJAS_DIA, MAX_DIAS_SEGUIDOS, Incidencia, horas_mas_permitidas, horas_objetivo, validar,
)

MIN_FRANJAS_TURNO = 6   # 3 h
MAX_FRANJAS_TURNO = 18  # 9 h
REPARTO_DESDE = 4  # franjas de más (2 h) a partir de las que se reparten entre los que se ofrecen


@dataclass(frozen=True)
class Resultado:
    cuadrante: Cuadrante
    incidencias: list[Incidencia]
    estado: Literal["optimo", "factible", "horas_relajadas"]
    segundos: float
    horas_sobrantes: dict[str, float] = field(default_factory=dict)


def perfil_a_huecos(fecha: date, area: Area, perfil: Sequence[int]) -> list[Hueco]:
    """Descompone un perfil de personas que faltan en huecos de 1 persona, por niveles."""
    huecos: list[Hueco] = []
    for k in range(1, max(perfil, default=0) + 1):
        inicio = None
        for s, v in enumerate(list(perfil) + [0]):
            if v >= k and inicio is None:
                inicio = s
            elif v < k and inicio is not None:
                huecos.append(Hueco(fecha, area, inicio, s))
                inicio = None
    return huecos


def alargar_huecos(huecos: Sequence[Hueco], apertura: int, cierre: int,
                   minimo: int = MIN_FRANJAS_TURNO) -> list[Hueco]:
    """Un extra no viene por media hora: cada hueco dura al menos `minimo` franjas (3 h)
    dentro del horario del día; se alarga primero hacia el final y después hacia el inicio."""
    resultado = []
    for h in huecos:
        inicio, fin = h.inicio, h.fin
        if fin - inicio < minimo:
            fin = min(cierre, inicio + minimo)
            inicio = max(apertura, fin - minimo)
        resultado.append(Hueco(h.fecha, h.area, inicio, fin))
    return resultado


@dataclass
class Jornada:
    """Variables de la jornada de un trabajador un día: franjas trabajadas contiguas."""
    x: dict[int, cp_model.IntVar]      # trabaja en la franja s
    st: dict[int, cp_model.IntVar]     # empieza en la franja s
    trabaja: cp_model.IntVar
    largo: cp_model.LinearExpr
    inicio: cp_model.LinearExpr
    fin: cp_model.LinearExpr


class Modelo:
    """Construye el modelo; `terminos` acumula (peso, expresión) del objetivo."""

    def __init__(self, datos: DatosSemana, horas_blandas: bool = False) -> None:
        self.datos = datos
        self.horas_blandas = horas_blandas
        self.m = cp_model.CpModel()
        self.terminos: list = []
        self.trabajadores: list[Trabajador] = list(datos.activos())
        self.minimos: list[MinimosDia] = [minimos_dia(f, datos) for f in datos.dias]
        self.jornadas: dict[tuple[str, int], Jornada] = {}
        self.dia: dict[tuple[str, int], cp_model.LinearExpr] = {}
        self.en_area: dict[tuple[str, int, int, Area], cp_model.LinearExpr] = {}
        self.hueco: dict[tuple[int, int, Area], cp_model.IntVar] = {}
        self.cambios_area: list[cp_model.IntVar] = []
        self.extras: dict[tuple[int, Area], list[Jornada]] = {}
        # Lo que ya está puesto (a mano o publicado) no tiene variables: entra como dado.
        self.fijas: dict[tuple[str, int], tuple[int, int]] = {}   # (entrada, salida) de cada persona y día
        self.n_fijas: dict[str, set[tuple[int, int]]] = defaultdict(set)  # (día, franja) por persona
        self.ajenos: dict[tuple[int, int, Area], int] = defaultdict(int)  # gente de fuera de la plantilla
        self._leer_fijos()
        self._turnos()
        self._cobertura()
        self._cocina_sin_relevo()
        self._horas(horas_blandas)
        self._descanso()
        self._libres()
        self._dias_seguidos()
        self._peticiones_libre()
        self._apertura_cierre()
        self._preferencias()
        self.fuertes = dias_fuertes(datos)
        self._extra_acompanado()
        self._dias_fuertes()

    # --- lo que ya está puesto ------------------------------------------------------------
    def _leer_fijos(self) -> None:
        ids = {w.id for w in self.trabajadores}
        self.areas_fijas: dict[tuple[str, int], dict[int, Area]] = defaultdict(dict)
        for t in self.datos.fijos:
            d = (t.fecha - self.datos.lunes).days
            if not 0 <= d < 7:
                continue
            for s, area in enumerate(t.areas, t.inicio):
                if t.extra or t.trabajador_id not in ids:
                    self.ajenos[d, s, area] += 1
                else:
                    self.areas_fijas[t.trabajador_id, d][s] = area

    # --- variables de turno ---------------------------------------------------------------
    def _turnos(self) -> None:
        m = self.m
        for w in self.trabajadores:
            for d, fecha in enumerate(self.datos.dias):
                mins = self.minimos[d]
                ap, ci = mins.apertura, mins.cierre
                puestas = self.areas_fijas.get((w.id, d))
                if puestas:
                    self.fijas[w.id, d] = (min(puestas), max(puestas) + 1)
                    self.dia[w.id, d] = 1
                    for s, area in puestas.items():
                        self.en_area[w.id, d, s, area] = 1
                        self.n_fijas[w.id].add((d, s))
                    continue
                if (self.datos.ausente(w.id, fecha) or (w.id, fecha) in self.datos.vetados
                        or ci - ap < MIN_FRANJAS_TURNO):
                    self.dia[w.id, d] = 0
                    continue
                pre = f"{w.id}_{d}"
                j = self._jornada(pre, ap, ci)
                x, trabaja = j.x, j.trabaja
                if not w.puede_abrir:
                    m.Add(x[ap] == 0)
                if not w.puede_cerrar:
                    m.Add(x[ci - 1] == 0)
                # Restricciones de gerencia: obligatorias siempre (también al relajar horas).
                for r in self.datos.restricciones_de(w.id, fecha):
                    if r.tipo == "dia":
                        m.Add(trabaja == 0)
                    for s in x:
                        if r.prohibe(s):
                            m.Add(x[s] == 0)
                self.jornadas[w.id, d] = j
                self.dia[w.id, d] = trabaja
                areas = [a for a in AREAS if a in w.areas]
                cambios = []
                for s in range(ap, ci):
                    if len(areas) == 1:
                        self.en_area[w.id, d, s, areas[0]] = x[s]
                        continue
                    zs = {ar: m.NewBoolVar(f"z_{pre}_{s}_{ar}") for ar in areas}
                    m.Add(sum(zs.values()) == x[s])
                    for ar, z in zs.items():
                        self.en_area[w.id, d, s, ar] = z
                    if s > ap:
                        prev = {ar: self.en_area[w.id, d, s - 1, ar] for ar in areas}
                        c = m.NewBoolVar(f"cambio_{pre}_{s}")
                        m.Add(c >= zs["sala"] + prev["cocina"] - 1)
                        m.Add(c >= zs["cocina"] + prev["sala"] - 1)
                        cambios.append(c)
                if cambios:
                    m.Add(sum(cambios) <= 1)
                    self.cambios_area += cambios

    def _jornada(self, pre: str, ap: int, ci: int) -> Jornada:
        """Un turno continuo de 3 a 9 h dentro de [ap, ci), o nada."""
        m = self.m
        x = {s: m.NewBoolVar(f"x_{pre}_{s}") for s in range(ap, ci)}
        st = {s: m.NewBoolVar(f"st_{pre}_{s}") for s in range(ap, ci)}
        trabaja = m.NewBoolVar(f"trabaja_{pre}")
        for s in range(ap, ci):
            anterior = x.get(s - 1, 0)
            m.Add(st[s] >= x[s] - anterior)
            m.Add(st[s] <= x[s])
            if s > ap:
                m.Add(st[s] <= 1 - anterior)
            m.Add(x[s] <= trabaja)
        m.Add(sum(st.values()) == trabaja)
        largo = sum(x.values())
        m.Add(largo >= MIN_FRANJAS_TURNO * trabaja)
        m.Add(largo <= MAX_FRANJAS_TURNO * trabaja)
        inicio = sum(s * v for s, v in st.items())
        return Jornada(x, st, trabaja, largo, inicio, inicio + largo)

    def _total_franjas(self, w: str):
        return sum(j.largo for (wid, _), j in self.jornadas.items() if wid == w) + len(self.n_fijas.get(w, ()))

    def _cobertura(self) -> None:
        m = self.m
        prod = [w for w in self.trabajadores if w.produccion]
        for d, mins in enumerate(self.minimos):
            p = None
            if prod:
                p = m.NewBoolVar(f"produccion_{d}")
                dias_prod = [self.dia[w.id, d] for w in prod]
                m.Add(p <= sum(dias_prod))
                for x in dias_prod:
                    m.Add(p >= x)
            con_puestos = (any((w.id, d) in self.fijas for w in self.trabajadores)
                           or any(k[0] == d for k in self.ajenos))
            for area in AREAS:
                extras = self._extras_del_dia(d, mins, area)
                for s, req in enumerate(mins.de(area)):
                    presentes = [self.en_area[w.id, d, s, area] for w in self.trabajadores
                                 if (w.id, d, s, area) in self.en_area]
                    puestos = sum(1 for x in presentes if isinstance(x, int)) + self.ajenos.get((d, s, area), 0)
                    presentes = [x for x in presentes if not isinstance(x, int)]
                    presentes += [e.x[s] for e in extras if s in e.x]
                    if mins.con_tope(area, s) and presentes:
                        # Lo puesto a mano puede pasarse del tope: entonces no se añade a nadie.
                        caben = max(0, req - puestos)
                        tope = caben * p if (area == "cocina" and s in mins.franjas_produccion
                                             and p is not None) else caben
                        # Regla dura (Coran: «solo debe haber», «quita que se solapen en cocina»).
                        m.Add(sum(presentes) <= tope)
                    if req <= 0:
                        continue
                    if any(s in e.x for e in extras):
                        # Lo que falte lo cubre un turno de extra. Con turnos puestos puede quedar un trozo que
                        # ningún turno de 3 h cubre sin pasarse del tope: solo entonces queda como hueco.
                        falta = 0
                        if con_puestos:
                            falta = self.hueco[d, s, area] = m.NewIntVar(0, req, f"hueco_{d}_{s}_{area}")
                            self.terminos.append((pesos.PESO_HUECO_PROHIBIDO, falta))
                        m.Add(sum(presentes) + falta >= req - puestos)
                        continue
                    h = m.NewIntVar(0, req, f"hueco_{d}_{s}_{area}")
                    self.hueco[d, s, area] = h
                    if area == "cocina" and s in mins.franjas_produccion:
                        exigido = req * p if p is not None else 0
                    else:
                        exigido = req
                    m.Add(sum(presentes) + h >= exigido - puestos)
                    peso = (pesos.PESO_HUECO if self.datos.dotacion.extra_permitido(area, s)
                            else pesos.PESO_HUECO_PROHIBIDO)
                    self.terminos.append((peso, h))

    def _cocina_sin_relevo(self) -> None:
        """Quien está en cocina al empezar el tramo sigue hasta el cierre: ni cortes ni relevos."""
        for d, mins in enumerate(self.minimos):
            if not mins.cocina_sin_relevo:
                continue
            a, b = mins.cocina_sin_relevo
            # Si lo puesto a mano ya parte el servicio, ese día no se puede exigir a los demás.
            a_mano = [sum(1 for s in range(a, b) if isinstance(self.en_area.get((w.id, d, s, "cocina")), int))
                      for w in self.trabajadores if (w.id, d) in self.fijas]
            a_mano += [sum(1 for s in range(a, b) if self.ajenos.get((d, s, "cocina")))]
            if any(0 < n < b - a for n in a_mano):
                continue
            for w in self.trabajadores:
                for s in range(a, b - 1):
                    uno = self.en_area.get((w.id, d, s, "cocina"), 0)
                    otro = self.en_area.get((w.id, d, s + 1, "cocina"), 0)
                    if not (isinstance(uno, int) and isinstance(otro, int)):
                        self.m.Add(uno == otro)

    def _extras_del_dia(self, d: int, mins: MinimosDia, area: Area) -> list[Jornada]:
        """Turnos de extra (3-9 h) donde se permiten: tantos como el pico de ese día."""
        dot = self.datos.dotacion
        if area not in dot.extras_areas:
            return []
        desde = max(dot.extras_desde, mins.apertura)
        if mins.cierre - desde < MIN_FRANJAS_TURNO:
            return []
        k = max((mins.de(area)[s] for s in range(desde, mins.cierre)), default=0)
        extras = [self._jornada(f"extra_{area}_{d}_{n}", desde, mins.cierre) for n in range(k)]
        for a, b in zip(extras, extras[1:]):
            self.m.Add(a.trabaja >= b.trabaja)
        for n, e in enumerate(extras):
            self.terminos.append((pesos.PESO_HUECO, e.largo))
            self.terminos.append((pesos.PESO_TURNO_EXTRA, e.trabaja))
            if n:
                self.terminos.append((pesos.PESO_SEGUNDO_EXTRA_DIA, e.trabaja))
        self.extras[d, area] = extras
        return extras

    # --- horas --------------------------------------------------------------------------
    def _horas(self, blandas: bool) -> None:
        m = self.m
        for w in self.trabajadores:
            minimo, maximo = horas_objetivo(w, self.datos)
            total = self._total_franjas(w.id)
            lo, hi = int(minimo * 2), int(maximo * 2)
            # Lo puesto a mano puede pasar de su máximo: se avisa, y a esa persona no se le añade más.
            puestas = self.n_fijas.get(w.id, set())
            # Horas de más (Coran, 22 dic 2026): quien se ofrece puede pasar de su máximo, pero solo con
            # franjas dentro de lo que ofreció: lo trabajado fuera de eso sigue sin pasar de su máximo.
            de_mas = int(horas_mas_permitidas(w, self.datos) * 2)
            ofrecidas = sum(1 for d, s in puestas if self.datos.ofrecido(w.id, self.datos.dias[d], s))
            hi_fuera = max(hi, len(puestas) - ofrecidas)
            hi = max(hi, len(puestas) - de_mas)
            fuera = total
            if de_mas:
                fuera = total - ofrecidas - sum(v for (wid, d), j in self.jornadas.items() if wid == w.id
                                    for s, v in j.x.items() if self.datos.ofrecido(w.id, self.datos.dias[d], s))
                mas = m.NewIntVar(0, de_mas, f"de_mas_{w.id}")
                m.Add(mas >= total - hi)
                reparto = m.NewIntVar(0, de_mas, f"de_mas_reparto_{w.id}")
                m.Add(reparto >= mas - REPARTO_DESDE)
                self.terminos.append((pesos.PESO_HORA_DE_MAS, mas))
                self.terminos.append((pesos.PESO_HORA_DE_MAS_REPARTO, reparto))
            if not blandas:
                # Coran (7 dic): nadie pasa de su contrato; si le sobran horas, se le informa.
                m.Add(total <= hi + de_mas)
                if de_mas:
                    m.Add(fuera <= hi_fuera)
                sobrante = m.NewIntVar(0, max(lo, 0), f"sobrante_{w.id}")
                m.Add(sobrante >= lo - total)
                self.terminos.append((pesos.PESO_HORA_SOBRANTE, sobrante))
            else:
                falta = m.NewIntVar(0, hi + 200, f"falta_{w.id}")
                sobra = m.NewIntVar(0, 200, f"sobra_{w.id}")
                m.Add(total + falta >= lo)
                m.Add(total - sobra <= hi + de_mas)
                if de_mas:
                    m.Add(fuera - sobra <= hi_fuera)
                self.terminos.append((pesos.PESO_HORAS_BLANDAS, falta))
                self.terminos.append((pesos.PESO_HORAS_BLANDAS, sobra))

    # --- descanso de 12 h -----------------------------------------------------------------
    def _descanso(self) -> None:
        m = self.m
        lunes = self.datos.lunes
        ultimos: dict[str, int] = {}
        for t in self.datos.historial.turnos_semana_anterior:
            fin_abs = (t.fecha - lunes).days * FRANJAS_DIA + t.fin
            ultimos[t.trabajador_id] = max(ultimos.get(t.trabajador_id, fin_abs), fin_abs)
        for w in self.trabajadores:
            j0 = self.jornadas.get((w.id, 0))
            if w.id in ultimos and j0:
                m.Add(j0.inicio >= ultimos[w.id] + DESCANSO_FRANJAS).OnlyEnforceIf(j0.trabaja)
            for d in range(6):
                a, b = self.jornadas.get((w.id, d)), self.jornadas.get((w.id, d + 1))
                if a and b:
                    m.Add(b.inicio + FRANJAS_DIA - a.fin >= DESCANSO_FRANJAS).OnlyEnforceIf(
                        [a.trabaja, b.trabaja])
                elif b and (w.id, d) in self.fijas:
                    m.Add(b.inicio + FRANJAS_DIA - self.fijas[w.id, d][1] >= DESCANSO_FRANJAS).OnlyEnforceIf(b.trabaja)
                elif a and (w.id, d + 1) in self.fijas:
                    m.Add(self.fijas[w.id, d + 1][0] + FRANJAS_DIA - a.fin >= DESCANSO_FRANJAS).OnlyEnforceIf(a.trabaja)
        # El domingo, respetando lo que ya tiene el lunes siguiente.
        for t in self.datos.historial.turnos_semana_siguiente:
            domingo = self.jornadas.get((t.trabajador_id, 6))
            if domingo and t.fecha == lunes + timedelta(7):
                m.Add(t.inicio + FRANJAS_DIA - domingo.fin >= DESCANSO_FRANJAS).OnlyEnforceIf(domingo.trabaja)

    # --- 2 días libres seguidos -----------------------------------------------------------
    def _libres(self) -> None:
        m = self.m
        for w in self.trabajadores:
            pares = []
            for d in range(6):
                par = m.NewBoolVar(f"par_{w.id}_{d}")
                m.Add(self.dia[w.id, d] + par <= 1)
                m.Add(self.dia[w.id, d + 1] + par <= 1)
                pares.append(par)
            # Si lo puesto a mano ya no deja dos días seguidos, no se exige (lo avisa el validador).
            if any((w.id, d) not in self.fijas and (w.id, d + 1) not in self.fijas for d in range(6)):
                m.Add(sum(pares) >= 1)

    # --- días seguidos ----------------------------------------------------------------------
    def _dias_seguidos(self) -> None:
        """Ningún tramo de MAX_DIAS_SEGUIDOS + 1 días, contando la semana anterior, se trabaja entero."""
        lunes = self.datos.lunes
        antes = {(t.trabajador_id, (t.fecha - lunes).days) for t in self.datos.historial.turnos_semana_anterior}
        for w in self.trabajadores:
            for d in range(7):
                previos = sum((w.id, v) in antes for v in range(d - MAX_DIAS_SEGUIDOS, 0))
                dias = range(max(0, d - MAX_DIAS_SEGUIDOS), d + 1)
                puestos = sum((w.id, v) in self.fijas for v in dias)
                # Dentro de la semana ya lo impiden los dos libres seguidos, salvo que haya turnos puestos.
                if previos + len(dias) <= MAX_DIAS_SEGUIDOS or not (previos or puestos):
                    continue
                self.m.Add(sum(self.dia[w.id, v] for v in dias) <= max(MAX_DIAS_SEGUIDOS - previos, puestos))

    # --- reglas de la casa ----------------------------------------------------------------
    def _peticiones_libre(self) -> None:
        """Día libre reservado: no trabaja ese día y libra también el anterior o el siguiente.

        Muy caro de incumplir, pero no imposible: el horario se hace siempre (Coran, 7 dic 2026).
        """
        m = self.m
        activos = {w.id for w in self.trabajadores}
        for p in self.datos.peticiones:
            if p.tipo != "libre" or p.trabajador_id not in activos:
                continue
            d = (p.fecha - self.datos.lunes).days
            self.terminos.append((pesos.PESO_PETICION_LIBRE, self.dia[p.trabajador_id, d]))
            vecinos = []
            for v in (d - 1, d + 1):
                if 0 <= v < 7:
                    b = m.NewBoolVar(f"libre_pegado_{p.trabajador_id}_{v}")
                    m.Add(self.dia[p.trabajador_id, v] == 0).OnlyEnforceIf(b)
                    vecinos.append(b)
            if vecinos:
                falla = m.NewBoolVar(f"libre_sin_pegar_{p.trabajador_id}_{d}")
                m.AddBoolOr(vecinos + [falla])
                self.terminos.append((pesos.PESO_PETICION_LIBRE, falla))

    def _apertura_cierre(self) -> None:
        """Alguien con permiso abre (franja de apertura) y cierra (cierre − 1); si no, holgura cara."""
        m = self.m
        for d, mins in enumerate(self.minimos):
            if mins.cierre == 0:
                continue
            for franja, permiso in ((mins.apertura, "puede_abrir"), (mins.cierre - 1, "puede_cerrar")):
                presentes = [self.en_area[w.id, d, franja, ar] for w in self.trabajadores if getattr(w, permiso)
                             for ar in AREAS if (w.id, d, franja, ar) in self.en_area]
                holgura = m.NewBoolVar(f"holgura_{permiso}_{d}")
                m.Add(sum(presentes) + holgura >= 1)
                self.terminos.append((pesos.PESO_APERTURA_CIERRE, holgura))

    def _extra_acompanado(self) -> None:
        """Un extra no se queda solo en sala: en cada media hora con extras, alguien de contrato en sala.

        Muy caro de incumplir, pero no imposible: si la plantilla no llega, el horario se hace igual y el
        validador avisa de dónde queda solo (Coran, 10 dic 2026)."""
        m = self.m
        for (d, area), extras in self.extras.items():
            if area != "sala":
                continue
            for s in range(N_FRANJAS):
                en_extra = [e.x[s] for e in extras if s in e.x]
                if not en_extra:
                    continue
                fijos = [self.en_area[w.id, d, s, "sala"] for w in self.trabajadores
                         if (w.id, d, s, "sala") in self.en_area]
                solo = m.NewBoolVar(f"extra_solo_{d}_{s}")
                for x in en_extra:
                    m.Add(solo >= x - sum(fijos))
                self.terminos.append((pesos.PESO_EXTRA_SOLO, solo))
        # Alguien de fuera puesto a mano tampoco se queda solo.
        for d, s, area in sorted(self.ajenos):
            if area != "sala":
                continue
            fijos = [self.en_area[w.id, d, s, "sala"] for w in self.trabajadores if (w.id, d, s, "sala") in self.en_area]
            solo = m.NewBoolVar(f"ajeno_solo_{d}_{s}")
            m.Add(solo >= 1 - sum(fijos))
            self.terminos.append((pesos.PESO_EXTRA_SOLO, solo))

    def _dias_fuertes(self) -> None:
        """Festivo y víspera: la plantilla no libra y el extra cuesta más, así los extras van a días normales."""
        for d, fecha in enumerate(self.datos.dias):
            if fecha not in self.fuertes:
                continue
            for e in self.extras.get((d, "sala"), []):
                self.terminos.append((pesos.PESO_EXTRA_DIA_FUERTE, e.largo))
            for w in self.trabajadores:
                trabaja = self.dia[w.id, d]
                if not isinstance(trabaja, int):  # ausente (vacaciones, baja, compensación): no cuenta
                    self.terminos.append((pesos.PESO_LIBRA_DIA_FUERTE, 1 - trabaja))

    def _indicador(self, w: str, d: int, tipo: str, valor=None):
        """Booleana que vale 1 solo si ese día trabaja y su turno cumple la condición."""
        j = self.jornadas.get((w, d))
        if j is None:
            return None
        m = self.m
        b = m.NewBoolVar(f"ind_{tipo}_{w}_{d}")
        m.Add(b <= j.trabaja)
        if tipo == "turno":
            ini, fin = valor
            if ini not in j.st or (fin - 1) not in j.x:
                m.Add(b == 0)
            else:
                m.Add(b <= j.st[ini])
                m.Add(b <= j.x[fin - 1])
                if fin in j.x:
                    m.Add(b <= 1 - j.x[fin])
        elif tipo == "mañana":
            for s, v in j.x.items():
                if s >= 23:
                    m.Add(b <= 1 - v)
        elif tipo == "tarde":
            for s, v in j.x.items():
                if s < 16:
                    m.Add(b <= 1 - v)
        elif tipo == "inicio":
            if valor in j.st:
                m.Add(b <= j.st[valor])
            else:
                m.Add(b == 0)
        return b

    def _penaliza_dias(self, peso: int, w: str, d: int, tipo: str, valor=None) -> None:
        b = self._indicador(w, d, tipo, valor)
        if b is not None:
            self.terminos.append((peso, self.dia[w, d] - b))

    def _preferencias(self) -> None:
        h = self.datos.historial
        for w in self.trabajadores:
            for d in range(7):
                if w.turno_preferido:
                    if self.horas_blandas:
                        self._penaliza_dias(pesos.PESO_TURNO_PREFERIDO, w.id, d, "turno", w.turno_preferido)
                    elif (w.id, d) in self.jornadas:
                        # Turno fijo (Jecko 10-18, producción): obligatorio los días que trabaja.
                        b = self._indicador(w.id, d, "turno", w.turno_preferido)
                        self.m.Add(b == self.jornadas[w.id, d].trabaja)
                if w.preferencia:
                    self._penaliza_dias(pesos.PESO_PREFERENCIA_FIJA, w.id, d, w.preferencia)
                if w.solo and (w.id, d) in self.jornadas:
                    # «Solo tardes/mañanas»: obligatorio siempre (también al relajar horas); lo que no
                    # pueda cubrir va a extras.
                    b = self._indicador(w.id, d, w.solo)
                    self.m.Add(b == self.jornadas[w.id, d].trabaja)
            for dia, valor in w.preferencias_dia:
                d = dia - 1
                if not 0 <= d < 7:
                    continue
                if valor == "librar":
                    self.terminos.append((pesos.PESO_PREFERENCIA_HABITUAL, self.dia[w.id, d]))
                elif valor in ("manana", "tarde"):
                    tipo = "mañana" if valor == "manana" else "tarde"
                    self._penaliza_dias(pesos.PESO_PREFERENCIA_HABITUAL, w.id, d, tipo)
            if w.horas_max is not None:
                total = self._total_franjas(w.id)
                extra = self.m.NewIntVar(0, 2 * 40 + len(self.n_fijas.get(w.id, ())), f"extra_{w.id}")
                self.m.Add(extra >= total - int(horas_objetivo(w, self.datos)[0] * 2))
                self.terminos.append((pesos.PESO_HORAS_EXTRA_FLEXIBLE, extra))
            fines = h.fines_trabajados.get(w.id, 0)
            if fines:
                for d in (5, 6):
                    self.terminos.append((pesos.PESO_FIN_SEMANA * fines, self.dia[w.id, d]))
            if h.domingos_libres_3_semanas.get(w.id) == 0:
                self.terminos.append((pesos.PESO_DOMINGO_MES, self.dia[w.id, 6]))
        for p in self.datos.peticiones:
            if p.tipo in ("mañana", "tarde") and p.trabajador_id in {w.id for w in self.trabajadores}:
                d = (p.fecha - self.datos.lunes).days
                self._penaliza_dias(pesos.PESO_PETICION_TURNO, p.trabajador_id, d, p.tipo)
        for t in h.turnos_semana_anterior:
            d = t.fecha.weekday()
            if any(w.id == t.trabajador_id for w in self.trabajadores):
                self._penaliza_dias(pesos.PESO_CONTINUIDAD, t.trabajador_id, d, "inicio", t.inicio)
        for c in self.cambios_area:
            self.terminos.append((pesos.PESO_CAMBIO_AREA, c))

    # --- resolver -----------------------------------------------------------------------
    def resolver(self, limite_segundos: float):
        self.m.Minimize(sum(p * e for p, e in self.terminos))
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = limite_segundos
        solver.parameters.num_workers = 8
        solver.parameters.random_seed = 0
        estado = solver.Solve(self.m)
        return solver, estado

    def cuadrante(self, solver: cp_model.CpSolver) -> Cuadrante:
        turnos: list[Turno] = []
        for (wid, d), j in self.jornadas.items():
            if not solver.Value(j.trabaja):
                continue
            franjas = sorted(s for s, v in j.x.items() if solver.Value(v))
            areas = tuple(next(ar for ar in AREAS if (wid, d, s, ar) in self.en_area
                               and solver.Value(self.en_area[wid, d, s, ar])) for s in franjas)
            turnos.append(Turno(wid, self.datos.dias[d], franjas[0], franjas[-1] + 1, areas))
        huecos: list[Hueco] = []
        for d, fecha in enumerate(self.datos.dias):
            for area in AREAS:
                perfil = [solver.Value(self.hueco[d, s, area]) if (d, s, area) in self.hueco else 0
                          for s in range(36)]
                huecos += perfil_a_huecos(fecha, area, perfil)
                for e in self.extras.get((d, area), []):
                    if solver.Value(e.trabaja):
                        franjas = [s for s, v in e.x.items() if solver.Value(v)]
                        huecos.append(Hueco(fecha, area, min(franjas), max(franjas) + 1))
        turnos.sort(key=lambda t: (t.fecha, t.inicio, t.trabajador_id))
        return Cuadrante(self.datos.lunes, tuple(turnos), tuple(huecos))


_ESTADOS = {cp_model.OPTIMAL: "optimo", cp_model.FEASIBLE: "factible"}


def horas_sobrantes(c: Cuadrante, datos: DatosSemana) -> dict[str, float]:
    """Horas de contrato que no hacen falta esta semana, por persona."""
    sobran = {}
    for w in datos.activos():
        hechas = sum(t.horas for t in c.turnos if t.trabajador_id == w.id and not t.extra)
        minimo = horas_objetivo(w, datos)[0]
        if hechas < minimo:
            sobran[w.id] = minimo - hechas
    return sobran


def _sin_turnos(datos: DatosSemana, modelo: Modelo) -> Cuadrante:
    """Último recurso: ningún turno y todos los mínimos como huecos para extras."""
    huecos: list[Hueco] = []
    for mins in modelo.minimos:
        for area in AREAS:
            perfil = [0 if area == "cocina" and s in mins.franjas_produccion else v
                      for s, v in enumerate(mins.de(area))]
            huecos += alargar_huecos(perfil_a_huecos(mins.fecha, area, perfil), mins.apertura, mins.cierre)
    return Cuadrante(datos.lunes, (), tuple(huecos))


def generar(datos: DatosSemana, limite_segundos: float = 120) -> Resultado:
    """Con 2 núcleos, 25 s dejaba a veces huecos prohibidos o de más; 120 s da semanas limpias."""
    t0 = _time.monotonic()
    modelo = Modelo(datos)
    solver, estado = modelo.resolver(limite_segundos)
    if estado in _ESTADOS:
        return _resultado(datos, modelo.cuadrante(solver), _ESTADOS[estado], t0)
    modelo = Modelo(datos, horas_blandas=True)
    solver, estado = modelo.resolver(limite_segundos)
    if estado not in _ESTADOS:
        return Resultado(_sin_turnos(datos, modelo), [Incidencia(
            "SIN_SOLUCION", None, None, "no se encontró horario en el tiempo dado; todo queda como hueco")],
            "horas_relajadas", _time.monotonic() - t0)
    return _resultado(datos, modelo.cuadrante(solver), "horas_relajadas", t0)


def _resultado(datos: DatosSemana, c: Cuadrante, estado: str, t0: float) -> Resultado:
    """El cuadrante lleva solo los turnos nuevos; las reglas y las horas van sobre la semana entera."""
    entera = Cuadrante(c.lunes, c.turnos + datos.fijos, c.huecos)
    return Resultado(c, validar(entera, datos), estado, _time.monotonic() - t0, horas_sobrantes(entera, datos))
