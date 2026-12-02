import { fingerprint, runtimeConfiguration } from './automation-configuration.js';
import { evaluationContext } from './evaluation-context.js';

// Use the persisted model/prompt configuration, not the checkout's .env defaults.
export const liveConfigurationHash = state => fingerprint({
  models: state.settings.localModelConfiguration || null,
  policy: state.settings.aiPolicy || null,
  runtime: state.settings.automation ? runtimeConfiguration(state.settings.automation) : null,
  order: state.settings.automation?.modelOrder || null,
});

export function liveEvaluationCurrent(state, conversation, evaluation) {
  if (!evaluation) return false;
  const job = state.jobs.find(j => j.id === evaluation.jobId);
  const context = evaluationContext(conversation, state.catalog);
  if (job?.promptSnapshot) context.promptHash = job.promptSnapshot.hash;
  return ['sourceHash', 'catalogHash', 'promptHash', 'rulesVersion'].every(k => evaluation[k] === context[k])
    && (!job?.live?.configurationHash || job.live.configurationHash === liveConfigurationHash(state));
}
