import type { CredRequest, CredResponse } from '@repo/mate-hands/protocol';
import { authenticateAgent } from './agent-tls.ts';
import type { AgentWorkspace } from './agents.ts';
import { type Clock, type Handle, systemClock } from './clock.ts';
import { repoSlug, type SandboxConfig } from './config.ts';
import {
  type CrewAssignment,
  crewShadowStream,
  matchesAssignment,
  measureCrewShadow,
} from './crew-shadow.ts';
import {
  EXECUTOR_BINARY,
  ExecutorClient,
  HARNESS_CONTAINER,
} from './executor.ts';
import type { ExecutorTarget } from './executor-env.ts';
import { GithubAppError } from './github-app.ts';
import {
  emptyGithubPolicy,
  type GithubPolicy,
  narrowGithubPolicy,
  resolveRepoTokenRequest,
} from './github-policy.ts';
import type { ExecClose, ExecStream, Kube } from './kube.ts';
import {
  AGENT_HOME,
  type ExecutorInstruments,
  type GitAuthor,
  type TokenSource,
  type TurnIdentityContext,
  type TurnLeaseOptions,
} from './lease.ts';
import { type Log, plain } from './log.ts';
import { type Grants, type Profile, turnTimeoutMs } from './profiles.ts';
import type { KthxSitesClient, SiteGrantRole } from './site-tools.ts';
import { type follyWifi, WifiError } from './unifi-report.ts';

export const STAMP_TIMEOUT_MS = 15_000;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const DEFAULT_CREDENTIAL_TTL_MS = 300_000;

export const TOKEN_PATH = '.github-token';
export const REPOSITORY_CREDENTIALS_PATH = '.mate-git-credentials';
export const GITCONFIG_PATH = '.gitconfig';
export const KUBECONFIG_PATH = '.kube/config';
export const TALOSCONFIG_PATH = '.talos/config';
export const SSH_DIR = '.ssh';
const SSH_KEY_PATH = `${SSH_DIR}/id_rsa`;
const SSH_CONFIG_PATH = `${SSH_DIR}/config`;
const OUTPUT_LIMIT_BYTES = 64 * 1024;

function stripNewlines(value: string): string {
  return value.replaceAll(/[\r\n]+/g, ' ').trim();
}

export function gitUserConfig(author: GitAuthor): string {
  return `[user]\n\tname = ${stripNewlines(author.name)}\n\temail = ${stripNewlines(author.email)}\n`;
}

const LAB_NET_HOSTS = ['spore', 'capsule', 'forge', 'cloudpi4', 'homepi4'];
const LAB_DOMAIN = 'lolwtf.ca';

export function sshClientConfig(home: string, jump: string): string {
  const proxied = LAB_NET_HOSTS.map((host) => `${host}.${LAB_DOMAIN}`).filter(
    (host) => host !== jump && host !== `${jump}.${LAB_DOMAIN}`,
  );
  return [
    'CanonicalizeHostname always',
    `CanonicalDomains ${LAB_DOMAIN}`,
    'CanonicalizeMaxDots 0',
    'CanonicalizeFallbackLocal yes',
    '',
    `Host ${proxied.join(' ')}`,
    `  ProxyJump ${jump}`,
    '',
    'Host homepi4.lolwtf.ca',
    '  HostName homepi4-wifi.lolwtf.ca',
    '',
    'Host *',
    '  User rowbutt',
    `  IdentityFile ${home}/${SSH_KEY_PATH}`,
    '  IdentitiesOnly yes',
    '  StrictHostKeyChecking accept-new',
    `  UserKnownHostsFile ${home}/${SSH_DIR}/known_hosts`,
    '',
  ].join('\n');
}

const CLUSTER_URL = 'https://kubernetes.default.svc:443';
const TOKEN_AUDIENCE = 'api';
const TOKEN_SLACK_SECONDS = 5 * 60;
const TOKEN_FLOOR_SECONDS = 600;

export interface KubeCluster {
  name: string;
  server: string;
  ca: string | null;
}

export function kubeconfig(token: string, clusters: KubeCluster[]): string {
  return `${JSON.stringify(
    {
      apiVersion: 'v1',
      kind: 'Config',
      clusters: clusters.map(({ name, server, ca }) => ({
        name,
        cluster: {
          server,
          ...(ca
            ? {
                'certificate-authority-data':
                  Buffer.from(ca).toString('base64'),
              }
            : {}),
        },
      })),
      users: [{ name: 'sandbox', user: { token } }],
      contexts: clusters.map(({ name }) => ({
        name,
        context: { cluster: name, user: 'sandbox' },
      })),
      'current-context': clusters[0]?.name ?? '',
    },
    null,
    2,
  )}\n`;
}

const PEER_SERVER = /^https:\/\/[a-z0-9.-]+:\d{1,5}$/;
const PEM_CERTIFICATE = '-----BEGIN CERTIFICATE-----';

