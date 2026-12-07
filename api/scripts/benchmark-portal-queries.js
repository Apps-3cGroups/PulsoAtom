import { performance } from 'node:perf_hooks';
import { databaseConfig, atomDatabaseConfig, config } from '../src/config.js';
import { MysqlStore, AtomHistoryStore } from '../src/store.js';
import { AtomReader } from '../src/atom.js';
import { conversationView, filteredConversations, listQuerySchema } from '../src/domain.js';

// Read-only measurements. This does not start workers, record exposures, run
// evaluations or print conversation text, credentials or customer information.
const argument = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const id = argument('conversation');
if (!id || id.length > 200) throw new Error('Supply --conversation=<id>.');
const from = argument('from'), to = argument('to');
if (!from || !to) throw new Error('Supply a bounded --from=YYYY-MM-DD and --to=YYYY-MM-DD.');
const query = listQuerySchema.parse({ from, to, countries: argument('countries') });
const store = new AtomHistoryStore(new MysqlStore(databaseConfig()), new AtomReader(atomDatabaseConfig(), config.timezone));
const measure = async (name, read, present = value => value) => {
  for (let iteration = 0; iteration < 2; iteration++) {
    const started = performance.now();
    const value = present(await read());
    console.log(JSON.stringify({ name, iteration, elapsedMs: Math.round(performance.now() - started),
      ...(Array.isArray(value) ? { rows: value.length } : {}) }));
  }
};
try {
  await measure('conversation-detail', () => store.readConversation(id), state => {
    const conversation = state.conversations.find(c => c.id === id);
    if (!conversation) throw new Error('Conversation not found.');
    return conversationView(state, conversation, undefined, true);
  });
  await measure('bootstrap', () => store.readBootstrap());
  await measure('catalog', () => store.readCatalog(), state => state.catalog);
  await measure('model-directory', () => store.readModelDirectory(), state => state.evaluations);
  await measure('evaluation-monitor', () => store.readEvaluationMonitor(), state => state.jobs);
  await measure('history-summary', () => store.readForNavigation(query, { summaryOnly: true }), state => filteredConversations(state, query));
  const q = argument('search');
  if (q) {
    const search = { ...query, q };
    await measure('text-search', () => store.readForNavigation(search, { summaryOnly: true, textSearch: true }), state => filteredConversations(state, search, true));
  }
} finally { await store.close(); }
