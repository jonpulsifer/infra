import type { BuildOrigin } from '../adapters/build/contract.ts';
import type { ArtifactType } from './desired-state.ts';

export type ArchiveContents = 'artifact' | 'source';

export interface RepoSource {
  readonly kind: 'repo';
  readonly url: string;
  readonly commit: string;
  readonly subpath: string;
  readonly location: string;
}

export interface ArchiveSource {
  readonly kind: 'archive';
  readonly digest: string;
  readonly location: string;
  readonly contents: ArchiveContents;
  readonly subpath: string;
}

export type Source = RepoSource | ArchiveSource;

export function isSuppliedArtifact(source: Source): boolean {
  return source.kind === 'archive' && source.contents === 'artifact';
}

export const SUPPLIED_ARTIFACT_TYPE: ArtifactType = 'files';

export function commitOf(source: Source): string {
  return source.kind === 'repo' ? source.commit : source.digest;
}

export function buildOriginOf(source: Source): BuildOrigin {
  return source.kind === 'repo'
    ? {
        type: 'repo',
        repository: source.url,
        commit: source.commit,
        subpath: source.subpath,
        location: source.location,
      }
    : {
        type: 'archive',
        location: source.location,
        subpath: source.subpath,
      };
}
