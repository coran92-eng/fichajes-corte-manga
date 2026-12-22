import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { baseDePrueba, crearEmpleados } from './ayuda.mjs';
import { prepararEsquemaHorarios } from '../api/_horarios-esquema.js';
import { comprobarSemana, MAX_DIAS_SEGUIDOS } from '../api/_reglas-semana.js';

// Los mismos casos que motor/tests/test_reglas_compartidas.py: el validador del motor y la comprobación
// al publicar dicen lo mismo.
const COMUN = JSON.parse(readFileSync(new URL('../motor/tests/casos_reglas.json', import.meta.url), 'utf8'));
const CENTRO = 'Corte de Manga';

test('el límite de días seguidos es el mismo que en el motor', () => {
  assert.equal(MAX_DIAS_SEGUIDOS, COMUN.max_dias_seguidos);
});

for (const caso of COMUN.casos) {
  test(`reglas al publicar: ${caso.nombre}`, async () => {
    const db = baseDePrueba();
    await crearEmpleados(db, []);
    await prepararEsquemaHorarios(db, { forzar: true });
    const meter = (tabla, fila) => db.execute({
      sql: `INSERT INTO ${tabla} (${Object.keys(fila).join(', ')}) VALUES (${Object.keys(fila).map(() => '?').join(', ')})`,
      args: Object.values(fila),
    });
    for (const f of caso.fichas) await meter('horario_fichas', { centro: CENTRO, ...f });
    for (const t of caso.turnos) await meter('horarios', { centro: CENTRO, semana: '', creado_en: 0, rol_primera: 'sala', ...t });
    for (const a of caso.ausencias || []) await meter('horario_ausencias', a);
    for (const p of caso.peticiones || []) await meter('horario_peticiones', { centro: CENTRO, lunes: COMUN.lunes, creado_en: 0, ...p });
    for (const x of caso.disponibilidad || []) await meter('horario_disponibilidad', { centro: CENTRO, lunes: COMUN.lunes, creado_en: 0, ...x });
    for (const x of caso.pedidas || []) await meter('horario_disponibilidad_semana', { centro: CENTRO, lunes: COMUN.lunes, ...x });
    const res = await comprobarSemana(db, { centro: CENTRO, lunes: COMUN.lunes });
    const orden = (a) => a.map((x) => JSON.stringify(x)).sort();
    assert.deepEqual(orden(res.map((i) => [i.codigo, i.empleado, i.fecha])), orden(caso.esperado));
    for (const i of res) assert.ok(i.texto, 'cada regla se explica');
  });
}
