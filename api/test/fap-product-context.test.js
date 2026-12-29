import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveFapProduct } from '../src/services/fap-product-context.js';
import { runtimeConfiguration } from '../src/automation-configuration.js';

const resolve = (names, turns, reply = 'Se encuentra agotado') => {
  const messages = [...turns, ['humano', reply]].map(([actor, text], i) => ({ id: String(i), actor, text }));
  const evaluations = names.map(name => ({ results: [{ variableId: 'productos_solicitados', status: 'evaluado', value: [name] }] }));
  const saved = JSON.stringify({ evaluations, messages });
  const result = resolveFapProduct(evaluations, messages, messages.at(-1));
  assert.equal(JSON.stringify({ evaluations, messages }), saved);
  return result?.name ?? null;
};
const filler = Array.from({length: 10}, () => ['cliente','Gracias']);

test('recupera producto explícito del bot y el pedido posterior a una cotización distinta', () => {
  assert.equal(resolve(['Condyline 0,5%'], [['cliente','[archivo]'],['bot','En la imagen identifico Condyline 0,5%'], ...filler]), 'Condyline 0,5%');
  assert.equal(resolve(['Pico Prep','Lainco Simple'], [['cliente','Pico prep'],['humano','Precio final'],['cliente','Lainco Simple'],['cliente','Este lo tiene?']]),'Lainco Simple');
  assert.equal(resolve(['Molutrex'], [['cliente','Precio de Molutrex'], ...filler]),'Molutrex');
});
test('conserva presentación e identifica la abreviatura solo cuando es inequívoca', () => {
  assert.equal(resolve(['Mestinon','Mestinon 20 tabletas'], [],'Mestinon 20 tabletas agotado'),'Mestinon 20 tabletas');
  assert.equal(resolve(['Trayenta 5 mg'], [['cliente','Trayenta 5mg']], 'La Trayenta está agotada'),'Trayenta 5 mg');
  assert.equal(resolve(['Trayenta 5 mg','Trayenta 10 mg'], [['cliente','Trayenta 5 mg y Trayenta 10 mg']], 'La Trayenta está agotada'),null);
  assert.equal(resolve(['Trayenta 5 mg'], [['cliente','Trayenta 5 mg']], 'La Trayenta 10 mg está agotada'),null);
  assert.equal(resolve(['Producto A 5mg','Producto A 10mg'], [['cliente','Producto A 5mg y Producto A 10mg']]),null);
  assert.equal(resolve(['Soladek','Soladek adultos'], [['cliente','Soladek adultos']]),'Soladek adultos');
});
test('evita usar una lista, un cambio de tema, sustituto, adjunto o una sucursal como producto', () => {
  assert.equal(resolve(['Uno','Dos'], [['cliente','Uno'],['cliente','Dos']]),null);
  for (const text of ['[archivo]', 'Otro que tenga el mismo componente', 'Otra opción']) {
    assert.equal(resolve(['Molutrex'],[['cliente','Molutrex'],['cliente',text]]),null);
  }
  for (const text of ['esa faracia','el medicamento que solicita','[archivo]','la sucursal','ese producto']) {
    assert.equal(resolve([text],[['cliente',text]]),null);
  }
  assert.equal(resolve(['Biotin Plus'],[],'Esa presentación no nos ingresa, tenemos la siguiente: Biotin Plus'),null);
  assert.equal(resolve(['Termo'],[['cliente','Termo']],'No está disponible para canje'),null);
  assert.equal(resolve(['Molutrex'],[['cliente','Molutrex']],'No tenemos sucursales en esa zona'),null);
});
test('distingue un nombre con error de escritura de otro producto cotizado', () => {
  assert.equal(resolve(['Linprel','Algho antigripal'],[['cliente','Algho antigripal'],['humano','Linprel']], 'El algo antigripal se nos agotó, todo lo demás sí hay'),null);
  assert.equal(resolve(['Muestra antigripal'],[['cliente','Muestra antigripal']], 'Muetsra antigripal se agotó'),'Muestra antigripal');
});
test('ambos modelos comparten criterios en trabajos nuevos, con prioridad de la personalización', () => {
  const config = { timeoutMs:{}, prompts:{ mode:'shared',shared:'base',byItem:{} } };
  const a = runtimeConfiguration(config);
  assert.deepEqual(a['clef-local'].itemPrompts,a['gemma-local'].itemPrompts);
  assert.match(a['clef-local'].itemPrompts.faltante_agotado,/Inventario parcial/);
  config.prompts.byItem.faltante_agotado = {mode:'shared',shared:'Personalizado'};
  assert.equal(runtimeConfiguration(config)['gemma-local'].itemPrompts.faltante_agotado,'Personalizado');
  assert.notEqual(a['clef-local'].itemPrompts.faltante_agotado,'Personalizado');
});
