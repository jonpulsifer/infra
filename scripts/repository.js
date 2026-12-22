import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function run(cmd, args, input) {
  return execFileSync(cmd, args, {
    input,
    timeout: 15000,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 8 * 1024 * 1024,
  }).trimEnd();
}
const git = (...args) => run('git', args);
const paths = (...args) =>
  git(...args)
    .split('\0')
    .filter(Boolean);
function bounded(items) {
  return { count: items.length, paths: items.slice(0, 30) };
}
export function context(app, tracked, deploy, images) {
  if (!/^[\w-]+$/.test(app)) throw Error('invalid app');
  const root = `apps/${app}/`;
  const files = tracked.filter((p) => p.startsWith(root));
  if (!files.length) throw Error('unknown app');
  const tests = files.filter((p) =>
    /\/(tests?|__tests__)\/|[._](test|spec)\.|_test\./.test(p),
  );
  const docs = tracked.filter(
    (p) =>
      p.startsWith(`docs/apps/${app}/`) ||
      p === `docs/apps/${app}.md` ||
      (p.startsWith('docs/runbooks/') &&
        p.split('/').at(-1).split(/[-.]/).includes(app)),
  );
  const manifests = new Set(
    images.flatMap((name) => (Object.hasOwn(deploy, name) ? deploy[name] : [])),
  );
  for (const p of tracked)
    if (
      p.startsWith('clusters/') &&
      p.includes(`/apps/${app}/`) &&
      p.endsWith('.yaml')
    )
      manifests.add(p);
  return {
    root,
    images,
    config: bounded(files.filter((p) => !p.slice(root.length).includes('/'))),
    source: bounded(
      files.filter(
        (p) =>
          p.startsWith(`${root}src/`) &&
          !p.slice(root.length + 4).includes('/'),
      ),
    ),
    tests: bounded(tests),
    docs: bounded(docs),
    manifests: bounded([...manifests]),
  };
}
function discover(app) {
  if (!/^[\w-]+$/.test(app)) throw Error();
  const tracked = paths('ls-files', '-z');
  const load = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const build = `apps/${app}/build.json`;
  const images = tracked.includes(build)
    ? load(build).map((b) => b.image)
    : [app];
  return context(app, tracked, load('.github/containers.json').deploy, images);
}
export function impact(files) {
  if (files.some((p) => /[\r\n]/.test(p))) throw Error();
  return run(
    'bash',
    ['.github/scripts/validation-impact.sh', 'targets'],
    `${files.join('\n')}\n`,
  )
    .split('\n')
    .filter(Boolean);
}
function preflight() {
  const branch = git('branch', '--show-current');
  const head = git('rev-parse', 'HEAD');
  const base = git('rev-parse', 'origin/main');
  const remote = git(
    'ls-remote',
    '--exit-code',
    'origin',
    'refs/heads/main',
  ).split(/\s+/)[0];
  const issues = [];
  if (!branch || ['main', 'master'].includes(branch))
    issues.push('switch to a feature branch');
  if (base !== remote) issues.push('fetch origin main');
  let ancestor;
  try {
    ancestor = git('merge-base', 'HEAD', 'origin/main');
  } catch {
    issues.push('no merge base: check shallow history and deepen if needed');
    return { branch, head, base, remote, issues };
  }
  if (ancestor !== base) issues.push('branch does not contain origin/main');
  const changed = paths(
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    ancestor,
    'HEAD',
  );
  const local = paths('diff', '--no-renames', '--name-only', '-z', 'HEAD');
  const untracked = paths(
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
  ).filter((p) => !p.startsWith('.agent/'));
  const staged = paths('diff', '--cached', '--name-only', '-z');
  if (local.length || untracked.length || staged.length)
    issues.push('review uncommitted changes');
  if (!changed.length) issues.push('no committed changes');
  const files = [...new Set([...changed, ...local, ...staged, ...untracked])];
  if (files.some((p) => p.startsWith('.agent/')))
    issues.push('private workspace files in diff');
  const checks = ['format:check', 'lint'];
  const skills = files.some((p) => p.startsWith('.agents/skills/'));
  if (skills || files.some((p) => p.startsWith('docs/')))
    checks.push('docs:check');
  if (skills) checks.push('mate:profile:check');
  if (
    files.some(
      (p) => p.startsWith('clusters/') || p.startsWith('packages/charts/'),
    )
  )
    checks.push('k8s:render-apps');
  if (files.some((p) => /\.[jt]sx?$/.test(p))) checks.push('ts:check');
  return {
    branch,
    head,
    base,
    remote,
    issues,
    changed: bounded(changed),
    local: bounded(local),
    staged: bounded(staged),
    untracked: bounded(untracked),
    suggestedTasks: checks,
    infrastructureTargets: impact(files),
  };
}
if (import.meta.main) {
  const args = process.argv.slice(2);
  const [mode, app, ...extra] = args.filter((a) => a !== '--json');
  try {
    if (
      extra.length ||
      !(mode === 'context' ? !!app : mode === 'preflight' && !app)
    )
      throw Error();
    const report = mode === 'context' ? discover(app) : preflight();
    if (args.includes('--json')) console.log(JSON.stringify(report));
    else
      for (const [key, value] of Object.entries(report))
        console.log(
          `${key}:`,
          value?.paths
            ? `${value.count} total\n  ${value.paths.join('\n  ')}`
            : value,
        );
    if (report.issues?.length) process.exitCode = 1;
  } catch {
    console.error(
      mode === 'context'
        ? 'Expected a tracked app: repo:context APP [--json]'
        : 'Preflight incomplete: check origin/main, remote access and validation-impact inputs.',
    );
    process.exitCode = 2;
  }
}
