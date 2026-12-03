export interface DnsRecord {
  readonly dnsName: string;
  readonly recordType: 'CNAME';
  readonly target: string;
  readonly proxied: boolean;
}

export interface DnsPublisher {
  publish(name: string, record: DnsRecord): Promise<void>;
  withdraw(name: string): Promise<void>;
}
