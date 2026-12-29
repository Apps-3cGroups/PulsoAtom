import test from 'node:test';
import assert from 'node:assert/strict';
import { fapStatusLabel } from '../src/services/fapVerification.js';

test('solo indica una espera para verificaciones realmente en curso', () => {
  assert.match(fapStatusLabel({ pendingCode: 'en_cola' }), /En cola/);
  assert.match(fapStatusLabel({ pendingCode: 'vinculo_de_fa_sin_verificar' }), /vincular al asesor/);
  assert.match(fapStatusLabel({ pendingCode: 'deteccion_sin_consenso' }), /no coinciden/);
  assert.match(fapStatusLabel({ pendingCode: 'nombre_del_faltante_sin_identificar' }), /identificar el producto/);
  assert.match(fapStatusLabel({ status: 'evaluado', value: 1 }), /Sin registro/);
});
