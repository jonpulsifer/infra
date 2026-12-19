const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  aperture: 'Aperture',
  'openai-codex': 'ChatGPT',
  'opencode-go': 'OpenCode Go',
};

export interface ModelGroup {
  readonly provider: string;
  readonly label: string;
  readonly models: readonly string[];
}

export function modelName(spec: string): string {
  return spec.slice(spec.indexOf('/') + 1);
}

const goNames: Readonly<Record<string, string>> = {
  'deepseek-v4.1-flash': 'DeepSeek V4.1 Flash',
  'deepseek-v4-pro': 'DeepSeek V4 Pro',
  'qwen3.8-max': 'Qwen3.8 Max',
  'claude-haiku-5-5': 'Claude Haiku 5.5',
  'glm-5.3': 'GLM-5.3',
  'glm-5.4': 'GLM-5.4',
  'kimi-k3.1-pro': 'Kimi K3.1 Pro',
  'step-5': 'Step 5',
  'hy4-flash': 'Hunyuan 4 Flash',
};
export function modelDisplayName(spec: string): string {
  if (spec === 'aperture/gpt-6-luna') return 'Luna 6 (Aperture)';
  const id = modelName(spec);
  const match = /^gpt-(\d+(?:\.\d+)*)-(astra|sol|luna|terra)$/.exec(id);
  if (match) {
    const [, version, alias] = match;
    if (alias)
      return `${alias.charAt(0).toUpperCase()}${alias.slice(1)} ${version}`;
  }
  return Object.hasOwn(goNames, id) ? (goNames[id] ?? id) : id;
}

export function groupModels(models: readonly string[]): ModelGroup[] {
  const byProvider = new Map<string, string[]>();
  for (const spec of new Set(models)) {
    const slash = spec.indexOf('/');
    const provider = slash > 0 ? spec.slice(0, slash) : '';
    const list = byProvider.get(provider);
    if (list) list.push(spec);
    else byProvider.set(provider, [spec]);
  }
  return [...byProvider]
    .map(([provider, specs]) => ({
      provider,
      label: (PROVIDER_LABELS[provider] ?? provider) || 'Other',
      models: specs,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}
