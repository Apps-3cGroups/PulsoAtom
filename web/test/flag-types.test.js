import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveFlagType, flagTypeOf, typeOptions } from '../src/services/flagTypes.js';
import { compactMarks } from '../src/services/summaryMap.js';
import { figureKinds, filterSummaryConversations } from '../src/services/summaryFilters.js';
import { visibleActiveMarks, activeRequestPath } from '../src/services/activeBoard.js';

import { groupFlagsByType, groupFlagOptions, filterMessageRows } from '../src/services/messageFlags.js';

const type = { id: 'ft_custom', name: 'Oportunidad', behavior: 'normal', icon: 'star', color: '#8055a5', active: true };
const mark = { id: 'event', name: 'Evento', kind: 'normal', classification: 'normal', flagTypeId: type.id, flagTypeSnapshot: type, effective: true };
const conversation = { id: 'c', evaluated: true, evaluationStatus: 'evaluated', marks: [mark] };

test('tipos personalizados se filtran y dibujan separados aunque compartan impacto', () => {
  assert.equal(flagTypeOf(mark), type.id);
  assert.deepEqual(compactMarks([conversation], { visible: [type.id], classification: 'all' }).kinds, [type.id]);
  assert.deepEqual(compactMarks([conversation], { visible: ['normal'], classification: 'all' }).kinds, []);
  const kinds = [...figureKinds, type.id];
  assert.equal(filterSummaryConversations([conversation], figureKinds, { kinds }).length, 0);
  assert.equal(filterSummaryConversations([conversation], kinds, { kinds }).length, 1);
  assert.equal(visibleActiveMarks(conversation, [type.id]).length, 1);
  assert.equal(visibleActiveMarks(conversation, ['normal']).length, 0);
  assert.match(activeRequestPath({ countries: [], page: 1, figures: ['critical', 'normal', 'positive'], kinds: ['critical', 'normal', 'positive', type.id] }), /figures=/);
});

test('nombre e ícono vigentes sustituyen presentación, sin perder respaldo histórico ni tipos inactivos asignados', () => {
  const latest = { ...type, active: false, name: 'Oportunidad comercial', icon: 'diamond' };
  assert.equal(resolveFlagType([latest], mark).icon, 'diamond');
  assert.equal(resolveFlagType([], mark).icon, 'star');
  assert.deepEqual(typeOptions([latest]), []);
  assert.equal(typeOptions([latest], type.id)[0].value, type.id);
  assert.equal(flagTypeOf({ type: 'Flag', mark: 'P1' }), 'critical');
});


test('conversación agrupa y filtra por tipo propio, con nombre actual y refutaciones separadas', () => {
  const variable = { ...mark, type: 'Flag', name: 'Evento personalizado' };
  const human = { ...variable, id: 'human', kind: 'human' };
  const refuted = { ...variable, id: 'refuted', kind: 'refuted' };
  const updated = { ...type, name: 'Nueva clasificación' };
  assert.deepEqual(groupFlagsByType([variable, human, refuted], [updated]).map(group => [group.classification, group.label, group.variables.length]), [
    [type.id, updated.name, 2], ['refuted', 'Refutados', 1],
  ]);
  assert.equal(groupFlagOptions([variable], [updated])[0].label, updated.name);
  assert.equal(groupFlagOptions([variable])[0].label, type.name);
  const messages = [{ id: '1' }], index = new Map([['1', [variable]]]);
  assert.equal(filterMessageRows(messages, index, { classification: type.id }).length, 1);
  assert.equal(filterMessageRows(messages, index, { classification: 'normal' }).length, 0);
  assert.equal(filterMessageRows(messages, new Map([['1', [human]]]), { classification: 'human' }).length, 1);
});
