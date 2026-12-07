"""Línea de comandos: python -m horarios generar|validar ..."""
from __future__ import annotations

import argparse
import sys
from datetime import date
from pathlib import Path

from .carga import cargar_cuadrante, cargar_datos, guardar_cuadrante
from .generador import generar
from .informe import informe_jornadas
from .modelo import franja_a_hora
from .salidas import DIAS, exportar_excel, exportar_png
from .validador import validar


def _linea(i) -> str:
    fecha = f"{DIAS[i.fecha.weekday()]} {i.fecha:%d/%m}" if i.fecha else "semana"
    return f"{i.codigo}\t{i.trabajador_id or '-'}\t{fecha}\t{i.detalle}"


def _generar(a) -> int:
    lunes = date.fromisoformat(a.lunes)
    datos = cargar_datos(Path(a.datos), lunes)
    r = generar(datos, a.segundos)
    destino = Path(a.salida) / lunes.isoformat()
    destino.mkdir(parents=True, exist_ok=True)
    guardar_cuadrante(r.cuadrante, destino / "cuadrante.json")
    exportar_png(r.cuadrante, datos, destino / "cuadrante.png")
    exportar_excel(r.cuadrante, datos, destino / "cuadrante.xlsx")
    incidencias = r.incidencias + [i for i in validar(r.cuadrante, datos) if i not in r.incidencias]
    (destino / "incidencias.txt").write_text("\n".join(_linea(i) for i in incidencias) + "\n", encoding="utf-8")
    huecos = [f"{DIAS[h.fecha.weekday()]} {h.fecha:%d/%m}\t{h.area}\t"
              f"{franja_a_hora(h.inicio):%H:%M}-{franja_a_hora(h.fin):%H:%M}" for h in r.cuadrante.huecos]
    (destino / "huecos.txt").write_text("\n".join(huecos) + "\n", encoding="utf-8")
    inf = informe_jornadas(r.cuadrante, datos)
    sobran = [f"{w}\t{h:g} h" for w, h in inf["horas_sobrantes"].items()]
    faltan = [f"{a}\t{h:g} h" for a, h in inf["horas_que_faltan"].items()]
    podrian = [f"{p['empleado']}\t{p['area']}\thasta {p['horas_hasta_40']:g} h más" for p in inf["podrian_hacerlas"]]
    (destino / "informe_horas.txt").write_text(
        "Horas que sobran (contrato sin usar)\n" + ("\n".join(sobran) or "ninguna") +
        "\n\nHoras que faltan (van a extras)\n" + ("\n".join(faltan) or "ninguna") +
        "\n\nPodrían hacerlas en lugar de extras\n" + ("\n".join(podrian) or "nadie") + "\n", encoding="utf-8")
    print(f"{r.estado} en {r.segundos:.1f} s · {len(r.cuadrante.turnos)} turnos · "
          f"{len(huecos)} huecos para extras · {len(incidencias)} incidencias · "
          f"horas sobrantes: {', '.join(sobran) or 'ninguna'} · "
          f"faltan: {', '.join(faltan) or 'nada'} → {destino}")
    return 0


def _validar(a) -> int:
    datos = cargar_datos(Path(a.datos), date.fromisoformat(a.lunes))
    incidencias = validar(cargar_cuadrante(Path(a.cuadrante)), datos)
    for i in incidencias:
        print(_linea(i))
    return 1 if incidencias else 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="horarios")
    sub = p.add_subparsers(dest="orden", required=True)
    g = sub.add_parser("generar", help="genera el cuadrante de una semana")
    g.add_argument("--lunes", required=True)
    g.add_argument("--datos", required=True)
    g.add_argument("--salida", required=True)
    g.add_argument("--segundos", type=float, default=120)
    g.set_defaults(func=_generar)
    v = sub.add_parser("validar", help="comprueba un cuadrante")
    v.add_argument("--cuadrante", required=True)
    v.add_argument("--lunes", required=True)
    v.add_argument("--datos", required=True)
    v.set_defaults(func=_validar)
    a = p.parse_args(argv)
    return a.func(a)


if __name__ == "__main__":
    sys.exit(main())
