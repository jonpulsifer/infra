import type { ToolRegistration } from '@earendil-works/pi-durable';
import type { TSchema } from 'typebox';
import { z } from 'zod';

const page = z.object({ totalCount: z.int().nonnegative() });

export const UNIFI_TOOL = 'unifi_network';

export interface UnifiReaderConfig {
  readonly origin: string;
  readonly siteId: string;
  readonly readOnlyKey: string;
}

type RequestFn = (
  url: string,
  init: RequestInit & { tls: { rejectUnauthorized: true } },
) => Promise<Response>;

const unifiParams = z.strictObject({
  action: z
    .enum(['summary', 'devices', 'clients', 'wlans', 'events'])
    .describe(
      'What to inspect: summary (counts and health), devices (APs/switches/gateways), clients (wireless/wired clients with signal/RSSI/channel/retries/satisfaction), wlans (SSIDs), or events.',
    ),
  search: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe(
      'Optional case-insensitive filter for client/device name, hostname, IP, MAC, or SSID.',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('Maximum items to return (defaults to 50).'),
});

function matchesSearch(
  item: Record<string, unknown>,
  needle: string | undefined,
): boolean {
  if (!needle) return true;
  const q = needle.toLowerCase();
  return JSON.stringify(item).toLowerCase().includes(q);
}

export function unifiReader(
  { origin, siteId, readOnlyKey }: UnifiReaderConfig,
  request: RequestFn = fetch,
) {
  if (
    !URL.canParse(origin) ||
    new URL(origin).origin !== origin ||
    !origin.startsWith('https://') ||
    !z.guid().safeParse(siteId).success ||
    !/^[!-~]+$/.test(readOnlyKey)
  ) {
    throw new Error('Invalid UniFi configuration');
  }
  const base = `${origin}/proxy/network/integration/v1/sites/${siteId}`;
  const getJson = async (
    path: string,
    timeoutMs = 10_000,
  ): Promise<unknown> => {
    const response = await request(`${base}${path}`, {
      method: 'GET',
      redirect: 'error',
      tls: { rejectUnauthorized: true },
      headers: {
        'X-API-Key': readOnlyKey,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) {
      throw new Error(`UniFi API returned HTTP ${response.status}`);
    }
    return response.json();
  };

  return {
    async deviceCount(): Promise<number> {
      try {
        return page.parse(await getJson('/devices?limit=1', 5000)).totalCount;
      } catch {
        throw new Error('UniFi device count unavailable');
      }
    },
    async inspect(input: z.infer<typeof unifiParams>) {
      const limit = input.limit ?? 50;
      const needle = input.search?.trim() || undefined;
      if (input.action === 'summary') {
        const [devices, clients] = await Promise.all([
          getJson('/devices?limit=200') as Promise<{
            totalCount?: number;
            data?: Record<string, unknown>[];
          }>,
          getJson('/clients?limit=200') as Promise<{
            totalCount?: number;
            data?: Record<string, unknown>[];
          }>,
        ]);
        const devList = devices.data ?? [];
        const cliList = clients.data ?? [];
        const offline = devList.filter(
          (d) => String(d.state ?? '').toUpperCase() !== 'ONLINE',
        );
        const wireless = cliList.filter(
          (c) => String(c.type ?? '').toUpperCase() === 'WIRELESS',
        );
        return {
          deviceCount: devices.totalCount ?? devList.length,
          offlineDevices: offline.map((d) => ({
            name: d.name ?? d.mac,
            model: d.model,
            state: d.state,
            ipAddress: d.ipAddress,
          })),
          clientCount: clients.totalCount ?? cliList.length,
          wirelessClientCount: wireless.length,
          wiredClientCount: cliList.length - wireless.length,
        };
      }
      if (input.action === 'devices') {
        const res = (await getJson('/devices?limit=200')) as {
          data?: Record<string, unknown>[];
        };
        const items = (res.data ?? [])
          .filter((d) => matchesSearch(d, needle))
          .slice(0, limit);
        return { count: items.length, devices: items };
      }
      if (input.action === 'clients') {
        const res = (await getJson('/clients?limit=200')) as {
          data?: Record<string, unknown>[];
        };
        const items = (res.data ?? [])
          .filter((c) => matchesSearch(c, needle))
          .slice(0, limit);
        return { count: items.length, clients: items };
      }
      if (input.action === 'wlans') {
        const res = (await getJson('/wifi/broadcasts?limit=100')) as {
          data?: Record<string, unknown>[];
        };
        const items = (res.data ?? [])
          .filter((w) => matchesSearch(w, needle))
          .slice(0, limit);
        return { count: items.length, wlans: items };
      }
      const res = (await getJson(`/events?limit=${limit}`).catch(() => ({
        data: [],
      }))) as { data?: Record<string, unknown>[] };
      const data = (res.data ?? [])
        .filter((e) => matchesSearch(e, needle))
        .slice(0, limit);
      return { count: data.length, events: data };
    },
  };
}

export type UnifiReader = ReturnType<typeof unifiReader>;

export function unifiTool(reader: UnifiReader): ToolRegistration {
  return {
    name: UNIFI_TOOL,
    description:
      'Read-only UniFi network and wireless diagnostics: inspect site summary, APs/switches/gateways, Wi-Fi and wired clients (signal/RSSI, channel, band, retries, satisfaction), SSIDs/WLANs, and recent events.',
    parameters: z.toJSONSchema(unifiParams, {
      target: 'draft-7',
      io: 'input',
    }) as unknown as TSchema,
    execute: async (raw) => {
      try {
        const args = unifiParams.parse(raw);
        const result = await reader.inspect(args);
        return {
          output: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      } catch (error) {
        return {
          isError: true,
          output: [
            {
              type: 'text',
              text:
                error instanceof Error
                  ? error.message
                  : 'UniFi diagnostic query failed.',
            },
          ],
        };
      }
    },
  };
}
