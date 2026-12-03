import type { StoreAdapter } from '../../config/manifest.schema.ts';
import type {
  ConfigScope,
  PinningStrategy,
  SecretReference,
  SecretStore,
  SecretVersion,
} from './contract.ts';
import { type StoreEndpoint, StoreHttp } from './http.ts';

export interface OnePasswordStoreConfig extends StoreEndpoint {
  readonly vault: string;
}

interface ConnectItemOverview {
  id: string;
  title: string;
  createdAt: string;
}

interface ConnectField {
  type?: string;
  label?: string;
  value?: string;
  section?: { id?: string };
}

interface ConnectItem extends ConnectItemOverview {
  fields?: ConnectField[];
}

const SECTION = 'kthx-engine';
const PREVIOUS_SECTION = 'spindrift';

function inSection(id: string | undefined): boolean {
  return id === SECTION || id === PREVIOUS_SECTION;
}

function itemTitle(scope: ConfigScope, key: string): string {
  return [scope.app, scope.component, scope.target, key].join('/');
}

function keyOf(item: ConnectItem): string | null {
  for (const field of item.fields ?? []) {
    if (!inSection(field.section?.id)) continue;
    if (field.type !== 'CONCEALED') continue;
    if (field.label === undefined || field.label === '') continue;
    return field.label;
  }
  return null;
}

export class OnePasswordStore implements SecretStore {
  readonly adapter: StoreAdapter = 'onepassword';
  readonly pinning: PinningStrategy = 'IMMUTABLE_ITEM_PER_VERSION';

  private readonly http: StoreHttp;
  private readonly vault: string;

  constructor(config: OnePasswordStoreConfig) {
    this.http = new StoreHttp(config);
    this.vault = config.vault;
  }

  async put(
    scope: ConfigScope,
    key: string,
    value: string,
  ): Promise<SecretReference> {
    const title = itemTitle(scope, key);
    const created = await this.http.json<ConnectItem>({
      method: 'POST',
      path: `/v1/vaults/${encodeURIComponent(this.vault)}/items`,
      body: {
        vault: { id: this.vault },
        title,
        category: 'API_CREDENTIAL',
        sections: [{ id: SECTION, label: 'kthx engine' }],
        fields: [
          { type: 'CONCEALED', label: key, value, section: { id: SECTION } },
        ],
      },
    });

    if (created === null) {
      throw new Error(
        `1Password vault ${this.vault} does not exist or is not visible to this token`,
      );
    }

    return { key: title, version: created.id };
  }

  async describe(reference: SecretReference): Promise<SecretVersion | null> {
    const item = await this.http.json<ConnectItem>({
      method: 'GET',
      path: this.itemPath(reference.version),
    });
    if (item === null) return null;

    if (item.title !== reference.key) return null;

    const key = keyOf(item);
    if (key === null) return null;

    return { reference, key, createdAt: new Date(item.createdAt) };
  }

  async open(reference: SecretReference): Promise<string | null> {
    const item = await this.http.json<ConnectItem>({
      method: 'GET',
      path: this.itemPath(reference.version),
    });
    if (item === null || item.title !== reference.key) return null;

    for (const field of item.fields ?? []) {
      if (!inSection(field.section?.id)) continue;
      if (field.type !== 'CONCEALED') continue;
      return field.value ?? null;
    }
    return null;
  }

  async versions(scope: ConfigScope, key: string): Promise<SecretVersion[]> {
    const title = itemTitle(scope, key);
    const overviews =
      (await this.http.json<ConnectItemOverview[]>({
        method: 'GET',
        path:
          `/v1/vaults/${encodeURIComponent(this.vault)}/items` +
          `?filter=${encodeURIComponent(`title eq "${title}"`)}`,
      })) ?? [];

    return overviews
      .filter((item) => item.title === title)
      .map((item) => ({
        reference: { key: title, version: item.id },
        key,
        createdAt: new Date(item.createdAt),
      }))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async destroy(reference: SecretReference): Promise<void> {
    await this.http.send({
      method: 'DELETE',
      path: this.itemPath(reference.version),
    });
  }

  private itemPath(itemId: string): string {
    return (
      `/v1/vaults/${encodeURIComponent(this.vault)}` +
      `/items/${encodeURIComponent(itemId)}`
    );
  }
}

export { itemTitle as itemTitleFor, SECTION as ITEM_SECTION };
