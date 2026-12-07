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


APP_URL = "https://fichaje-corte-manga.vercel.app"


def _bd(a):
    """sqlite local (--sqlite), Turso directo (si están sus variables) o, en GitHub Actions, a través de
    la app con el token OIDC (sin secretos)."""
    import os
    from .bd import BdApp, BdSqlite, BdTurso, token_oidc
    if a.sqlite:
        return BdSqlite(a.sqlite)
    url, token = os.environ.get("TURSO_DATABASE_URL"), os.environ.get("TURSO_AUTH_TOKEN")
    if url and token:
        return BdTurso(url, token)
    if os.environ.get("ACTIONS_ID_TOKEN_REQUEST_URL"):
        return BdApp(os.environ.get("APP_URL") or APP_URL, token_oidc())
    raise SystemExit("Sin base de datos: --sqlite RUTA, TURSO_DATABASE_URL + TURSO_AUTH_TOKEN, "
                     "o GitHub Actions con permiso id-token")


DOTACION = Path(__file__).resolve().parents[2] / "datos" / "dotacion.json"


def _sembrar(a) -> int:
    import json
    import shutil
    import tempfile
    from .bd import sembrar
    bd = _bd(a)
    carpeta = Path(a.datos)
    with tempfile.TemporaryDirectory() as tmp:
        if not (carpeta / "plantilla.json").exists() and (carpeta / "plantilla.cifrada.json").exists():
            datos = json.loads(bd.descifrar(json.loads((carpeta / "plantilla.cifrada.json").read_text(encoding="utf-8"))))
            for n in ("festivos.json", "especiales.json"):
                if (carpeta / n).exists():
                    shutil.copy(carpeta / n, Path(tmp) / n)
            (Path(tmp) / "plantilla.json").write_text(json.dumps(datos["plantilla"], ensure_ascii=False), encoding="utf-8")
            (Path(tmp) / "ausencias.json").write_text(json.dumps(datos.get("ausencias", []), ensure_ascii=False), encoding="utf-8")
            carpeta = Path(tmp)
        faltan = sembrar(bd, carpeta, a.centro)
    print("Sembrado." + (f" No están en Fichajes (revisa el nombre): {', '.join(faltan)}" if faltan else ""))
    return 0


def _cifrar(a) -> int:
    """Cifra plantilla.json y ausencias.json con la llave pública de la app (para el repositorio)."""
    import json
    import urllib.request
    from .cifrado import cifrar
    origen = a.clave_publica
    if origen.startswith("http"):
        with urllib.request.urlopen(origen, timeout=30) as r:
            publica = json.loads(r.read())["clave_publica"]
    else:
        publica = Path(origen).read_text(encoding="utf-8")
    carpeta = Path(a.datos)
    texto = json.dumps({"plantilla": json.loads((carpeta / "plantilla.json").read_text(encoding="utf-8")),
                        "ausencias": json.loads((carpeta / "ausencias.json").read_text(encoding="utf-8"))}, ensure_ascii=False)
    Path(a.salida).write_text(json.dumps(cifrar(publica, texto), indent=1), encoding="utf-8")
    print(f"Cifrado en {a.salida}")
    return 0


def _ciclo(a) -> int:
    import os
    from datetime import datetime
    from .ciclo import MADRID, avisador_http, ejecutar_ciclo
    from .bd import BdApp, asegurar_plantilla
    ahora = datetime.fromisoformat(a.ahora).replace(tzinfo=MADRID) if a.ahora else datetime.now(MADRID)
    bd = _bd(a)
    plantilla = asegurar_plantilla(bd, Path(a.dotacion).parent, a.centro, descifrador=getattr(bd, "descifrar", None))
    print("plantilla:", plantilla)
    if plantilla == "sin datos":
        print("Aún no hay plantilla en la base: no se hace nada.")
        return 0
    token = bd._token if isinstance(bd, BdApp) else None
    app_url = os.environ.get("APP_URL") or (APP_URL if token else None)
    hechas = ejecutar_ciclo(
        bd, a.centro, ahora, avisador_http(app_url, os.environ.get("MOTOR_SECRET"), token),
        Path(a.dotacion), a.segundos,
        abrir=date.fromisoformat(a.abrir) if a.abrir else None,
        generar=date.fromisoformat(a.generar) if a.generar else None)
    print("\n".join(hechas) or "nada que hacer")
    return 0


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
    for nombre, ayuda, func in (("sembrar", "copia los JSON de datos/ a la base de Fichajes", _sembrar),
                                ("ciclo", "abre plazos, cierra, genera y avisa (cada hora)", _ciclo)):
        o = sub.add_parser(nombre, help=ayuda)
        o.add_argument("--centro", default="Corte de Manga")
        o.add_argument("--sqlite", help="usar una base sqlite local en vez de Turso")
        o.set_defaults(func=func)
        if nombre == "sembrar":
            o.add_argument("--datos", default=str(DOTACION.parent))
        else:
            o.add_argument("--abrir", help="abrir ya el plazo de la semana de este lunes")
            o.add_argument("--generar", help="generar ya la semana de este lunes")
            o.add_argument("--ahora", help="hora a usar (pruebas), AAAA-MM-DDTHH:MM")
            o.add_argument("--segundos", type=float, default=180)
            o.add_argument("--dotacion", default=str(DOTACION))
    c = sub.add_parser("cifrar", help="cifra la plantilla con la llave pública de la app (para el repositorio)")
    c.add_argument("--clave-publica", default=APP_URL + "/api/horarios?modulo=motor-clave",
                   help="URL de la app o archivo .pem")
    c.add_argument("--datos", default=str(DOTACION.parent))
    c.add_argument("--salida", default=str(DOTACION.parent / "plantilla.cifrada.json"))
    c.set_defaults(func=_cifrar)
    a = p.parse_args(argv)
    return a.func(a)


if __name__ == "__main__":
    sys.exit(main())
