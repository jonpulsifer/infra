import type { LogoName } from './logos/index.ts';

export interface BuildAdapterInfo {
  readonly logo: LogoName;
  readonly label: string;
  readonly level: 1 | 2 | 3;
}

export const BUILD_ADAPTER: Record<string, BuildAdapterInfo> = {
  'github-actions': { logo: 'github', label: 'GitHub Actions', level: 2 },
  'cloud-build': { logo: 'google-cloud', label: 'Cloud Build', level: 3 },
  'in-cluster': { logo: 'kubernetes', label: 'in-cluster', level: 1 },
  bosun: { logo: 'nixos', label: 'bosun', level: 2 },
};

export function runnerLabel(runner: string | null, adapter?: string | null) {
  if (!runner) return null;
  const platform = adapter ? BUILD_ADAPTER[adapter]?.label : undefined;
  if (!platform) return runner;
  if (runner === adapter || runner === platform) return platform;
  return `${platform} (${runner === 'hosted' ? 'Hosted' : runner})`;
}
