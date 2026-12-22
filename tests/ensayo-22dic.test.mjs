// Lo que encontró el ensayo de la actualización completa (22 dic 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const lee = (r) => readFileSync(new URL(`../${r}`, import.meta.url), 'utf8');

test('caja y tareas: «sin PIN» solo si el servidor lo dice (a un empleado no se lo dice)', () => {
  for (const p of ['caja.html', 'tareas.html']) {
    assert.doesNotMatch(lee(p), /!\w+\.tiene_pin/, p);
    assert.equal(lee(p).match(/\.tiene_pin === false/g)?.length, 2, p);
  }
});

test('plantillas de tareas: tantos huecos como valores', () => {
  const m = lee('api/tareas.js').match(/INSERT INTO tarea_plantillas\s*\(([^)]*)\)\s*VALUES \(([^)]*)\)`,\s*args: \[familia_id, centroPlantilla,/);
  assert.ok(m);
  assert.equal(m[1].split(',').length, m[2].split(',').length);
  assert.equal(m[2].split(',')[1].trim(), '1', 'la primera versión es la 1');
});
