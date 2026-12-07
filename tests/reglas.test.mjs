import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaDePlaza, comprobarPeticion } from '../api/_horarios-reglas.js';

const SEMANA = { lunes: '2027-01-11', abre_en: 1000, cierra_en: 9000, estado: 'abierta' };
const SALA = { empleado: 'Paola', areas: 'sala' };
const base = (o = {}) => ({
  tipo: 'libre', fecha: '2027-01-13', ficha: SALA, semana: SEMANA, ahora: 5000,
  misPeticiones: [], ocupadasDia: 0, plazasDia: 2, festivos: [], ausencias: [], peticionesMes: [], ...o,
});
const motivo = (o) => comprobarPeticion(base(o)).motivo;

test('área de la plaza: solo cocina va a cocina; el resto, a sala', () => {
  assert.equal(areaDePlaza({ areas: 'cocina' }), 'cocina');
  assert.equal(areaDePlaza({ areas: 'sala,cocina' }), 'sala');
  assert.equal(areaDePlaza({ areas: 'sala' }), 'sala');
});

test('un día libre con plaza y dentro de plazo se acepta', () => {
  assert.deepEqual(comprobarPeticion(base()), { ok: true });
  assert.deepEqual(comprobarPeticion(base({ tipo: 'tarde', ocupadasDia: 5, plazasDia: 0 })), { ok: true });
});

test('fuera de plazo', () => {
  assert.match(motivo({ ahora: 500 }), /plazo/);
  assert.match(motivo({ ahora: 9000 }), /plazo/);
  assert.match(motivo({ semana: { ...SEMANA, estado: 'cerrada' } }), /plazo/);
});

test('día que no es de esa semana', () => {
  assert.match(motivo({ fecha: '2027-01-18' }), /semana/);
});

test('un solo día libre por semana y una petición por día', () => {
  assert.match(motivo({ misPeticiones: [{ fecha: '2027-01-15', tipo: 'libre' }] }), /ya tienes un día libre/i);
  assert.match(motivo({ tipo: 'manana', misPeticiones: [{ fecha: '2027-01-13', tipo: 'tarde' }] }), /ya tienes una petición ese día/i);
});

test('de vacaciones o de baja ese día', () => {
  assert.match(motivo({ ausencias: [{ desde: '2027-01-10', hasta: '2027-01-20' }] }), /vacaciones o de baja/);
  assert.match(motivo({ ausencias: [{ desde: '2026-11-16', hasta: '' }] }), /vacaciones o de baja/);
});

test('sin plazas', () => {
  assert.match(motivo({ ocupadasDia: 2, plazasDia: 2 }), /No quedan plazas/);
});

test('máximo un sábado, domingo o festivo pedido al mes', () => {
  const finde = { fecha: '2027-01-16' };
  assert.deepEqual(comprobarPeticion(base(finde)), { ok: true });
  assert.match(motivo({ ...finde, peticionesMes: [{ fecha: '2027-01-03', tipo: 'libre' }] }), /este mes/);
  // Un festivo entre semana cuenta igual; uno de otro mes, no.
  assert.match(motivo({ peticionesMes: [{ fecha: '2027-01-06', tipo: 'libre' }], festivos: ['2027-01-06', '2027-01-13'] }), /este mes/);
  assert.deepEqual(comprobarPeticion(base({ ...finde, peticionesMes: [{ fecha: '2026-12-26', tipo: 'libre' }] })), { ok: true });
});
