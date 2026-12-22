from datetime import timedelta

import pytest

from horarios.modelo import Peticion
from horarios.plazas import plazas_libranza, reserva_viable

from fabricas import LUNES, SABADO


@pytest.mark.datos_reales
def test_plazas_semana_11_enero(datos):  # dos personas ausentes esa semana
    p = plazas_libranza(datos)
    dias = [datos.lunes + timedelta(i) for i in range(7)]
    # Picos tras las revisiones de Coran: L-J y domingo 2 en sala; cocina nunca más de 1.
    assert [p[d]["sala"] for d in dias] == [3, 3, 3, 3, 1, 1, 3]
    assert [p[d]["cocina"] for d in dias] == [1, 1, 1, 1, 1, 1, 1]


def test_reserva_viable(fabrica):
    d = fabrica.justo_sin_holgura_el_sabado()
    assert not reserva_viable(d, Peticion("a", SABADO, "libre"))
    assert reserva_viable(d, Peticion("a", LUNES, "libre"))
