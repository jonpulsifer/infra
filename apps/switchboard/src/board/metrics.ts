export type Registration = 'registered' | 'rejected' | 'unregistered';
export type EndpointState = 'online' | 'offline' | 'unknown';

export interface PbxMetrics {
  readonly registrations: Record<string, Registration>;
  readonly endpoints: Record<string, EndpointState>;
  readonly version?: string;
  readonly uptimeSeconds?: number;
}

const SAMPLE = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})?\s+(\S+)/;
const LABEL = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g;

function labels(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of (raw ?? '').matchAll(LABEL)) {
    out[match[1] as string] = (match[2] as string).replace(/\\(.)/g, '$1');
  }
  return out;
}

const REGISTRATION: Record<string, Registration> = {
  '0': 'unregistered',
  '1': 'registered',
  '2': 'rejected',
};

const ENDPOINT: Record<string, EndpointState> = {
  '0': 'unknown',
  '1': 'offline',
  '2': 'online',
};

export function parseMetrics(text: string): PbxMetrics {
  const registrations: Record<string, Registration> = {};
  const endpoints: Record<string, EndpointState> = {};
  let version: string | undefined;
  let uptimeSeconds: number | undefined;
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const sample = SAMPLE.exec(line);
    if (!sample) continue;
    const [, name, rawLabels, value = ''] = sample;
    const l = labels(rawLabels);
    switch (name) {
      case 'asterisk_pjsip_outbound_registration_status': {
        const account = /^sips?:([^@]+)@/.exec(l.username ?? '')?.[1];
        const state = REGISTRATION[value];
        if (account && state) registrations[account] = state;
        break;
      }
      case 'asterisk_endpoints_state': {
        const state = ENDPOINT[value];
        if (l.resource && state) endpoints[l.resource] = state;
        break;
      }
      case 'asterisk_core_properties':
        version = l.version || version;
        break;
      case 'asterisk_core_uptime_seconds': {
        const seconds = Number(value);
        if (Number.isFinite(seconds)) uptimeSeconds = seconds;
        break;
      }
    }
  }
  return { registrations, endpoints, version, uptimeSeconds };
}
