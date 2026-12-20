import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export function followUp(pr, checks, gaps) {
  if (pr.state === 'MERGED')
    return { action: 'verify delivery', commit: pr.mergeCommit?.oid };
  if (pr.state === 'CLOSED') return { action: 'closed' };
  if (gaps.length || !pr.unresolved) return { action: 'incomplete' };
  if (pr.mergeable === 'CONFLICTING') return { action: 'resolve conflicts' };
  if (
    checks.some((c) =>
      [
        'FAILURE',
        'ERROR',
        'CANCELLED',
        'TIMED_OUT',
        'ACTION_REQUIRED',
        'STARTUP_FAILURE',
        'STALE',
      ].includes(c.status),
    )
  )
    return { action: 'investigate checks' };
  if (pr.reviewDecision === 'CHANGES_REQUESTED' || pr.unresolved.length)
    return { action: 'address review' };
  if (
    checks.some((c) =>
      ['PENDING', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED'].includes(
        c.status,
      ),
    )
  )
    return { action: 'wait', wake: { pr: pr.number } };
  if (
    !checks.length ||
    checks.some((c) => !['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(c.status))
  )
    return { action: 'verify checks' };
  if (
    pr.isDraft ||
    pr.reviewDecision === 'REVIEW_REQUIRED' ||
    pr.mergeStateStatus !== 'CLEAN' ||
    pr.mergeable !== 'MERGEABLE'
  )
    return { action: 'inspect blockers' };
  return { action: 'verify authorization and required plans' };
}
export function diagnostics(run) {
  const gaps = [];
  function read(label, args, json = true) {
    try {
      const value = run(args);
      return json ? JSON.parse(value) : value.trim();
    } catch {
      gaps.push(label);
      return null;
    }
  }
  function inspect(number) {
    const pr = read('pull request', [
      'gh',
      'pr',
      'view',
      number,
      '--json',
      'number,state,author,isDraft,mergeCommit,headRefOid,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,files',
    ]);
    if (!pr) return {};
    const { statusCheckRollup, files, ...summary } = pr;
    const reviews = read('review threads', [
      'gh',
      'api',
      'graphql',
      '-F',
      'owner={owner}',
      '-F',
      'repo={repo}',
      '-F',
      `number=${number}`,
      '-f',
      'query=query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){reviewThreads(first:100){nodes{isResolved path line} pageInfo{hasNextPage}}}}}',
    ])?.data?.repository?.pullRequest?.reviewThreads;
    if (!reviews) gaps.push('review coverage unavailable');
    if (reviews?.pageInfo.hasNextPage) gaps.push('more review threads');
    summary.unresolved = reviews?.nodes.filter((r) => !r.isResolved);
    const checks = statusCheckRollup.map((c) => ({
      name: c.name ?? c.context,
      status: c.conclusion || c.status || c.state,
      url: c.detailsUrl ?? c.targetUrl,
    }));
    const runs = new Set(
      checks
        .filter((c) => c.status === 'FAILURE')
        .map((c) => c.url?.match(/\/actions\/runs\/(\d+)/)?.[1])
        .filter(Boolean),
    );
    const failures = [];
    for (const id of [...runs].slice(0, 4)) {
      const log = read(
        `failed run ${id}`,
        ['gh', 'run', 'view', id, '--log-failed'],
        false,
      );
      if (log !== null) failures.push({ id, signals: signals(log) });
    }
    return {
      ...summary,
      followUp: followUp(summary, checks, gaps),
      files: files.map((f) => f.path),
      checks,
      failures,
      omittedRuns: Math.max(0, runs.size - 4),
    };
  }
  function cluster(mode, requestedSite, ns, resource) {
    const site = requestedSite === 'oldschool' ? 'offsite' : requestedSite;
    const get = (kind, name, namespace = ns, ...extra) =>
      read(`${namespace}/${kind}/${name}`, [
        'kubectl',
        '--context',
        site,
        '--request-timeout=10s',
        '-n',
        namespace,
        'get',
        kind,
        ...(name ? [name] : []),
        ...extra,
        '-o',
        'json',
      ]);
    function flux(name, namespace) {
      const k = get(
        'kustomizations.kustomize.toolkit.fluxcd.io',
        name,
        namespace,
      );
      if (!k) return null;
      const ref = k.spec.sourceRef;
      const source =
        [
          'GitRepository',
          'OCIRepository',
          'Bucket',
          'ExternalArtifact',
        ].includes(ref.kind) && /^[a-z0-9][a-z0-9.-]*$/.test(ref.name)
          ? get(ref.kind, ref.name, ref.namespace ?? namespace)
          : null;
      if (!source) gaps.push('Flux source unavailable');
      const deps = (k.spec.dependsOn ?? []).map((d) =>
        condition(
          get(
            'kustomizations.kustomize.toolkit.fluxcd.io',
            d.name,
            d.namespace ?? namespace,
          ),
        ),
      );
      const inventory = k.status?.inventory?.entries ?? [];
      const children = inventory.filter((e) =>
        /_(HelmRelease|Deployment)$/.test(e.id),
      );
      const workloads = children.slice(0, 20).map((e) => {
        const [space, n, , kind] = e.id.split('_');
        return condition(get(kind, n, space));
      });
      return {
        sync: condition(k),
        source: condition(source),
        dependencies: deps,
        workloads,
        omitted: Math.max(0, children.length - 20),
      };
    }
    if (mode === 'flux') return { flux: flux(resource, ns) };
    const [kind, name] = resource.split('/');
    const obj = get(kind, name);
    if (!obj) return {};
    const labels = obj.spec.selector?.matchLabels;
    const selector = Object.entries(labels ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join(',');
    const pods =
      kind === 'pod'
        ? [obj]
        : selector
          ? get('pods', '', ns, '-l', selector)?.items
          : null;
    if (obj.spec.selector?.matchExpressions?.length)
      gaps.push('selector expressions not evaluated');
    if (!selector && kind !== 'pod') gaps.push('missing pod selector');
    const instances = (pods ?? []).map((p) => ({
      name: p.metadata.name,
      phase: p.status?.phase,
      terminating: !!p.metadata.deletionTimestamp,
      containers: (p.status?.containerStatuses ?? []).map((c) => ({
        name: c.name,
        ready: c.ready,
        restarts: c.restartCount,
        reason:
          c.state?.waiting?.reason ??
          c.state?.terminated?.reason ??
          c.lastState?.terminated?.reason,
        imageID: c.imageID,
      })),
    }));
    const warnings = get(
      'events',
      '',
      ns,
      '--field-selector',
      `involvedObject.uid=${obj.metadata.uid},type=Warning`,
    )
      ?.items.map((e) => ({
        reason: e.reason,
        count: e.count,
        time: e.lastTimestamp ?? e.eventTime,
      }))
      .slice(-10);
    const report = { resource: condition(obj), instances, warnings };
    if (mode !== 'deploy') return report;
    const prefix = 'kustomize.toolkit.fluxcd.io/';
    const owner = obj.metadata.labels?.[`${prefix}name`];
    const sync = owner
      ? flux(owner, obj.metadata.labels[`${prefix}namespace`])
      : null;
    if (!owner) gaps.push('Flux owner');
    const images = [];
    for (const container of obj.spec.template.spec.containers) {
      const match = container.image.match(
        /^ghcr\.io\/(jonpulsifer\/([\w.-]+))(?::[^@]+)?@(sha256:[a-f0-9]{64})$/,
      );
      if (!match) continue;
      const [, repo, image, digest] = match;
      const paths =
        JSON.parse(readFileSync('.github/containers.json', 'utf8')).deploy[
          image
        ]?.filter((p) => p.startsWith(`clusters/${site}/`)) ?? [];
      const pins = paths.length
        ? read(
            'checkout pins',
            [
              'bash',
              '.github/scripts/cd-digest-update.sh',
              'pins',
              image,
              ...paths,
            ],
            false,
          )
        : null;
      const revision = read(
        'image revision',
        [
          'bash',
          '.github/scripts/cd-digest-update.sh',
          'revision',
          repo,
          digest,
        ],
        false,
      );
      const commit = /^[a-f0-9]{40}$/.test(revision) ? revision : null;
      if (!commit) gaps.push('unknown build commit');
      if (!pins) gaps.push('missing checkout pin');
      const build = commit
        ? read('container workflow', [
            'gh',
            'run',
            'list',
            '--workflow',
            'containers.yml',
            '--commit',
            commit,
            '--branch',
            'main',
            '--limit',
            '1',
            '--json',
            'conclusion,status,url',
          ])?.[0]
        : null;
      if (!build) gaps.push('missing workflow');
      images.push({
        image,
        digest,
        commit,
        build,
        checkoutMatches: pins?.split(/\s+/).includes(digest),
        checkoutPins: pins?.split(/\s+/),
        running: running(instances, container.name, digest, obj.spec.replicas),
      });
    }
    if (!images.length) gaps.push('no supported first-party image');
    return {
      ...report,
      flux: sync,
      images,
      checkout: read('checkout', ['git', 'rev-parse', 'HEAD'], false),
    };
  }
  return { inspect, cluster, gaps };
}
export function running(pods, name, digest, desired) {
  const active = pods.filter((p) => !p.terminating);
  return (
    desired > 0 &&
    active.length === desired &&
    active.every((p) =>
      p.containers.some(
        (c) => c.name === name && c.ready && c.imageID?.endsWith(`@${digest}`),
      ),
    )
  );
}
function condition(obj) {
  if (!obj) return null;
  const { metadata, status } = obj;
  return {
    name: metadata.name,
    namespace: metadata.namespace,
    kind: obj.kind,
    generation: metadata.generation,
    observed: status?.observedGeneration,
    revision: status?.artifact?.revision ?? status?.lastAppliedRevision,
    desired: obj.spec?.replicas,
    ready: status?.readyReplicas,
    updated: status?.updatedReplicas,
    conditions: status?.conditions?.map(
      ({ type, status, reason, lastTransitionTime }) => ({
        type,
        status,
        reason,
        lastTransitionTime,
      }),
    ),
  };
}
export function signals(log) {
  const found = new Set();
  for (const line of log.split('\n')) {
    const code = line.match(/\b(?:TS\d{4,5}|SC\d{4}|E[A-Z]{3,16})\b/)?.[0];
    const issue = line.match(
      /formatter would have printed|\(fail\)|##\[error\]|error:|failed to compile|timed out|out of memory/i,
    )?.[0];
    if (!issue && !code) continue;
    const location = line.match(
      /\b(?:apps|packages|scripts|clusters)\/[\w./-]+\.(?:tsx?|js|sh|yaml)(?:[:(]\d+)?/,
    )?.[0];
    found.add(
      [location, code ?? issue.toLowerCase()].filter(Boolean).join(' '),
    );
    if (found.size === 20) break;
  }
  return [...found];
}
if (import.meta.main) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const [mode, site, ns, resource, ...rest] = args.filter(
    (a) => a !== '--json',
  );
  const valid = (s) => !!s && /^[a-z0-9][a-z0-9.-]*$/.test(s);
  if (
    rest.length ||
    (mode === 'pr'
      ? !/^\d+$/.test(site) || ns !== undefined
      : !['folly', 'oldschool', 'offsite'].includes(site) ||
        !valid(ns) ||
        !valid(resource?.split('/').at(-1)) ||
        !(mode === 'k8s'
          ? /^(pod|deployment|statefulset|daemonset|job)\/[^/]+$/.test(resource)
          : ['flux', 'deploy'].includes(mode) && valid(resource)))
  ) {
    console.error(
      'pr NUMBER | k8s SITE NS KIND/NAME | flux SITE NS KUSTOMIZATION | deploy SITE NS DEPLOYMENT [--json]',
    );
    process.exit(64);
  }
  const d = diagnostics(([cmd, ...args]) => {
    const r = spawnSync(cmd, args, {
      encoding: 'utf8',
      timeout: 25000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (r.status !== 0) throw Error();
    return r.stdout;
  });
  const result =
    mode === 'pr'
      ? d.inspect(site)
      : d.cluster(
          mode,
          site,
          ns,
          mode === 'deploy' ? `deployment/${resource}` : resource,
        );
  if (json) console.log(JSON.stringify({ gaps: d.gaps, ...result }));
  else {
    for (const [key, value] of Object.entries({ ...result, gaps: d.gaps })) {
      if (Array.isArray(value)) {
        console.log(`${key} (${value.length})`);
        for (const row of value) console.log('  ', JSON.stringify(row));
      } else console.log(`${key}:`, JSON.stringify(value));
    }
  }
  if (d.gaps.length) process.exitCode = 2;
}
