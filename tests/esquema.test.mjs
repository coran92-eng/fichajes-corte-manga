import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba } from './ayuda.mjs';
import { prepararEsquemaHorarios, ESQUEMA_HORARIOS } from '../api/_horarios-esquema.js';

const TABLAS = ['horario_fichas', 'horario_preferencias', 'horario_festivos', 'horario_especiales', 'horario_config', 'horario_solicitudes',
  'horario_ausencias', 'horario_semanas', 'horario_plazas', 'horario_peticiones', 'horario_huecos',
  'push_suscripciones'];

test('el esquema de horarios se prepara dos veces sin fallar y crea sus 12 tablas', async () => {
  const db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  await prepararEsquemaHorarios(db, { forzar: true });
  const r = await db.execute("SELECT name FROM sqlite_master WHERE type = 'table'");
  const hay = new Set(r.rows.map((f) => f.name));
  for (const t of TABLAS) assert.ok(hay.has(t), `falta ${t}`);
  assert.ok(ESQUEMA_HORARIOS.every((sql) => !sql.includes('${')), 'DDL sin interpolación');
});
