import subprocess
import sys

from conftest import DATOS, REF


def test_cli_validar_referencia():
    r = subprocess.run([sys.executable, "-m", "horarios", "validar", "--cuadrante", str(REF),
                        "--lunes", "2026-11-16", "--datos", str(DATOS)], capture_output=True, text=True)
    assert r.returncode == 1 and "DESCANSO_12H" in r.stdout
