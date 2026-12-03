import type { BuildProvenance } from '../adapters/build/contract.ts';

export type SourcePrincipal =
  | {
      readonly kind: 'githubApp';
      readonly subject: string;
    }
  | {
      readonly kind: 'user';
      readonly subject: string;
    };

export type ReceiptSource =
  | {
      readonly kind: 'git';
      readonly repository: string;
      readonly commit: string;
    }
  | {
      readonly kind: 'upload';
      readonly name: string;
    };

export interface SourceReceiptStatement {
  readonly version: 1;
  readonly subject: {
    readonly name: 'sourceBundle';
    readonly digest: string;
  };
  readonly predicate: {
    readonly source: ReceiptSource;
    readonly principal: SourcePrincipal;
    readonly stagedAt: string;
  };
}

export interface ReceiptSigner {
  sign(payload: Uint8Array): Promise<ReceiptSignature>;
}

export interface ReceiptSignature {
  readonly keyId: string;
  readonly algorithm: string;
  readonly value: string;
}

export interface SignedSourceReceipt {
  readonly statement: SourceReceiptStatement;
  readonly signature: ReceiptSignature;
}

export interface SourceReceiptStore {
  putImmutable(
    receipt: SignedSourceReceipt,
  ): Promise<{ readonly location: string }>;
}

export function sourceReceiptStatement(input: {
  readonly bundleDigest: string;
  readonly source: ReceiptSource;
  readonly principal: SourcePrincipal;
  readonly stagedAt: Date;
}): SourceReceiptStatement {
  return {
    version: 1,
    subject: {
      name: 'sourceBundle',
      digest: input.bundleDigest,
    },
    predicate: {
      source: canonicalSource(input.source),
      principal: canonicalPrincipal(input.principal),
      stagedAt: input.stagedAt.toISOString(),
    },
  };
}

export function sourceReceiptBytes(
  statement: SourceReceiptStatement,
): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      version: statement.version,
      subject: {
        name: statement.subject.name,
        digest: statement.subject.digest,
      },
      predicate: {
        source: canonicalSource(statement.predicate.source),
        principal: canonicalPrincipal(statement.predicate.principal),
        stagedAt: statement.predicate.stagedAt,
      },
    }),
  );
}

export async function signSourceReceipt(
  statement: SourceReceiptStatement,
  signer: ReceiptSigner,
): Promise<SignedSourceReceipt> {
  return {
    statement,
    signature: await signer.sign(sourceReceiptBytes(statement)),
  };
}

export function receiptJoinsProvenance(
  receipt: SignedSourceReceipt,
  provenance: BuildProvenance,
): boolean {
  return receipt.statement.subject.digest === provenance.bundleDigest;
}

function canonicalSource(source: ReceiptSource): ReceiptSource {
  return source.kind === 'git'
    ? {
        kind: 'git',
        repository: source.repository,
        commit: source.commit,
      }
    : { kind: 'upload', name: source.name };
}

function canonicalPrincipal(principal: SourcePrincipal): SourcePrincipal {
  return {
    kind: principal.kind,
    subject: principal.subject,
  };
}
