import { normalizeFapProductName as normalize, hasIdentifiedFapProductName } from './services/fap-product-name.js';
import { priceCents, priceCountries } from './price-policy.js';

const contains = (text, name) => ` ${normalize(text)} `.includes(` ${normalize(name)} `);
const currencyOf = (token, country) => {
  const text = token.toUpperCase().replace(/[.\s]/g, '');
  if (['L', 'HNL', 'LEMPIRAS'].includes(text)) return 'HNL';
  if (['Q', 'GTQ', 'QUETZALES'].includes(text)) return 'GTQ';
  if (['C$', 'NIO', 'CORDOBAS', 'CÓRDOBAS'].includes(text)) return 'NIO';
  if (['₡', 'CRC', 'COLONES'].includes(text)) return 'CRC';
  if (['RD$', 'DOP'].includes(text)) return 'DOP';
  if (text === 'MXN') return 'MXN';
  if (text === '$') return ['MX', 'DO'].includes(country) ? priceCountries[country].currency : 'USD';
  return ['USD', 'US$', 'DOLARES', 'DÓLARES'].includes(text) ? 'USD' : null;
};
const marker = '(?:HNL|USD|US\\$|GTQ|NIO|CRC|MXN|DOP|RD\\$|C\\$|L\\.?|Q|₡|\\$)';
const number = '\\d+(?:[.,]\\d+)*';
function quotedCents(value) {
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(value)) return priceCents(value.replaceAll(',', ''));
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(value)) return priceCents(value.replaceAll('.', '').replace(',', '.'));
  if (/^\d+(?:[.,]\d{1,2})?$/.test(value)) return priceCents(value.replace(',', '.'));
  return null;
}
export function explicitAmounts(text, country) {
  const found = [];
  const prefix = new RegExp(`(?<![\\p{L}\\p{N}])(${marker})\\s*(${number})(?![\\p{L}\\p{N}.,])`, 'giu');
  const suffix = new RegExp(`(?<![\\p{L}\\p{N}.,+-])(${number})\\s*(lempiras|d[oó]lares|quetzales|c[oó]rdobas|colones|HNL|USD|GTQ|NIO|CRC|MXN|DOP)(?![\\p{L}\\p{N}])`, 'giu');
  for (const m of text.matchAll(prefix)) found.push({ start: m.index, end: m.index + m[0].length, cents: quotedCents(m[2]), currency: currencyOf(m[1], country), literal: m[0] });
  for (const m of text.matchAll(suffix)) if (!found.some(v => m.index < v.end && m.index + m[0].length > v.start)) found.push({ start: m.index, end: m.index + m[0].length, cents: quotedCents(m[1]), currency: currencyOf(m[2], country), literal: m[0] });
  if (!found.length) {
    const labeled = new RegExp(`\\b(?:precio(?:\\s+(?:es|de))?|cuesta|vale|valor(?:\\s+de)?)\\s*[:=]?\\s*(${number})(?![\\p{L}\\p{N}.,])`, 'giu');
    for (const m of text.matchAll(labeled)) found.push({ start: m.index, end: m.index + m[0].length, cents: quotedCents(m[1]), currency: priceCountries[country]?.currency, literal: m[0] });
  }
  return found.sort((a, b) => a.start - b.start);
}
export function agreedProductNames(evaluations, messages) {
  const sets = evaluations.map(e => {
    const row = e.results?.find(r => r.variableId === 'productos_solicitados' && r.status === 'evaluado' && !r.error);
    return Array.isArray(row?.value) ? row.value.filter(name => typeof name === 'string' && name.length <= 160
      && hasIdentifiedFapProductName(name) && messages.some(m => contains(m.text, name))) : [];
  });
  if (sets.length !== 2) return [];
  return [...new Map(sets[0].filter(name => sets[1].some(other => normalize(name) === normalize(other))).map(name => [normalize(name), name.trim()])).values()];
}
export function extractPriceClaims(conversation, names) {
  const claims = [];
  for (const [index, message] of conversation.messages.entries()) {
    if (!['humano', 'bot'].includes(message.actor)) continue;
    for (const [lineIndex, line] of String(message.text || '').split(/\n|;/).entries()) {
      const amounts = explicitAmounts(line, conversation.country);
      if (!amounts.length) continue;
      const claim = { messageId: String(message.id), timestamp: message.timestamp, quote: message.text,
        line: line.trim(), lineIndex, quotedCents: amounts[0].cents, currency: amounts[0].currency, amountLiteral: amounts[0].literal };
      const direct = names.filter(name => contains(line, name));
      const context = conversation.messages.slice(Math.max(0, index - 4), index).map(m => m.text).join('\n');
      const nearby = names.filter(name => contains(context, name));
      const remainder = normalize(line.slice(0, amounts[0].start) + ' ' + line.slice(amounts[0].end));
      const priceOnly = remainder.split(' ').every(word => !word || /^(?:el|la|los|las|un|una|es|son|a|en|de|por|cada|precio|valor|cuesta|vale|tiene|costo|si|disponible|caja|cajas|frasco|frascos|botella|botellas|tableta|tabletas|capsula|capsulas|ampolla|ampollas|unidad|unidades|jeringa|jeringas|sobre|sobres|blister|pieza|piezas)$/.test(word));
      const candidates = direct.length ? direct : priceOnly ? nearby : [];
      claim.productName = candidates.length === 1 ? candidates[0] : null;
      claim.context = direct.length ? line : `${context}\n${line}`;
      if (amounts.length !== 1 || claim.quotedCents === null || claim.quotedCents <= 0) claim.reason = 'precio_ambiguo';
      else if (amounts[0].currency !== priceCountries[conversation.country]?.currency) claim.reason = 'moneda_distinta';
      else if (/\b(total|env[ií]o|domicilio|flete|descuento|promoci[oó]n|oferta|combo|paquete promocional|desde|aproximad\w*|antes|normalmente|regular|mayoreo|impuesto|subtotal|no|agotad[oa]|ofrezco|alternativa)\b|\d\s*%|\d\s*[x×]\s*\d/i.test(line)) claim.reason = 'alcance_no_comparable';
      else if (!claim.productName) claim.reason = 'producto_sin_identificar';
      // Multiple packs and unspecified totals are withheld; never divide a total
      // by an inferred quantity or infer a per-tablet price from a box price.
      else if (/(?:\b[2-9]\d*|\bdos|\btres|\bcuatro|\bcinco)\s+(?:cajas?|frascos?|botellas?|ampollas?|unidades?|bl[ií]ster(?:es)?)\b/i.test(line)
        || /\bpor\s+(?:los|las|ambos|ambas)\b/i.test(line)) claim.reason = 'cantidad_sin_identificar';
      claims.push(claim);
    }
  }
  return claims;
}

