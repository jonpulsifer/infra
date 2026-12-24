import { useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { api } from '../mate/lib/api.ts';

type Plan = { owner: string; recipient: string; names: string[] };
export async function reviewTransfers(
  owner: string,
  client = api,
): Promise<Plan> {
  const { signedInAs, items } = await client.transferInventory();
  if (!signedInAs || signedInAs === owner)
    throw new Error('Select a site owned by another login.');
  const names = items
    .filter((item) => item.owner === owner)
    .map((item) => item.name)
    .sort();
  if (!names.length) throw new Error('No matching sites. Refresh the page.');
  return { owner, recipient: signedInAs, names };
}
export async function runTransfers(
  { owner, recipient, names }: Plan,
  progress: (name: string) => void,
  client = api,
) {
  for (const name of names) {
    const before = await client.siteGrants(name);
    const retainsAccess = (grants: typeof before) =>
      grants.items.some(
        (g) =>
          g.subject === owner && (g.role === 'editor' || g.role === 'admin'),
      );
    if (before.owner !== owner || !retainsAccess(before))
      throw new Error(
        `${name}: ownership changed or the previous owner has no explicit editing grant.`,
      );
    await client.transferSiteOwner(name, recipient, owner);
    const after = await client.siteGrants(name);
    if (after.owner !== recipient || !retainsAccess(after))
      throw new Error(
        `${name}: could not verify ownership and editing access.`,
      );
    progress(name);
  }
}
export function BulkOwner({ owner }: { owner: string }) {
  const [plan, setPlan] = useState<Plan>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function handle() {
    setBusy(true);
    setMessage('');
    let done = 0;
    try {
      if (!plan) {
        setPlan(await reviewTransfers(owner));
        return;
      }
      await runTransfers(plan, () => {
        done++;
        setMessage(`Verified ${done} of ${plan.names.length}.`);
      });
      setMessage(
        `Transferred and verified ${done} sites. Reload to see the updated owners.`,
      );
      setPlan(undefined);
    } catch (error) {
      setMessage(
        `Stopped after ${done} verified transfers. ${error instanceof Error ? error.message : 'Check ownership before retrying.'}`,
      );
      setPlan(undefined);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="my-3 rounded-lg border p-4 text-sm">
      <summary className="cursor-pointer font-medium">
        Bulk ownership transfer
      </summary>
      <div className="mt-3 grid gap-3">
        <p>
          Take ownership of sites belonging to {owner}. Existing grants and
          visibility stay unchanged. Private viewing invitations reset.
        </p>
        {plan && (
          <>
            <p>
              Transfer to <strong>{plan.recipient}</strong>:
            </p>
            <ul className="max-h-56 overflow-auto font-mono">
              {plan.names.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </>
        )}
        <div className="flex gap-2">
          <Button disabled={busy} onClick={() => void handle()}>
            {plan
              ? `Transfer ${plan.names.length} sites to me`
              : 'Review sites'}
          </Button>
          {plan && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setPlan(undefined)}
            >
              Cancel
            </Button>
          )}
        </div>
        <span role="status">{message}</span>
      </div>
    </details>
  );
}
