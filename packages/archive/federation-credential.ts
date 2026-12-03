import { z } from 'zod';
import type { FederationConfig } from './federation.ts';

export const GCP_CREDENTIALS_VAR = 'GOOGLE_APPLICATION_CREDENTIALS';

export class FederationCredentialError extends Error {
  override readonly name = 'FederationCredentialError';
}

const externalAccountSchema = z.object({
  type: z.literal('external_account'),
  audience: z.string().trim().min(1),
  token_url: z.url(),
  credential_source: z.object({
    file: z
      .string()
      .trim()
      .regex(/^\//, 'must be an absolute path inside the pod'),
  }),
  service_account_impersonation_url: z.url().optional(),
});

type Env = Record<string, string | undefined>;

export async function loadDeploymentFederation(
  env: Env = Bun.env,
): Promise<FederationConfig | null> {
  const path = env[GCP_CREDENTIALS_VAR]?.trim();
  if (!path) return null;

  const file = Bun.file(path);
  if (!(await file.exists())) {
    throw new FederationCredentialError(
      `${GCP_CREDENTIALS_VAR}=${path}: no such file, so this installation declares a cloud credential it does not mount`,
    );
  }

  return parseFederationCredential(await file.text(), path);
}

export function parseFederationCredential(
  document: string,
  source: string,
): FederationConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(document);
  } catch (cause) {
    throw new FederationCredentialError(
      `${source}: not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }

  const result = externalAccountSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => {
        const path = issue.path.join('.');
        return `  ${path === '' ? '(root)' : path}: ${issue.message}`;
      })
      .join('\n');
    throw new FederationCredentialError(
      `${source}: not a usable external_account credential\n${issues}`,
    );
  }

  const credential = result.data;
  return {
    audience: credential.audience,
    tokenUrl: credential.token_url,
    tokenPath: credential.credential_source.file,
    impersonationUrl: credential.service_account_impersonation_url ?? null,
  };
}

export type { FederationConfig };
