import type { SourceTree } from './tree.ts';

export function contextSources(dockerfile: string): readonly string[] {
  const sources: string[] = [];
  for (const line of dockerfile.split('\n')) {
    const tokens = line.split(/[ \t]+/).filter((token) => token !== '');
    const instruction = tokens.shift()?.toUpperCase();
    if (instruction !== 'COPY' && instruction !== 'ADD') continue;
    let stage = false;
    while (tokens.length > 0 && tokens[0]!.startsWith('--')) {
      if (tokens[0]!.startsWith('--from=')) stage = true;
      tokens.shift();
    }
    if (stage) continue;
    tokens.pop();
    for (const token of tokens) {
      if (
        token === '.' ||
        token.startsWith('/') ||
        token.includes(':') ||
        token.includes('..') ||
        /[*?[]/.test(token)
      ) {
        continue;
      }
      const source = token.startsWith('./') ? token.slice(2) : token;
      if (source === '') continue;
      sources.push(source);
    }
  }
  return sources;
}

export type DockerfileBuildContext =
  | { readonly context: 'root' }
  | {
      readonly context: 'scope';
      readonly copies: string;
    };

export async function dockerfileBuildContext(
  tree: SourceTree,
  prefix: string,
): Promise<DockerfileBuildContext> {
  if (prefix === '.') return { context: 'root' };
  const text = await tree.readText(`${prefix}/Dockerfile`);
  if (text === null) return { context: 'root' };
  const paths = await tree.paths();
  const present = (path: string): boolean => {
    const clean = path.replace(/\/+$/, '');
    return paths.some(
      (entry) => entry === clean || entry.startsWith(`${clean}/`),
    );
  };
  for (const source of contextSources(text)) {
    if (present(`${prefix}/${source}`) && !present(source)) {
      return { context: 'scope', copies: source };
    }
  }
  return { context: 'root' };
}
