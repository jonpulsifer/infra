import type { Build } from '../../db/schema.ts';
import type { BuildEvidence } from '../views.ts';

export function buildEvidence(build: Build): BuildEvidence {
  return {
    sourceDigest: build.bundleDigest,
    signed: build.signature !== null,
    provenanceLevel: build.verifiedBuildLevel,
    supplied: build.status === 'SUCCEEDED' && build.runner === null,
  };
}
