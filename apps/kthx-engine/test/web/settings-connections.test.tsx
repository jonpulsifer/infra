import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  registryApiBase,
  registryFlavour,
  registryHostOf,
} from '../../src/domain/artifact-name.ts';
import type { OutputOf } from '../../src/web/client.ts';
import { BuildInfrastructure } from '../../src/web/views/settings/connections.tsx';
import { type DomShim, type FakeNode, installDomShim } from '../harness/dom.ts';

type Registry = OutputOf<'listArtifactRegistries'>['registries'][number];
type Probe = OutputOf<'testRegistryReachability'>;
const GHCR = 'ghcr.io/example';
const HUB = 'docker.io/example';
const OLD_BUCKET = 'original-bucket';
const BACKUP_BUCKET = 'backup-bucket';

function registry(namespace: string, first = false): Registry {
  const host = registryHostOf(namespace);
  return {
    namespace,
    host,
    first,
    flavour: registryFlavour(host),
    credentialUsername: null,
    credentialUpdatedAt: null,
  };
}

function probe(namespace: string, fields: Partial<Probe> = {}): Probe {
  const { host, flavour } = registry(namespace);
  return {
    namespace,
    host,
    flavour,
    api: registryApiBase(host),
    answers: true,
    requiresAuth: true,
    authenticated: null,
    detail: 'provider response detail',
    ...fields,
  };
}

function nodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(nodes)];
}

function find(node: FakeNode, matches: (child: FakeNode) => boolean) {
  const result = nodes(node).find(matches);
  if (!result) throw new Error('Expected element was not mounted');
  return result;
}

function button(node: FakeNode, text: string) {
  return find(
    node,
    (child) => child.tagName === 'BUTTON' && child.textContent.trim() === text,
  );
}

function row(node: FakeNode, label: string) {
  return find(
    node,
    (child) =>
      child.tagName === 'ARTICLE' &&
      child.children[0]?.textContent.startsWith(label) === true,
  );
}

function reactHandler(node: FakeNode, name: string) {
  const props = Object.keys(node).find((key) =>
    key.startsWith('__reactProps$'),
  );
  if (!props) throw new Error('Expected React props');
  const handler = (node as unknown as Record<string, Record<string, unknown>>)[
    props
  ]?.[name];
  if (typeof handler !== 'function')
    throw new Error(`Expected ${name} handler`);
  return handler;
}

async function click(node: FakeNode) {
  await act(async () => {
    reactHandler(node, 'onClick')({ button: 0, preventDefault() {} });
  });
}

async function change(scope: FakeNode, label: string, value: string) {
  const name = find(
    scope,
    (node) => node.tagName === 'LABEL' && node.textContent === label,
  ).getAttribute('for');
  const input = find(
    scope,
    (node) => node.tagName === 'INPUT' && node.getAttribute('id') === name,
  );
  await act(async () => {
    reactHandler(input, 'onChange')({ target: { value } });
  });
  return input;
}

async function submit(scope: FakeNode) {
  const form = find(scope, (node) => node.tagName === 'FORM');
  await act(async () => {
    reactHandler(form, 'onSubmit')({ preventDefault() {} });
  });
}

const ok = (value: unknown) => Response.json({ ok: true, value });
const fail = (message: string) =>
  Response.json({ ok: false, failure: { code: 'NOT_DEPLOYABLE', message } });

