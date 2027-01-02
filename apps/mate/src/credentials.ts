import type { SandboxConfig } from './config.ts';
import { AGENT_HOME } from './lease.ts';
import type { Grants } from './profiles.ts';

export const STAMP_TIMEOUT_MS = 15_000;
export const TOKEN_PATH = '.github-token';
export const REPOSITORY_CREDENTIALS_PATH = '.mate-git-credentials';
export const GITCONFIG_PATH = '.gitconfig';
export const KUBECONFIG_PATH = '.kube/config';
export const TALOSCONFIG_PATH = '.talos/config';
export const SSH_DIR = '.ssh';

const SSH_KEY_PATH = `${SSH_DIR}/id_rsa`;
const LAB_NET_HOSTS = ['spore', 'capsule', 'forge', 'cloudpi4', 'homepi4'];
const LAB_DOMAIN = 'lolwtf.ca';
const PEER_SERVER = /^https:\/\/[a-z0-9.-]+:\d{1,5}$/;
const PEM_CERTIFICATE = '-----BEGIN CERTIFICATE-----';

function stripNewlines(value: string): string {
  return value.replaceAll(/[\r\n]+/g, ' ').trim();
}

export function gitUserConfig(author: {
  readonly name: string;
  readonly email: string;
}): string {
  return `[user]\n\tname = ${stripNewlines(author.name)}\n\temail = ${stripNewlines(author.email)}\n`;
}

export function sshClientConfig(
  home = AGENT_HOME,
  jump = 'capsule.lolwtf.ca',
): string {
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
