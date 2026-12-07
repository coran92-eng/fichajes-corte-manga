"""Exporta un cuadrante a Excel y a imagen con el formato del cuadrante de Corte de Manga."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from PIL import Image, ImageDraw, ImageFont

from .modelo import Cuadrante, DatosSemana

COLOR = {"sala": "FFF057", "cocina": "1EA7FF", "extra": "FF4FB4", "libre": "929292", "ausencia": "E8261C"}
DIAS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]
N_COLUMNAS = 42          # medias horas de 07:00 a 04:00
COL_HORAS = 2 + N_COLUMNAS
_ETIQUETA_AUSENCIA = {"vacaciones": "VAC", "baja": "BAJA", "compensacion": "COMP"}


@dataclass
class Fila:
    nombre: str
    celdas: dict[int, str]       # franja → clave de COLOR
    texto: str = ""              # VAC / BAJA / COMP
    fondo: str | None = None     # color de toda la fila (libre o ausencia)
    horas: float = 0.0


def _filas_dia(c: Cuadrante, datos: DatosSemana, fecha: date) -> list[Fila]:
    activos = sorted(datos.activos(), key=lambda t: ("sala" not in t.areas,))
    filas: list[Fila] = []
    del_dia = [t for t in c.turnos if t.fecha == fecha]
    for w in activos:
        propios = [t for t in del_dia if t.trabajador_id == w.id and not t.extra]
        aus = next((a for a in datos.ausencias if a.trabajador_id == w.id and a.cubre(fecha)), None)
        if aus and not propios:
            filas.append(Fila(w.nombre, {}, _ETIQUETA_AUSENCIA[aus.tipo], "ausencia"))
            continue
        if not propios:
            filas.append(Fila(w.nombre, {}, "", "libre"))
            continue
        celdas = {s: area for t in propios for s, area in zip(range(t.inicio, t.fin), t.areas)}
        filas.append(Fila(w.nombre, celdas, horas=sum(t.horas for t in propios)))
    for t in (t for t in del_dia if t.extra):
        filas.append(Fila(t.trabajador_id, {s: "extra" for s in range(t.inicio, t.fin)}, horas=t.horas))
    for n, h in enumerate((h for h in c.huecos if h.fecha == fecha), start=1):
        filas.append(Fila(f"Extra {n} ({h.area})", {s: "extra" for s in range(h.inicio, h.fin)},
                          horas=(h.fin - h.inicio) / 2))
    return filas


_DEJAVU = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")


def fuente(tamano: int = 11):
    """Fuente con acentos (la de Pillow por defecto no tiene «é»)."""
    if _DEJAVU.exists():
        return ImageFont.truetype(str(_DEJAVU), tamano)
    return ImageFont.load_default()


def _columna(franja: int) -> int:
    return 3 + franja


def exportar_excel(c: Cuadrante, datos: DatosSemana, ruta: Path) -> None:
    wb = Workbook()
    ws = wb.active
    ws.title = f"Semana {c.lunes.isoformat()}"
    ws.column_dimensions["A"].width = 18
    for col in range(2, COL_HORAS):
        ws.column_dimensions[get_column_letter(col)].width = 2.6
    ws.column_dimensions[get_column_letter(COL_HORAS)].width = 6
    fill = {k: PatternFill("solid", fgColor="FF" + v) for k, v in COLOR.items()}
    fila = 1
    for fecha in datos.dias:
        ws.cell(fila, 1, f"{DIAS[fecha.weekday()]} {fecha:%d/%m/%Y}").font = Font(bold=True, color="FFC00000")
        for col in range(2, COL_HORAS, 2):
            hora = (7 + (col - 2) // 2) % 24
            ws.cell(fila, col, hora).alignment = Alignment(horizontal="center")
        ws.cell(fila, COL_HORAS, "h").font = Font(bold=True)
        fila += 1
        for f in _filas_dia(c, datos, fecha):
            ws.cell(fila, 1, f.nombre).font = Font(bold=True)
            if f.fondo:
                for col in range(2, COL_HORAS):
                    ws.cell(fila, col).fill = fill[f.fondo]
                if f.texto:
                    ws.cell(fila, 20, f.texto).font = Font(bold=True)
            for s, clave in f.celdas.items():
                ws.cell(fila, _columna(s)).fill = fill[clave]
            if f.horas:
                ws.cell(fila, COL_HORAS, f.horas)
            fila += 1
        fila += 1
    wb.save(ruta)


def exportar_png(c: Cuadrante, datos: DatosSemana, ruta: Path) -> None:
    ancho_nombre, ancho_celda, alto, ancho_horas = 130, 18, 20, 44
    bloques = [(fecha, _filas_dia(c, datos, fecha)) for fecha in datos.dias]
    alto_total = sum((len(f) + 2) * alto for _, f in bloques) + alto
    ancho = ancho_nombre + N_COLUMNAS * ancho_celda + ancho_horas
    im = Image.new("RGB", (ancho, alto_total), "white")
    dr = ImageDraw.Draw(im)
    letra = fuente()
    rgb = {k: tuple(int(v[i:i + 2], 16) for i in (0, 2, 4)) for k, v in COLOR.items()}
    y = alto // 2
    for fecha, filas in bloques:
        dr.text((4, y + 4), f"{DIAS[fecha.weekday()]} {fecha:%d/%m}", fill=(192, 0, 0), font=letra)
        for i in range(0, N_COLUMNAS, 2):
            dr.text((ancho_nombre + i * ancho_celda + 2, y + 4), str((7 + i // 2) % 24), fill="black", font=letra)
        y += alto
        for f in filas:
            dr.text((4, y + 4), f.nombre, fill="black", font=letra)
            x0 = ancho_nombre
            if f.fondo:
                dr.rectangle([x0, y, x0 + N_COLUMNAS * ancho_celda, y + alto - 1], fill=rgb[f.fondo])
                if f.texto:
                    dr.text((x0 + 18 * ancho_celda, y + 4), f.texto, fill="black", font=letra)
            for s, clave in f.celdas.items():
                xs = x0 + (1 + s) * ancho_celda
                dr.rectangle([xs, y, xs + ancho_celda - 1, y + alto - 1], fill=rgb[clave])
            for i in range(N_COLUMNAS + 1):
                xs = x0 + i * ancho_celda
                dr.line([xs, y, xs, y + alto], fill=(220, 220, 220))
            dr.line([x0, y + alto - 1, x0 + N_COLUMNAS * ancho_celda, y + alto - 1], fill=(220, 220, 220))
            if f.horas:
                dr.text((x0 + N_COLUMNAS * ancho_celda + 6, y + 4), f"{f.horas:g}", fill="black", font=letra)
            y += alto
        y += alto
    im.save(ruta)
