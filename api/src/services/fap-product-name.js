export function normalizeFapProductName(value) {
  return String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/\+/g, ' plus ')
    .replace(/(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/gu, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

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
