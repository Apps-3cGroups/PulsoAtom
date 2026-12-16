import { AppError } from './errors.js';
import { conversationFapInput, conversationFapNameInput, fapConversationId, fapPilotWindow } from './fap-shortage-pilot.js';
import { fapReportTime, findAdvisorFapImmediate } from './services/advisor-fap-shortages.js';
import { fapCountryUnits } from './fap-policy.js';
import { verifyImmediateFap } from './fap-immediate-review.js';
import { queryForFlag } from './onelake-flag-queries.js';

export function mountFapConversationRoutes(app, prefix, { store, requireAdmin, config,
  lookup = findAdvisorFapImmediate, units = fapCountryUnits() }) {
  const path = `${prefix}/conversations/:id/fap-shortages`;
  const readContext = (id, now) => {
    if (config.demo || !store.fapShortagePilot || !store.readFapConversationCandidates) {
      throw new AppError(409, 'La verificación requiere las fuentes reales de Pulso y Atom.', 'FAP_CONVERSATION_UNAVAILABLE');
    }
    return store.readFapConversationCandidates(fapConversationId.parse(id), now);
  };
  const selectedCase = async (id, input, now) => {
    const { candidates, mappings } = await readContext(id, now);
    const candidate = candidates.find(item => item.id === input.candidateId && item.conversationId === id);
    if (!candidate) throw new AppError(409, 'El caso cambió. Abre otra vez la verificación.', 'FAP_PILOT_SOURCE_CHANGED');
    const mapping = mappings.find(row => row.id === candidate.mappingId);
    const country = candidate.country || mapping?.country;
    if (!mapping?.active || mapping.country !== country || mapping.version !== candidate.mappingVersion) {
      throw new AppError(409, 'El vínculo de FA cambió. Abre otra vez la verificación.', 'FAP_PILOT_MAPPING_CHANGED');
    }
    if (!units[country] || input.unit.toUpperCase() !== units[country]) {
      throw new AppError(409, 'La unidad no corresponde al alcance configurado de FA para este país.', 'FAP_COUNTRY_SCOPE_REQUIRED');
    }
    return { candidate, mapping, country };
  };
  app.get(path, requireAdmin, async (req, res) => {
    const { candidates, mappings } = await readContext(req.params.id, new Date());
    const items = candidates.filter(item => item.conversationId === req.params.id).map(item => {
      const country = item.country || mappings.find(row => row.id === item.mappingId)?.country;
      return { id: item.id, type: item.type, messageId: item.messageId, reportedAt: item.reportedAt,
        faUsername: item.faUsername, country, unit: units[country] || null };
    });
    res.set('Cache-Control', 'no-store').json({ items });
  });
  app.get(`${path}/matches`, requireAdmin, async (req, res) => {
    const input = conversationFapNameInput.parse(req.query), now = new Date();
    const { candidate, mapping, country } = await selectedCase(req.params.id, input, now);
    if (Date.parse(candidate.reportedAt) < fapPilotWindow(now).from.getTime()) {
      return res.set('Cache-Control', 'no-store').json({ items: [], truncated: false, reason: 'fuera_de_retencion' });
    }
    const { unit, branch, productName } = input;
    const query = { unit, branch, productName, reportedAt: candidate.reportedAt, checkedAt: now.toISOString() };
    const result = await queryForFlag({ journal: store.oneLakeQueries, check: candidate, integration: 'fap', origin: 'manual_search',
      scope: { ...query, country, faUsername: mapping.faUsername }, lookup: () => lookup({ mapping, input: query }) });
    const items = result.matches.map(row => ({ id: row.id, product: row.product,
      regionalProductCode: row.regionalProductCode, branch: row.branch, recordId: row.recordId,
      ...(row.similarity ? { similarity: { kind: row.similarity.kind, reason: row.similarity.reason } } : {}),
      enteredAt: new Date(fapReportTime(row.enteredAt)).toISOString() }));
    res.set('Cache-Control', 'no-store').json({ items, truncated: result.truncated,
      reason: result.complete ? null : 'datos_de_consulta_incompletos' });
  });
  app.post(path, requireAdmin, async (req, res) => {
    const input = conversationFapInput.parse(req.body), now = new Date();
    const { candidate, mapping, country } = await selectedCase(req.params.id, input, now);
    await verifyImmediateFap({ check: { ...candidate, productName: input.productName }, mapping,
      country, unit: input.unit, branch: input.branch, regionalProductCode: input.regionalProductCode,
      selectedMatchId: input.matchId, origin: 'manual', adminId: req.user.id,
      repository: store.fapShortagePilot, now, lookup, journal: store.oneLakeQueries });
    res.status(204).end();
  });
}
