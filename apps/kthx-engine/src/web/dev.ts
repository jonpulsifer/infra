import { AGENTS_PATH, LEGACY_AGENTS_PATH } from './agents-path.ts';
import { monacoRoutes } from './bundle.ts';
import index from './client/index.html';
import { monacoSource } from './monaco-source.ts';
import { start } from './serve.ts';

await start(
  {
    '/': index,
    '/mate': index,
    [AGENTS_PATH]: index,
    [LEGACY_AGENTS_PATH]: index,
    ...(await monacoRoutes(await monacoSource())),
  },
  { development: true },
);
