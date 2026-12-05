import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countLines, findComments, strip } from './comments.ts';

const root = Bun.spawnSync(['git', 'rev-parse', '--show-toplevel'])
  .stdout.toString()
  .trim();
const baselinePath = join(root, 'packages/comments/baseline.json');

function tracked(prefixes: string[]): string[] {
  const out = Bun.spawnSync(['git', 'ls-files', '-z', '--', ...prefixes], {
    cwd: root,
  }).stdout.toString();
  return out
    .split('\0')
    .filter(
      (p) =>
        p && existsSync(join(root, p)) && lstatSync(join(root, p)).isFile(),
    );
}

function scan(prefixes: string[]) {
  const result = new Map<string, ReturnType<typeof findComments>>();
  for (const path of tracked(prefixes)) {
    const src = readFileSync(join(root, path), 'utf8');
    try {
      const found = findComments(path, src);
      if (found.length) result.set(path, found);
    } catch (cause) {
      throw new Error(`Cannot scan comments in ${path}`, { cause });
    }
  }
  return result;
}

function counts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [path, found] of scan([])) out[path] = countLines(found);
  return out;
}

function readBaseline(): Record<string, number> {
  return existsSync(baselinePath)
    ? JSON.parse(readFileSync(baselinePath, 'utf8'))
    : {};
}

function writeBaseline(b: Record<string, number>) {
  const sorted = Object.fromEntries(
    Object.entries(b).sort(([a], [z]) => a.localeCompare(z)),
  );
  writeFileSync(baselinePath, `${JSON.stringify(sorted, null, 2)}\n`);
}

function check(): number {
  const baseline = readBaseline();
  const current = counts();
  const problems: string[] = [];
  for (const [path, n] of Object.entries(current)) {
    const allowed = baseline[path] ?? 0;
    if (n > allowed)
      problems.push(`${path}: ${n} comment lines, baseline allows ${allowed}`);
  }
  for (const [path, allowed] of Object.entries(baseline)) {
    if ((current[path] ?? 0) < allowed)
      problems.push(
        `${path}: baseline allows ${allowed}, file has ${current[path] ?? 0}; run mise run comments:update`,
      );
  }
  for (const p of problems) console.error(p);
  if (problems.length) {
    console.error(
      `\n${problems.length} file(s) break the comment ratchet. New comments are banned: express the constraint in code, a test, or the file's wiki page. List them with: mise run comments:list <path>`,
    );
  }
  return problems.length ? 1 : 0;
}

function update(init: boolean) {
  const baseline = readBaseline();
  const current = counts();
  const next: Record<string, number> = {};
  for (const [path, n] of Object.entries(current)) {
    const allowed = init ? n : Math.min(n, baseline[path] ?? 0);
    if (allowed > 0) next[path] = allowed;
  }
  writeBaseline(next);
  const total = Object.values(next).reduce((a, b) => a + b, 0);
  console.log(
    `baseline: ${Object.keys(next).length} files, ${total} comment lines`,
  );
}

function list(prefixes: string[]) {
  const out: Record<
    string,
    Array<{ line: number; endLine: number; text: string }>
  > = {};
  for (const [path, found] of scan(prefixes))
    out[path] = found.map(({ line, endLine, text }) => ({
      line,
      endLine,
      text,
    }));
  console.log(JSON.stringify(out, null, 1));
}

function stripPaths(prefixes: string[]) {
  if (!prefixes.length) throw new Error('strip needs at least one path');
  let files = 0;
  let removed = 0;
  for (const [path, found] of scan(prefixes)) {
    const file = join(root, path);
    const src = readFileSync(file, 'utf8');
    const out = strip(src, found);
    if (out === src) continue;
    writeFileSync(file, out);
    files++;
    removed += src.split('\n').length - out.split('\n').length;
  }
  console.log(`stripped ${files} files, ${removed} lines`);
}

const [cmd, ...args] = Bun.argv.slice(2);
switch (cmd) {
  case 'check':
    process.exit(check());
    break;
  case 'update':
    update(args.includes('--init'));
    break;
  case 'list':
    list(args);
    break;
  case 'strip':
    stripPaths(args);
    break;
  default:
    console.error(
      'usage: comments <check | update [--init] | list [path...] | strip path...>',
    );
    process.exit(2);
}
