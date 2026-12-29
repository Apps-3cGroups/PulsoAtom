import { normalizeFapProductName as normalize, hasIdentifiedFapProductName } from './fap-product-name.js';
import { compareFapProducts } from './fap-product-similarity.js';

// These exclusions apply only to new extractions, never to historical decisions.
const nonProductName = /\b(?:sucursales|sucursal|farmacias?|faracias?|ubicacion|domicilio|horarios?|direccion|direcciones|ciudad|tienda|envio|locales|local|archivo|audio|multimedia|adjunto|documento|canje|puntos|fotografia)\b/;
const reference = /\b(?:parecid[oa]s?|alternativas?|sustitutos?|mismo componente|mismo principio activo|otra presentacion|el de la foto|algo para|esa marca|esa presentacion)\b/;
const nonProduct = /\b(?:canje|canjes|no (?:hay|tenemos|contamos con) (?:una |ninguna )?(?:sucursales|sucursal|farmacias?|tiendas?)|no (?:se )?vendemos al detalle|no se venden al detalle|no tenemos (?:ningun[oa] |nada )?parecid[oa]|tenemos la siguiente|le (?:ofrezco|puedo ofrecer))\b/;
const change = /\b(?:otra medicina|otro medicamento|otra presentacion|otro que|otro producto|otro para|otro similar|algo parecido|otra consulta|mismo componente|otra opcion|alguna alternativa)\b/;
const has = (text, name) => (' ' + text + ' ').includes(' ' + name + ' ');

function requestedProducts(evaluations) {
  const products = [];
  for (const evaluation of evaluations) {
    const descriptor = evaluation.results.find(r => r.variableId === 'productos_solicitados' && r.status === 'evaluado' && !r.error);
    if (!Array.isArray(descriptor?.value)) continue;
    for (const value of descriptor.value) {
      if (!hasIdentifiedFapProductName(value) || /,\s+[^\d]|@|https?:|[\p{Cc}]|(?:\d[ -]?){8}/u.test(value)) continue;
      const key = normalize(value);
      if (key.length < 3 || nonProductName.test(key) || reference.test(key) || /^(?:para|por|del cliente|lo que|la de|el de)\b/.test(key)) continue;
      if (!products.some(p => p.name === value.trim())) products.push({ key, name: value.trim() });
    }
  }
  return products;
}

// Collapse only co-located aliases. A specific pack may absorb its own short
// name, never another dose, active ingredient or variant (Plus, XR, etc.).
function uniqueProduct(hits) {
  const [longest, ...others] = hits.slice().sort((a,b) => b.key.length - a.key.length);
  if (!longest) return null;
  for (const other of others) {
    if (other.name === longest.name || compareFapProducts(other.name, longest.name).autoConfirmable) continue;
    if (longest.key.replace(/^jabon de bano de /, 'jabon de ') === other.key && longest.key !== other.key) continue;
    if (longest.key === other.key + ' adultos' || longest.key === other.key + ' infantil') continue;
    if (!longest.key.startsWith(other.key + ' ') ||
        !/^\d+(?: \d+)? (?:mg|g|ml|mcg|ui|tabletas?|capsulas?|comprimidos?|sobres?|unidades?)(?: de gelatina blanda)?$/.test(longest.key.slice(other.key.length + 1))) return null;
  }
  return longest;
}

