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
