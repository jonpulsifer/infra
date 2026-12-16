import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readUsage } from '../src/usage.ts';
import { Hands } from './support.ts';

const dirs: string[] = [];

function fixture(files: Record<string, string>): {
  cgroup: string;
  netDev: string;
} {
  const root = mkdtempSync(join(tmpdir(), 'hands-usage-'));
  dirs.push(root);
  const cgroup = join(root, 'cgroup');
  mkdirSync(cgroup);
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(
      name === 'net' ? join(root, 'net') : join(cgroup, name),
      body,
    );
  }
  return { cgroup, netDev: join(root, 'net') };
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const NET_DEV = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:    5000      10    0    0    0     0          0         0     5000      10    0    0    0     0       0          0
  eth0: 1048576     900    0    0    0     0          0         0   204800     300    0    0    0     0       0          0
`;

describe('readUsage', () => {
  test('reads the cgroup and network counters of the sandbox', async () => {
    const sources = fixture({
      'cpu.stat': 'usage_usec 2500000\nuser_usec 2000000\nsystem_usec 500000\n',
      'memory.current': '157286400\n',
      'memory.peak': '314572800\n',
      'memory.max': '4294967296\n',
      'io.stat':
        '259:0 rbytes=4096 wbytes=8192 rios=1 wios=2 dbytes=0 dios=0\n8:0 rbytes=1000 wbytes=24 rios=1 wios=1\n',
      net: NET_DEV,
    });
    const usage = await readUsage(sources, () => 42);
    expect(usage).toEqual({
      at: 42,
      cpuUsec: 2_500_000,
      memoryBytes: 157_286_400,
      memoryPeakBytes: 314_572_800,
      memoryLimitBytes: 4_294_967_296,
      ioReadBytes: 5096,
      ioWriteBytes: 8216,
      netRxBytes: 1_048_576,
      netTxBytes: 204_800,
    });
  });

  test('reports null for counters the kernel does not expose', async () => {
    const usage = await readUsage(fixture({ 'memory.current': 'max\n' }));
    expect(usage.cpuUsec).toBeNull();
    expect(usage.memoryBytes).toBeNull();
    expect(usage.memoryPeakBytes).toBeNull();
    expect(usage.memoryLimitBytes).toBeNull();
    expect(
      (await readUsage(fixture({ 'memory.max': 'max\n' }))).memoryLimitBytes,
    ).toBeNull();
    expect(usage.ioReadBytes).toBeNull();
    expect(usage.netRxBytes).toBeNull();
  });
});

describe('stats', () => {
  test('the daemon answers stats with a usage sample', async () => {
    const hands = new Hands();
    try {
      await hands.call('hello', {});
      const answer = await hands.call('stats', {});
      expect('result' in answer).toBe(true);
      const usage = (answer as { result: Record<string, unknown> }).result;
      expect(typeof usage.at).toBe('number');
      expect(Object.keys(usage).sort()).toEqual([
        'at',
        'cpuUsec',
        'ioReadBytes',
        'ioWriteBytes',
        'memoryBytes',
        'memoryLimitBytes',
        'memoryPeakBytes',
        'netRxBytes',
        'netTxBytes',
      ]);
    } finally {
      hands.end();
      await Promise.race([hands.exited, Bun.sleep(3_000)]);
      hands.kill();
    }
  });
});
