import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';

export interface CiPlan {
  typescript: boolean;
  nix: boolean;
  goModules: string[];
  pkiVerify: boolean;
  rust: boolean;
  terraformRoots: string[];
  terraformRouting: boolean;
  k8s: boolean;
  topology: boolean;
  shell: boolean;
  docs: boolean;
  skills: boolean;
  python: boolean;
  dotnet: boolean;
  pbx: boolean;
  talosParity: boolean;
  comments: boolean;
}

export interface RepoGraph {
  rootDir: string;
  tsWatchPrefixes: string[];
  tsWatchFiles: string[];
  tsWatchGlobs: RegExp[];
  goModules: string[];
  goModuleDeps: Map<string, string[]>;
  terraformRoots: string[];
  terraformModuleCallers: Map<string, string[]>;
  deployTargets: Set<string>;
  shellScripts: Set<string>;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '(?:.+/)?')
    .replace(/\*\*|\*/g, (stars) => (stars === '**' ? '.*' : '[^/]*'));
  return new RegExp(`^${escaped}$`);
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function walkDirsWithFile(
  rootDir: string,
  baseDir: string,
  filename: string,
  maxDepth: number,
): string[] {
  const results: string[] = [];
  const start = join(rootDir, baseDir);
  if (!existsSync(start)) return results;

  function visit(dir: string, depth: number) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (
        name === 'node_modules' ||
        name === '.git' ||
        name === 'dist' ||
        name === '.next' ||
        name === 'target'
      ) {
        continue;
      }
      const full = join(dir, name);
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isFile() && name === filename) {
        results.push(relative(rootDir, dir).replace(/\\/g, '/'));
      } else if (st.isDirectory() && depth < maxDepth) {
        visit(full, depth + 1);
      }
    }
  }

  visit(start, 0);
  return results.sort();
}

export function discoverTerraformRoots(rootDir: string): string[] {
  const roots = new Set<string>();
  const scanFamilies: string[] = ['terraform'];
  const clustersDir = join(rootDir, 'clusters');
  if (existsSync(clustersDir)) {
    for (const site of readdirSync(clustersDir)) {
      for (const sub of ['bootstrap', 'talos']) {
        const rel = join('clusters', site, sub);
        if (existsSync(join(rootDir, rel))) scanFamilies.push(rel);
      }
    }
  }

  function scan(relDir: string) {
    const abs = join(rootDir, relDir);
    let entries: string[];
    try {
      entries = readdirSync(abs);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name === '.terraform' || name === 'node_modules') continue;
      const childAbs = join(abs, name);
      const childRel = `${relDir}/${name}`;
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(childAbs);
      } catch {
        continue;
      }
      if (st.isFile() && name.endsWith('.tf')) {
        const text = readFileSync(childAbs, 'utf8');
        if (/\bbackend\s+"/.test(text)) roots.add(relDir);
      } else if (st.isDirectory()) {
        scan(childRel);
      }
    }
  }

  for (const family of scanFamilies) {
    if (existsSync(join(rootDir, family))) scan(family);
  }
  return [...roots].sort();
}

function buildTerraformModuleCallers(
  rootDir: string,
  roots: string[],
): Map<string, string[]> {
  const directDeps = new Map<string, Set<string>>();
  const visited = new Set<string>();

  function inspectDir(relDir: string) {
    if (visited.has(relDir)) return;
    visited.add(relDir);
    const abs = join(rootDir, relDir);
    if (!existsSync(abs)) return;
    const deps = new Set<string>();
    for (const name of readdirSync(abs)) {
      if (!name.endsWith('.tf')) continue;
      const full = join(abs, name);
      if (!statSync(full).isFile()) continue;
      const text = readFileSync(full, 'utf8');
      for (const match of text.matchAll(/\bsource\s*=\s*"(\.\.?\/[^"]+)"/g)) {
        const resolved = normalize(join(relDir, match[1]!)).replace(/\\/g, '/');
        if (existsSync(join(rootDir, resolved))) {
          deps.add(resolved);
          inspectDir(resolved);
        }
      }
    }
    directDeps.set(relDir, deps);
  }

  for (const root of roots) inspectDir(root);

  const callers = new Map<string, Set<string>>();
  for (const root of roots) {
    const seen = new Set<string>();
    const stack = [...(directDeps.get(root) ?? [])];
    while (stack.length > 0) {
      const mod = stack.pop()!;
      if (seen.has(mod)) continue;
      seen.add(mod);
      if (!callers.has(mod)) callers.set(mod, new Set());
      callers.get(mod)!.add(root);
      for (const child of directDeps.get(mod) ?? []) stack.push(child);
    }
  }

  const out = new Map<string, string[]>();
  for (const [mod, set] of callers) out.set(mod, [...set].sort());
  return out;
}

