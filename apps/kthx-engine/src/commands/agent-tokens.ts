import { z } from 'zod';
import {
  listAgentTokens as agentTokenRows,
  openAgentToken,
  revokeAgentToken as revokeAgentTokenRow,
} from '../auth/session.ts';
import { type Command, failed, ok, type PrincipalRole } from './types.ts';

export const mintAgentTokenInput = z.object({
  role: z.enum(['admin', 'member', 'deployer', 'viewer', 'none']).optional(),
  allowedApps: z.array(z.string().trim().min(1)).optional(),
  allowedCommands: z.array(z.string().trim().min(1)).optional(),
});
export type MintAgentTokenInput = z.infer<typeof mintAgentTokenInput>;

export interface MintedAgentToken {
  readonly token: string;
  readonly expiresAt: string;
}

export const mintAgentToken: Command<
  MintAgentTokenInput,
  MintedAgentToken
> = async (input, context) => {
  if (context.principal.kind !== 'human') {
    return failed(
      'FORBIDDEN',
      'an agent token cannot mint another — sign in and mint one from Settings',
    );
  }
  const minted = await openAgentToken(context, context.principal, {
    ...(input.role !== undefined ? { role: input.role } : {}),
    ...(input.allowedApps !== undefined
      ? { allowedApps: input.allowedApps }
      : {}),
    ...(input.allowedCommands !== undefined
      ? { allowedCommands: input.allowedCommands }
      : {}),
  });
  return ok({
    token: minted.token,
    expiresAt: minted.expiresAt.toISOString(),
  });
};

export const listAgentTokensInput = z.object({});
export type ListAgentTokensInput = z.infer<typeof listAgentTokensInput>;

export interface AgentTokenListItem {
  readonly id: string;
  readonly role?: PrincipalRole | null;
  readonly allowedApps?: readonly string[] | null;
  readonly allowedCommands?: readonly string[] | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly expired: boolean;
  readonly lastUsedAt: string | null;
  readonly lastUsedIp: string | null;
  readonly lastUsedAgent: string | null;
}

export const listAgentTokens = (
  names: () => readonly string[],
): Command<
  ListAgentTokensInput,
  { tokens: readonly AgentTokenListItem[]; commands: readonly string[] }
> =>
  async function listAgentTokens(_input, context) {
    const now = context.clock.now();
    const rows = await agentTokenRows(context, context.principal.id);
    return ok({
      commands: names(),
      tokens: rows.map((row) => ({
        id: row.id,
        role: row.role,
        allowedApps: row.allowedApps,
        allowedCommands: row.allowedCommands,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        expired: row.expiresAt <= now,
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        lastUsedIp: row.lastUsedIp,
        lastUsedAgent: row.lastUsedAgent,
      })),
    });
  };

export const revokeAgentTokenInput = z.object({
  id: z.uuid('an agent token is revoked by its id'),
});
export type RevokeAgentTokenInput = z.infer<typeof revokeAgentTokenInput>;

export const revokeAgentToken: Command<
  RevokeAgentTokenInput,
  Record<string, never>
> = async (input, context) => {
  const revoked = await revokeAgentTokenRow(
    context,
    context.principal.id,
    input.id,
  );
  return revoked
    ? ok({})
    : failed('NOT_FOUND', 'no agent token of yours has that id');
};
