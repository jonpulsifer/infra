import type { Principal } from '../commands/types.ts';

const KEY = 'kthx.member-view';
export const VIEWS = '/api/mate/impersonations';
export interface MemberView {
  id: string;
  target: string;
  expiresAt: number;
}

export function parseView(input: unknown): MemberView | null {
  if (!input || typeof input !== 'object') return null;
  const { id, target, expiresAt } = input as Partial<MemberView>;
  if (
    typeof id !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      id,
    ) ||
    typeof target !== 'string' ||
    !/^[a-z][a-z0-9-]{0,30}$/.test(target) ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt)
  )
    return null;
  return { id, target, expiresAt };
}

export function storedView(raw: string | null): MemberView | null {
  if (raw === null) return null;
  try {
    const view = parseView(JSON.parse(raw));
    if (view) return view;
  } catch {}
  return { id: 'unavailable', target: '', expiresAt: 0 };
}

function currentView(): MemberView | null {
  try {
    return storedView(sessionStorage.getItem(KEY));
  } catch {
    return null;
  }
}

export const memberView = currentView();

export function consolePath(path: string, view = memberView) {
  return view ? `/member-view/${view.id}${path}` : path;
}

export function matchesMember(view: MemberView, principal: Principal | null) {
  return (
    principal?.kind === 'human' &&
    principal.role === 'member' &&
    principal.personId === view.target &&
    principal.id === view.target
  );
}

function reload(path: string) {
  history.replaceState(null, '', `/#${path}`);
  location.reload();
}

export async function impersonate(target: string) {
  if (memberView) throw new Error('Stop impersonating first.');
  const response = await fetch(VIEWS, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target }),
    redirect: 'error',
  });
  const view = response.ok && parseView(await response.json());
  if (!view || view.target !== target)
    throw new Error('This member is unavailable. Refresh and try again.');
  sessionStorage.setItem(KEY, JSON.stringify(view));
  reload('/mate');
}

export async function stopImpersonating() {
  if (!memberView) return;
  if (!memberView.target) {
    sessionStorage.removeItem(KEY);
    return reload('/settings/identity');
  }
  const response = await fetch(VIEWS, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: memberView.id }),
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  if (
    response?.status !== 204 &&
    Date.now() < memberView.expiresAt &&
    !window.confirm(
      'Could not confirm revocation. Leave this view anyway? It expires automatically and still requires your sign-in.',
    )
  )
    return;
  sessionStorage.removeItem(KEY);
  reload('/settings/identity');
}
