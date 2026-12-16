import { hasIdentifiedFapProductName } from './fap-product-name.js';

export const FAP_SIMILARITY_VERSION = 1;
const stop = new Set(['el', 'la', 'los', 'las', 'de', 'del', 'un', 'una', 'con', 'por', 'en', 'caja', 'cajas']);
const aliases = { miligramos: 'mg', miligramo: 'mg', microgramos: 'mcg', microgramo: 'mcg',
  gramos: 'g', gramo: 'g', gr: 'g', mililitros: 'ml', mililitro: 'ml', litros: 'l', litro: 'l',
  tabletas: 'tableta', tabs: 'tableta', tab: 'tableta', comprimidos: 'comprimido', comp: 'comprimido',
  capsulas: 'capsula', caps: 'capsula', cap: 'capsula', ampollas: 'ampolla', sobres: 'sobre',
  frascos: 'frasco', piezas: 'pieza', unidades: 'unidad', blisters: 'blister', jeringas: 'jeringa',
  inyecciones: 'inyeccion', gotas: 'gota', parches: 'parche', ovulos: 'ovulo', supositorios: 'supositorio' };
const units = new Set(['mg', 'mcg', 'g', 'kg', 'ml', 'l', 'ui', 'mmol', 'meq', '%']);
const forms = new Set(['tableta', 'comprimido', 'capsula', 'ampolla', 'sobre', 'frasco', 'pieza', 'unidad',
  'blister', 'jeringa', 'inyeccion', 'gota', 'jarabe', 'crema', 'gel', 'solucion', 'suspension', 'inyectable',
  'parche', 'ovulo', 'supositorio', 'inhalador']);
const numeric = value => /^\d/.test(value);
const decimal = value => {
  const [whole, fraction = ''] = value.replace(',', '.').split('.');
  const tail = fraction.replace(/0+$/, '');
  return `${whole.replace(/^0+(?=\d)/, '')}${tail ? `.${tail}` : ''}`;
};
const sorted = values => [...values].sort().join('|');

function parse(value) {
  const raw = String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\+/g, ' plus ')
    .replace(/(?<![\d])[.,](?=\d)/g, '0.');
  const parts = (raw.match(/\d+(?:[.,]\d+)?|\p{L}+|[%/]/gu) || [])
    .map(token => numeric(token) ? decimal(token) : aliases[token] || token).filter(t => !stop.has(t));
  // Treat x as a pack separator only after a unit/form and before a quantity.
  // A modifier such as "Faptest X" remains part of the product name.
  const tokens = parts.filter((token, i) => !(token === 'x' && (units.has(parts[i - 1]) || forms.has(parts[i - 1])) && numeric(parts[i + 1] || '')));
  const names = tokens.filter(t => !numeric(t) && !units.has(t) && !forms.has(t) && t !== '/');
  const measures = tokens.flatMap((token, i) => numeric(token) && (units.has(tokens[i + 1]) || forms.has(tokens[i + 1]))
    ? [`${tokens[i + 1]}:${token}`] : []);
  const bareNumbers = tokens.filter((token, i) => numeric(token) && !units.has(tokens[i + 1]) && !forms.has(tokens[i + 1]));
  return { names, measures, bareNumbers, forms: tokens.filter(t => forms.has(t)),
    units: tokens.filter(t => units.has(t)), slashCount: tokens.filter(t => t === '/').length,
    ambiguousNumber: /(?<!\d)[1-9]\d{0,2}[.,]\d{3}(?!\d)/.test(raw)
      || tokens.some((token, i) => token === '/' && numeric(tokens[i - 1] || '') && numeric(tokens[i + 1] || '')),
    key: JSON.stringify([sorted(names), sorted(measures), sorted(bareNumbers), sorted(tokens.filter(t => forms.has(t))),
      sorted(tokens.filter(t => units.has(t))), tokens.filter(t => t === '/').length,
      // Preserve dose associations in combinations and ratios. Reordering
      // ingredients must never swap their respective concentrations.
      measures.length > 1 || names.length > 1 && measures.length || tokens.includes('/') ? tokens.join(' ') : null]) };
}

