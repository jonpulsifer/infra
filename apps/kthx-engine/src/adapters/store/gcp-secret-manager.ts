import { createHash } from 'node:crypto';
import type { StoreAdapter } from '../../config/manifest.schema.ts';
import type {
  ConfigScope,
  PinningStrategy,
  SecretReference,
  SecretStore,
  SecretVersion,
} from './contract.ts';
import { type StoreEndpoint, StoreHttp, StoreRequestError } from './http.ts';

export const DEFAULT_ENDPOINT = 'https://secretmanager.googleapis.com';

export interface SecretManagerStoreConfig extends StoreEndpoint {
  readonly project: string;
}

interface SecretResource {
  name: string;
  annotations?: Record<string, string>;
}

interface SecretVersionResource {
  name: string;
  createTime: string;
  state: 'STATE_UNSPECIFIED' | 'ENABLED' | 'DISABLED' | 'DESTROYED';
}

interface ListVersionsResponse {
  versions?: SecretVersionResource[];
  nextPageToken?: string;
}

interface AccessVersionResponse {
  payload?: { data?: string };
}

const ANNOTATION = {
  app: 'kthx-engine-app',
  component: 'kthx-engine-component',
  target: 'kthx-engine-target',
  key: 'kthx-engine-key',
} as const;

const PREVIOUS_ANNOTATION = {
  app: 'spindrift-app',
  component: 'spindrift-component',
  target: 'spindrift-target',
  key: 'spindrift-key',
} as const;

function annotationOf(
  annotations: Record<string, string> | undefined,
  field: keyof typeof ANNOTATION,
): string | undefined {
  return (
    annotations?.[ANNOTATION[field]] ??
    annotations?.[PREVIOUS_ANNOTATION[field]]
  );
}

const MAX_ID_LENGTH = 255;

const DIGEST_LENGTH = 16;

function secretId(scope: ConfigScope, key: string): string {
  const sanitize = (part: string) => part.replace(/[^A-Za-z0-9_-]/g, '_');
  const parts = [scope.app, scope.component, scope.target, key];
  const legible = parts.map(sanitize).join('--');
  if (legible.length <= MAX_ID_LENGTH) return legible;

  const digest = createHash('sha256')
    .update(JSON.stringify(parts))
    .digest('hex')
    .slice(0, DIGEST_LENGTH);
  const head = legible.slice(0, MAX_ID_LENGTH - DIGEST_LENGTH - 2);
  return `${head}--${digest}`;
}

function versionNumber(name: string): string {
  const segments = name.split('/');
  return segments[segments.length - 1] ?? name;
}

export class SecretManagerStore implements SecretStore {
  readonly adapter: StoreAdapter = 'gcp-secret-manager';
  readonly pinning: PinningStrategy = 'NATIVE';

  private readonly http: StoreHttp;
  private readonly project: string;

  constructor(config: SecretManagerStoreConfig) {
    this.http = new StoreHttp(config);
    this.project = config.project;
  }

  async put(
    scope: ConfigScope,
    key: string,
    value: string,
  ): Promise<SecretReference> {
    const id = secretId(scope, key);
    const existing = await this.http.json<SecretResource>({
      method: 'GET',
      path: this.secretPath(id),
    });

    if (existing === null) {
      await this.http.json<SecretResource>({
        method: 'POST',
        path: `${this.parent()}/secrets?secretId=${encodeURIComponent(id)}`,
        body: {
          replication: { automatic: {} },
          annotations: {
            [ANNOTATION.app]: scope.app,
            [ANNOTATION.component]: scope.component,
            [ANNOTATION.target]: scope.target,
            [ANNOTATION.key]: key,
          },
        },
      });
    } else {
      assertScopeMatches(existing, scope, key, id);
    }

    const version = await this.http.json<SecretVersionResource>({
      method: 'POST',
      path: `${this.secretPath(id)}:addVersion`,
      body: {
        payload: { data: Buffer.from(value, 'utf8').toString('base64') },
      },
    });

    if (version === null) {
      throw new Error(
        `secret ${id} disappeared between being created and being written to`,
      );
    }

    return { key: id, version: versionNumber(version.name) };
  }

  async describe(reference: SecretReference): Promise<SecretVersion | null> {
    const version = await this.http.json<SecretVersionResource>({
      method: 'GET',
      path: this.versionPath(reference.key, reference.version),
    });
    if (version === null || version.state === 'DESTROYED') return null;

    const secret = await this.http.json<SecretResource>({
      method: 'GET',
      path: this.secretPath(reference.key),
    });
    const key = annotationOf(secret?.annotations, 'key');
    if (key === undefined) return null;

    return { reference, key, createdAt: new Date(version.createTime) };
  }

  async open(reference: SecretReference): Promise<string | null> {
    const version = await this.http.json<AccessVersionResponse>({
      method: 'GET',
      path: `${this.versionPath(reference.key, reference.version)}:access`,
    });
    const data = version?.payload?.data;
    if (data === undefined) return null;
    return Buffer.from(data, 'base64').toString('utf8');
  }

  async versions(scope: ConfigScope, key: string): Promise<SecretVersion[]> {
    const id = secretId(scope, key);
    const found: SecretVersion[] = [];
    let pageToken: string | undefined;

    do {
      const page: ListVersionsResponse | null = await this.http.json({
        method: 'GET',
        path:
          `${this.secretPath(id)}/versions` +
          (pageToken ? `?pageToken=${encodeURIComponent(pageToken)}` : ''),
      });
      if (page === null) break;
      for (const version of page.versions ?? []) {
        if (version.state === 'DESTROYED') continue;
        found.push({
          reference: { key: id, version: versionNumber(version.name) },
          key,
          createdAt: new Date(version.createTime),
        });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);

    return found.sort(
      (a, b) => Number(b.reference.version) - Number(a.reference.version),
    );
  }

  async destroy(reference: SecretReference): Promise<void> {
    try {
      await this.http.send({
        method: 'POST',
        path: `${this.versionPath(reference.key, reference.version)}:destroy`,
        body: {},
      });
    } catch (error) {
      if (!(error instanceof StoreRequestError)) throw error;
      const version = await this.http.json<SecretVersionResource>({
        method: 'GET',
        path: this.versionPath(reference.key, reference.version),
      });
      if (version !== null && version.state !== 'DESTROYED') throw error;
    }
  }

  private parent(): string {
    return `/v1/projects/${encodeURIComponent(this.project)}`;
  }

  private secretPath(id: string): string {
    return `${this.parent()}/secrets/${encodeURIComponent(id)}`;
  }

  private versionPath(id: string, version: string): string {
    return `${this.secretPath(id)}/versions/${encodeURIComponent(version)}`;
  }
}

function assertScopeMatches(
  secret: SecretResource,
  scope: ConfigScope,
  key: string,
  id: string,
): void {
  const annotations = secret.annotations ?? {};
  const owner = {
    app: annotationOf(annotations, 'app'),
    component: annotationOf(annotations, 'component'),
    target: annotationOf(annotations, 'target'),
    key: annotationOf(annotations, 'key'),
  };
  const matches =
    owner.app === scope.app &&
    owner.component === scope.component &&
    owner.target === scope.target &&
    owner.key === key;

  if (!matches) {
    throw new Error(
      `secret ${id} belongs to ${JSON.stringify(owner)}, not to ` +
        `${JSON.stringify({ ...scope, key })}`,
    );
  }
}

export { secretId as secretIdFor };
