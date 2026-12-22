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

/** Carga horas-mes.html con unos fichajes y horarios, y devuelve lo pintado del mes. */
async function horasMes(mes, { fichajes = [], horarios = [] }) {
  const codigo = [...leer('horas-mes.html').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('cargarResumen'));
  const { el, documento } = pagina(codigo, {
    hoy: msDeMadrid('2026-12-22', '12:00'),
    fetch: async (url) => {
      const u = new URL(url, 'http://x');
      const q = Object.fromEntries(u.searchParams);
      if (u.pathname === '/config.json') return json({ centros: ['Corte de Manga'] });
      if (u.pathname === '/api/empleados') return json([{ nombre: 'Carlos', rol: 'sala' }]);
      // Como las APIs: filtran por rango y los horarios, sin él, devuelven solo los 2000 más viejos.
      if (u.pathname === '/api/horarios') {
        return json(horarios.filter((h) => (!q.fecha_desde || h.fecha >= q.fecha_desde) && (!q.fecha_hasta || h.fecha <= q.fecha_hasta)).slice(0, 2000));
      }
      return json(fichajes.filter((f) => f.timestamp >= Number(q.desde) && f.timestamp < Number(q.hasta)).reverse());
    },
  });
  await documento.manejadores.DOMContentLoaded();
  el('inpMes').value = mes;
  el('selCentro').value = 'Corte de Manga';
  await el('selCentro').manejadores.change();
  const celdas = [...el('tablaContainer').innerHTML.match(/<tfoot>[\s\S]*<\/tfoot>/)[0].matchAll(/class="mono[^"]*">([^<]*)</g)].map((m) => m[1]);
  return { previsto: celdas[0], real: celdas[1] };
}
const F = (tipo, fecha, hora) => ({ empleado: 'Carlos', tipo, timestamp: msDeMadrid(fecha, hora) });

test('horas del mes: el turno de la última noche cuenta en el mes de su entrada', async () => {
  const fichajes = [
    F('entrada', '2026-11-30', '18:00'), F('inicio_descanso', '2026-11-30', '23:45'),
    F('fin_descanso', '2026-12-01', '00:15'), F('salida', '2026-12-01', '02:00'),
    F('entrada', '2026-12-01', '18:00'), F('salida', '2026-12-01', '20:00'),
  ];
  assert.equal((await horasMes('2026-11', { fichajes })).real, '7h 30m');
  assert.equal((await horasMes('2026-12', { fichajes })).real, '2h 00m');
});

test('horas del mes: «Previsto» pide solo el mes y no se pierde con muchos turnos antiguos', async () => {
  const viejo = { empleado: 'Carlos', fecha: '2026-01-02', hora_entrada: '10:00', hora_salida: '11:00' };
  const horarios = [...Array(2000).fill(viejo), { empleado: 'Carlos', fecha: '2026-12-31', hora_entrada: '18:00', hora_salida: '01:30' }];
  assert.equal((await horasMes('2026-12', { horarios })).previsto, '7h 30m');
});