export function resolveFapProduct(evaluations, messages, evidence) {
  const end = messages.indexOf(evidence);
  if (end < 0 || evidence.actor !== 'humano') return null;
  const reply = normalize(evidence.text);
  if (nonProduct.test(reply)) return null;
  const products = requestedProducts(evaluations);
  if (!products.length) return null;
  let start = 0;
  // A new file/request may refer to an entirely different product. A name
  // from OCR can only be used when it appears as text after that file.
  const maxIdleMs = 2 * 60 * 60 * 1000;
  for (let i = end - 1; i >= 0; i--) {
    const m = messages[i];
    if ((m.actor === 'cliente' && (/^\s*\[(archivo|imagen|audio|foto|documento)\]/i.test(m.text) || change.test(normalize(m.text))))
        || (m.actor === 'bot' && /bienvenid[oa] a /.test(normalize(m.text)))
        || (m.timestamp && Date.parse(messages[i + 1].timestamp) - Date.parse(m.timestamp) > maxIdleMs)) {
      start = i + 1;
      break;
    }
  }
  const history = messages.slice(start, end + 1).map(m => {
    const text = normalize(m.text);
    return { ...m, text, hits: products.filter(p => has(text, p.key)) };
  });
  const current = history.pop();
  const resolution = (p, message, method) => p && ({ name: p.name, messageId: message.id, method });
  if (current.hits.length) {
    const product = uniqueProduct(current.hits);
    if (!product) return null;
    const possibleVariants = products.filter(p => p.key.startsWith(product.key + ' ') && history.some(m => m.hits.includes(p)));
    if (possibleVariants.length && (!uniqueProduct([product, ...possibleVariants]) || /\d\s*(?:mg|ml|mcg|g|ui|cc|%|tabletas?|capsulas?)/i.test(evidence.text))) return null;
    return resolution(product, current, 'explicit');
  }

  // A shortened brand in the reply can refer to a full, previously attested
  // presentation. Do not infer a dose from a brand shared by several products.
  const short = products.filter(p => {
    const brand = p.key.split(' ')[0];
    return brand.length >= 5 && /^(?:\d|de \d)/.test(p.key.slice(brand.length + 1)) && has(reply, brand);
  });
  if (short.length) {
    const p = uniqueProduct(short);
    if (!p || /\d\s*(?:mg|ml|mcg|g|ui|cc|%|tabletas?|capsulas?)/i.test(evidence.text)) return null;
    const source = history.findLast(m => m.hits.includes(p));
    return source ? resolution(p, source, 'short_name') : null;
  }

  // Match an explicit spelling variant only against a product previously
  // spelled out. A dose or a partial word alone never establishes identity.
  const variants = products.filter(p => {
    if (!history.some(m => m.hits.includes(p)) || /\d/.test(p.key + reply)) return false;
    const words = p.key.split(' '), tokens = reply.split(' ');
    if (words.length < 2 || words.length > 6) return false;
    return tokens.some((_, i) => {
      const part = tokens.slice(i, i + words.length);
      return part.length === words.length && part.some((w,j) => w === words[j] && w.length >= 6)
        && compareFapProducts(p.name, part.join(' ')).kind === 'similar';
    });
  });
  if (variants.length) {
    const product = uniqueProduct(variants);
    return product && resolution(product, history.findLast(m => m.hits.includes(product)), 'spelling');
  }
  if (/\b(?:todo lo demas|los demas|el resto|solo tenemos \d+|solo tiene \d+)\b/.test(reply)) return null;

  // Walk back through the current request, including text recognized by Atom.
  // Do not jump across changes of intent or choose between items on a list.
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.hits.length) {
      const p = uniqueProduct(m.hits);
      if (!p || nonProduct.test(m.text)) return null;
      if (m.actor === 'bot' && !/\b(?:cliente|solicita|confirma|imagen|identifico|identificamos|pedido)\b/.test(m.text)) return null;
      // When several products were discussed, require a fresh customer
      // selection or an explicit reference in the reply.
      const other = history.slice(0, i).some(x => x.hits.length && !uniqueProduct([...x.hits,p]));
      if (other && (m.actor !== 'cliente' || history.length - i > 5)) return null;
      // Consecutive requests with no intervening answer are a basket, unless
      // the customer explicitly singles out the last item.
      const singledOut = history.slice(i + 1).some(x => x.actor === 'cliente' && /^(?:este|esta|ese|esa) (?:lo |la )?(?:tiene|hay|tienen)/.test(x.text));
      for (let j = i - 1; !singledOut && m.actor === 'cliente' && j >= 0 && history[j].actor !== 'humano'; j--) {
        const earlier = history[j];
        if (earlier.actor === 'cliente' && earlier.hits.length && !uniqueProduct([...earlier.hits, p])) return null;
      }
      return resolution(p, m, 'context');
    }
  }
  return null;
}
