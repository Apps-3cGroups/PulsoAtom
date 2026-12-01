import { AppError } from './errors.js';
import { conversationFapInput, fapConversationId, runFapPilot } from './fap-shortage-pilot.js';

export function mountFapConversationRoutes(app, prefix, { store, requireAdmin, config, verify }) {
  const path = `${prefix}/conversations/:id/fap-shortages`;
  const readContext = (id, now) => {
    if (config.demo || !store.fapShortagePilot || !store.readFapConversationCandidates) {
      throw new AppError(409, 'La verificación requiere las fuentes reales de Pulso y Atom.', 'FAP_CONVERSATION_UNAVAILABLE');
    }
    return store.readFapConversationCandidates(fapConversationId.parse(id), now);
  };
  app.get(path, requireAdmin, async (req, res) => {
    const { candidates } = await readContext(req.params.id, new Date());
    const items = candidates.filter(item => item.conversationId === req.params.id)
      .map(({ id, type, messageId, reportedAt, faUsername }) => ({ id, type, messageId, reportedAt, faUsername }));
    res.set('Cache-Control', 'no-store').json({ items });
  });
  app.post(path, requireAdmin, async (req, res) => {
    const { candidateId, unit, branch, regionalProductCode, coverage } = conversationFapInput.parse(req.body);
    const now = new Date();
    const { candidates, mappings } = await readContext(req.params.id, now);
    const candidate = candidates.find(item => item.id === candidateId && item.conversationId === req.params.id);
    if (!candidate) {
      throw new AppError(409, 'El caso ya no está disponible en la versión actual de la conversación. Abre otra vez la verificación.', 'FAP_PILOT_SOURCE_CHANGED');
    }
    const scope = { unit, branch, regionalProductCode, mappingVersion: candidate.mappingVersion,
      reference: 'Validación desde el detalle de conversación' };
    await runFapPilot({
      manifest: {
        cases: [{ candidateId, scopes: [scope] }],
        coverage: coverage ? [{ ...coverage, unit, branch, type: candidate.type }] : [],
      },
      candidates: [candidate], mappings, repository: store.fapShortagePilot, adminId: req.user.id, now, verify,
    });
    res.status(204).end();
  });
}
