import { useEffect, useRef, useState } from 'react';
import type { Principal } from '../../../commands/types.ts';
import { isAdminPrincipal } from '../../role.ts';
import { ErrorState } from '../../ui/error-state.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { AgentsTab, useUnsavedBuilderDraft } from './agents.tsx';
import { AgentSurfaces } from './automations.tsx';
import { ApiError, api } from './lib/api.ts';
import type { Me } from './lib/types.ts';
import { TeamBuilder } from './team-builder.tsx';
import { VoiceEditor } from './voice-editor.tsx';

export function AgentsScreen({
  principal,
  search = '',
  onNavigate,
}: {
  readonly principal: Principal;
  readonly search?: string;
  readonly onNavigate: (path: string) => void;
}) {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void api.me().then(
      (next) => {
        if (active) setMe(next);
      },
      (cause: unknown) => {
        if (!active) return;
        setError(
          cause instanceof ApiError && cause.status === 403
            ? 'You are not on mate’s household list.'
            : cause instanceof Error
              ? cause.message
              : String(cause),
        );
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  const canSchedule = me?.person.admin === true && isAdminPrincipal(principal);
  const query = new URLSearchParams(search);
  const teams = query.get('section') === 'teams';
  const [dirty, setDirty] = useState(false);
  const confirmed = useRef<string | null>(null);
  useEffect(() => {
    if (!dirty) return;
    let here = window.location?.href;
    function protect(event: Event) {
      if (!here || window.location.href === here) return;
      const accepted = confirmed.current === window.location.hash;
      confirmed.current = null;
      if (accepted || window.confirm('Discard unsaved changes?')) {
        here = window.location.href;
        return;
      }
      event.stopImmediatePropagation();
      window.history.replaceState(window.history.state, '', here);
    }
    window.addEventListener('popstate', protect, true);
    window.addEventListener('hashchange', protect, true);
    return () => {
      window.removeEventListener('popstate', protect, true);
      window.removeEventListener('hashchange', protect, true);
      confirmed.current = null;
    };
  }, [dirty]);
  return (
    <Page className="max-w-none">
      {!me?.canManageAgents && (
        <PageHeader
          title="Agents"
          description="Build named specialists and manage their permissions and delegation."
        />
      )}
      {error !== null ? (
        <ErrorState
          title="Agents unavailable"
          message={error}
          onRetry={() => {
            setError(null);
            setAttempt(attempt + 1);
          }}
        />
      ) : !me ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading agents…
        </p>
      ) : me.canManageAgents === true ? (
        <>
          <AgentSurfaces
            current={teams ? 'teams' : 'roster'}
            canSchedule={canSchedule}
            onNavigate={(path) => {
              if (path === (search ? `/agents?${search}` : '/agents')) return;
              if (dirty && !window.confirm('Discard unsaved changes?')) return;
              if (dirty) confirmed.current = `#${path}`;
              onNavigate(path);
            }}
          />
          {teams ? (
            <TeamBuilder onDirtyChange={setDirty} />
          ) : (
            <AgentsTab
              showVoice={me.person.admin === true}
              showDefault={me.person.superAdmin === true}
              key={search}
              onDirtyChange={setDirty}
              openSubagents={query.get('section') === 'subagents'}
              initialAgent={query.get('agent')}
              onSchedule={
                canSchedule
                  ? (agent) =>
                      onNavigate(
                        `/mate/automations/new?agent=${encodeURIComponent(agent)}`,
                      )
                  : undefined
              }
            />
          )}
        </>
      ) : me.person.admin === true ? (
        <VoiceEditor
          layout={(content, _busy, changed) => (
            <VoiceDraft dirty={changed} setDirty={setDirty}>
              {content}
            </VoiceDraft>
          )}
        />
      ) : (
        <ErrorState
          title="Agent management access required"
          message="Only the installation owner and authorized administrators can manage agents."
        />
      )}
    </Page>
  );
}
function VoiceDraft({
  dirty,
  setDirty,
  children,
}: {
  dirty: boolean;
  setDirty: (dirty: boolean) => void;
  children: React.ReactNode;
}) {
  useUnsavedBuilderDraft(dirty, setDirty);
  return children;
}