export function peerPaths(
  workspace: string,
  peer: string,
): { topology: string; ca: string } {
  return {
    topology: `${workspace}/clusters/${peer}/config/cluster-topology.json`,
    ca: `${workspace}/clusters/${peer}/config/kubernetes-ca.pem`,
  };
}

export function parsePeer(
  name: string,
  topology: string,
  bundle: string,
): KubeCluster {
  const data = (JSON.parse(topology) as { data?: Record<string, unknown> })
    ?.data;
  const host = data?.API_SERVER_HOSTNAME;
  const port = data?.API_SERVER_PORT;
  const server = `https://${String(host)}:${String(port)}`;
  if (
    typeof host !== 'string' ||
    typeof port !== 'string' ||
    !PEER_SERVER.test(server)
  ) {
    throw new Error(`the topology names no apiserver, only ${server}`);
  }
  if (!bundle.includes(PEM_CERTIFICATE)) {
    throw new Error('the CA bundle holds no certificate');
  }
  return { name, server, ca: bundle };
}

export function kubeAccount(
  config: SandboxConfig,
  grant: Grants['kube'],
): string | null {
  if (grant === 'admin') return config.kubeServiceAccount;
  if (grant === 'reader') return config.kubeReaderServiceAccount;
  return null;
}

type PrivateLease = Pick<TurnLeaseOptions, 'privateOwner' | 'signal'>;

export interface CredentialDeps {
  readonly wifi?: ReturnType<typeof follyWifi>;
  readonly kube: Kube;
  readonly tokenKube?: Kube;
  readonly namespace: string;
  readonly tokenNamespace?: string;
  readonly blank?: (target: ExecutorTarget, scoped: boolean) => Promise<void>;
  readonly config: SandboxConfig;
  readonly log: Log;
  readonly clock?: Clock;
  readonly metrics?: ExecutorInstruments;
  readonly githubApp?: TokenSource | null;
  readonly kthxSites?: KthxSitesClient | null;
  readonly kthxApiUrl?: string | null;
  readonly credentialTtlMs?: number;
  readonly githubAllowedRepos?: readonly string[];
  readonly clusterCa?: string | null;
  readonly sshKey?: string | null;
  readonly talosconfig?: string | null;
  readonly home?: string;
}

interface Minted {
  github: string | null;
  cluster: string | null;
}

export class Credentials {
  readonly clock: Clock;

  constructor(readonly deps: CredentialDeps) {
    this.clock = deps.clock ?? systemClock;
  }

  credentialled(grants: Grants): boolean {
    const { githubApp, config, sshKey, talosconfig } = this.deps;
    return Boolean(
      (grants.github && githubApp) ||
        kubeAccount(config, grants.kube) ||
        (grants.ssh && sshKey) ||
        (grants.talos && talosconfig),
    );
  }

  turn(
    profile: Profile,
    turnContext?: TurnIdentityContext,
    lease?: PrivateLease,
  ): TurnCredentials {
    return new TurnCredentials(
      this,
      profile.grants,
      turnTimeoutMs(profile, this.deps.config.turnTimeoutMs),
      profile.workspace,
      profile,
      turnContext,
      lease,
    );
  }

  get home(): string {
    return this.deps.home ?? AGENT_HOME;
  }

  async blank(pod: string, scoped = false): Promise<void> {
    const home = this.home;
    await this.command(pod, [
      '/bin/sh',
      '-c',
      [
        'umask 077',
        `mkdir -p ${home}/${SSH_DIR} "$(dirname ${home}/${KUBECONFIG_PATH})" "$(dirname ${home}/${TALOSCONFIG_PATH})"`,
        `printf %s "$1" > ${home}/${TOKEN_PATH}`,
        `printf %s "$2" > ${home}/${GITCONFIG_PATH}`,
        `printf %s "$3" > ${home}/${KUBECONFIG_PATH}`,
        `printf %s "$4" > ${home}/${SSH_KEY_PATH}`,
        `printf %s "$5" > ${home}/${SSH_CONFIG_PATH}`,
        `printf %s "$6" > ${home}/${TALOSCONFIG_PATH}`,
        ...(scoped ? [`: > ${home}/${REPOSITORY_CREDENTIALS_PATH}`] : []),
      ].join('; '),
      'mate',
      '',
      '',
      '',
      '',
      '',
      '',
    ]);
  }

  async command(pod: string, command: string[]): Promise<string> {
    const stream = await this.deps.kube.exec({
      namespace: this.deps.namespace,
      pod,
      container: HARNESS_CONTAINER,
      command,
      timeoutMs: STAMP_TIMEOUT_MS,
    });
    const timer = this.clock.after(STAMP_TIMEOUT_MS, () => stream.close());
    const chunks: Uint8Array[] = [];
    let size = 0;
    let close: ExecClose;
    try {
      const reader = stream.stdout.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > OUTPUT_LIMIT_BYTES) {
          stream.close();
          throw new Error(
            `${command[0]} printed more than ${OUTPUT_LIMIT_BYTES} bytes`,
          );
        }
        chunks.push(value);
      }
      close = await stream.closed;
    } finally {
      this.clock.cancel(timer);
    }
    if (close.status?.status !== 'Success') {
      throw new Error(
        `${command[0]} said ${close.status?.message || close.reason}`,
      );
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}

