from openpyxl import load_workbook
from PIL import Image

from horarios.salidas import exportar_excel, exportar_png

from conftest import GENTE


def test_excel_colores(tmp_path, cuadrante_ejemplo, datos):
    exportar_excel(cuadrante_ejemplo, datos, tmp_path / "c.xlsx")
    ws = load_workbook(tmp_path / "c.xlsx").active
    fila = next(r for r in range(1, 40) if ws.cell(r, 1).value == GENTE["produccion"])
    assert ws.cell(fila, 3 + 5).fill.fgColor.rgb == "FF1EA7FF"


def test_png_tiene_cocina(tmp_path, cuadrante_ejemplo, datos):
    exportar_png(cuadrante_ejemplo, datos, tmp_path / "c.png")
    im = Image.open(tmp_path / "c.png").convert("RGB")
    assert im.width >= 800 and (0x1E, 0xA7, 0xFF) in set(im.getdata())
