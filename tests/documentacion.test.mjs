// Una variable nueva sin explicar es algo que dejará de funcionar sin que nadie sepa por qué.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const raiz = new URL('../', import.meta.url);
const lee = (r) => readFileSync(new URL(r, raiz), 'utf8');

test('cada variable de entorno de api/ está en .env.example y en docs/variables.md', () => {
  const variables = new Set(readdirSync(new URL('api/', raiz)).flatMap((f) => [...lee(`api/${f}`).matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1])));
  const ejemplo = lee('.env.example');
  const doc = lee('docs/variables.md');
  for (const v of variables) {
    assert.match(ejemplo, new RegExp(`^${v}=`, 'm'), `${v} falta en .env.example`);
    assert.ok(doc.includes(`\`${v}\``), `${v} falta en docs/variables.md`);
  }
});
