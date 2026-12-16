export function normalizeFapProductName(value) {
  return String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/\+/g, ' plus ')
    .replace(/(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/gu, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Pronouns, categories and presentations alone do not identify a product.
// Require a name/ingredient beyond words such as "el medicamento" or "tabletas".
const genericProductTerms = new Set(('el la los las un una unos unas este esta estos estas ese esa esos esas aquel aquella '
  + 'mi mis su sus tu tus lo mismo misma mismos mismas otro otra otros otras de del para por con sin y o en al que me le se '
  + 'producto productos medicamento medicamentos medicina medicinas farmaco farmacos articulo articulos '
  + 'tratamiento tratamientos pastilla pastillas tableta tabletas comprimido comprimidos capsula capsulas '
  + 'ampolla ampollas inyeccion inyecciones jarabe jarabes crema cremas gel geles gota gotas unguento ungüento '
  + 'locion lociones frasco frascos caja cajas sobre sobres unidad unidades oral orales mg g mcg ml l ui '
  + 'enjuague enjuagues enjuage enjuages bucal bucales probiotico probioticos probiioticos '
  + 'cliente clientes usted ustedes receta recetas imagen imagenes foto fotos nombre nombres '
  + 'solicitado solicitada solicitados solicitadas solicita solicitan solicito solicite solicitar solicitando '
  + 'mencionado mencionada mencionados mencionadas menciona mencionan menciono mencionar '
  + 'pedido pedida pedidos pedidas pide piden pidio pedir pidiendo '
  + 'busca buscan busco buscar buscando necesita necesitan necesito necesitar requiere requieren requirio '
  + 'consulta consultan consulto consultar pregunta preguntan pregunto preguntar '
  + 'referido referida indicados indicado indicada indica indico anterior anteriores similar similares '
  + 'ese eso esto aquello cual cuales es son esta estan hay tiene tienen disponible disponibles agotado agotada '
  + 'favor porfavor porfa no si aun ahorita aqui alli adjunto adjunta adjuntos adjuntas '
  + 'arriba abajo aparece aparecen sale salen muestra muestran dice dicen').split(' '));
export function hasIdentifiedFapProductName(value) {
  if (typeof value !== 'string' || value.length > 160) return false;
  const name = normalizeFapProductName(value);
  // Referential clauses describe a request, not a product. Do not let an
  // unfamiliar verb ("el medicamento que recomendaron") pass as a brand.
  if (/\b(?:producto|productos|medicamento|medicamentos|medicina|medicinas|articulo|articulos|tratamiento|tratamientos) (?:que|cual|cuales)\b/u.test(name)
    || /^(?:(?:el|la|los|las|un|una|unos|unas|este|esta|estos|estas|ese|esa|esos|esas|lo) )?(?:que|cual|cuales)\b/u.test(name)) return false;
  return name.split(' ').some(term => /\p{L}/u.test(term) && !genericProductTerms.has(term));
}

export const hasIdentifiedFapProductScope = scope => (typeof scope?.regionalProductCode === 'string'
  && /^[a-zA-Z0-9_-]{1,40}$/.test(scope.regionalProductCode.trim())) || hasIdentifiedFapProductName(scope?.productLookup);

function oneEditApart(left, right) {
  if (Math.abs(left.length - right.length) > 1) return false;
  const different = left.split('').findIndex((letter, index) => letter !== right[index]);
  if (different < 0) return Math.abs(left.length - right.length) === 1;
  if (left.length !== right.length) {
    const [shorter, longer] = left.length < right.length ? [left, right] : [right, left];
    return shorter.slice(different) === longer.slice(different + 1);
  }
  return left.slice(different + 1) === right.slice(different + 1)
    || left[different] === right[different + 1] && left[different + 1] === right[different]
      && left.slice(different + 2) === right.slice(different + 2);
}

export function fapProductNameScore(query, description) {
  const cleanQuery = normalizeFapProductName(query);
  const cleanDescription = normalizeFapProductName(description);
  if (!cleanQuery || !cleanDescription) return 0;
  if (cleanQuery === cleanDescription) return 100;
  if (` ${cleanDescription} `.includes(` ${cleanQuery} `)) return 95;
  const terms = cleanDescription.split(' ');
  const scores = cleanQuery.split(' ').map(word => Math.max(0, ...terms.map(term => {
    if (word === term) return 90;
    if (/^\p{N}+$/u.test(word) || /^\p{N}+$/u.test(term)) return 0;
    if (word.length >= 4 && term.startsWith(word)) return 75;
    return word.length >= 5 && oneEditApart(word, term) ? 65 : 0;
  })));
  return scores.includes(0) ? 0 : scores.reduce((sum, score) => sum + score, 0) / scores.length;
}
