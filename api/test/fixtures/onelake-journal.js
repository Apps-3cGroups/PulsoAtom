export function memoryJournal() {
  const entries = new Map();
  return { entries, rows: () => [...entries.values()],
    async start(row) { entries.set(row.id, structuredClone(row)); },
    async finish(row) { entries.set(row.id, structuredClone(row)); },
  };
}
