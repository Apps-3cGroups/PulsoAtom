import { priceCents, priceCountries, PRICE_TOLERANCE_CENTS } from './price-policy.js';

// The catalog marks each product, but does not provide a country-wide final
// price. Enable only verified rules. Never derive a rate from an agent's quote.
export function finalPrice(country, product) {
  const raw = product.basePrice ?? product.price;
  const baseCents = priceCents(raw);
  if (!baseCents) return { reason: 'precio_no_disponible' };
  const unknown = { baseCents, reason: 'precio_final_sin_confirmar' };
  if (!priceCountries[country] || product.unit !== priceCountries[country].unit) return unknown;
  if (product.thirdTax !== '0') return unknown;
  if (product.taxable === '0') return { baseCents, taxPercent: 0, catalogCents: baseCents };
  if (country !== 'GT' || product.taxable !== '1') return unknown;
  // Compute from the original decimal precision and round once, half up.
  const [whole, fraction = ''] = String(raw).trim().split('.');
  const scale = 10n ** BigInt(fraction.length);
  const catalogCents = Number((BigInt(whole + fraction) * 112n + scale / 2n) / scale);
  return { baseCents, taxPercent: 12, catalogCents };
}

export function comparePrice(item, country, product) {
  const { baseCents, taxPercent, catalogCents, reason } = finalPrice(country, product);
  const reference = { ...product, basePrice: product.basePrice ?? product.price, baseCents, taxPercent,
    price: catalogCents ? (catalogCents / 100).toFixed(2) : null };
  const pending = { product: reference, catalogCents: null, differenceCents: null, value: null, status: 'no_evaluado' };
  if (reason) return { ...pending, reason };
  if (/\b(?:descuentos?|promociones|promoci[oó]n|ofertas?)\b/i.test(item.quote)) {
    return { ...pending, reason: 'alcance_no_comparable', catalogCents };
  }
  const differenceCents = Math.abs(item.quotedCents - catalogCents);
  const value = differenceCents > PRICE_TOLERANCE_CENTS ? 1 : 0;
  return { product: reference, catalogCents, differenceCents, value, status: 'evaluado',
    reason: value ? 'diferencia' : 'coincide' };
}

export function summarizePrices(result) {
  const different = result.cases.some(c => c.status === 'evaluado' && c.value === 1);
  const incomplete = result.cases.find(c => c.status !== 'evaluado');
  if (different || !incomplete) Object.assign(result, { status: 'evaluado', value: different ? 1 : 0,
    reason: different ? 'diferencia' : 'coincide' });
  else Object.assign(result, { status: 'no_evaluado', value: null, reason: incomplete.reason });
}
