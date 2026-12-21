import { z } from 'zod';
import type { Config } from './config.ts';
import {
  emptyGithubPolicy,
  type GithubPolicy,
  isGithubPolicyWithin,
  narrowGithubPolicy,
  normalizeRepoName,
} from './github-policy.ts';
import type { Profile } from './profiles.ts';

const repository = z
  .string()
  .trim()
  .max(256)
  .toLowerCase()
  .refine(
    (repo) =>
      normalizeRepoName(repo) === repo &&
      /^[a-z0-9][a-z0-9-]*\//.test(repo) &&
      !['.', '..'].includes(repo.split('/')[1]!),
  );
const repos = z
  .array(
    z.strictObject({
      repo: repository,
      preset: z.enum(['read', 'triage', 'contribute']),
    }),
  )
  .max(100)
  .refine((rows) => new Set(rows.map(({ repo }) => repo)).size === rows.length);
const revision = z.number().int().nonnegative();
export const PersonalGithubChange = z.strictObject({
  expectedRevision: revision,
  repos,
  checkoutActionsWrite: z.boolean(),
});
export type PersonalGithubChange = z.infer<typeof PersonalGithubChange>;
export const PersonalGithub = PersonalGithubChange.omit({
  expectedRevision: true,
})
  .extend({
    revision: revision.positive(),
    owner: z.string().min(1),
    agent: z.string().min(1),
    checkout: repository,
  })
  .refine(
    (saved) =>
      !saved.checkoutActionsWrite || contributes(saved.repos, saved.checkout),
  );
export type PersonalGithub = z.infer<typeof PersonalGithub>;
export type PersonalGithubView = Omit<PersonalGithub, 'agent' | 'owner'> & {
  actionsWriteAllowed: boolean;
};

export function contributes(
  entries: PersonalGithubChange['repos'],
  checkout: string,
) {
  return entries.some(
    ({ repo, preset }) => repo === checkout && preset === 'contribute',
  );
}

export function personalGithubEligible(profile: Profile | undefined) {
  return (
    profile?.installationAuthority === true &&
    profile.personalChat &&
    profile.githubPolicyIsDefault &&
    profile.grants.github &&
    profile.mode === 'interactive'
  );
}

export function seedPersonalGithub(
  owner: string,
  profile: Profile,
  checkout: string,
  actionsAllowed: boolean,
  allowed: readonly string[] = [],
): PersonalGithub {
  const entries = repos.parse(
    profile.githubPolicy?.mode === 'selected'
      ? profile.githubPolicy.repos.filter(
          ({ repo }) => !allowed.length || allowed.includes(repo),
        )
      : [],
  );
  return PersonalGithub.parse({
    owner,
    agent: profile.id,
    revision: 1,
    checkout,
    repos: entries,
    checkoutActionsWrite: actionsAllowed && contributes(entries, checkout),
  });
}

export function checkoutName(config: Config) {
  const app = config.githubApp;
  return app && `${app.owner}/${app.repo}`.toLowerCase();
}

export function personalGithubView(
  saved: PersonalGithub,
  config: Config,
): PersonalGithubView {
  const allowed = config.githubAllowedRepos;
  const repos =
    checkoutName(config) === saved.checkout
      ? saved.repos.filter(
          ({ repo }) => !allowed?.length || allowed.includes(repo),
        )
      : [];
  const actionsWriteAllowed =
    config.sandbox.githubCheckoutActionsWrite === true;
  return {
    revision: saved.revision,
    checkout: saved.checkout,
    repos,
    actionsWriteAllowed,
    checkoutActionsWrite:
      saved.checkoutActionsWrite &&
      actionsWriteAllowed &&
      contributes(repos, saved.checkout),
  };
}

const variants = new WeakMap<Profile, WeakMap<PersonalGithubView, Profile>>();
export function withPersonalGithub(
  profile: Profile,
  saved: PersonalGithubView,
): Profile {
  let byPolicy = variants.get(profile);
  if (!byPolicy) {
    byPolicy = new WeakMap();
    variants.set(profile, byPolicy);
  }
  const cached = byPolicy.get(saved);
  if (cached) return cached;
  const githubPolicy: GithubPolicy = {
    mode: saved.repos.length ? 'selected' : 'none',
    repos: saved.repos,
  };
  const base = profile.githubPolicy ?? emptyGithubPolicy();
  const result: Profile = {
    ...profile,
    githubPolicy,
    githubPolicyIsDefault: false,
    personalCheckout: {
      repo: saved.checkout,
      contribute: contributes(saved.repos, saved.checkout),
      actionsWrite: saved.checkoutActionsWrite,
      ...(!isGithubPolicyWithin(githubPolicy, base)
        ? { workerPolicy: narrowGithubPolicy(base, githubPolicy) }
        : {}),
    },
  };
  byPolicy.set(saved, result);
  return result;
}
