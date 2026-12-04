import { z } from 'zod';
import {
  listAgentTokens as agentTokenRows,
  openAgentToken,
  revokeAgentToken as revokeAgentTokenRow,
} from '../auth/session.ts';
import { type Command, failed, ok } from './types.ts';

export const mintAgentTokenInput = z.object({});
export type MintAgentTokenInput = z.infer<typeof mintAgentTokenInput>;

export interface MintedAgentToken {
  readonly token: string;
  readonly expiresAt: string;
}

export const mintAgentToken: Command<
  MintAgentTokenInput,
  MintedAgentToken
> = async (_input, context) => {
  if (context.principal.kind !== 'human') {
    return failed(
      'FORBIDDEN',
      'an agent token cannot mint another — sign in and mint one from Settings',
    );
  }
  const minted = await openAgentToken(context, context.principal);
  return ok({
    token: minted.token,
    expiresAt: minted.expiresAt.toISOString(),
  });
};

export const listAgentTokensInput = z.object({});
export type ListAgentTokensInput = z.infer<typeof listAgentTokensInput>;

export interface AgentTokenListItem {
  readonly id: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly expired: boolean;
  readonly lastUsedAt: string | null;
  readonly lastUsedIp: string | null;
  readonly lastUsedAgent: string | null;
}

export const listAgentTokens: Command<
  ListAgentTokensInput,
  { tokens: readonly AgentTokenListItem[] }
> = async (_input, context) => {
  const now = context.clock.now();
  const rows = await agentTokenRows(context, context.principal.id);
  return ok({
    tokens: rows.map((row) => ({
      id: row.id,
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