export class TurnCredentials {
  stamped = false;
  private minted: Promise<Minted> | null = null;
  private round = 0;
  private github: string | null = null;
  private repositories: Promise<string> | null = null;
  private readonly scopedTokens = new Set<string>();
  private readonly brokerGithubTokens = new Map<string, Handle>();
  private readonly brokerKthxTokenIds = new Set<string>();
  private broker?: {
    target: ExecutorTarget;
    client: ExecutorClient;
    current: () => boolean;
  };
  private wifiBusy = false;
  private wifiSnapshot?: { item: string; result: CredResponse };
  private sealed = false;
  private probeStarted = false;
  private cancelProbe?: () => void;

  constructor(
    private readonly creds: Credentials,
    private readonly grants: Grants,
    private readonly turnMs: number,
    private readonly workspace?: AgentWorkspace,
    private readonly profile?: Profile,
    private readonly turnContext?: TurnIdentityContext,
    private readonly lease?: PrivateLease,
  ) {}

  get isSealed(): boolean {
    return this.sealed;
  }

  seal(): void {
    this.sealed = true;
    this.cancelProbe?.();
    this.detachBroker();
  }

  private detachBroker(): void {
    if (this.broker?.current()) this.broker.client.setHostRequestHandler(null);
    this.broker = undefined;
  }

  private observer(
    target: ExecutorTarget,
    checkout: boolean,
    current: () => boolean,
  ): import('./crew-shadow.ts').CrewObserver | undefined {
    const { config, metrics } = this.creds.deps;
    if (!config.crewBrokerShadow || !metrics?.crewBrokerDecision) return;
    const { sandbox, pod } = target;
    const { agentId, createdByHuman } = this.turnContext?.identity ?? {};
    return {
      checkout,
      owns: (a) =>
        !this.sealed &&
        current() &&
        this.broker?.current() === true &&
        a.turn === this &&
        a.sandbox === sandbox &&
        a.pod === pod &&
        a.agent === agentId &&
        a.human === createdByHuman &&
        this.turnContext?.identity.kind === 'agent' &&
        this.turnContext.identity.agentId === agentId &&
        this.turnContext.identity.createdByHuman === createdByHuman,
      record: (sample) => metrics.crewBrokerDecision?.(sample),
    };
  }

