// Both the job-scoped and the lease-guarded worker need these capabilities.
// Keep reads and transactions on their respective restricted wrappers.
export function evaluationHooks(store) {
  return {
    supportsAutomaticFap: store.supportsAutomaticFap,
    wakeAutomaticFap: () => store.wakeAutomaticFap?.(),
    supportsAutomaticPrices: store.supportsAutomaticPrices,
    wakeAutomaticPrices: () => store.wakeAutomaticPrices?.(),
    supportsAutomaticSubstitutions: store.supportsAutomaticSubstitutions,
    wakeAutomaticSubstitutions: () => store.wakeAutomaticSubstitutions?.(),
    supportsAutomaticProductConfusion: store.supportsAutomaticProductConfusion,
    wakeAutomaticProductConfusion: () => store.wakeAutomaticProductConfusion?.(),
    customerSync: store.customerSync,
  };
}
