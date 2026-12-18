import { filteredConversations, conversationView, viewContext } from './domain.js';
import { sourceFingerprint, digest, navigationExposures } from './evaluation-context.js';
import { flagTypes } from './flag-types.js';
import { AppError } from './errors.js';
import { isExportableFlag, writeConversationWorkbook } from './conversation-export-workbook.js';

const changed = () => new AppError(409, 'La información cambió mientras se preparaba el Excel. Actualiza el listado y vuelve a exportar.', 'EXPORT_SOURCE_CHANGED');
const token = (row, raw) => digest([sourceFingerprint(raw), row]);

export async function generateConversationExport({ store, readInitial, query, search, config, userId, includeCustomer = false, stream, signal, onProgress, generatedAt = new Date().toISOString() }) {
  let state = await readInitial(query, search);
  signal.throwIfAborted();
  const filtered = filteredConversations(state, query, search);
  if (!filtered.length) throw new AppError(422, 'No hay conversaciones para los filtros seleccionados.', 'EMPTY_EXPORT');
  const selected = filtered.filter(c => c.marks.some(isExportableFlag));
  if (!selected.length) throw new AppError(422, 'No hay flags detectados y vigentes en las conversaciones filtradas.', 'EMPTY_EXPORT');
  const originals = new Map(state.conversations.map(c => [c.id, c]));
  const expected = new Map(selected.map(row => [row.id, token(row, originals.get(row.id))]));
  originals.clear();
  const metadata = { includeCustomer, query, generatedAt, basePath: config.basePath, origin: config.origin, timezone: config.timezone || 'America/Tegucigalpa', flagTypes: flagTypes(state) };
  const useSnapshot = query.reviewSelection || !store.readExportConversations;
  if (!useSnapshot) state = null;
  const exposures = new Map();
  onProgress({ total: selected.length, processed: 0, phase: 'writing' });
  async function* details() {
    for (let offset = 0; offset < selected.length; offset += 200) {
      signal.throwIfAborted();
      const ids = selected.slice(offset, offset + 200).map(c => c.id);
      const batch = useSnapshot ? state : await store.readExportConversations(ids);
      signal.throwIfAborted();
      const context = viewContext(batch, query.modelProfileId);
      const rows = useSnapshot ? selected.slice(offset, offset + 200) : filteredConversations(batch, query, search);
      const summaries = new Map(rows.map(c => [c.id, c])), raw = new Map(batch.conversations.map(c => [c.id, c]));
      const customers = includeCustomer ? await store.customerData.read(ids.map(id => raw.get(id))) : null;
      for (const id of ids) {
        const conversation = raw.get(id), summary = summaries.get(id);
        if (!conversation || !summary || token(summary, conversation) !== expected.get(id)) throw changed();
        yield { ...conversation, ...conversationView(batch, conversation, context, true), customerData: customers?.get(id), displayDate: summary.displayDate, dateBasis: summary.dateBasis };
      }
      for (const exposure of navigationExposures(batch, userId, ids.map(id => raw.get(id)), query.modelProfileId)) exposures.set(exposure.id, exposure);
    }
  }
  const result = await writeConversationWorkbook({ stream, conversations: details(), metadata, signal, onProgress });
  return { ...result, exposures: [...exposures.values()] };
}