// Bounded optimal-string-alignment distance, including adjacent transpositions.
// Never apply spelling similarity to quantities, units or presentation labels.
function spellingScore(left, right) {
  if (left === right) return 100;
  const min = Math.min(left.length, right.length), max = Math.max(left.length, right.length);
  if (min < 5 || max > 80) return 0;
  if (min >= 5 && min / max >= 0.6 && (left.startsWith(right) || right.startsWith(left))) return 75;
  if (Math.abs(left.length - right.length) > 2) return 0;
  const matrix = Array.from({ length: left.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= right.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= left.length; i++) for (let j = 1; j <= right.length; j++) {
    matrix[i][j] = Math.min(matrix[i - 1][j] + 1, matrix[i][j - 1] + 1,
      matrix[i - 1][j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) {
      matrix[i][j] = Math.min(matrix[i][j], matrix[i - 2][j - 2] + 1);
    }
  }
  const distance = matrix[left.length][right.length];
  return distance === 1 ? 90 : distance === 2 && min >= 9 ? 80 : 0;
}

function alignNames(left, right) {
  // Maximum bipartite matching avoids dropping a possible product merely
  // because a greedy spelling match consumed another word's only candidate.
  const edges = left.map(word => right.map(target => spellingScore(word, target)));
  for (const threshold of [100, 90, 80, 75]) {
    const assigned = new Map();
    const visit = (i, seen) => {
      for (let j = 0; j < right.length; j++) {
        if (edges[i][j] < threshold || seen.has(j)) continue;
        seen.add(j);
        if (!assigned.has(j) || visit(assigned.get(j), seen)) { assigned.set(j, i); return true; }
      }
      return false;
    };
    left.forEach((_, i) => visit(i, new Set()));
    if (assigned.size === Math.min(left.length, right.length)) return { count: assigned.size, score: threshold };
  }
  return { count: 0, score: 0 };
}

const result = (kind, score, reason) => ({ version: FAP_SIMILARITY_VERSION, kind, score, reason,
  autoConfirmable: kind === 'equivalent' });
export function compareFapProducts(query, description) {
  if (!hasIdentifiedFapProductName(query) || !hasIdentifiedFapProductName(description)) {
    return result('unidentified', 0, 'nombre_sin_identificar');
  }
  const a = parse(query), b = parse(description);
  if (!a.names.length || !b.names.length || a.names.length > 32 || b.names.length > 32) return result('unidentified', 0, 'nombre_sin_identificar');
  const aligned = alignNames(a.names, b.names);
  // A shorter name is a candidate; two different unmatched brand/ingredient
  // words are not silently discarded because another word happened to match.
  if (aligned.count !== Math.min(a.names.length, b.names.length)) return result('unrelated', 0, 'nombre_distinto');
  if (a.ambiguousNumber || b.ambiguousNumber) return result('partial', 60, 'formato_numerico_ambiguo');
  const conflicts = a.measures.some(measure => {
    const [unit] = measure.split(':');
    const sameUnitA = a.measures.filter(m => m.startsWith(`${unit}:`));
    const sameUnitB = b.measures.filter(m => m.startsWith(`${unit}:`));
    return sameUnitB.length && sorted(sameUnitA) !== sorted(sameUnitB);
  });
  const relatedSolidForms = a.forms.some(f => ['tableta', 'comprimido'].includes(f))
    && b.forms.some(f => ['tableta', 'comprimido'].includes(f));
  if (conflicts || a.bareNumbers.length && b.bareNumbers.length && sorted(a.bareNumbers) !== sorted(b.bareNumbers)
    || a.forms.length && b.forms.length && !a.forms.some(f => b.forms.includes(f)) && !relatedSolidForms) {
    return result('conflict', 0, 'concentracion_o_presentacion_distinta');
  }
  if (a.key === b.key) return result('equivalent', 100, 'nombre_y_presentacion_coinciden');
  const sameDetails = sorted(a.measures) === sorted(b.measures) && sorted(a.bareNumbers) === sorted(b.bareNumbers)
    && sorted(a.forms) === sorted(b.forms) && sorted(a.units) === sorted(b.units) && a.slashCount === b.slashCount;
  if (a.names.length !== b.names.length || !sameDetails || aligned.score === 100) return result('partial', Math.min(aligned.score, 85), 'nombre_o_presentacion_incompleta');
  return result('similar', aligned.score, 'escritura_parecida_requiere_revision');
}

export function selectFapProductMatch(productName, matches) {
  const candidates = matches.map(row => ({ ...row, similarity: compareFapProducts(productName, row.product) }))
    .filter(row => row.similarity.score > 0).sort((a,b) => b.similarity.score - a.similarity.score
      || Date.parse(a.enteredAt) - Date.parse(b.enteredAt) || String(a.recordId).localeCompare(String(b.recordId)));
  const verified = candidates.filter(row => row.similarity.autoConfirmable);
  return { candidates, selected: verified[0] || null };
}

export function validFapSimilarityDecision(row) {
  if (row.similarityVersion === undefined) return true; // Preserve historical policy.
  if (row.similarityVersion !== FAP_SIMILARITY_VERSION) return false;
  if (row.status !== 'registrado') return true;
  if (row.matching?.method === 'regional_code') return !!row.scope?.regionalProductCode && row.report?.regionalProductCode === row.scope.regionalProductCode;
  const compared = compareFapProducts(row.scope?.productLookup, row.report?.product);
  if (row.matching?.method === 'manual_selection') return row.origin === 'manual' && compared.score > 0;
  return row.matching?.method === 'equivalent_name' && compared.autoConfirmable;
}