const forms = {
  caja: /\bcajas?\b/, tableta: /\b(?:tabletas?|pastillas?|comprimidos?)\b/, capsula: /\bcapsulas?\b/,
  frasco: /\bfrascos?\b/, botella: /\bbotellas?\b/, ampolla: /\bampollas?\b/,
  jeringa: /\bjeringas?\b/, sobre: /\bsobres?\b/, blister: /\bblister(?:es)?\b/, pieza: /\bpiezas?\b/,
};
export function samePresentation(claim, product) {
  const expected = Object.entries(forms).find(([, pattern]) => pattern.test(normalize(product.presentation)))?.[0];
  const line = normalize(claim.line);
  const specifications = text => [...String(text).toLowerCase().matchAll(/\b(\d+(?:[.,]\d+)?)\s*(mcg|mg|kg|g|ml|cl|litros?|ui)\b/g)]
    .map(m => `${Number(m[1].replace(',', '.'))}:${m[2]}`);
  const catalogSpecifications = specifications(product.name);
  if (specifications(claim.line).some(value => !catalogSpecifications.includes(value))) return false;
  const pack = normalize(product.name).match(/\b(\d+)\s+(?:de\s+\d+\s+)?(comprimidos?|tabletas?|capsulas?|ampollas?|jeringas?|sobres?)\b/);
  const quantities = [...line.matchAll(/\b(\d+)\s+(?:de\s+\d+\s+)?(?:comprimidos?|tabletas?|pastillas?|capsulas?|ampollas?|jeringas?|sobres?|piezas?|unidades?)\b/g)];
  if (quantities.some(m => Number(m[1]) !== Number(pack?.[1] || 1))) return false;
  if (pack && Number(pack[1]) > 1) {
    const quotedPack = normalize(`${claim.productName} ${claim.line}`).match(/\b(\d+)\s+(?:de\s+\d+\s+)?(?:comprimidos?|tabletas?|capsulas?|ampollas?|jeringas?|sobres?)\b/);
    if (!quotedPack || Number(quotedPack[1]) !== Number(pack[1])) return false;
  }
  const explicit = Object.entries(forms).filter(([, pattern]) => pattern.test(line)).map(([form]) => form);
  if (explicit.length === 1) return expected && explicit[0] === expected;
  if (explicit.length > 1) return false;
  // A fully named catalog presentation or an indivisible item can be compared.
  // The packaging factors are never used to manufacture an alternative price.
  return !!expected && (normalize(claim.productName) === normalize(product.name)
    || Number(product.purchaseUnit) === 1 && Number(product.fractionUnit) === 1);
}
