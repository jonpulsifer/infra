import { cp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import tailwind from 'bun-plugin-tailwind';
import { MONACO_BASE } from './src/web/monaco-path.ts';
import { monacoSource } from './src/web/monaco-source.ts';

const OUT = join(import.meta.dir, 'dist');

await rm(OUT, { recursive: true, force: true });

const production = Bun.env.NODE_ENV !== 'development';

const result = await Bun.build({
  entrypoints: [join(import.meta.dir, 'src/web/client/index.html')],
  outdir: OUT,
  publicPath: '/',
  target: 'browser',
  splitting: true,
  minify: true,
  sourcemap: 'linked',
  plugins: [tailwind],
  define: {
    'process.env.NODE_ENV': JSON.stringify(
      production ? 'production' : 'development',
    ),
  },
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

await cp(await monacoSource(), join(OUT, MONACO_BASE), { recursive: true });

const bytes = result.outputs.reduce((total, output) => total + output.size, 0);
console.log(
  `kthx-engine client → dist/ (${result.outputs.length} files, ${(bytes / 1024).toFixed(1)} KiB)`,
);
