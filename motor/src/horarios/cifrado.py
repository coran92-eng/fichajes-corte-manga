"""Cifrado de los datos de la plantilla para el repositorio (que es público).

Mismo formato que `api/_horarios-cifrado.js`: AES-256-GCM para el texto y la llave AES cifrada con
la llave pública RSA de la app (OAEP + SHA-256). Solo la app puede descifrarlo.
"""
from __future__ import annotations

import base64
import os

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

_OAEP = padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None)
_b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731


def cifrar(publica_pem: str, texto: str) -> dict:
    publica = serialization.load_pem_public_key(publica_pem.encode())
    llave, iv = AESGCM.generate_key(bit_length=256), os.urandom(12)
    cifrado = AESGCM(llave).encrypt(iv, texto.encode("utf-8"), None)  # el texto cifrado lleva la etiqueta al final
    return {"version": 1, "llave": _b64(publica.encrypt(llave, _OAEP)), "iv": _b64(iv),
            "etiqueta": _b64(cifrado[-16:]), "datos": _b64(cifrado[:-16])}


def descifrar_para_pruebas(privada, sobre: dict) -> str:
    """Solo para las pruebas: en producción descifra la app, que es la única que tiene la privada."""
    llave = privada.decrypt(base64.b64decode(sobre["llave"]), _OAEP)
    datos = base64.b64decode(sobre["datos"]) + base64.b64decode(sobre["etiqueta"])
    return AESGCM(llave).decrypt(base64.b64decode(sobre["iv"]), datos, None).decode("utf-8")
