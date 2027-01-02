import type { ToolRegistration } from '@earendil-works/pi-durable';
import { Type } from 'typebox';
import { z } from 'zod';
import { redact } from './redact.ts';
import { SandboxdClient } from './sandboxd-client.ts';

export const RemoteHostSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9._-]{0,62}$/),
  host: z.string().trim().min(1).max(253),
  restPort: z.number().int().min(1).max(65535).default(8080),
  grpcPort: z.number().int().min(1).max(65535).default(9090),
  tokenFile: z.string().trim().min(1).optional(),
  description: z.string().trim().max(200).optional(),
});

export type RemoteHost = z.infer<typeof RemoteHostSchema>;

export function parseRemoteHosts(raw: string | undefined): RemoteHost[] {
  if (!raw?.trim()) return [];
  const parsed = JSON.parse(raw) as unknown;
  return z.array(RemoteHostSchema).max(64).parse(parsed);
}

const MAX_OUTPUT = 32_000;
const dec = new TextDecoder();

function clip(text: string): string {
  const safe = redact(text);
  return safe.length > MAX_OUTPUT
    ? `${safe.slice(0, MAX_OUTPUT)}\n…[truncated]`
    : safe;
}

export class RemoteHands {
  private readonly hosts = new Map<string, RemoteHost>();
  private readonly clients = new Map<string, SandboxdClient>();

  constructor(hosts: readonly RemoteHost[]) {
    for (const host of hosts) this.hosts.set(host.name, host);
  }

  list(): readonly RemoteHost[] {
    return [...this.hosts.values()];
  }

  client(name: string): SandboxdClient {
    const spec = this.hosts.get(name);
    if (!spec) {
      throw new Error(
        `unknown remote sandboxd host "${name}"; known: ${[...this.hosts.keys()].join(', ') || 'none'}`,
      );
    }
    let existing = this.clients.get(name);
    if (!existing) {
      existing = new SandboxdClient({
        host: spec.host,
        restPort: spec.restPort,
        grpcPort: spec.grpcPort,
        ...(spec.tokenFile ? { authTokenFile: spec.tokenFile } : {}),
      });
      this.clients.set(name, existing);
    }
    return existing;
  }

  close(): void {
    for (const client of this.clients.values()) client.close();
    this.clients.clear();
  }
}

export const REMOTE_HANDS_TOOLS = [
  'remote_hands_list',
  'remote_hands_exec',
  'remote_hands_file',
] as const;

const ListParams = Type.Object({});

const ExecParams = Type.Object({
  host: Type.String({ description: 'Registered remote sandboxd host name.' }),
  command: Type.String({ description: 'Shell command to execute.' }),
  cwd: Type.Optional(Type.String({ description: 'Working directory.' })),
  timeout_seconds: Type.Optional(Type.Number({ minimum: 1, maximum: 600 })),
});

const FileParams = Type.Object({
  host: Type.String({ description: 'Registered remote sandboxd host name.' }),
  action: Type.Union([
    Type.Literal('read'),
    Type.Literal('write'),
    Type.Literal('list'),
  ]),
  path: Type.String({ description: 'Path on the remote host.' }),
  content: Type.Optional(Type.String({ description: 'Content for write.' })),
});

export function remoteHandsTools(hands: RemoteHands): ToolRegistration[] {
  const listTool: ToolRegistration<typeof ListParams> = {
    name: 'remote_hands_list',
    description: 'List registered remote sandboxd hosts and check health.',
    parameters: ListParams,
    replay: 'safe',
    execute: async () => {
      const hosts = hands.list();
      const rows = await Promise.all(
        hosts.map(async (host) => ({
          name: host.name,
          host: host.host,
          restPort: host.restPort,
          grpcPort: host.grpcPort,
          description: host.description ?? null,
          healthy: await hands.client(host.name).health(),
        })),
      );
      return {
        output: [{ type: 'text', text: JSON.stringify(rows, null, 2) }],
      };
    },
  };

  const execTool: ToolRegistration<typeof ExecParams> = {
    name: 'remote_hands_exec',
    description: 'Execute a shell command on a remote sandboxd host.',
    parameters: ExecParams,
    execute: async (args) => {
      const client = hands.client(args.host);
      const timeoutMs = (args.timeout_seconds ?? 120) * 1000;
      const result = await client.executeWithLimits(
        {
          command: ['bash', '-lc', args.command],
          ...(args.cwd ? { cwd: args.cwd } : {}),
        },
        {
          stdoutLimitBytes: MAX_OUTPUT,
          stderrLimitBytes: MAX_OUTPUT,
          timeLimitMs: timeoutMs,
        },
      );
      const text = [
        `exit_code=${result.exitCode}${result.timedOut ? ' (timed out)' : ''}`,
        result.stdout.length
          ? `--- stdout ---\n${clip(dec.decode(result.stdout))}`
          : '',
        result.stderr.length
          ? `--- stderr ---\n${clip(dec.decode(result.stderr))}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');
      return { output: [{ type: 'text', text }] };
    },
  };

  const fileTool: ToolRegistration<typeof FileParams> = {
    name: 'remote_hands_file',
    description: 'Read, write, or list files on a remote sandboxd host.',
    parameters: FileParams,
    execute: async (args) => {
      const client = hands.client(args.host);
      if (args.action === 'read') {
        const text = await client.readTextFile(args.path);
        return { output: [{ type: 'text', text: clip(text) }] };
      }
      if (args.action === 'list') {
        const listing = await client.listDir(args.path);
        return {
          output: [{ type: 'text', text: JSON.stringify(listing, null, 2) }],
        };
      }
      await client.writeFile(args.path, args.content ?? '');
      return {
        output: [{ type: 'text', text: `wrote ${args.path} on ${args.host}` }],
      };
    },
  };

  return [listTool, execTool, fileTool];
}
