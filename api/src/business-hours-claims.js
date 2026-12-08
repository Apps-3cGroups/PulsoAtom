import { normalizeBranchText as normalize, businessHoursCountries } from './business-hours-policy.js';

const hoursContext = /\b(?:horarios?|abrimos|abren|abre|apertura|cerramos|cierran|cierra|cierre|atendemos|atienden|atiende|atencion|abiert[oa]s?)\b/;
const time = '(?:[01]?\\d|2[0-3])(?::[0-5]\\d)?(?:\\s*(?:am|pm))?';
function clock(literal) {
  const m = literal.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = h % 12 + (m[3] === 'pm' ? 12 : 0);
  } else if (!(h > 12 || m[2] && /^0\d$/.test(m[1]))) return null;
  return `${String(h).padStart(2, '0')}:${m[2] || '00'}`;
}
function normalizedTimes(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\b([ap])\s*\.?\s*m\b\.?/g, '$1m')
    .replace(/\s+de la manana\b/g, ' am').replace(/\s+de la (?:tarde|noche)\b/g, ' pm');
}
export function extractBusinessHoursClaims(conversation) {
  const claims = [];
  for (const [index, message] of conversation.messages.entries()) {
    if (!['humano', 'bot'].includes(message.actor)) continue;
    const previous = conversation.messages.slice(Math.max(0, index - 3), index);
    const context = previous.map(m => ({ messageId: String(m.id), quote: String(m.text || '') }));
    const nearbyQuestion = previous.at(-1)?.actor === 'cliente' && hoursContext.test(normalize(previous.at(-1).text));
    const full = normalizedTimes(message.text);
    for (const [lineIndex, line] of full.split(/\n|;/).entries()) {
      if (!/\d/.test(line) || !(hoursContext.test(normalize(line)) || nearbyQuestion || hoursContext.test(normalize(full)))) continue;
      const range = [...line.matchAll(new RegExp(`(?:\\bde|\\bdesde|\\bhorario(?: es)?\\s*:?)\\s*(?:las\\s+)?(${time})\\s*(?:a|hasta|[-–])\\s*(?:las\\s+)?(${time})(?![\\d:])`, 'g'))];
      const opens = [...line.matchAll(new RegExp(`\\b(?:abrimos|abren|abre|apertura)(?:\\s+(?:es|a|desde|las|:))*\\s*(${time})(?![\\d:])`, 'g'))];
      const closes = [...line.matchAll(new RegExp(`\\b(?:cerramos|cierran|cierra|cierre)(?:\\s+(?:es|a|hasta|las|:))*\\s*(${time})(?![\\d:])`, 'g'))];
      if (!range.length && !opens.length && !closes.length && !/\b24\s*horas\b/.test(line)) continue;
      const claim = { messageId: String(message.id), quote: String(message.text || ''), lineIndex, context,
        openingLiteral: range[0]?.[1] || opens[0]?.[1] || null,
        closingLiteral: range[0]?.[2] || closes[0]?.[1] || null };
      claim.opening = claim.openingLiteral ? clock(claim.openingLiteral) : null;
      claim.closing = claim.closingLiteral ? clock(claim.closingLiteral) : null;
      // The catalog has no weekday, holiday, date, historical or conditional schedule.
      if (/\b(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?|hoy|manana|ayer|feriados?|festivos?|navidad|diciembre|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|fin de semana|diario|diariamente|todos los dias|24 horas|antes|anteriormente|temporal)\b/.test(normalize(`${normalizedTimes(previous.at(-1)?.text)} ${full}`))
        || /\b(?:delivery|domicilio|entrega|pedido|aproximadamente|creo|quizas|tal vez|no|si|depende|excepto|salvo|podria|seria)\b/.test(normalize(full))
        || /\?|\b\d{1,2}[\/-]\d{1,2}\b/.test(full)) claim.reason = 'alcance_especial';
      else if (range.length > 1 || opens.length > 1 || closes.length > 1 || range.length && (opens.length || closes.length)
        || /\b(?:o|entre)\s+(?:las\s+)?\d/.test(line)
        || claim.openingLiteral && !claim.opening || claim.closingLiteral && !claim.closing
        || !claim.opening && !claim.closing) claim.reason = 'horario_mencionado_ambiguo';
      claims.push(claim);
    }
  }
  return claims;
}

function aliases(branch) {
  const name = normalize(branch.name), code = normalize(branch.code);
  const trimmed = name.replace(new RegExp(`^${code}\\s+`), '').replace(/^(?:tgu|sps|ssv|mng)\s+/, '')
    .replace(/^(?:farmavalue|farmacia|farmacias)\s+/, '');
  return [...new Set([name, trimmed])].filter(value => value.length >= 6 && !['centro', 'central', 'farmacia', 'farmacias'].includes(value));
}
const includesWords = (text, words) => ` ${normalize(text)} `.includes(` ${words} `);
export function resolveHoursBranch(claim, branches, country) {
  const scope = businessHoursCountries[country];
  const resolve = text => {
    const codes = [...new Set(String(text).toUpperCase().match(/\b(?:FA|FE|FG|FP|FV|CR|FM|FD)\d{2,4}\b/g) || [])];
    if (codes.some(code => !code.startsWith(scope?.unit))) return { reason: 'pais_distinto' };
    const named = branches.filter(branch => codes.includes(branch.code) || aliases(branch).some(alias => includesWords(text, alias)));
    if (codes.length > 1 || named.length > 1) return { reason: 'sucursal_ambigua', candidates: named };
    if (codes.length && (!named.length || named[0].code !== codes[0])) return { reason: 'sin_sucursal' };
    return named.length === 1 ? { branch: named[0] } : null;
  };
  const direct = resolve(claim.quote);
  if (direct) return direct;
  // Do not attach a newly mentioned, unrecognized location to an older branch.
  if (/\b(?:sucursal|farmacia)\s+(?:de|del|en|ubicada)\b/.test(normalize(claim.quote))) return { reason: 'sin_sucursal' };
  for (const entry of [...claim.context].reverse()) {
    const match = resolve(entry.quote);
    if (match) return match;
    // A newer unresolved turn may refer to another location; do not inherit an
    // older branch across that turn.
    if (!/^(?:gracias|con gusto|perm[ií]tame verificar)[.!\s]*$/i.test(entry.quote)) break;
  }
  return { reason: 'sin_sucursal' };
}
