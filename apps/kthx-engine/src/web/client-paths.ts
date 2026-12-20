import { AGENTS_PATH, LEGACY_AGENTS_PATH } from './agents-path.ts';

export const clientPaths = [
  AGENTS_PATH,
  LEGACY_AGENTS_PATH,
  '/auth/passkeys',
  '/overview',
  '/terminal',
  '/targets',
  '/repos',
  '/storage',
  '/sources',
  '/artifacts',
  '/developer/cli',
  '/developer/sdk',
  '/developer/mcp',
  ...[
    'mate',
    'settings',
    'apps',
    'sites',
    'open-site',
    'deploys',
    'builds',
    'datastores',
    'functions',
    'setup',
  ].flatMap((root) => [`/${root}`, `/${root}/*`]),
];
