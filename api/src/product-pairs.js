import { normalizeFapProductName as normalize, hasIdentifiedFapProductName } from './services/fap-product-name.js';

export const productPairInstructions = `Para asistente_confundio_producto extrae product_pairs: pares de una solicitud del cliente y su respuesta del bot o asesor. Cada par lleva request_message_id, response_message_id, requested_product y responded_product (fragmentos literales del mensaje respectivo, con concentración y presentación si aparecen), y relation: respuesta, alternativa o incierto. Nunca infieras nombres desde fotos, audios, pronombres o precios solos. Relaciona cada producto por contexto; no cruces pedidos diferentes ni mensajes anteriores a la solicitud. Una alternativa ofrecida explícitamente, una aclaración, negación o corrección no prueba confusión. product_scope_complete solo es true si cubriste todos los intercambios de productos sin ambigüedad. Devuelve [] y false cuando no puedas extraerlos. El valor binario es una hipótesis: Pulso solo publicará la decisión después de consultar el catálogo.`;
export function productPairProperties(messageIds) {
  const id = { type: 'string', ...(messageIds ? { enum: messageIds } : {}) };
  const name = { type: 'string', minLength: 2, maxLength: 160 };
  return { product_scope_complete: { type: 'boolean' }, product_pairs: { type: 'array', maxItems: 20,
    items: { type: 'object', additionalProperties: false, properties: {
      request_message_id: id, response_message_id: id, requested_product: name, responded_product: name,
      relation: { type: 'string', enum: ['respuesta', 'alternativa', 'incierto'] },
    }, required: ['request_message_id', 'response_message_id', 'requested_product', 'responded_product', 'relation'] } } };
}
export function validProductPair(pair, conversation) {
  if (!pair || typeof pair !== 'object' || Object.keys(pair).length !== 5
    || !['respuesta', 'alternativa', 'incierto'].includes(pair.relation)) return false;
  const ri = conversation.messages.findIndex(m => m.id === pair.request_message_id),
    ai = conversation.messages.findIndex(m => m.id === pair.response_message_id);
  if (ri < 0 || ai <= ri || conversation.messages[ri].actor !== 'cliente'
    || !['humano', 'bot'].includes(conversation.messages[ai].actor)) return false;
  return [['requested_product', ri], ['responded_product', ai]].every(([key, index]) => {
    const value = pair[key];
    return typeof value === 'string' && value.length >= 2 && value.length <= 160 && value === value.trim()
      && hasIdentifiedFapProductName(value) && conversation.messages[index].text.toLocaleLowerCase('es').includes(value.toLocaleLowerCase('es'));
  });
}
export function validProductExtraction(item, conversation) {
  return typeof item?.product_scope_complete === 'boolean' && Array.isArray(item.product_pairs)
    && item.product_pairs.length <= 20 && item.product_pairs.every(p => validProductPair(p, conversation))
    && new Set(item.product_pairs.map(pairKey)).size === item.product_pairs.length;
}
export const pairKey = p => JSON.stringify([p.request_message_id, p.response_message_id,
  normalize(p.requested_product), normalize(p.responded_product), p.relation]);
export function agreedProductPairs(evaluations, conversation, flagId) {
  const extracts = evaluations.map(e => e.results.find(r => r.variableId === flagId && !r.error)?.productExtraction);
  if (extracts.length !== 2 || extracts.some(e => !validProductExtraction(e, conversation))) return { pairs: [], complete: false };
  const sets = extracts.map(e => new Set(e.product_pairs.map(pairKey)));
  const pairs = extracts[0].product_pairs.filter(p => sets[1].has(pairKey(p)));
  return { pairs, complete: extracts.every(e => e.product_scope_complete) && sets.every(s => s.size === pairs.length) };
}
