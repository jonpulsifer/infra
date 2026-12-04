import type {
  KubernetesApi,
  KubernetesObject,
} from '../deploy/kubernetes/api.ts';
import type { DnsPublisher, DnsRecord } from './contract.ts';

const DNS_ENDPOINT_API_VERSION = 'externaldns.k8s.io/v1alpha1';

export const PROXIED_KEYS = [
  'external-dns.alpha.kubernetes.io/cloudflare-proxied',
  'external-dns.kubernetes.io/cloudflare-proxied',
] as const;

function prefixOf(key: string): string {
  return key.slice(0, key.lastIndexOf('/') + 1);
}

export const ANNOTATION_PREFIXES = PROXIED_KEYS.map(prefixOf);

export const ANNOTATION_PREFIX = prefixOf(PROXIED_KEYS[0]);

const DNS_ENDPOINT_PLURAL = 'dnsendpoints';

export interface ClusterDnsPublisherOptions {
  readonly api: KubernetesApi;
  readonly namespace: string;
}

export class ClusterDnsPublisher implements DnsPublisher {
  constructor(private readonly options: ClusterDnsPublisherOptions) {}

  async publish(name: string, record: DnsRecord): Promise<void> {
    const object: KubernetesObject = {
      apiVersion: DNS_ENDPOINT_API_VERSION,
      kind: 'DNSEndpoint',
      metadata: {
        name,
        namespace: this.options.namespace,
        labels: {
          'app.kubernetes.io/managed-by': 'kthx-engine',
          'app.kubernetes.io/name': name,
        },
      },
      spec: {
        endpoints: [
          {
            dnsName: record.dnsName,
            recordType: record.recordType,
            targets: [record.target],
            providerSpecific: PROXIED_KEYS.map((name) => ({
              name,
              value: record.proxied ? 'true' : 'false',
            })),
          },
        ],
      },
    };
    await this.options.api.apply(object, DNS_ENDPOINT_PLURAL);
  }

  async withdraw(name: string): Promise<void> {
    await this.options.api.delete({
      apiVersion: DNS_ENDPOINT_API_VERSION,
      plural: DNS_ENDPOINT_PLURAL,
      namespace: this.options.namespace,
      name,
    });
  }
}