describe('Build infrastructure Settings', () => {
  let dom: DomShim;
  let host: FakeNode;
  let root: Root;
  let bucketList: OutputOf<'listSourceBuckets'>;
  let registryList: OutputOf<'listArtifactRegistries'>;
  let calls: Array<{ name: string; input: Record<string, unknown> }>;
  let handle: (
    name: string,
    input: Record<string, unknown>,
  ) => Response | Promise<Response> | undefined;
  let navigated: string[];
  let scrolled: FakeNode[];
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    dom = installDomShim();
    navigated = [];
    scrolled = [];
    const createElement = dom.document.createElement.bind(dom.document);
    dom.document.createElement = (tag) => {
      const element = createElement(tag);
      return Object.assign(element, {
        scrollIntoView() {
          scrolled.push(element);
        },
      });
    };
    host = dom.document.createElement('div');
    root = createRoot(host as unknown as HTMLElement);
    bucketList = {
      buckets: [OLD_BUCKET, BACKUP_BUCKET],
      defaultBucket: OLD_BUCKET,
      canVerify: true,
    };
    registryList = {
      registries: [registry(GHCR, true), registry(HUB)],
      canHoldCredentials: true,
    };
    calls = [];
    handle = () => undefined;
    globalThis.fetch = (async (path: string, init: RequestInit) => {
      const name = path.split('/').at(-1) ?? '';
      const input = JSON.parse(String(init.body));
      calls.push({ name, input });
      const override = handle(name, input);
      if (override) return override;
      switch (name) {
        case 'listSourceBuckets':
          return ok(bucketList);
        case 'listArtifactRegistries':
          return ok(registryList);
        case 'listBuildRoutes':
          return ok({
            routes: [
              {
                name: 'cluster-builder',
                adapter: 'in-cluster',
                level: 1,
                bosun: null,
              },
            ],
          });
        case 'testBucketPermissions':
          return ok({
            bucketName: input.bucketName,
            accessible: true,
            location: 'not a cloud region',
            permissions: ['storage.objects.create', 'storage.objects.get'],
          });
        case 'testRegistryReachability':
          return ok(probe(input.namespace));
        default:
          throw new Error('Unexpected command');
      }
    }) as typeof fetch;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    dom.restore();
  });

  async function render(focus?: string) {
    await act(async () =>
      root.render(
        <BuildInfrastructure
          focus={focus}
          onNavigate={(path) => navigated.push(path)}
        />,
      ),
    );
  }

  test('opens and scrolls to encoded rows, keeps independent disclosures, and links to supply chain', async () => {
    await render(`registries/${encodeURIComponent(HUB)}`);
    const hub = row(host, HUB);
    const ghcr = row(host, GHCR);
    expect(hub.children[0]?.getAttribute('aria-expanded')).toBe('true');
    expect(ghcr.children[0]?.getAttribute('aria-expanded')).toBe('false');
    expect(scrolled).toContain(hub);
    expect(hub.textContent).toContain('https://registry-1.docker.io/v2/');
    expect(hub.textContent).toContain('docker.io/example/example-app-web');
    expect(hub.textContent).toContain('Docker Hub');
    await click(ghcr.children[0]!);
    expect(hub.children[0]?.getAttribute('aria-expanded')).toBe('true');
    expect(ghcr.textContent).toContain('ghcr.io/example/example-app/web');
    await render(`buckets/${encodeURIComponent(BACKUP_BUCKET)}`);
    const bucket = row(host, BACKUP_BUCKET);
    expect(bucket.children[0]?.getAttribute('aria-expanded')).toBe('true');
    expect(scrolled).toContain(bucket);
    expect(bucket.textContent).toContain(`gs://${BACKUP_BUCKET}`);
    await render('builders');
    expect(scrolled.at(-1)?.textContent).toContain('cluster-builder');
    await render('registries/%malformed');
    expect(scrolled.at(-1)?.textContent).toContain('Artifact registries');
    const link = find(
      host,
      (node) =>
        node.tagName === 'A' && node.textContent.trim() === 'Supply chain',
    );
    expect(link.getAttribute('href')).toBe('#/builds');
    await click(link);
    expect(navigated).toEqual(['/builds']);
  });

  test('Check all coordinates real read-only probes and distinguishes metadata, auth and push', async () => {
    const pending = Promise.withResolvers<Response>();
    handle = (name, input) => {
      if (
        name === 'testBucketPermissions' &&
        input.bucketName === BACKUP_BUCKET
      )
        return pending.promise;
      if (name === 'testRegistryReachability' && input.namespace === HUB)
        return ok(probe(HUB, { authenticated: false }));
      if (name === 'testRegistryReachability' && input.namespace === GHCR)
        return ok(probe(GHCR, { requiresAuth: false }));
      return undefined;
    };
    await render(`buckets/${OLD_BUCKET}`);
    await click(row(host, HUB).children[0]!);
    await click(button(host, 'Check all'));
    expect(button(host, 'Checking all…').hasAttribute('disabled')).toBe(true);
    const original = row(host, OLD_BUCKET);
    expect(original.textContent).toContain('Metadata readable');
    expect(original.textContent).toContain(
      'Object writes and reads are not tested',
    );
    expect(original.textContent).toContain('Workload Identity Federation');
    expect(original.textContent).not.toContain('not a cloud region');
    expect(nodes(original).some((node) => node.tagName === 'TIME')).toBe(true);
    expect(row(host, HUB).textContent).toContain(
      'API reachable · auth rejected',
    );
    expect(row(host, HUB).textContent).toContain('Push permissionsNot tested');
    await click(row(host, GHCR).children[0]!);
    expect(row(host, GHCR).textContent).toContain('API answered anonymously');
    await act(async () => {
      pending.resolve(
        fail('refused with status 403: provider response detail'),
      );
    });
    await click(row(host, BACKUP_BUCKET).children[0]!);
    expect(row(host, BACKUP_BUCKET).textContent).toContain('HTTP 403');
    expect(row(host, BACKUP_BUCKET).textContent).not.toContain(
      'provider response detail',
    );
    expect(calls.filter(({ name }) => name.startsWith('test'))).toEqual([
      { name: 'testBucketPermissions', input: { bucketName: OLD_BUCKET } },
      { name: 'testBucketPermissions', input: { bucketName: BACKUP_BUCKET } },
      { name: 'testRegistryReachability', input: { namespace: GHCR } },
      { name: 'testRegistryReachability', input: { namespace: HUB } },
    ]);
    expect(calls.some(({ name }) => name.startsWith('use'))).toBe(false);
    await click(button(original, 'Recheck'));
    expect(calls.at(-1)).toEqual({
      name: 'testBucketPermissions',
      input: { bucketName: OLD_BUCKET },
    });
  });

  test('does not check or add buckets without a federated identity', async () => {
    bucketList = { ...bucketList, canVerify: false };
    await render(`buckets/${OLD_BUCKET}`);
    expect(host.textContent).toContain('No federated identity');
    expect(host.textContent).not.toContain('Add a bucket');
    expect(
      button(row(host, OLD_BUCKET), 'Recheck').hasAttribute('disabled'),
    ).toBe(true);
    await click(button(host, 'Check all'));
    expect(
      calls.filter(({ name }) => name === 'testBucketPermissions'),
    ).toHaveLength(0);
    expect(
      calls.filter(({ name }) => name === 'testRegistryReachability'),
    ).toHaveLength(2);
  });

  test('validates and checks a bucket before adding, then confirms the default change', async () => {
    const added = 'new-bucket';
    handle = (name, { bucketName, makeDefault }) => {
      if (name !== 'useSourceBucket') return undefined;
      const selected = String(bucketName);
      const buckets = bucketList.buckets.includes(selected)
        ? bucketList.buckets
        : [...bucketList.buckets, selected];
      bucketList = {
        ...bucketList,
        buckets,
        defaultBucket: makeDefault ? selected : bucketList.defaultBucket,
      };
      return ok({
        ...bucketList,
        location: `gs://${selected}`,
        permissions: [],
      });
    };
    await render();
    await click(button(host, 'Add a bucket'));
    await change(host, 'Bucket name', 'gs://Invalid');
    await submit(host);
    expect(host.textContent).toContain(
      'starting and ending with a letter or digit',
    );
    expect(calls.filter(({ name }) => name.startsWith('test'))).toHaveLength(0);
    await change(host, 'Bucket name', added);
    await submit(host);
    expect(button(host, 'Add bucket')).toBeDefined();
    expect(calls.at(-1)).toEqual({
      name: 'testBucketPermissions',
      input: { bucketName: added },
    });
    await submit(host);
    expect(calls.find(({ name }) => name === 'useSourceBucket')?.input).toEqual(
      { bucketName: added, makeDefault: false },
    );
    const selected = row(host, added);
    expect(selected.textContent).not.toContain('Default');
    await click(selected.children[0]!);
    await click(button(selected, 'Make default'));
    await click(button(selected, 'Cancel'));
    expect(calls.filter(({ name }) => name === 'useSourceBucket')).toHaveLength(
      1,
    );
    await click(button(selected, 'Make default'));
    await click(button(selected, 'Confirm default bucket'));
    expect(
      calls.filter(({ name }) => name === 'useSourceBucket').at(-1)?.input,
    ).toEqual({ bucketName: added, makeDefault: true });
    expect(selected.children[0]?.textContent).toContain('Default');
  });

  test('a failed check or changed input cannot commit a registry add', async () => {
    const first = 'checked.example/space';
    const second = 'unreachable.example/space';
    handle = (name, input) =>
      name === 'testRegistryReachability' && input.namespace === second
        ? ok(probe(second, { answers: false, requiresAuth: false }))
        : undefined;
    await render();
    await click(button(host, 'Connect a registry'));
    await change(host, 'Registry namespace', first);
    await submit(host);
    expect(button(host, 'Connect registry')).toBeDefined();
    await change(host, 'Registry namespace', second);
    expect(button(host, 'Check registry')).toBeDefined();
    await submit(host);
    expect(host.textContent).toContain('No usable registry API response');
    expect(button(host, 'Check registry')).toBeDefined();
    expect(calls.some(({ name }) => name === 'useArtifactRegistry')).toBe(
      false,
    );
  });

  test('guards registry adds and preserves real credential and first-registry commands', async () => {
    const other = 'oci.example/space';
    const demoToken = 'sample-for-test';
    let acceptToken = false;
    handle = (name, input) => {
      if (name === 'useArtifactRegistry') {
        const namespace = String(input.namespace);
        const configured = registryList.registries.filter(
          (row) => row.namespace !== namespace,
        );
        const ordered = input.makeFirst
          ? [registry(namespace), ...configured]
          : [...configured, registry(namespace)];
        registryList = {
          ...registryList,
          registries: ordered.map((row, i) => ({ ...row, first: i === 0 })),
        };
        return ok({
          registries: ordered.map((row) => row.namespace),
          probe: probe(namespace),
        });
      }
      if (name === 'setRegistryCredential') {
        if (!acceptToken) return fail(`Untrusted response: ${demoToken}`);
        registryList = {
          ...registryList,
          registries: registryList.registries.map((row) =>
            row.namespace === other
              ? {
                  ...row,
                  credentialUsername: 'builder',
                  credentialUpdatedAt: '2026-12-19T00:00:00Z',
                }
              : row,
          ),
        };
        return ok({
          host: 'oci.example',
          username: 'builder',
          probe: probe(other, { authenticated: true }),
        });
      }
      if (name === 'forgetRegistryCredential') {
        registryList = {
          ...registryList,
          registries: registryList.registries.map((row) =>
            row.namespace === other
              ? { ...row, credentialUsername: null, credentialUpdatedAt: null }
              : row,
          ),
        };
        return ok({ forgotten: true });
      }
      return undefined;
    };
    await render();
    await click(button(host, 'Connect a registry'));
    await change(host, 'Registry namespace', 'https://oci.example/space');
    await submit(host);
    expect(host.textContent).toContain('at least one lowercase path segment');
    await change(host, 'Registry namespace', other);
    await submit(host);
    expect(calls.at(-1)).toEqual({
      name: 'testRegistryReachability',
      input: { namespace: other },
    });
    expect(host.textContent).toContain('Push permissions are not tested');
    await submit(host);
    const selected = row(host, other);
    await click(selected.children[0]!);
    await click(button(selected, 'Make first'));
    expect(
      calls.filter(({ name }) => name === 'useArtifactRegistry'),
    ).toHaveLength(1);
    await click(button(selected, 'Confirm first registry'));
    expect(
      calls.filter(({ name }) => name === 'useArtifactRegistry').at(-1)?.input,
    ).toEqual({ namespace: other, makeFirst: true });
    expect(selected.children[0]?.textContent).toContain('First');
    await click(button(selected, 'Add a credential'));
    await change(selected, 'Username', 'builder');
    const token = await change(selected, 'Token', demoToken);
    expect((token as unknown as HTMLInputElement).type).toBe('password');
    await submit(selected);
    expect(selected.textContent).toContain('The credential was not saved');
    expect(selected.textContent).not.toContain(demoToken);
    acceptToken = true;
    await change(selected, 'Token', demoToken);
    await submit(selected);
    expect(selected.textContent).toContain('Stored credential accepted');
    expect(selected.textContent).toContain('builder');
    expect(selected.textContent).not.toContain(demoToken);
    await click(button(selected, 'Replace credential'));
    await click(button(selected, 'Forget credential'));
    expect(
      calls.filter(({ name }) => name === 'forgetRegistryCredential'),
    ).toHaveLength(0);
    await click(button(selected, 'Confirm forgetting credential'));
    expect(
      calls.find(({ name }) => name === 'forgetRegistryCredential')?.input,
    ).toEqual({ registry: other });
    expect(selected.textContent).toContain('None for this host');
  });
});