function discoverGoModuleDeps(
  rootDir: string,
  modules: string[],
): Map<string, string[]> {
  const byModulePath = new Map<string, string>();
  const modFiles = new Map<string, string>();
  for (const dir of modules) {
    const text = readFileSync(join(rootDir, dir, 'go.mod'), 'utf8');
    modFiles.set(dir, text);
    const m = text.match(/^module\s+(\S+)/m);
    if (m) byModulePath.set(m[1]!, dir);
  }

  const dependents = new Map<string, Set<string>>();
  for (const [dir, text] of modFiles) {
    for (const m of text.matchAll(/=>\s*(\.\.?\/\S+)/g)) {
      const target = normalize(join(dir, m[1]!)).replace(/\\/g, '/');
      if (modules.includes(target)) {
        if (!dependents.has(target)) dependents.set(target, new Set());
        dependents.get(target)!.add(dir);
      }
    }
    for (const [modPath, targetDir] of byModulePath) {
      if (targetDir !== dir && text.includes(modPath)) {
        if (!dependents.has(targetDir)) dependents.set(targetDir, new Set());
        dependents.get(targetDir)!.add(dir);
      }
    }
  }

  const out = new Map<string, string[]>();
  for (const [mod, set] of dependents) out.set(mod, [...set].sort());
  return out;
}

