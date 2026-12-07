const currencies = new Set(['HNL', 'USD', 'GTQ', 'NIO', 'CRC', 'MXN', 'DOP']);
export function formatPriceCents(cents, currency) {
  if (!Number.isSafeInteger(cents) || cents < 0 || !currencies.has(currency)) return 'No disponible';
  return new Intl.NumberFormat('es-HN', { style: 'currency', currency, currencyDisplay: 'code',
    minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
}
