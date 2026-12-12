import type { AgentWorkspace } from './agents.ts';
import { type Clock, type Handle, systemClock } from './clock.ts';
import type { SandboxConfig } from './config.ts';
import { type ExecutorClient, HARNESS_CONTAINER } from './executor.ts';
import type { ExecutorTarget } from './executor-env.ts';
import type { ExecClose, Kube } from './kube.ts';
import {
  AGENT_HOME,
  type ExecutorInstruments,
  type GitAuthor,
  type TokenSource,
} from './lease.ts';
import { type Log, plain } from './log.ts';
import { type Grants, type Profile, turnTimeoutMs } from './profiles.ts';

export const STAMP_TIMEOUT_MS = 15_000;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

export const TOKEN_PATH = '.github-token';
export const REPOSITORY_CREDENTIALS_PATH = '.mate-git-credentials';
export const GITCONFIG_PATH = '.gitconfig';
export const KUBECONFIG_PATH = '.kube/config';
export const TALOSCONFIG_PATH = '.talos/config';
const SSH_DIR = '.ssh';
const SSH_KEY_PATH = `${SSH_DIR}/id_ed25519`;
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

export interface CredentialDeps {
  readonly kube: Kube;
  readonly namespace: string;
  readonly config: SandboxConfig;
  readonly log: Log;
  readonly clock?: Clock;
  readonly metrics?: ExecutorInstruments;
  readonly githubApp?: TokenSource | null;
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

  turn(profile: Profile): TurnCredentials {
    return new TurnCredentials(
      this,
      profile.grants,
      turnTimeoutMs(profile, this.deps.config.turnTimeoutMs),
      profile.workspace,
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
  private sealed = false;

  constructor(
    private readonly creds: Credentials,
    private readonly grants: Grants,
    private readonly turnMs: number,
    private readonly workspace?: AgentWorkspace,
  ) {}

  seal(): void {
    this.sealed = true;
  }

  async stamp(target: ExecutorTarget, client: ExecutorClient): Promise<void> {
    if (this.workspace) {
      await this.stampRepositories(this.workspace, client);
      return;
    }
    const { creds, grants } = this;
    const { log, metrics } = creds.deps;
    const githubApp = grants.github ? creds.deps.githubApp : null;
    if (!creds.credentialled(grants) || this.sealed) return;
    this.stamped = true;
    try {
      await bounded(creds.clock, 'stamping credentials', async (signal) => {
        const { github, cluster } = await this.mint(signal);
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
          github && githubApp?.author ? gitUserConfig(githubApp.author) : '';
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
        if (githubApp) {
          metrics?.githubTokenStamped(github ? 'ok' : 'mint-failed');
        }
      });
    } catch (error) {
      if (githubApp) metrics?.githubTokenStamped('stamp-failed');
      log.error("could not stamp the turn's credentials into the sandbox", {
        sandbox: target.sandbox,
        error: plain(error),
      });
      this.minted = null;
      this.round += 1;
      await this.revoke();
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
    const token = this.github;
    this.github = null;
    const scoped = [...this.scopedTokens];
    this.scopedTokens.clear();
    await Promise.all([
      this.revokeToken(token),
      ...scoped.map((value) => this.revokeToken(value)),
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
      const { token } = await githubApp.token();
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
    const { config, kube, log, namespace } = this.creds.deps;
    const account = kubeAccount(config, this.grants.kube);
    if (!account) return null;
    const seconds = Math.max(
      TOKEN_FLOOR_SECONDS,
      Math.ceil(this.turnMs / 1000) + TOKEN_SLACK_SECONDS,
    );
    try {
      const minted = await kube.json<{ status?: { token?: string } }>(
        `/api/v1/namespaces/${namespace}/serviceaccounts/${account}/token`,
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
