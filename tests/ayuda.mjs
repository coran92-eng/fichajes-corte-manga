// Utilidades de las pruebas: base de datos sqlite temporal, peticiones y respuestas falsas.
import { createClient } from '@libsql/client';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function baseDePrueba() {
  const dir = mkdtempSync(join(tmpdir(), 'horarios-'));
  return createClient({ url: 'file:' + join(dir, 'prueba.db') });
}
