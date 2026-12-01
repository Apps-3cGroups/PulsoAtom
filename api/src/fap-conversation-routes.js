import { AppError } from './errors.js';
import { conversationFapInput, conversationFapNameInput, fapConversationId, fapPilotWindow, runFapPilot } from './fap-shortage-pilot.js';
import { fapReportTime, findAdvisorFapByName, verifyAdvisorFapWindow } from './services/advisor-fap-shortages.js';

export function mountFapConversationRoutes(app, prefix, { store, requireAdmin, config,
  verify = verifyAdvisorFapWindow, findByName = findAdvisorFapByName }) {
  const path = `${prefix}/conversations/:id/fap-shortages`;
  const readContext = (id, now) => {
    if (config.demo || !store.fapShortagePilot || !store.readFapConversationCandidates) {
      throw new AppError(409, 'La verificación requiere las fuentes reales de Pulso y Atom.', 'FAP_CONVERSATION_UNAVAILABLE');
    }
    return store.readFapConversationCandidates(fapConversationId.parse(id), now);
  };
  const selectedCase = async (id, candidateId, now) => {
    const { candidates, mappings } = await readContext(id, now);
    const candidate = candidates.find(item => item.id === candidateId && item.conversationId === id);
    if (!candidate) {
      throw new AppError(409, 'El caso ya no está disponible en la versión actual de la conversación. Abre otra vez la verificación.', 'FAP_PILOT_SOURCE_CHANGED');
    }
    return { candidate, mappings };
  };
  const nameMatches = (input, { candidate, mappings }, now) => {
    if (Date.parse(candidate.reportedAt) < fapPilotWindow(now).from.getTime()) {
      return { matches: [], truncated: false, requestId: null, reason: 'fuera_de_retencion' };
    }
    const { unit, branch, productName } = input;
    const mapping = mappings.find(item => item.id === candidate.mappingId);
    return findByName({ mapping, input: { reportedAt: candidate.reportedAt, unit, branch, productName } });
  };
  app.get(path, requireAdmin, async (req, res) => {
    const { candidates } = await readContext(req.params.id, new Date());
    const items = candidates.filter(item => item.conversationId === req.params.id)
      .map(({ id, type, messageId, reportedAt, faUsername }) => ({ id, type, messageId, reportedAt, faUsername }));
    res.set('Cache-Control', 'no-store').json({ items });
  });
  app.get(`${path}/matches`, requireAdmin, async (req, res) => {
    const input = conversationFapNameInput.parse(req.query);
    const now = new Date();
    const result = await nameMatches(input, await selectedCase(req.params.id, input.candidateId, now), now);
    const items = result.matches.map(row => ({ id: row.id, product: row.product, regionalProductCode: row.regionalProductCode,
      branch: row.branch, recordId: row.recordId, enteredAt: new Date(fapReportTime(row.enteredAt)).toISOString() }));
    res.set('Cache-Control', 'no-store').json({ items, truncated: result.truncated, reason: result.reason || null });
  });
  app.post(path, requireAdmin, async (req, res) => {
    const input = conversationFapInput.parse(req.body);
    const { candidateId, unit, branch, coverage } = input;
    const now = new Date();
    const context = await selectedCase(req.params.id, candidateId, now);
    const { candidate, mappings } = context;
    const scope = { unit, branch, regionalProductCode: input.regionalProductCode, mappingVersion: candidate.mappingVersion,
      reference: 'Validación desde el detalle de conversación' };
    let verifyCase = verify;
    if (input.productName) {
      const lookup = await nameMatches(input, context, now);
      const match = lookup.matches.find(row => row.id === input.matchId);
      if ((input.matchId && !match) || (!input.matchId && lookup.matches.length && !lookup.truncated)) {
        throw new AppError(409, 'Actualiza la búsqueda y selecciona el registro que corresponde al producto.', 'FAP_MATCH_REVIEW_REQUIRED');
      }
      scope.productLookup = input.productName;
      scope.productName = match?.product;
      scope.regionalProductCode = match?.regionalProductCode;
      verifyCase = async () => ({
        status: match && !lookup.truncated ? 'registrado' : 'pendiente',
        reason: lookup.reason || (lookup.truncated ? 'consulta_truncada' : 'nombre_sin_coincidencia'),
        requestId: lookup.requestId,
        matches: match ? [match] : [],
      });
    }
    await runFapPilot({
      manifest: {
        cases: [{ candidateId, scopes: [scope] }],
        coverage: coverage ? [{ ...coverage, unit, branch, type: candidate.type }] : [],
      },
      candidates: [candidate], mappings, repository: store.fapShortagePilot, adminId: req.user.id, now, verify: verifyCase,
    });
    res.status(204).end();
  });
}
