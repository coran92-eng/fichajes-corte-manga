// Los cambios de mes en las pantallas: vacaciones (flechas) y Horas del Mes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { msDeMadrid } from '../api/_reloj.js';

process.env.TZ = 'Europe/Madrid';
const leer = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

/** Página de mentira: cada id es un objeto que guarda lo pintado y sus manejadores. */
function pagina(codigo, { hoy, fetch }) {
  const els = new Map();
  const nuevo = () => ({
    value: '', innerHTML: '', textContent: '', manejadores: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(e, f) { this.manejadores[e] = f; },
    appendChild() {},
  });
  const el = (id) => { if (!els.has(id)) els.set(id, nuevo()); return els.get(id); };
  const documento = { getElementById: el, createElement: nuevo, manejadores: {}, addEventListener(e, f) { this.manejadores[e] = f; } };
  class Fecha extends Date { constructor(...a) { super(...(a.length ? a : [hoy])); } }
  const ctx = vm.createContext({
    document: documento, fetch, Date: Fecha, console, setTimeout, clearTimeout, encodeURIComponent,
    sessionStorage: { getItem: () => null }, localStorage: { getItem: () => null, setItem() {} }, confirm: () => true,
  });
  vm.runInContext(codigo, ctx);
  return { el, documento };
}
const json = (b) => ({ ok: true, status: 200, json: async () => b });
const reposo = () => new Promise((r) => setTimeout(r, 20));

test('vacaciones: el mes siguiente a diciembre es enero del año siguiente, y al revés', async () => {
  const pedidas = [];
  const { el } = pagina(leer('vacaciones.js'), {
    hoy: msDeMadrid('2026-12-22', '12:00'),
    fetch: async (url) => {
      pedidas.push(url);
      if (url === '/config.json') return json({ centros: ['Corte de Manga'] });
      return json({ festivos: [], coincidencias: [], personas: [], ausencias: [] });
    },
  });
  el('selCentro').value = 'Corte de Manga';
  await reposo();
  el('mesDespues').manejadores.click();
  await reposo();
  assert.equal(el('mesTexto').textContent, 'enero');
  assert.equal(el('anioTexto').textContent, 2027);
  assert.match(pedidas.filter((u) => u.includes('modulo=vacaciones')).at(-1), /anio=2027/);
  el('mesAntes').manejadores.click();
  await reposo();
  assert.equal(el('mesTexto').textContent, 'diciembre');
  assert.equal(el('anioTexto').textContent, 2026);
});

/** Carga horas-mes.html con la respuesta del cierre del mes y devuelve lo pintado y lo pedido. */
async function horasMes(mes, respuesta) {
  const codigo = [...leer('horas-mes.html').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('cargarResumen'));
  const pedidas = [];
  const { el, documento } = pagina(codigo, {
    hoy: msDeMadrid('2026-12-22', '12:00'),
    fetch: async (url) => {
      pedidas.push(url);
      return url === '/config.json' ? json({ centros: ['Corte de Manga'] }) : respuesta;
    },
  });
  await documento.manejadores.DOMContentLoaded();
  el('inpMes').value = mes;
  el('selCentro').value = 'Corte de Manga';
  await el('selCentro').manejadores.change();
  return { el, pedidas };
}

test('horas del mes: enseña las cifras del cierre del mes, sin calcular por su cuenta', async () => {
  const fila = (o) => ({ rol: 'sala', turnos_abiertos: 0, ...o });
  const { el, pedidas } = await horasMes('2026-12', json({ mes: '2026-12', desde: '2026-12-01', hasta: '2026-12-21', cerrado: false, filas: [
    fila({ nombre: 'Carlos', horario_h: 40, trabajado_h: 42.5 }),
    fila({ nombre: 'Marta', horario_h: 0, trabajado_h: 6, visitante: true, local_origen: 'La Sastreria BCN' }),
  ] }));
  assert.deepEqual(pedidas.filter((u) => u.startsWith('/api/')), ['/api/horarios?modulo=nominas&mes=2026-12&centro=Corte%20de%20Manga']);
  const pie = el('tablaContainer').innerHTML.match(/<tfoot>[\s\S]*<\/tfoot>/)[0];
  assert.deepEqual([...pie.matchAll(/class="mono[^"]*">([^<]*)</g)].map((m) => m[1]), ['40 h', '48,5 h', '+2,5 h']);
  assert.match(el('tablaContainer').innerHTML, /hasta el 21\/12/);
});

test('horas del mes: si el servidor no deja, se dice por qué', async () => {
  const { el } = await horasMes('2026-12', { ok: false, status: 403, json: async () => ({ error: 'Solo gerencia.' }) });
  assert.equal(el('status').textContent, 'Solo gerencia.');
  assert.equal(el('tablaContainer').innerHTML, '');
});
