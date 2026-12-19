import type { AgentDefinition } from './agents.ts';
import type { ModelSetup } from './brain-inputs.ts';

export function storedModel(model: string | null, retired = false) {
  return retired && model?.startsWith('opencode-go/') ? null : model;
}

export function inheritedDefinition(saved: AgentDefinition): AgentDefinition {
  const definition = structuredClone(saved);
  for (const fields of [
    definition,
    definition.links?.['model-delegation']?.base,
  ]) {
    if (!fields) continue;
    if (fields.defaultModel && !storedModel(fields.defaultModel, true))
      delete fields.defaultModel;
    for (const role of Object.values(fields.subagentDefaults ?? {})) {
      if (role.model && !storedModel(role.model, true)) delete role.model;
    }
  }
  for (const role of Object.values(definition.specialists ?? {}))
    if (role.model && !storedModel(role.model, true)) delete role.model;
  return definition;
}
export function opencodeRetired(setup: ModelSetup) {
  return !setup.direct.getProviders().some(({ id }) => id === 'opencode-go');
}
