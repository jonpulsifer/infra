import { monacoRoutes } from './bundle.ts';
import index from './client/index.html';
import { clientPaths } from './client-paths.ts';
import { monacoSource } from './monaco-source.ts';
import { start } from './serve.ts';

await start(
  {
    '/': index,
    ...Object.fromEntries(clientPaths.map((path) => [path, index])),
    ...(await monacoRoutes(await monacoSource())),
  },
  { development: true },
);
