import { z } from 'zod';
import type { VaultConfig } from './config.ts';

const origin = 'https://unifi.fml.pulsifer.ca';
const identifier = z.string().regex(/^[a-z2-7]{26}$/);
const vaults = z.tuple([
  z.object({ id: identifier, name: z.literal('Agent Sandbox') }),
]);
const login = z.object({
  id: identifier,
  vault: z.object({ id: identifier }),
  category: z.literal('LOGIN'),
  urls: z.array(z.object({ href: z.string() })),
  fields: z.array(
    z.object({ purpose: z.string().optional(), value: z.string().optional() }),
  ),
});
const row = z.record(z.string(), z.unknown());
const rows = z.array(row);
const result = z.object({
  meta: z.object({ rc: z.literal('ok') }),
  data: rows,
});
const number = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const text = (v: unknown) =>
  typeof v === 'string' && /^[\p{L}\p{N} ._+():/-]{1,64}$/u.test(v)
    ? v
    : undefined;

function report([system, health, devices, wlans, clients]: z.infer<
  typeof rows
>[]) {
  const info = system?.[0];
  if (!info || !health || !devices || !wlans || !clients) throw new Error();
  return {
    controller: {
      version: text(info.version),
      model: text(info.ubnt_device_type),
      uptime: number(info.uptime),
    },
    health: health.map((s) => ({
      subsystem: text(s.subsystem),
      status: text(s.status),
      clients: number(s.num_user ?? s.num_sta),
    })),
    wlans: wlans.map((w) => ({
      name: text(w.name),
      enabled: w.enabled === true,
      security: text(w.security),
      hidden: w.hide_ssid === true,
      bands: Array.isArray(w.wlan_bands) ? w.wlan_bands.map(text) : [],
    })),
    devices: devices.map((d) => {
      const stations = clients.filter(
        (c) => typeof d.mac === 'string' && c.ap_mac === d.mac && !c.is_wired,
      );
      const signal = stations
        .map((c) => number(c.signal))
        .filter((v): v is number => v !== undefined && v < 0);
      const uplink = row.safeParse(d.uplink).data;
      return {
        name: text(d.name),
        model: text(d.model),
        state: number(d.state),
        version: text(d.version),
        clients: number(d.num_sta),
        uplink: text(uplink?.type),
        uplinkDbm: number(uplink?.signal),
        ...(stations.length
          ? {
              sampledSignals: signal.length,
              belowMinus75Dbm: signal.filter((s) => s < -75).length,
            }
          : {}),
        radios: (rows.safeParse(d.radio_table_stats).data ?? []).map((r) => ({
          band: text(r.radio),
          channel: number(r.channel),
          width: number(r.ht),
          power: number(r.tx_power),
          clients: number(r.num_sta),
          utilization: number(r.cu_total),
          receiveUtilization: number(r.cu_self_rx),
          retries: number(r.tx_retries),
          packets: number(r.tx_packets),
        })),
      };
    }),
    activeClients: clients.length,
  };
}

type RequestFn = (
  url: string,
  options: RequestInit & { tls: { rejectUnauthorized: true } },
) => Promise<Response>;
export class WifiError extends Error {}

export function follyWifi(
  config: VaultConfig,
  readToken: () => Promise<string>,
  request: RequestFn = fetch,
) {
  return async (
    item: string,
    authorized: () => Promise<boolean>,
    stop: AbortSignal,
  ) => {
    if (!identifier.safeParse(item).success)
      throw new WifiError('Invalid UniFi item ID');
    const signal = AbortSignal.any([stop, AbortSignal.timeout(11_000)]);
    let stage = 'Connect binding';
    const check = async () => {
      if (!(await authorized())) throw new Error();
      signal.throwIfAborted();
    };
    const call = async (url: string, init: RequestInit) => {
      const response = await request(url, {
        ...init,
        redirect: 'error',
        tls: { rejectUnauthorized: true },
        signal,
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error();
      }
      return response;
    };
    try {
      await check();
      const token = (await readToken()).trim();
      if (!token || /\s/.test(token)) throw new Error();
      const connect = async (path: string) =>
        (
          await call(`${config.connectHost}/v1/vaults${path}`, {
            headers: { Authorization: `Bearer ${token}` },
          })
        ).json();
      await check();
      stage = 'Agent Sandbox vault scope';
      const [vault] = vaults.parse(await connect(''));
      await check();
      stage = 'Agent Sandbox login item';
      const record = login.parse(await connect(`/${vault.id}/items/${item}`));
      if (
        record.id !== item ||
        record.vault.id !== vault.id ||
        !record.urls.some((u) => u.href === origin || u.href === `${origin}/`)
      )
        throw new Error();
      const username = record.fields.find(
        (f) => f.purpose === 'USERNAME',
      )?.value;
      const password = record.fields.find(
        (f) => f.purpose === 'PASSWORD',
      )?.value;
      if (!username || !password) throw new Error();
      await check();
      stage = 'Folly HTTPS login';
      const auth = await call(`${origin}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, rememberMe: false }),
      });
      const cookie = auth.headers
        .getSetCookie()
        .map((v) => v.split(';', 1)[0])
        .find((v) => v?.startsWith('TOKEN='));
      const csrf = auth.headers.get('x-csrf-token');
      if (!cookie || cookie === 'TOKEN=') {
        await auth.body?.cancel();
        throw new Error();
      }
      const headers = {
        Cookie: cookie,
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        Accept: 'application/json',
      };
      try {
        await auth.body?.cancel();
        if (!csrf) throw new Error();
        await check();
        stage = 'Folly Network read';
        const data = await Promise.all(
          [
            'stat/sysinfo',
            'stat/health',
            'stat/device',
            'rest/wlanconf',
            'stat/sta',
          ].map(async (path) => {
            const res = await call(
              `${origin}/proxy/network/api/s/default/${path}`,
              { headers },
            );
            return result.parse(await res.json()).data;
          }),
        );
        await check();
        return report(data);
      } finally {
        await request(`${origin}/api/auth/logout`, {
          method: 'POST',
          headers,
          redirect: 'error',
          tls: { rejectUnauthorized: true },
          signal: AbortSignal.timeout(1500),
        })
          .then((r) => r.body?.cancel())
          .catch(() => {});
      }
    } catch {
      throw new WifiError(`${stage} failed`);
    }
  };
}
