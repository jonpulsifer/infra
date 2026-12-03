import { cacheTag } from 'next/cache';
import type { ProjectSummary } from './project-store';
import { getProjectStore } from './project-store-firestore';

export async function listProjectsCached(): Promise<ProjectSummary[]> {
  'use cache';
  cacheTag('projects');

  const store = await getProjectStore();
  return store.listProjects();
}
