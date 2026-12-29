export const NAME_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  'hooks',
  'builds',
  'crew',
  'www',
  'api',
  'app',
  'admin',
  'mail',
  'ftp',
  'sdk',
  'static',
  'assets',
  'cdn',
  'fn',
  'dev',
  'test',
  'staging',
  'kthx',
  'lolwtf',
  'spindrift',
  'root',
  'internal',
  '_',
  'files',
  'client',
  'ai',
  'mcp',
  'cli',
  'postgres',
  'template0',
  'template1',
  'template_kthx',
  'kthx_site',
  'public',
  'none',
  'docs',
  'wiki',
  'oauth2',
  'oauth2-offsite',
  'oauth2-folly',
]);

export function nameProblem(name: string): 'INVALID_NAME' | 'RESERVED' | null {
  if (name.length < 3 || name.length > 40 || !NAME_PATTERN.test(name)) {
    return 'INVALID_NAME';
  }
  return RESERVED_NAMES.has(name) ? 'RESERVED' : null;
}
