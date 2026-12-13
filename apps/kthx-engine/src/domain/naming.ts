import type { TargetAdapter } from '../config/manifest.schema.ts';
import type { ComponentKind, Hostname, Reach } from './desired-state.ts';

export const DATASTORE_NAME_LIMIT = 50;

const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

export function isLabel(value: string): boolean {
  return value.length > 0 && value.length <= 63 && LABEL.test(value);
}

const PLATFORM_NAMES_ITS_OWN: readonly TargetAdapter[] = [
  'cloudrun',
  'static',
  'vercel',
  'cloudflare-pages',
];

export function coreMintsCanonical(adapter: TargetAdapter): boolean {
  return !PLATFORM_NAMES_ITS_OWN.includes(adapter);
}

export type RoutedReach = Exclude<Reach, 'none'>;

export interface DnsZone {
  readonly name: string;
  readonly reaches: readonly RoutedReach[];
}

export type DnsZones = readonly DnsZone[];

export function zonesServing(reach: Reach, zones: DnsZones): string[] {
  if (reach === 'none') return [];
  return zones
    .filter((zone) => zone.reaches.includes(reach))
    .map((zone) => zone.name);
}

export function zoneServes(
  zone: string,
  reach: Reach,
  zones: DnsZones,
): boolean {
  return reach === 'none' || zonesServing(reach, zones).includes(zone);
}

export function zoneFor(
  reach: Reach,
  zones: DnsZones,
  preferred: string | null = null,
): string | null {
  if (reach === 'none') return null;
  const serving = zones.filter((zone) => zone.reaches.includes(reach));
  return (
    serving.find((zone) => zone.name === preferred)?.name ??
    serving[0]?.name ??
    null
  );
}

export function servesNetwork(component: {
  readonly kind: ComponentKind;
  readonly expose: boolean | null;
}): boolean {
  return component.kind === 'website' || component.expose === true;
}

export interface CanonicalName {
  readonly app: string;
  readonly component: string;
  readonly zone: string;
}

export function componentCanonical(name: CanonicalName): string {
  return `${name.app}-${name.component}.${name.zone}`;
}

export const APEX = '@';

export function isVanityLabel(value: string): boolean {
  return value === APEX || isLabel(value);
}

export function installationHostnames(controlPlane: {
  readonly hostname: string;
  readonly publicHostname: string | null;
  readonly reservedHostnames: readonly string[];
}): string[] {
  return [
    controlPlane.hostname,
    controlPlane.publicHostname,
    ...controlPlane.reservedHostnames,
  ].flatMap((host) => (host ? [host.toLowerCase()] : []));
}

export function ownHostnameClaimedBy(
  label: string,
  zones: DnsZones,
  own: readonly string[],
): string | null {
  return (
    own.find((host) =>
      label === APEX
        ? zones.some((zone) => zone.name.toLowerCase() === host)
        : host.split('.')[0] === label,
    ) ?? null
  );
}

export function ownHostnameMintedIn(
  hostname: Hostname,
  own: readonly string[],
): string | null {
  return (
    [hostname.canonical, hostname.vanity].find(
      (name) => name !== undefined && own.includes(name.toLowerCase()),
    ) ?? null
  );
}

export function vanity(label: string, zone: string): string {
  return label === APEX ? zone : `${label}.${zone}`;
}

export function isApexName(hostname: string, zones: DnsZones): boolean {
  return zones.some((zone) => zone.name === hostname);
}

export const VANITY_LEG_LOSSES = {
  buffersResponse: true,
  streamingProtocols: false,
  maxRequestSeconds: 60,
} as const;

export interface HostnameContext {
  readonly app: string;
  readonly component: string;
  readonly adapter: TargetAdapter;
  readonly reach: Reach;
  readonly zones: DnsZones;
  readonly zone: string | null;
  readonly vanityLabel: string | null;
}

export function hostnameFor(context: HostnameContext): Hostname {
  const zone = zoneFor(context.reach, context.zones, context.zone);
  if (zone === null) return { canonical: '' };

  const vanityField =
    context.vanityLabel === null
      ? {}
      : { vanity: vanity(context.vanityLabel, zone) };

  if (coreMintsCanonical(context.adapter)) {
    return {
      canonical: componentCanonical({
        app: context.app,
        component: context.component,
        zone,
      }),
      ...vanityField,
    };
  }

  return { canonical: '', ...vanityField };
}

export function heldNames(context: Omit<HostnameContext, 'adapter'>): string[] {
  const zone = zoneFor(context.reach, context.zones, context.zone);
  if (zone === null) return [];
  const names = [
    componentCanonical({
      app: context.app,
      component: context.component,
      zone,
    }),
  ];
  if (context.vanityLabel !== null) {
    names.push(vanity(context.vanityLabel, zone));
  }
  return names.map((name) => name.toLowerCase());
}

export function displayUrl(hostname: Hostname): string | null {
  const host = hostname.vanity ?? hostname.canonical;
  return host === '' ? null : `https://${host}`;
}
