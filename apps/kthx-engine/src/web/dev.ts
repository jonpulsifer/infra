import { monacoRoutes } from './bundle.ts';
import index from './client/index.html';
import { monacoSource } from './monaco-source.ts';
import { start } from './serve.ts';

await start(
  { '/': index, ...(await monacoRoutes(await monacoSource())) },
  { development: true },
);
