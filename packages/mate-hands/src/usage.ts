import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface Usage {
  readonly at: number;
  readonly cpuUsec: number | null;
  readonly memoryBytes: number | null;
  readonly memoryLimitBytes?: number | null;
  readonly memoryPeakBytes: number | null;
  readonly ioReadBytes: number | null;
  readonly ioWriteBytes: number | null;
  readonly netRxBytes: number | null;
  readonly netTxBytes: number | null;
}

export interface UsageSources {
  readonly cgroup: string;
  readonly netDev: string;
}

export const DEFAULT_SOURCES: UsageSources = {
  cgroup: '/sys/fs/cgroup',
  netDev: '/proc/net/dev',
};

async function read(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

function count(raw: string | null): number | null {
  if (raw === null) return null;
  const value = Number(raw.trim());
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function keyed(raw: string | null, key: string): number | null {
  if (raw === null) return null;
  for (const line of raw.split('\n')) {
    const [name, value] = line.trim().split(/\s+/);
    if (name === key) return count(value ?? null);
  }
  return null;
}

function io(raw: string | null): { read: number | null; write: number | null } {
  if (raw === null) return { read: null, write: null };
  let read = 0;
  let write = 0;
  for (const line of raw.split('\n')) {
    for (const field of line.trim().split(/\s+/).slice(1)) {
      const [name, value] = field.split('=');
      const bytes = count(value ?? null) ?? 0;
      if (name === 'rbytes') read += bytes;
      if (name === 'wbytes') write += bytes;
    }
  }
  return { read, write };
}

function net(raw: string | null): { rx: number | null; tx: number | null } {
  if (raw === null) return { rx: null, tx: null };
  let rx = 0;
  let tx = 0;
  for (const line of raw.split('\n').slice(2)) {
    const [name, rest] = line.split(':');
    if (!name || rest === undefined || name.trim() === 'lo') continue;
    const fields = rest.trim().split(/\s+/);
    rx += count(fields[0] ?? null) ?? 0;
    tx += count(fields[8] ?? null) ?? 0;
  }
  return { rx, tx };
}

export async function readUsage(
  sources: UsageSources = DEFAULT_SOURCES,
  now: () => number = Date.now,
): Promise<Usage> {
  const [cpu, memory, peak, limit, ioStat, netDev] = await Promise.all([
    read(join(sources.cgroup, 'cpu.stat')),
    read(join(sources.cgroup, 'memory.current')),
    read(join(sources.cgroup, 'memory.peak')),
    read(join(sources.cgroup, 'memory.max')),
    read(join(sources.cgroup, 'io.stat')),
    read(sources.netDev),
  ]);
  const disk = io(ioStat);
  const traffic = net(netDev);
  return {
    at: now(),
    cpuUsec: keyed(cpu, 'usage_usec'),
    memoryBytes: count(memory),
    memoryPeakBytes: count(peak),
    memoryLimitBytes: count(limit),
    ioReadBytes: disk.read,
    ioWriteBytes: disk.write,
    netRxBytes: traffic.rx,
    netTxBytes: traffic.tx,
  };
}
