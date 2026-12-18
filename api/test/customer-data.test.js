import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { extractCustomer } from '../src/customer-extraction.js';
import { CustomerData } from '../src/customer-data.js';
import { syncCustomers } from '../src/customer-sync.js';

const extract = (country, ...lines) => extractCustomer({ country, messages: lines.map((line, i) => ({
  id: String(i + 1), actor: Array.isArray(line) ? line[0] : 'cliente', text: Array.isArray(line) ? line[1] : line
})) });
const empty = { identity: null, mobile: null, email: null };

test('normaliza los datos sin perder el cero inicial y enlaza cada mensaje', () => {
  const c = extract('HN', 'Mi identidad es 0101-1990-12345', ['bot', '¿Me indica su celular?'], '9888-7654', 'Mi correo es PRUEBA+1@example.org.');
  assert.deepEqual(c.identity, { value: '0101199012345', messageId: '1', method: 'label' });
  assert.deepEqual(c.mobile, { value: '+50498887654', messageId: '3', method: 'reply' });
  assert.equal(c.email.value, 'prueba+1@example.org');
});
test('reglas locales, prefijos y documentos alfanuméricos', () => {
  for (const [country, id, mobile, prefix] of [
    ['SV','00123456-7','71234567','503'], ['GT','1234 56789 0101','51234567','502'],
    ['DO','001-1234567-8','8091234567','1'], ['PA','8-123-4567','61234567','507'],
    ['CR','1-1234-5678','81234567','506'], ['MX','AAAA000101HABCDE01','5512345678','52'],
    ['NI','001-010190-1234A','81234567','505']
  ]) {
    const c = extract(country, 'Identidad: ' + id + '\nCelular: +' + prefix + ' ' + mobile);
    assert.equal(c.identity?.value, country === 'PA' ? id : id.replace(/[ -]/g,''), country);
    assert.equal(c.mobile?.value, '+' + prefix + mobile, country);
  }
});
test('descarta terceros, agentes, códigos, respuestas fuera de contexto y conflictos', () => {
  for (const lines of [
    [['humano','Mi celular 98887654, correo: agente@example.org'], 'pedido 98887654'],
    ['Celular de mi mamá 98887654', 'DNI del paciente 0101199012345'],
    [['bot', '¿Correo de quien recibe?'], 'tercero@example.org'],
    ['Celular de Pedro: 98887654', 'Correo de Pedro: ajeno@example.org'],
    ['98887654','0101199012345','ID de pedido 0101199012345','Teléfono +502 51234567'],
    ['cel 98887654','celular 97776543','a@example.org','b@example.org'],
    [['bot','¿Su celular?'], 'ok', '98887654'], ['Mi celular es 99999999'],
    ['Correo: https://example.org/test@example.org', 'ID: 12345']
  ]) assert.deepEqual(extract('HN', ...lines), empty);
});
test('cifra y vincula el dato al campo, conversación, país y versión del documento', async () => {
  const c = { id:'1', country:'HN', sourceDocumentId:'70', data:extract('HN','Cel: 98887654') };
  let stored;
  const repo = new CustomerData({ query: async (sql, params) => {
    if (sql.startsWith('INSERT')) { stored = params[0][0]; return; }
    return [[{ id:'1', country_code:'HN', doc:'70', extraction_version:stored[3], key_id:stored[4], mobile_encrypted:stored[6] }]];
  } }, randomBytes(32));
  await repo.save([c]);
  assert.equal(stored[5], null);
  assert.equal(stored[6].includes('98887654'), false);
  assert.deepEqual((await repo.read([c])).get('1'), c.data);
  assert.equal((await repo.read([{...c, sourceDocumentId:'71'}])).size, 0);
  for (const other of [{id:'2'}, {country:'GT'}, {sourceDocumentId:'80'}])
    assert.throws(() => repo.open({...c,...other}, 'mobile', stored[6]));
  assert.throws(() => repo.open(c,'email',stored[6]));
});
test('reconciliación solo lee mensajes nuevos y admite resultados sin datos', async () => {
  const rows = ['1','2','3'].map(id => ({ id, country:'HN', sourceDocumentId:id }));
  const saved = new Map([['1',true]]);
  const reader = { tables:{}, pool:{query: async (sql, args) => {
    if (sql.includes('IdConversacion')) return [rows];
    assert.deepEqual(args,[['2','3']]);
    return [[{id:'5', doc:'2', actor:'cliente', text:'Mi celular 98887654'}]];
  }} };
  const repo = { read: async () => new Map(saved), save: async batch => batch.forEach(c => saved.set(c.id,c.data)) };
  assert.equal((await syncCustomers(reader,repo)).processed,2);
  assert.equal(saved.get('2').mobile.value,'+50498887654');
  assert.deepEqual(saved.get('3'),empty);
  assert.equal((await syncCustomers(reader,repo)).processed,0);
});
