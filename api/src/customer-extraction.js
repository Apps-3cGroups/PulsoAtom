// Candidate values must occur verbatim in an inbound message. Never use the
// external Atom conversation ID, a model response, or a previous conversation.
export const extractionVersion = 1;
export const fields = ['identity', 'mobile', 'email'];
const profiles = {
  HN: ['504', /^[3789]\d{7}$/, /^\d{13}$/],
  GT: ['502', /^[345]\d{7}$/, /^\d{13}$/],
  SV: ['503', /^[67]\d{7}$/, /^\d{9}$/],
  DO: ['1', /^(809|829|849)\d{7}$/, /^\d{11}$/],
  PA: ['507', /^6\d{7}$/, /^(?:[1-9]|1[0-3]|PE|E|N)-\d{1,4}-\d{1,6}$/],
  CR: ['506', /^[5678]\d{7}$/, /^\d{9}$/],
  NI: ['505', /^[578]\d{7}$/, /^\d{13}[A-Z]$/],
  MX: ['52', /^[2-9]\d{9}$/, /^[A-Z]{4}\d{6}[HM][A-Z]{5}[A-Z0-9]\d$/],
};
const label = {
  identity: /\b(?:identidad|cedula|dni|dui|dpi|curp|documento de identificacion|identificacion|id)\b/,
  mobile: /\b(?:celular|cel|telefono|tel|movil|whatsapp|numero de contacto)\b/,
  email: /\b(?:correo|e-?mail)\b/,
};
const unsafe = /\b(?:entrega|enviar a|de otra|de un|del cliente|del senor|de la senora|de [a-z]+ para|de su|de tu|de quien|quien recibe|recibe|recibira|recibir|destinatari[oa]|beneficiari[oa]|contacto alterno|tercero|tercera|otra persona|repartidor|motorista|mensajero|sucursal|farmacia|asesor|paciente|doctor[a]?|hij[oa]|espos[oa]|herman[oa]|mama|madre|papa|padre|amig[oa]|abuel[oa]|tia|tio|prim[oa]|pareja|empresa|ajeno|equivocado|incorrecto|anterior|no es|no soy|no tengo|de el|de ella|de mi|a nombre de)\b/;
const unrelated = /\b(?:pedido|orden|factura|rtn|nit|ruc|rfc|tarjeta|cuenta|pago|transferencia|referencia|codigo|guia|tracking|pin|otp|comprobante|receta|seguro)\b/;
const fold = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const emailPattern = /(?<![\w.+@%-])[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}(?![\w@-]|\.\w)/gi;
const numbers = /(?<![\w@+])(?:[A-Z]{4}\d{6}[HM][A-Z]{5}[A-Z0-9]\d|(?:PE|E|N)-\d{1,4}-\d{1,6}|\+?\(?\d(?:[(). -]{0,3}\d){4,17}[a-z]?)(?![\w@])/gi;

function normalize(field, input, country) {
  if (field === 'email') return input.length <= 254 && input.split('@')[0].length <= 64 ? input.toLowerCase() : null;
  const profile = profiles[country];
  if (!profile) return null;
  const [prefix, mobile, identity] = profile;
  const compact = input.toUpperCase().replace(/[ ().-]/g, '');
  if (/^(\d)\1{6,}$/.test(compact)) return null;
  if (field === 'identity') {
    const value = country === 'PA' ? input.toUpperCase() : compact;
    return identity.test(value) ? value : null;
  }
  const digits = compact.replace(/^\+/, '');
  if (/^(\d)\1{6,}$/.test(digits.slice(prefix.length)) && digits.startsWith(prefix)) return null;
  if (!input.startsWith('+') && mobile.test(digits)) return '+' + prefix + digits;
  if (digits.startsWith(prefix) && mobile.test(digits.slice(prefix.length))) return '+' + digits;
  return null;
}

function requested(text) {
  if (unsafe.test(text) || unrelated.test(text) || /[\d@]/.test(text)) return [];
  if (!/[?¿]|\b(?:indica\w*|compart\w*|brind\w*|proporcion\w*|facilit\w*|envi\w*|ingres\w*|confirm\w*|escrib\w*|digita\w*|regala\w*|su|tu)\b/.test(text)) return [];
  return fields.filter(f => label[f].test(text));
}

export function extractCustomer({ country, messages }) {
  const candidates = Object.fromEntries(fields.map(f => [f, new Map()]));
  let prompt = [], thirdParty = false;
  for (const message of messages) {
    const text = String(message.text || '').trim();
    if (message.actor !== 'cliente') {
      thirdParty = unsafe.test(fold(text));
      prompt = ['humano', 'bot'].includes(message.actor) ? requested(fold(text)) : [];
      continue;
    }
    const reply = prompt;
    const blocked = thirdParty && !/\bmi (?:numero|correo|celular|telefono|identidad|cedula|dpi|dui|dni|email)\b/.test(fold(text));
    thirdParty = unsafe.test(fold(text));
    prompt = [];
    if (blocked || !text || text.length > 4096 || thirdParty || /https?:\/\/|www\.|[?¿]/i.test(text)) continue;
    const add = (field, raw, method) => {
      const value = normalize(field, raw, country);
      if (value) candidates[field].set(value, { value, messageId: String(message.id), method });
    };
    for (const line of text.split(/[\r\n,;]+/)) {
      const cleaned = line.replace(emailPattern, (email, offset) => {
        const prefix = fold(line.slice(0, offset));
        if (!unrelated.test(prefix) && !/\b(?:correo|email) de \w+/.test(prefix) && (label.email.test(prefix) || line.trim() === email || reply.includes('email')))
          add('email', email, label.email.test(prefix) ? 'label' : reply.includes('email') ? 'reply' : 'standalone');
        return ' ';
      });
      let previous = 0, field;
      for (const match of cleaned.matchAll(numbers)) {
        const prefix = fold(cleaned.slice(previous, match.index));
        previous = match.index + match[0].length;
        if (unrelated.test(prefix) || /\bde [a-z]+\s*(?:es|:)?\s*$/.test(prefix) && !/\bde (?:contacto|identidad|identificacion|telefono|celular|documento)\b/.test(prefix)) { field = null; continue; }
        const explicit = fields.filter(f => label[f].test(prefix));
        if (explicit.length) field = explicit.length === 1 ? explicit[0] : null;
        else if (prefix.trim() && !/^\s*(?:o|y|\/)\s*$/.test(prefix)) field = null;
        if (field && field !== 'email') add(field, match[0], 'label');
        else if (!explicit.length && cleaned.trim() === match[0].trim()) {
          for (const f of reply) if (f !== 'email') add(f, match[0], 'reply');
        }
      }
    }
  }
  return Object.fromEntries(fields.map(f => [f, candidates[f].size === 1 ? [...candidates[f].values()][0] : null]));
}
