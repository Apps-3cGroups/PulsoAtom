import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DemoStore } from '../src/store.js';
import { createApp } from '../src/app.js';
import { assignFlagType, flagTypes } from '../src/flag-types.js';
import { conversationView, filteredConversations } from '../src/domain.js';
import { classificationOf } from '../src/catalog-presentation.js';
import { activeConversations } from '../src/active-presentation.js';

const base = '/pulsoAtom/api';
const config = { demo: true, origin: 'http://127.0.0.1:3000', sessionHours: 8, timezone: 'America/Tegucigalpa' };
const typeInput = { name: 'Oportunidad de mejora', icon: 'star', color: '#8055a5', behavior: 'normal', active: true };
const variableInput = { variable: 'oportunidad_nueva', name: 'Oportunidad nueva', family: 'Atención al cliente', type: 'Flag', mark: '', definition: 'Identifica una oportunidad de mejorar la atención.', method: 'IA', phase: 1, condition: '', polarity: 'negativo', active: true };

test('catálogo de tipos: permisos, duplicados, edición concurrente, inactivación, auditoría y persistencia', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulso-types-'));
  const store = await new DemoStore(join(directory, 'state.json')).init();
  try {
    const app = createApp(store, config), admin = request.agent(app), supervisor = request.agent(app);
    await admin.post(base + '/auth/demo').send({ role: 'admin' }).expect(200);
    await supervisor.post(base + '/auth/demo').send({ role: 'supervisor' }).expect(200);
    await request(app).get(base + '/flag-types').expect(401);
    await supervisor.post(base + '/flag-types').send(typeInput).expect(403);
    assert.equal((await supervisor.get(base + '/flag-types').expect(200)).body.items.length, 3);
    const before = await store.read();
    const created = (await admin.post(base + '/flag-types').send(typeInput).expect(201)).body.item;
    await admin.post(base + '/flag-types').send({ ...typeInput, name: ' OPORTUNIDAD DE MEJÓRA ' }).expect(409);
    await admin.post(base + '/flag-types').send({ ...typeInput, icon: '<svg onload=alert(1)>' }).expect(422);
    await admin.post(base + '/flag-types').send({ ...typeInput, color: 'url(https://example.test)' }).expect(422);
    await admin.post(base + '/flag-types').send({ ...typeInput, id: 'human' }).expect(422);
    await supervisor.patch(base + `/flag-types/${created.id}`).send({ ...typeInput, expectedVersion: 1 }).expect(403);
    await admin.patch(base + `/flag-types/${created.id}`).send({ ...typeInput, behavior: 'positive', expectedVersion: 1 }).expect(422);
    const renamed = { ...typeInput, name: 'Oportunidad comercial', icon: 'diamond' };
    const updated = (await admin.patch(base + `/flag-types/${created.id}`).send({ ...renamed, expectedVersion: 1 }).expect(200)).body.item;
    assert.equal(updated.version, 2);
    await admin.patch(base + `/flag-types/${created.id}`).send({ ...typeInput, expectedVersion: 1 }).expect(409);
    const afterCosmetics = await store.read();
    delete afterCosmetics.settings.flagTypes; delete afterCosmetics.settings.flagTypeAudit;
    assert.deepEqual(afterCosmetics, before, 'tipos no modifican evaluaciones, tareas, permisos ni configuración del evaluador');
    const variable = (await admin.post(base + '/catalog').send({ ...variableInput, flagTypeId: created.id }).expect(201)).body.item;
    assert.equal(variable.flagTypeSnapshot.icon, 'diamond');
    assert.equal(variable.flagTypeId, created.id);
    assert.equal(classificationOf(variable), 'normal');
    await admin.patch(base + `/flag-types/${created.id}`).send({ ...renamed, active: false, expectedVersion: 2 }).expect(200);
    await admin.post(base + '/catalog').send({ ...variableInput, variable: 'otra_oportunidad', flagTypeId: created.id }).expect(422);
    await admin.post(base + '/catalog').send({ ...variableInput, variable: 'tipo_inexistente', flagTypeId: 'ft_unknown' }).expect(422);
    await admin.patch(base + `/catalog/${variable.id}`).send({ ...variableInput, variable: undefined, flagTypeId: created.id, name: 'Oportunidad editada', expectedVersion: 1 }).expect(200);
    await admin.patch(base + `/flag-types/${created.id}`).send({ ...renamed, active: true, expectedVersion: 3 }).expect(200);
    const reopened = await new DemoStore(store.filename).init();
    const saved = await reopened.read();
    assert.equal(flagTypes(saved).find(type => type.id === created.id).version, 4);
    assert.equal(saved.settings.flagTypeAudit.length, 4);
    assert.equal(saved.settings.flagTypeAudit.at(-1).actorId, 'demo-admin');
    assert.equal((await admin.get(base + '/bootstrap').expect(200)).body.flagTypes.length, 4);
    const converted = (await admin.patch(base + `/catalog/${variable.id}`).send({ ...variableInput, variable: undefined, type: 'Descriptor', active: false, name: 'Contexto de la oportunidad', expectedVersion: 2 }).expect(200)).body.item;
    assert.equal(converted.flagTypeId, null);
    assert.equal(converted.flagTypeSnapshot, null);
    assert.equal(classificationOf(converted), null);
    const convertedState = await store.read();
    assert.equal(convertedState.catalog.find(item => item.id === variable.id).flagTypeId, null);
    const bootstrapVariable = (await admin.get(base + '/bootstrap').expect(200)).body.catalog.find(item => item.id === variable.id);
    assert.equal(bootstrapVariable.flagTypeId, null);
    await reopened.close();
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});

test('asignación versionada conserva el tipo y resultados históricos; los filtros distinguen tipos con el mismo impacto', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulso-types-history-'));
  const store = await new DemoStore(join(directory, 'state.json')).init();
  try {
    const state = await store.read();
    const type = { ...typeInput, id: 'ft_custom', version: 1 };
    state.settings.flagTypes = [...flagTypes(state), type];
    const conversation = state.conversations.find(c => conversationView(state, c).marks.some(mark => mark.effective && mark.classification === 'normal'));
    assert.ok(conversation);
    const original = conversationView(state, conversation);
    const mark = original.marks.find(mark => mark.effective && mark.classification === 'normal');
    const versions = state.catalogVersions.filter(version => version.itemId === mark.id);
    for (const version of versions) assignFlagType(state, Object.assign(version.snapshot, { flagTypeId: type.id }));
    const evaluated = conversationView(state, conversation);
    const custom = evaluated.marks.find(item => item.id === mark.id);
    assert.equal(custom.flagTypeId, type.id);
    assert.deepEqual([evaluated.critical, evaluated.normal, evaluated.positive], [original.critical, original.normal, original.positive]);
    state.catalog.find(item => item.id === mark.id).flagTypeId = 'critical';
    state.settings.flagTypes.at(-1).icon = 'bell'; state.settings.flagTypes.at(-1).active = false;
    assert.equal(conversationView(state, conversation).marks.find(item => item.id === mark.id).flagTypeId, type.id);
    assert.equal(conversationView(state, conversation).marks.find(item => item.id === mark.id).flagTypeSnapshot.icon, 'star');
    assert.ok(filteredConversations(state, { flagType: type.id }).some(item => item.id === conversation.id));
    assert.equal(filteredConversations(state, { flagType: 'missing_type' }).length, 0);
    assert.equal(activeConversations([{ ...evaluated, evaluationStatus: 'evaluated' }], [type.id], flagTypes(state).map(type => type.id)).length, 1);
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});