  async probeCrewShadow(opts: {
    timeoutMs?: number;
    epoch: number;
    container: string;
    bundle: () => string;
    readAssignment(): Promise<CrewAssignment | undefined>;
    current(): CrewAssignment | undefined;
  }) {
    const { config, kube, namespace, log } = this.creds.deps;
    const { epoch, timeoutMs = 10000 } = opts;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000)
      throw new Error('invalid Crew probe timeout');
    const available = () =>
      config.crewBrokerShadow === true && !this.sealed && !this.broker;
    if (
      this.probeStarted ||
      !available() ||
      !Number.isSafeInteger(epoch) ||
      epoch < 1
    )
      throw new Error('Crew shadow unavailable');
    this.probeStarted = true;
    const run = async () => {
      const before = await opts.readAssignment();
      const owns = (a: CrewAssignment) => {
        const identity = this.turnContext?.identity;
        return (
          available() &&
          a.turn === this &&
          identity?.kind === 'agent' &&
          a.agent === identity.agentId &&
          a.human === identity.createdByHuman
        );
      };
      if (
        finished ||
        !before ||
        !owns(before) ||
        !matchesAssignment(before, before)
      )
        throw new Error('invalid Crew assignment');
      const bound = Object.freeze({ ...before });
      const raw = await kube.exec({
        namespace,
        pod: bound.pod,
        container: opts.container,
        command: [EXECUTOR_BINARY, '--epoch', String(epoch), '--tls-stdio'],
        timeoutMs,
      });
      if (finished) {
        raw.close();
        throw new Error('Crew probe expired');
      }
      transport = raw;
      let cachedBundle = opts.bundle();
      const stream = await authenticateAgent(raw, () => cachedBundle);
      transport = stream;
      if (finished) {
        stream.close();
        throw new Error('Crew probe expired');
      }
      const recheck = (now: CrewAssignment | undefined) => {
        cachedBundle = opts.bundle();
        if (
          finished ||
          !matchesAssignment(bound, now) ||
          !owns(bound) ||
          !stream.isCurrent()
        )
          throw new Error('Crew assignment changed');
      };
      recheck(await opts.readAssignment());
      const client = await ExecutorClient.connect(stream, {
        epoch,
        log,
        helloTimeoutMs: 5000,
      });
      if (client.hello.credSocket !== undefined)
        throw new Error('unexpected credential socket');
      recheck(await opts.readAssignment());
      crewShadowStream(stream, bound, () => opts.current());
      return {
        epoch,
        protocol: client.hello.protocol,
        shadow: measureCrewShadow(stream, { owns }),
      };
    };
    let finished = false;
    let transport: ExecStream | undefined;
    const deadline = Promise.withResolvers<never>();
    this.cancelProbe = () => {
      finished = true;
      deadline.reject(new Error('Crew probe expired'));
    };
    const timer = setTimeout(this.cancelProbe, timeoutMs);
    try {
      return await Promise.race([run(), deadline.promise]);
    } finally {
      finished = true;
      this.cancelProbe = undefined;
      clearTimeout(timer);
      transport?.close();
    }
  }

  private attachBroker(client: ExecutorClient, target: ExecutorTarget): void {
    if (this.sealed) return;
    this.cancelProbe?.();
    this.detachBroker();
    const current: () => boolean = client.setHostRequestHandler(
      (req) => this.handleBrokerRequest(req, current),
      this.observer(target, false, () => current()),
    );
    this.broker = { client, current, target };
  }

  private effectiveGithubPolicy(): GithubPolicy {
    if (this.turnContext?.githubPolicy) {
      const turn = this.turnContext.githubPolicy;
      if (this.profile?.personalCheckout && turn !== this.profile.githubPolicy)
        return narrowGithubPolicy(
          this.profile.githubPolicy ?? emptyGithubPolicy(),
          turn,
        );
      return turn;
    }
    if (this.profile?.githubPolicy) return this.profile.githubPolicy;
    if (this.workspace) {
      if (!this.workspace.repositories.length) return emptyGithubPolicy();
      return {
        mode: 'selected',
        repos: this.workspace.repositories.map((r) => ({
          repo: r.name.toLowerCase(),
          preset: r.access === 'read-write' ? 'contribute' : 'read',
        })),
      };
    }
    const repo = this.githubCheckoutRepo();
    if (!this.creds.deps.githubApp || !this.grants.github || !repo) {
      return emptyGithubPolicy();
    }
    return {
      mode: 'selected',
      repos: [{ repo, preset: 'contribute' }],
    };
  }

  private githubCheckoutRepo(): string | null {
    const slug = repoSlug(this.creds.deps.config.checkoutRepo);
    return slug ? `${slug.owner}/${slug.repo}`.toLowerCase() : null;
  }

  private githubPermissions(repo: string, permissions: Record<string, string>) {
    return permissions.actions === 'read' && this.checkoutActionsWrite(repo)
      ? { ...permissions, actions: 'write' }
      : permissions;
  }

  private checkoutActionsWrite(repo: string): boolean {
    const { profile, turnContext } = this;
    return (
      this.creds.deps.config.githubCheckoutActionsWrite === true &&
      profile !== undefined &&
      profile.installationAuthority === true &&
      profile.mode === 'interactive' &&
      (profile.personalCheckout
        ? profile.personalChat === true &&
          profile.personalCheckout.repo === repo &&
          profile.personalCheckout.contribute &&
          profile.personalCheckout.actionsWrite
        : !profile.githubPolicy || profile.githubPolicyIsDefault === true) &&
      (!turnContext?.githubPolicy ||
        turnContext.githubPolicy === profile.githubPolicy) &&
      repo === this.githubCheckoutRepo()
    );
  }

  private async handleBrokerRequest(
    req: CredRequest,
    current: () => boolean,
  ): Promise<CredResponse> {
    if (!current()) {
      return { ok: false, error: 'credential lease has ended' };
    }
    if (req.kind === 'unifi') return this.wifiReport(req, current);
    if (req.kind === 'git' || req.kind === 'github') {
      return this.brokerGithubToken(current, req.repo);
    }
    if (req.kind === 'kthx') {
      return this.brokerKthxToken(current, req);
    }
    return {
      ok: false,
      error: `unsupported credential kind: ${String(req.kind)}`,
    };
  }

  private async wifiReport(
    req: CredRequest,
    current: () => boolean,
  ): Promise<CredResponse> {
    const { config, wifi } = this.creds.deps;
    const { profile, lease } = this;
    const denied = {
      ok: false,
      error: 'UniFi report unavailable for this turn',
    };
    if (
      !wifi ||
      !config.vault ||
      !this.grants.vault ||
      !profile?.personalChat ||
      !profile.installationAuthority ||
      profile.mode !== 'interactive' ||
      profile.sandbox.network !== 'mate-sandbox' ||
      profile.team ||
      this.workspace ||
      !lease?.privateOwner ||
      this.wifiBusy ||
      this.sealed ||
      typeof req.item !== 'string' ||
      !/^[a-z2-7]{26}$/.test(req.item)
    )
      return denied;
    const allowed = async () =>
      !!(await lease.privateOwner?.()) &&
      current() &&
      !this.sealed &&
      !lease.signal.aborted;
    this.wifiBusy = true;
    try {
      if (!(await allowed())) return denied;
      if (this.wifiSnapshot)
        return this.wifiSnapshot.item === req.item
          ? this.wifiSnapshot.result
          : denied;
      const result = await wifi(req.item, allowed, lease.signal)
        .then((report) => ({ ok: true, report }))
        .catch((error: unknown) =>
          error instanceof WifiError
            ? { ok: false, error: error.message }
            : denied,
        );
      this.wifiSnapshot = {
        item: req.item,
        result: (await allowed()) ? result : denied,
      };
      return this.wifiSnapshot.result;
    } catch {
      return denied;
    } finally {
      this.wifiBusy = false;
    }
  }

  async withCheckoutCredentials(
    client: ExecutorClient,
    repo: string,
    clone: () => Promise<void>,
  ): Promise<void> {
    if (!client.hello.credSocket) return clone();
    if (this.broker?.client !== client || !this.broker.current())
      throw new Error('credential lease has ended');
    const { target } = this.broker;
    let failure: string | undefined;
    const current: () => boolean = client.setHostRequestHandler(
      async (req) => {
        if (!current() || req.kind !== 'git' || req.repo !== repo) {
          return { ok: false, error: 'credential unavailable during checkout' };
        }
        const result = await this.brokerGithubToken(current, repo, true);
        if (!result.ok) failure = result.error;
        return result;
      },
      this.observer(target, true, () => current()),
    );
    this.broker = { client, current, target };
    try {
      await clone();
    } catch (error) {
      if (failure) throw new Error(`could not clone ${repo}: ${failure}`);
      throw error;
    } finally {
      if (current()) this.attachBroker(client, target);
    }
  }

  private async brokerGithubToken(
    current: () => boolean,
    requestedRepo?: string,
    checkout = false,
  ): Promise<CredResponse> {
    const app = this.creds.deps.githubApp;
    if (!app) return { ok: false, error: 'GitHub App is not configured' };

    if (this.profile?.personalCheckout && !app.scopedToken)
      return { ok: false, error: 'Scoped GitHub credentials unavailable' };
    const policy = this.effectiveGithubPolicy();
    const resolved = resolveRepoTokenRequest(
      policy,
      requestedRepo,
      this.creds.deps.githubAllowedRepos,
    );
    if ('error' in resolved) {
      return { ok: false, error: resolved.error };
    }

    if (checkout && !resolved.permissions.contents) {
      return { ok: false, error: 'repository contents access is not granted' };
    }
    const permissions: Record<string, string> = checkout
      ? { contents: 'read' }
      : resolved.permissions;
    const ttlMs = this.creds.deps.credentialTtlMs ?? DEFAULT_CREDENTIAL_TTL_MS;
    try {
      let token: string;
      let expiresAtMs: number | undefined;
      if (app.scopedToken) {
        const minted = await app.scopedToken(
          resolved.repo,
          this.githubPermissions(resolved.repo, permissions),
        );
        token = minted.token;
        expiresAtMs = minted.expiresAt;
      } else if (app.repositoryToken) {
        const writeScopes = [
          'contents',
          'issues',
          'pull_requests',
          'checks',
          'actions',
          'workflows',
        ];
        const hasWrite = writeScopes.some(
          (scope) =>
            permissions[scope] === 'write' || permissions[scope] === 'admin',
        );
        const minted = await app.repositoryToken(
          [resolved.repo],
          hasWrite ? 'read-write' : 'read',
        );
        token = minted.token;
      } else if (checkout) {
        return { ok: false, error: 'scoped checkout credentials unavailable' };
      } else {
        const minted = await app.token();
        token = minted.token;
      }

      if (!current()) {
        await this.revokeToken(token);
        return { ok: false, error: 'credential lease has ended' };
      }

      const timer = this.creds.clock.after(ttlMs, () => {
        this.brokerGithubTokens.delete(token);
        void this.revokeToken(token);
      });
      this.brokerGithubTokens.set(token, timer);
      this.creds.deps.metrics?.githubTokenMinted('ok');
      const effectiveExp = Math.min(
        this.creds.clock.now() + ttlMs,
        expiresAtMs ?? this.creds.clock.now() + ttlMs,
      );
      return {
        ok: true,
        token,
        username: 'x-access-token',
        expiresAt: new Date(effectiveExp).toISOString(),
      };
    } catch (error) {
      this.creds.deps.metrics?.githubTokenMinted('mint-failed');
      if (checkout) {
        const status =
          error instanceof GithubAppError && error.status
            ? ` (HTTP ${error.status})`
            : '';
        return { ok: false, error: `GitHub token request failed${status}` };
      }
      return { ok: false, error: plain(error) };
    }
  }

  private kthxCaller(): {
    ownerLogin: string;
    role: 'admin' | 'member';
    principalKind: 'human' | 'agent';
  } {
    const id = this.turnContext?.identity;
    if (id) {
      return {
        ownerLogin: id.email,
        role: 'member',
        principalKind: id.kind,
      };
    }
    return {
      ownerLogin: `${this.profile?.id ?? 'agent'}-agent@kthx.dev`,
      role: 'member',
      principalKind: 'agent',
    };
  }

  private async brokerKthxToken(
    current: () => boolean,
    req: CredRequest,
  ): Promise<CredResponse> {
    if (!this.grants.kthxSites) {
      return { ok: false, error: 'kthx site access is not granted' };
    }
    const client = this.creds.deps.kthxSites;
    if (!client?.mintToken) {
      return { ok: false, error: 'kthx token issuer is not configured' };
    }
    const siteAccess = this.turnContext?.siteAccess ?? this.profile?.siteAccess;
    const configuredSites = siteAccess?.allowedSites ?? null;
    let allowedSites: readonly string[] | null = configuredSites ?? null;
    if (req.site) {
      const requestedSite = req.site.trim().toLowerCase();
      if (
        configuredSites !== null &&
        configuredSites !== undefined &&
        !configuredSites.includes(requestedSite)
      ) {
        return { ok: false, error: `site ${requestedSite} is outside policy` };
      }
      allowedSites = [requestedSite];
    }

    const roleOrder: Record<SiteGrantRole, number> = {
      viewer: 1,
      editor: 2,
      admin: 3,
    };
    const ceilingRole: SiteGrantRole = siteAccess?.maxRole ?? 'admin';
    const askedRole: SiteGrantRole = req.role ?? ceilingRole;
    const maxRole: SiteGrantRole =
      roleOrder[askedRole] <= roleOrder[ceilingRole] ? askedRole : ceilingRole;

    const ttlSeconds = Math.max(
      30,
      Math.round(
        (this.creds.deps.credentialTtlMs ?? DEFAULT_CREDENTIAL_TTL_MS) / 1000,
      ),
    );
    const caller = this.kthxCaller();
    try {
      const issued = await client.mintToken(caller, {
        subject: caller.ownerLogin,
        allowedSites,
        maxRole,
        ttlSeconds,
      });
      if (!current()) {
        await client.revokeToken?.(caller, { id: issued.id }).catch(() => {});
        return { ok: false, error: 'credential lease has ended' };
      }
      this.brokerKthxTokenIds.add(issued.id);
      const apiUrl =
        this.creds.deps.kthxApiUrl ??
        this.creds.deps.config.kthx.apiUrl ??
        this.creds.deps.config.kthx.origin ??
        undefined;
      return {
        ok: true,
        token: issued.token,
        expiresAt: issued.expiresAt,
        ...(apiUrl ? { apiUrl } : {}),
      };
    } catch (error) {
      return { ok: false, error: plain(error) };
    }
  }

  async stamp(target: ExecutorTarget, client: ExecutorClient): Promise<void> {
    const useBroker = Boolean(client.hello.credSocket);
    if (useBroker) {
      this.attachBroker(client, target);
    } else this.detachBroker();
    if (this.workspace) {
      if (useBroker) {
        await this.stampBrokerWorkspace(client);
        return;
      }
      await this.stampRepositories(this.workspace, client);
      return;
    }
    const { creds, grants } = this;
    const { log, metrics } = creds.deps;
    const githubApp = grants.github ? creds.deps.githubApp : null;
    if (!creds.credentialled(grants) || this.sealed) return;
    if (
      useBroker &&
      !kubeAccount(creds.deps.config, grants.kube) &&
      !grants.ssh &&
      !grants.talos &&
      !githubApp?.author
    ) {
      this.stamped = true;
      return;
    }
    this.stamped = true;
    try {
      await bounded(creds.clock, 'stamping credentials', async (signal) => {
        const [github, cluster] = useBroker
          ? [null, await this.mintCluster(signal)]
          : await (async () => {
              const minted = await this.mint(signal);
              return [minted.github, minted.cluster] as const;
            })();
        const { home, cwd } = client.hello;
        const kube = cluster
          ? kubeconfig(cluster, [
              {
                name: creds.deps.config.kubeContext,
                server: CLUSTER_URL,
                ca: creds.deps.clusterCa ?? null,
              },
              ...(await this.peers(target, client, cwd, signal)),
            ])
          : '';
        const ssh = grants.ssh ? (creds.deps.sshKey ?? '') : '';
        const talos = grants.talos ? (creds.deps.talosconfig ?? '') : '';
        const gitconfig =
          (github || useBroker) && githubApp?.author
            ? gitUserConfig(githubApp.author)
            : '';
        if (this.sealed) return;
        await client.call(
          'writeFiles',
          {
            files: [
              ...credentialFiles(home, {
                github: github ?? '',
                gitconfig,
                kube,
                ssh,
                sshConfig: ssh
                  ? sshClientConfig(home, creds.deps.config.labJump)
                  : '',
                talos,
              }),
            ],
            dirMode: DIR_MODE,
          },
          { signal },
        );
        if (githubApp && !useBroker) {
          metrics?.githubTokenStamped(github ? 'ok' : 'mint-failed');
        }
      });
    } catch (error) {
      if (githubApp && !useBroker) metrics?.githubTokenStamped('stamp-failed');
      log.error("could not stamp the turn's credentials into the sandbox", {
        sandbox: target.sandbox,
        error: plain(error),
      });
      this.minted = null;
      this.round += 1;
      await this.revoke();
    }
  }

  private async stampBrokerWorkspace(client: ExecutorClient): Promise<void> {
    if (this.sealed) return;
    this.stamped = true;
    const author = this.creds.deps.githubApp?.author;
    if (!author) return;
    try {
      await bounded(
        this.creds.clock,
        'stamping repository git author',
        async (signal) => {
          const { home } = client.hello;
          await client.call(
            'writeFiles',
            {
              files: [file(`${home}/${GITCONFIG_PATH}`, gitUserConfig(author))],
              dirMode: DIR_MODE,
            },
            { signal },
          );
        },
      );
    } catch {
      this.seal();
      await this.revoke();
      throw new Error(
        'could not configure git author for the agent’s repositories',
      );
    }
  }

  private async stampRepositories(
    workspace: AgentWorkspace,
    client: ExecutorClient,
  ) {
    if (!workspace.repositories.length || this.sealed) return;
    this.stamped = true;
    try {
      await bounded(
        this.creds.clock,
        'stamping repository credentials',
        async (signal) => {
          this.repositories ??= this.mintRepositories(workspace, signal);
          const content = await this.repositories;
          if (this.sealed || signal.aborted) return;
          const { home } = client.hello;
          const author = this.creds.deps.githubApp?.author;
          await client.call(
            'writeFiles',
            {
              files: [
                file(`${home}/${REPOSITORY_CREDENTIALS_PATH}`, content),
                file(
                  `${home}/${GITCONFIG_PATH}`,
                  author ? gitUserConfig(author) : '',
                ),
              ],
              dirMode: DIR_MODE,
            },
            { signal },
          );
        },
      );
    } catch {
      this.seal();
      await this.revoke();
      throw new Error(
        'could not configure credentials for the agent’s repositories',
      );
    }
  }

  private async mintRepositories(
    workspace: AgentWorkspace,
    signal: AbortSignal,
  ): Promise<string> {
    const app = this.creds.deps.githubApp;
    if (!app?.repositoryToken) throw new Error('Crew has no GitHub App');
    const entries: string[] = [];
    for (const access of ['read', 'read-write'] as const) {
      const names = workspace.repositories
        .filter((repo) => repo.access === access)
        .map((repo) => repo.name);
      if (!names.length) continue;
      const { token } = await app.repositoryToken(names, access);
      if (this.sealed || signal.aborted) {
        await this.revokeToken(token);
        throw new Error('the credential lease ended');
      }
      this.scopedTokens.add(token);
      for (const name of names) {
        const url = `https://x-access-token:${encodeURIComponent(token)}@github.com/${name}`;
        entries.push(url, `${url}.git`);
      }
    }
    return `${entries.join('\n')}\n`;
  }

  async retire(
    target: ExecutorTarget,
    client: ExecutorClient | null,
  ): Promise<void> {
    const { creds } = this;
    if (!this.stamped) return;
    try {
      await bounded(creds.clock, 'blanking credentials', async (signal) => {
        if (client && !client.isClosed) {
          const { home } = client.hello;
          await client.call(
            'writeFiles',
            {
              files: [
                ...credentialFiles(home, {
                  github: '',
                  gitconfig: '',
                  kube: '',
                  ssh: '',
                  sshConfig: '',
                  talos: '',
                }),
                ...(this.workspace
                  ? [file(`${home}/${REPOSITORY_CREDENTIALS_PATH}`, '')]
                  : []),
              ],
              dirMode: DIR_MODE,
            },
            { signal },
          );
          return;
        }
        if (creds.deps.blank) {
          await creds.deps.blank(target, Boolean(this.workspace));
          return;
        }
        await creds.blank(target.pod, Boolean(this.workspace));
      });
    } catch (error) {
      creds.deps.log.warn("could not clear the turn's credentials", {
        sandbox: target.sandbox,
        error: plain(error),
      });
    }
  }

  async revoke(): Promise<void> {
    this.detachBroker();
    const token = this.github;
    this.github = null;
    const scoped = [...this.scopedTokens];
    this.scopedTokens.clear();
    const brokered = [...this.brokerGithubTokens.entries()];
    this.brokerGithubTokens.clear();
    for (const [, handle] of brokered) {
      this.creds.clock.cancel(handle);
    }
    const kthxIds = [...this.brokerKthxTokenIds];
    this.brokerKthxTokenIds.clear();
    const caller = this.kthxCaller();
    const kthxSites = this.creds.deps.kthxSites;
    await Promise.all([
      this.revokeToken(token),
      ...scoped.map((value) => this.revokeToken(value)),
      ...brokered.map(([value]) => this.revokeToken(value)),
      ...kthxIds.map(
        (id) =>
          kthxSites?.revokeToken?.(caller, { id }).catch((error: unknown) =>
            this.creds.deps.log.warn('could not revoke kthx site token', {
              id,
              error: plain(error),
            }),
          ) ?? Promise.resolve(),
      ),
    ]);
  }

  private async revokeToken(token: string | null): Promise<void> {
    if (!token) return;
    const { githubApp, log } = this.creds.deps;
    await githubApp
      ?.revoke(token)
      .catch((error: unknown) =>
        log.warn('could not revoke the GitHub token', { error: plain(error) }),
      );
  }

  private mint(signal: AbortSignal): Promise<Minted> {
    this.minted ??= this.mintOnce(signal);
    return this.minted;
  }

  private async mintOnce(signal: AbortSignal): Promise<Minted> {
    const round = this.round;
    const [github, cluster] = await Promise.all([
      this.mintGithub(),
      this.mintCluster(signal),
    ]);
    if (this.sealed || this.round !== round) {
      await this.revokeToken(github);
      return { github: null, cluster };
    }
    this.github = github;
    return { github, cluster };
  }

  private async mintGithub(): Promise<string | null> {
    const { githubApp, log, metrics } = this.creds.deps;
    if (!githubApp || !this.grants.github) return null;
    try {
      let token: string;
      if (this.profile?.personalCheckout) {
        const checkout = this.githubCheckoutRepo();
        if (
          !githubApp.scopedToken ||
          !checkout ||
          checkout !== this.profile.personalCheckout.repo
        )
          return null;
        const resolved = resolveRepoTokenRequest(
          this.effectiveGithubPolicy(),
          checkout,
          this.creds.deps.githubAllowedRepos,
        );
        if ('error' in resolved) return null;
        token = (
          await githubApp.scopedToken(
            checkout,
            this.githubPermissions(checkout, resolved.permissions),
          )
        ).token;
      } else {
        token = (await githubApp.token()).token;
      }
      metrics?.githubTokenMinted('ok');
      return token;
    } catch (error) {
      metrics?.githubTokenMinted('mint-failed');
      log.error('could not mint a GitHub token for this turn', {
        error: plain(error),
      });
      return null;
    }
  }

  private async mintCluster(signal: AbortSignal): Promise<string | null> {
    const { config, kube, log, namespace, tokenKube, tokenNamespace } =
      this.creds.deps;
    const mintKube = tokenKube ?? kube;
    const mintNamespace = tokenNamespace ?? namespace;
    const account = kubeAccount(config, this.grants.kube);
    if (!account) return null;
    const seconds = Math.max(
      TOKEN_FLOOR_SECONDS,
      Math.ceil(this.turnMs / 1000) + TOKEN_SLACK_SECONDS,
    );
    try {
      const minted = await mintKube.json<{ status?: { token?: string } }>(
        `/api/v1/namespaces/${mintNamespace}/serviceaccounts/${account}/token`,
        {
          method: 'POST',
          body: {
            apiVersion: 'authentication.k8s.io/v1',
            kind: 'TokenRequest',
            spec: { audiences: [TOKEN_AUDIENCE], expirationSeconds: seconds },
          },
          signal,
        },
      );
      const token = minted.status?.token;
      if (!token) throw new Error('TokenRequest answered no token');
      return token;
    } catch (error) {
      log.error('could not mint cluster access for this turn', {
        serviceAccount: account,
        error: plain(error),
      });
      return null;
    }
  }

  private async peers(
    target: ExecutorTarget,
    client: ExecutorClient,
    workspace: string,
    signal: AbortSignal,
  ): Promise<KubeCluster[]> {
    const found: KubeCluster[] = [];
    for (const peer of this.creds.deps.config.kubePeers) {
      const paths = peerPaths(workspace, peer);
      try {
        const [topology, bundle] = await Promise.all([
          client.call('readTextFile', { path: paths.topology }, { signal }),
          client.call('readTextFile', { path: paths.ca }, { signal }),
        ]);
        found.push(parsePeer(peer, topology, bundle));
      } catch (error) {
        this.creds.deps.log.warn(
          'the checkout does not say where this cluster is',
          { sandbox: target.sandbox, peer, error: plain(error) },
        );
      }
    }
    return found;
  }
}

interface CredentialValues {
  github: string;
  gitconfig: string;
  kube: string;
  ssh: string;
  sshConfig: string;
  talos: string;
}

function file(path: string, content: string) {
  return { path, content, mode: FILE_MODE };
}

function credentialFiles(home: string, values: CredentialValues) {
  return [
    file(`${home}/${TOKEN_PATH}`, values.github),
    file(`${home}/${GITCONFIG_PATH}`, values.gitconfig),
    file(`${home}/${KUBECONFIG_PATH}`, values.kube),
    file(`${home}/${SSH_KEY_PATH}`, values.ssh),
    file(`${home}/${SSH_CONFIG_PATH}`, values.sshConfig),
    file(`${home}/${TALOSCONFIG_PATH}`, values.talos),
  ];
}

async function bounded<T>(
  clock: Clock,
  what: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: Handle | null = null;
  const expired = new Promise<never>((_, reject) => {
    timer = clock.after(STAMP_TIMEOUT_MS, () => {
      const error = new Error(`${what} took over ${STAMP_TIMEOUT_MS / 1000}s`);
      controller.abort(error);
      reject(error);
    });
  });
  try {
    return await Promise.race([work(controller.signal), expired]);
  } finally {
    if (timer) clock.cancel(timer);
  }
}