export function loadRepoGraph(rootDir: string): RepoGraph {
  const tsWatchPrefixes: string[] = [];
  const tsWatchFiles = [
    'package.json',
    'bun.lock',
    'turbo.json',
    'biome.json',
    '.github/workflows/ci.yml',
    'scripts/ci-plan.ts',
  ];
  const tsWatchGlobs: RegExp[] = [];

  const pkgPath = join(rootDir, 'package.json');
  if (existsSync(pkgPath)) {
    const pkg = readJson<{ workspaces?: string[] }>(pkgPath);
    for (const ws of pkg.workspaces ?? []) {
      const base = ws.replace(/\/\*$/, '');
      const fullBase = join(rootDir, base);
      if (!existsSync(fullBase)) continue;
      for (const entry of readdirSync(fullBase)) {
        const dir = `${base}/${entry}`;
        if (existsSync(join(rootDir, dir, 'package.json'))) {
          tsWatchPrefixes.push(`${dir}/`);
        }
      }
    }
  }

  const turboPath = join(rootDir, 'turbo.json');
  if (existsSync(turboPath)) {
    const turbo = readJson<{
      tasks?: Record<string, { inputs?: string[] }>;
    }>(turboPath);
    for (const task of Object.values(turbo.tasks ?? {})) {
      for (const input of task.inputs ?? []) {
        if (!input.startsWith('$TURBO_ROOT$/')) continue;
        const rel = input.slice('$TURBO_ROOT$/'.length);
        if (rel.includes('*')) {
          tsWatchGlobs.push(globToRegExp(rel));
        } else {
          tsWatchFiles.push(rel);
        }
      }
    }
  }

  const goModules = [
    ...walkDirsWithFile(rootDir, 'apps', 'go.mod', 3),
    ...walkDirsWithFile(rootDir, 'packages', 'go.mod', 3),
    ...walkDirsWithFile(rootDir, 'images', 'go.mod', 3),
  ].sort();

  const goModuleDeps = discoverGoModuleDeps(rootDir, goModules);
  const terraformRoots = discoverTerraformRoots(rootDir);
  const terraformModuleCallers = buildTerraformModuleCallers(
    rootDir,
    terraformRoots,
  );

  const deployTargets = new Set<string>();
  const containersPath = join(rootDir, '.github/containers.json');
  if (existsSync(containersPath)) {
    const containers = readJson<{ deploy?: Record<string, string[]> }>(
      containersPath,
    );
    for (const paths of Object.values(containers.deploy ?? {})) {
      for (const p of paths) deployTargets.add(p);
    }
  }

  const shellScripts = new Set<string>();
  const ls = spawnSync('git', ['ls-files', '-z'], {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (ls.status === 0) {
    for (const rel of ls.stdout.split('\0')) {
      if (!rel) continue;
      const full = join(rootDir, rel);
      try {
        if (!statSync(full).isFile()) continue;
        const head = readFileSync(full, 'utf8').slice(0, 128).split('\n')[0]!;
        if (/^#!(\/usr\/bin\/env (ba)?sh|\/bin\/(ba)?sh)($|\s)/.test(head)) {
          shellScripts.add(rel);
        }
      } catch {}
    }
  }

  return {
    rootDir,
    tsWatchPrefixes: [...new Set(tsWatchPrefixes)].sort(),
    tsWatchFiles: [...new Set(tsWatchFiles)].sort(),
    tsWatchGlobs,
    goModules,
    goModuleDeps,
    terraformRoots,
    terraformModuleCallers,
    deployTargets,
    shellScripts,
  };
}

export function isDigestOnlyDiff(
  rootDir: string,
  base: string,
  head: string,
  files: string[],
  deployTargets: Set<string>,
): boolean {
  if (!files.length || !base || !head || /^0+$/.test(base)) return false;
  if (!files.every((f) => deployTargets.has(f))) return false;

  const diff = spawnSync(
    'git',
    ['diff', '--unified=0', `${base}..${head}`, '--', ...files],
    { cwd: rootDir, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  );
  if (diff.status !== 0) return false;

  const changedLines = diff.stdout
    .split('\n')
    .filter(
      (l) =>
        (l.startsWith('+') || l.startsWith('-')) &&
        !l.startsWith('+++') &&
        !l.startsWith('---'),
    );
  if (!changedLines.length) return false;

  const pinLine =
    /^[+-]\s*(?:(?:image|repository|tag|tink_agent_image|fleet_boot_alpine_image|"tink_agent_image"|"fleet_boot_alpine_image")\s*:\s*["']?)?(?:ghcr\.io\/jonpulsifer\/[a-z0-9._-]+(?::[^@\s"']+)?|latest)@sha256:[0-9a-f]{64}["']?,?\s*$/;

  return changedLines.every((l) => pinLine.test(l));
}

function findOwningTerraformRoot(
  path: string,
  roots: Set<string>,
): string | undefined {
  let dir = dirname(path);
  while (dir !== '.' && dir !== '/') {
    if (roots.has(dir)) return dir;
    dir = dirname(dir);
  }
  return undefined;
}

export function planForFiles(
  graph: RepoGraph,
  rawFiles: string[],
  options: { digestOnly?: boolean; full?: boolean } = {},
): CiPlan {
  const files = rawFiles.map((f) => f.replace(/\\$/, '')).filter(Boolean);

  if (options.full) {
    return {
      typescript: true,
      nix: true,
      goModules: [...graph.goModules],
      pkiVerify: true,
      rust: true,
      terraformRoots: [...graph.terraformRoots],
      terraformRouting: true,
      k8s: true,
      topology: true,
      shell: true,
      docs: true,
      skills: true,
      python: true,
      dotnet: true,
      pbx: true,
      talosParity: true,
      comments: true,
    };
  }

  const tfRootSet = new Set(graph.terraformRoots);
  const selectedGo = new Set<string>();
  const selectedTf = new Set<string>();

  const plan: CiPlan = {
    typescript: false,
    nix: false,
    goModules: [],
    pkiVerify: false,
    rust: false,
    terraformRoots: [],
    terraformRouting: false,
    k8s: false,
    topology: false,
    shell: false,
    docs: false,
    skills: false,
    python: false,
    dotnet: false,
    pbx: false,
    talosParity: false,
    comments: files.length > 0,
  };

  const addGo = (mod: string) => {
    if (!graph.goModules.includes(mod)) return;
    selectedGo.add(mod);
    for (const dep of graph.goModuleDeps.get(mod) ?? []) selectedGo.add(dep);
  };

  const addTf = (root: string) => {
    if (tfRootSet.has(root)) selectedTf.add(root);
  };

  for (const path of files) {
    if (
      graph.tsWatchFiles.includes(path) ||
      graph.tsWatchPrefixes.some((p) => path.startsWith(p)) ||
      graph.tsWatchGlobs.some((re) => re.test(path))
    ) {
      plan.typescript = true;
    }

    if (
      path === 'flake.nix' ||
      path === 'flake.lock' ||
      path === 'shell.nix' ||
      path.startsWith('nix/') ||
      path.startsWith('apps/ddnsd/') ||
      path.startsWith('apps/fleetd/') ||
      path === 'clusters/folly/config/cluster-topology.json' ||
      path === 'clusters/offsite/config/cluster-topology.json' ||
      path === 'clusters/folly/config/anchor-topology.json' ||
      path === 'clusters/folly/talos/talos.tf' ||
      path === 'clusters/folly/talos/netboot.json' ||
      path.startsWith('clusters/folly/talos/secureboot/') ||
      path === 'clusters/folly/inventory/nodes.yaml' ||
      path === 'clusters/folly/fleet/classes.json' ||
      path === 'clusters/folly/fleet/class-inputs.json' ||
      path === '.github/scripts/talos-uki-verify.sh' ||
      path === '.github/workflows/nix-build.yml'
    ) {
      plan.nix = true;
    }

    for (const mod of graph.goModules) {
      if (path === mod || path.startsWith(`${mod}/`)) addGo(mod);
    }
    if (
      path.startsWith('apps/keylime-policy/testdata/') ||
      path.startsWith('clusters/folly/apps/keylime/policies/') ||
      path.startsWith('clusters/folly/talos/secureboot/') ||
      path.startsWith('nix/services/spire/roots/')
    ) {
      addGo('apps/fleetd');
    }
    if (
      path.startsWith('terraform/pki/certs/') ||
      path.startsWith('terraform/pki/oidc/')
    ) {
      addGo('apps/fml-ceremony');
      addGo('apps/fml-pki');
      addGo('apps/fml-attest');
      plan.pkiVerify = true;
    }
    if (path.startsWith('apps/fml-pki/')) plan.pkiVerify = true;

    if (
      path.startsWith('apps/fml-derive-rs/') ||
      path.startsWith('apps/fml-ceremony/')
    ) {
      plan.rust = true;
    }

    if (
      path === '.github/scripts/validation-impact.sh' ||
      path === '.github/scripts/validation-impact_test.sh' ||
      path === 'scripts/ci-plan.ts' ||
      path === 'scripts/ci-plan.test.ts'
    ) {
      plan.terraformRouting = true;
      for (const root of graph.terraformRoots) selectedTf.add(root);
    }
    if (path === '.github/workflows/ci.yml') {
      plan.terraformRouting = true;
    }
    if (path === 'clusters/folly/config/anchor-topology.json') {
      addTf('terraform/network/unifi/offsite');
      addTf('terraform/network/unifi/folly');
      addTf('terraform/netbox/folly');
    }
    if (path === 'terraform/network/unifi/folly/clients.yaml') {
      addTf('terraform/network/unifi/folly');
    }
    if (path === 'clusters/folly/inventory/nodes.yaml') {
      addTf('terraform/netbox/folly');
      addTf('terraform/network/unifi/folly');
      addTf('clusters/folly/talos');
    }
    const topoMatch = path.match(
      /^clusters\/([^/]+)\/config\/cluster-topology\.json$/,
    );
    if (topoMatch) {
      addTf(`clusters/${topoMatch[1]}/talos`);
      if (topoMatch[1] === 'folly') addTf('terraform/netbox/folly');
    }
    if (path === 'clusters/folly/fleet/classes.json') {
      addTf('clusters/folly/talos');
    }
    if (
      path === 'clusters/base/config/kube-login.json' ||
      path === 'terraform/network/tailscale/fleet.tf.json'
    ) {
      addTf('clusters/folly/talos');
      addTf('clusters/offsite/talos');
    }
    if (path.startsWith('terraform/network/tailscale/policy/')) {
      addTf('terraform/network/tailscale');
    }
    if (
      path.endsWith('.tf') ||
      path.endsWith('.tf.json') ||
      path.endsWith('.tftest.hcl') ||
      path.endsWith('/.terraform.lock.hcl')
    ) {
      const owningRoot = findOwningTerraformRoot(path, tfRootSet);
      if (owningRoot) {
        selectedTf.add(owningRoot);
      } else {
        for (const [mod, callers] of graph.terraformModuleCallers) {
          if (path.startsWith(`${mod}/`)) {
            for (const c of callers) selectedTf.add(c);
          }
        }
      }
    }

    if (
      (path.startsWith('clusters/') &&
        !/^clusters\/[^/]+\/(?:talos|fleet|inventory)\//.test(path)) ||
      path.startsWith('packages/charts/') ||
      path === '.github/scripts/render-cluster-apps.sh' ||
      path === '.github/scripts/check-prometheus-rules.sh'
    ) {
      plan.k8s = true;
    }

    if (
      /^clusters\/[^/]+\/config\/cluster-topology\.json$/.test(path) ||
      path.startsWith('.github/policy/')
    ) {
      plan.topology = true;
    }

    if (
      graph.shellScripts.has(path) ||
      path.endsWith('.sh') ||
      path.startsWith('scripts/') ||
      path.startsWith('.github/scripts/') ||
      path.startsWith('apps/lookout/windows/') ||
      path.startsWith('clusters/offsite/apps/elevenlabs/desired/') ||
      path === 'mise.toml'
    ) {
      plan.shell = true;
    }

    if (
      path.startsWith('docs/') ||
      path.startsWith('apps/wiki/') ||
      path.startsWith('apps/kthx-engine/src/web/client/diagrams/') ||
      path.endsWith('.md') ||
      path.startsWith('.agents/') ||
      /^clusters\/[^/]+\/monitoring\//.test(path) ||
      path === '.github/scripts/docs-contract.sh'
    ) {
      plan.docs = true;
    }

    if (
      path.startsWith('.agents/skills/') ||
      path === 'scripts/mate-profile.sh'
    ) {
      plan.skills = true;
    }

    if (
      path.startsWith('apps/keylime-policy/') ||
      path.startsWith('clusters/folly/apps/keylime/policies/') ||
      path.startsWith('apps/radio-folly/') ||
      path === 'scripts/radio_reader.py' ||
      path === 'scripts/test_radio_reader.py'
    ) {
      plan.python = true;
    }

    if (
      path.startsWith('apps/lookout/') ||
      path.startsWith('apps/helm/windows/')
    ) {
      plan.dotnet = true;
    }

    if (
      /^clusters\/[^/]+\/apps\/pbx\//.test(path) ||
      path === 'nix/images/asterisk.nix' ||
      path.startsWith('.github/scripts/pbx-')
    ) {
      plan.pbx = true;
    }

    if (
      path === 'clusters/folly/talos/talos.tf' ||
      path === 'clusters/folly/talos/versions.tf' ||
      path === 'clusters/folly/talos/.terraform.lock.hcl' ||
      path === 'clusters/folly/config/cluster-topology.json' ||
      path === 'clusters/folly/config/anchor-topology.json' ||
      path === 'clusters/folly/fleet/classes.json' ||
      path === 'clusters/folly/fleet/class-inputs.json' ||
      path === 'clusters/folly/inventory/nodes.yaml' ||
      path === 'clusters/base/config/kube-login.json' ||
      path.startsWith('terraform/modules/talos-cluster/') ||
      path === 'terraform/network/tailscale/fleet.tf.json' ||
      path.startsWith('apps/fleetd/render/') ||
      path.startsWith('apps/fleetd/cmd/render-class/') ||
      path === 'apps/fleetd/go.mod' ||
      path === 'apps/fleetd/go.sum' ||
      path === '.github/scripts/talos-render-parity.sh' ||
      path === 'mise.toml'
    ) {
      plan.talosParity = true;
    }
  }

  if (options.digestOnly) {
    plan.typescript = false;
  }

  plan.goModules = [...selectedGo].sort();
  plan.terraformRoots = [...selectedTf].sort();
  return plan;
}

export function suggestedTasksForPlan(plan: CiPlan): string[] {
  const tasks: string[] = [];
  if (plan.shell) tasks.push('check:shell');
  if (plan.comments) tasks.push('check:comments');
  if (plan.docs) tasks.push('check:docs');
  if (plan.skills) tasks.push('check:skills');
  if (plan.k8s) tasks.push('check:k8s');
  if (plan.topology) tasks.push('check:topology');
  if (plan.typescript) tasks.push('ts:check');
  if (plan.goModules.length) tasks.push('check:go');
  if (plan.pkiVerify) tasks.push('pki:verify');
  if (plan.rust) tasks.push('check:rust');
  if (plan.python) tasks.push('check:python');
  if (plan.dotnet) tasks.push('check:dotnet');
  if (plan.terraformRoots.length) tasks.push('check:tf');
  if (plan.pbx) tasks.push('check:pbx');
  if (plan.talosParity) tasks.push('check:talos');
  if (plan.nix) tasks.push('nix:check');
  return tasks;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let filesPath = '';
  let base = '';
  let head = '';
  let full = false;
  let githubOutput = '';

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--files') filesPath = args[++i] ?? '';
    else if (a === '--base') base = args[++i] ?? '';
    else if (a === '--head') head = args[++i] ?? '';
    else if (a === '--full') full = true;
    else if (a === '--github-output') githubOutput = args[++i] ?? '';
  }

  const rootDir = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  }).stdout.trim();
  const graph = loadRepoGraph(rootDir);
  const raw = filesPath
    ? readFileSync(filesPath, 'utf8')
    : readFileSync(0, 'utf8');
  const files = raw.split('\n').filter(Boolean);
  const digestOnly =
    !full && isDigestOnlyDiff(rootDir, base, head, files, graph.deployTargets);
  const plan = planForFiles(graph, files, { digestOnly, full });

  if (githubOutput) {
    const lines = [
      `typescript=${plan.typescript}`,
      `nix=${plan.nix}`,
      `go_modules=${JSON.stringify(plan.goModules)}`,
      `go_any=${plan.goModules.length > 0}`,
      `pki_verify=${plan.pkiVerify}`,
      `rust=${plan.rust}`,
      `terraform_roots=${JSON.stringify(plan.terraformRoots)}`,
      `terraform_any=${plan.terraformRoots.length > 0}`,
      `terraform_routing=${plan.terraformRouting}`,
      `k8s=${plan.k8s}`,
      `topology=${plan.topology}`,
      `shell=${plan.shell}`,
      `docs=${plan.docs}`,
      `skills=${plan.skills}`,
      `python=${plan.python}`,
      `dotnet=${plan.dotnet}`,
      `pbx=${plan.pbx}`,
      `talos_parity=${plan.talosParity}`,
      `comments=${plan.comments}`,
    ];
    const { appendFileSync } = await import('node:fs');
    appendFileSync(githubOutput, `${lines.join('\n')}\n`);
  }

  console.log(JSON.stringify(plan, null, 2));
}
