"""El motor sin secretos: habla con la app con el token de GitHub y la plantilla va cifrada."""
import io
import json
import shutil
import subprocess
from datetime import date, datetime
from pathlib import Path

import pytest

from conftest import DATOS, GENTE
from esquema import bd_sembrada, crear_esquema
from horarios.bd import BdApp, BdSqlite
from horarios.cifrado import cifrar

RAIZ = Path(__file__).resolve().parents[2]


class Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_bdapp_manda_las_sentencias_a_la_app_con_el_token():
    enviado = []

    def abrir(req, timeout):
        enviado.append((req.full_url, req.headers["Authorization"], json.loads(req.data)))
        cuerpo = json.loads(req.data)
        if cuerpo.get("lote"):
            return Resp(b'{"ok": true}')
        return Resp(json.dumps({"filas": [{"nombre": "Paola"}], "cambiadas": 0}).encode())

    bd = BdApp("https://fichaje.example.app/", token=lambda: "tok-oidc", abrir=abrir)
    assert bd.ejecutar("SELECT nombre FROM empleados WHERE centro = ?", ("Corte de Manga",)) == [{"nombre": "Paola"}]
    bd.lote([("DELETE FROM horario_huecos WHERE lunes = ?", ("2027-01-11",))])
    url, auth, cuerpo = enviado[0]
    assert url == "https://fichaje.example.app/api/horarios?modulo=motor" and auth == "Bearer tok-oidc"
    assert cuerpo == {"op": "sql", "sentencias": [{"sql": "SELECT nombre FROM empleados WHERE centro = ?", "args": ["Corte de Manga"]}]}
    assert enviado[1][2]["lote"] is True


@pytest.mark.skipif(not shutil.which("node"), reason="hace falta node para descifrar como la app")
def test_lo_que_cifra_el_motor_lo_descifra_la_app(tmp_path):
    script = tmp_path / "par.mjs"
    script.write_text(
        f"import {{ generarParDeLlaves, descifrar }} from '{RAIZ / 'api' / '_horarios-cifrado.js'}';\n"
        "import {{ readFileSync, writeFileSync }} from 'node:fs';\n".replace("{{", "{").replace("}}", "}") +
        "const [modo, a, b] = process.argv.slice(2);\n"
        "if (modo === 'par') { const p = generarParDeLlaves(); writeFileSync(a, p.publica); writeFileSync(b, p.privada); }\n"
        "else { process.stdout.write(descifrar(readFileSync(a, 'utf8'), JSON.parse(readFileSync(b, 'utf8')))); }\n")
    pub, priv, sobre = tmp_path / "pub.pem", tmp_path / "priv.pem", tmp_path / "sobre.json"
    subprocess.run(["node", str(script), "par", str(pub), str(priv)], check=True)
    texto = json.dumps({"plantilla": {"trabajadores": [{"nombre": "Paola"}]}}, ensure_ascii=False)
    sobre.write_text(json.dumps(cifrar(pub.read_text(), texto)))
    salida = subprocess.run(["node", str(script), "des", str(priv), str(sobre)], check=True, capture_output=True, text=True)
    assert json.loads(salida.stdout) == json.loads(texto)


def test_la_plantilla_se_siembra_sola_la_primera_vez(tmp_path):
    from horarios.bd import asegurar_plantilla
    b = BdSqlite(tmp_path / "x.db")
    crear_esquema(b)
    assert asegurar_plantilla(b, DATOS, "Corte de Manga") == "sembrada"
    assert asegurar_plantilla(b, DATOS, "Corte de Manga") == "ya estaba"
    vacia = tmp_path / "sin"
    vacia.mkdir()
    c = BdSqlite(tmp_path / "y.db")
    crear_esquema(c)
    assert asegurar_plantilla(c, vacia, "Corte de Manga") == "sin datos"


def test_la_plantilla_cifrada_se_siembra_con_lo_que_descifra_la_app(tmp_path):
    from horarios.bd import asegurar_plantilla
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    privada = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    publica = privada.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    carpeta = tmp_path / "datos"
    carpeta.mkdir()
    for n in ("dotacion.json", "festivos.json", "especiales.json"):
        shutil.copy(DATOS / n, carpeta / n)
    texto = json.dumps({"plantilla": json.loads((DATOS / "plantilla.json").read_text()),
                        "ausencias": json.loads((DATOS / "ausencias.json").read_text())})
    (carpeta / "plantilla.cifrada.json").write_text(json.dumps(cifrar(publica, texto)))
    descifrados = []

    def descifrador(sobre):  # hace de la app: aquí, con la privada de la prueba
        from horarios.cifrado import descifrar_para_pruebas
        descifrados.append(1)
        return descifrar_para_pruebas(privada, sobre)

    b = BdSqlite(tmp_path / "x.db")
    crear_esquema(b)
    assert asegurar_plantilla(b, carpeta, "Corte de Manga", descifrador=descifrador) == "sembrada"
    assert descifrados == [1]
    assert {r["empleado"] for r in b.ejecutar("SELECT empleado FROM horario_fichas")} >= {GENTE["solo_sala"], GENTE["produccion"]}
    assert b.ejecutar("SELECT COUNT(*) AS n FROM horario_ausencias")[0]["n"] > 0


def test_lo_pedido_desde_la_app_lo_hace_la_siguiente_pasada(tmp_path):
    from zoneinfo import ZoneInfo
    from horarios.ciclo import ejecutar_ciclo
    bd = bd_sembrada(tmp_path / "f.db")
    bd.ejecutar("INSERT INTO horario_solicitudes (centro, lunes, accion, creado_en) VALUES ('Corte de Manga', '2027-01-04', 'abrir', 1)")
    avisos = []
    hechas = ejecutar_ciclo(bd, "Corte de Manga", datetime(2026, 12, 10, 12, 0, tzinfo=ZoneInfo("Europe/Madrid")),
                            avisos.append, DATOS / "dotacion.json", limite_segundos=10)
    assert "abierto 2027-01-04" in hechas
    assert bd.ejecutar("SELECT COUNT(*) AS n FROM horario_solicitudes")[0]["n"] == 0
