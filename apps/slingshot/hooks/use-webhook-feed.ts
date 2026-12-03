'use client';

import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import {
  clearHistoryAction,
  pollFeedAction,
  readFeedAction,
} from '@/lib/actions';
import type { Webhook } from '@/lib/types';
import {
  clearCachedWebhooks,
  getCachedWebhooksEntry,
  setCachedWebhooks,
} from '@/lib/webhook-cache';

const POLL_INTERVAL_MS = 2000;

export interface WebhookFeed {
  webhooks: Webhook[];
  selected: Webhook | null;
  select: (webhook: Webhook) => void;
  clear: () => Promise<void>;
  refresh: () => void;
  isLoading: boolean;
  isConnected: boolean;
  isStale: boolean;
}

export function useWebhookFeed(projectSlug: string): WebhookFeed {
  const searchParams = useSearchParams();
  const selectedIdFromQuery = searchParams.get('webhook');

  const [webhooks, setWebhooks] = useState<Webhook[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isStale, setIsStale] = useState(false);

  const headIdRef = useRef<string | null>(null);

  const applyList = useCallback((next: Webhook[]) => {
    setWebhooks(next);
    setSelectedId((current) => {
      if (next.length === 0) {
        return null;
      }
      if (current === null) {
        return next[0].id;
      }
      if (current === headIdRef.current && next[0].id !== current) {
        return next[0].id;
      }
      return next.some((w) => w.id === current) ? current : next[0].id;
    });
    headIdRef.current = next[0]?.id ?? null;
  }, []);

  useEffect(() => {
    let cancelled = false;

    setWebhooks([]);
    setSelectedId(null);
    headIdRef.current = null;
    setIsStale(false);

    const cached = getCachedWebhooksEntry(projectSlug);
    if (cached && cached.webhooks.length > 0) {
      applyList(cached.webhooks);
      setIsStale(cached.stale);
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }

    const needsFetch = !cached || cached.stale;
    if (!needsFetch) {
      return () => {
        cancelled = true;
      };
    }

    readFeedAction(projectSlug)
      .then((result) => {
        if (cancelled) {
          return;
        }
        applyList(result.webhooks);
        setCachedWebhooks(
          projectSlug,
          result.webhooks,
          result.etag ?? undefined,
          result.maxSize,
        );
        setIsStale(false);
      })
      .catch((error) => {
        console.error('[feed] initial read failed:', error);
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [projectSlug, applyList]);

  const {
    data: poll,
    mutate,
    error,
  } = useSWR(
    ['webhook-feed', projectSlug],
    () =>
      pollFeedAction(projectSlug, getCachedWebhooksEntry(projectSlug)?.etag),
    {
      refreshInterval: POLL_INTERVAL_MS,
      revalidateOnFocus: true,
      dedupingInterval: 1000,
      fallbackData: { changed: false as const },
    },
  );

  useEffect(() => {
    if (!poll?.changed) {
      return;
    }
    applyList(poll.webhooks);
    setCachedWebhooks(
      projectSlug,
      poll.webhooks,
      poll.etag ?? undefined,
      poll.maxSize,
    );
    setIsStale(false);
    setIsLoading(false);
  }, [poll, projectSlug, applyList]);

  useEffect(() => {
    if (!selectedIdFromQuery) {
      return;
    }
    if (webhooks.some((w) => w.id === selectedIdFromQuery)) {
      setSelectedId(selectedIdFromQuery);
    }
  }, [selectedIdFromQuery, webhooks]);

  const select = useCallback(
    (webhook: Webhook) => {
      setSelectedId(webhook.id);
      headIdRef.current = null;
      writeSelectionToUrl(projectSlug, webhook.id);
    },
    [projectSlug],
  );

  const clear = useCallback(async () => {
    await clearHistoryAction(projectSlug);
    clearCachedWebhooks(projectSlug);
    setWebhooks([]);
    setSelectedId(null);
    headIdRef.current = null;
    await mutate();
  }, [projectSlug, mutate]);

  const refresh = useCallback(() => {
    void mutate();
  }, [mutate]);

  const selected = selectedId
    ? (webhooks.find((w) => w.id === selectedId) ?? null)
    : null;

  return {
    webhooks,
    selected,
    select,
    clear,
    refresh,
    isLoading,
    isConnected: !error,
    isStale,
  };
}

function writeSelectionToUrl(projectSlug: string, webhookId: string) {
  if (typeof window === 'undefined') {
    return;
  }
  if (window.location.pathname !== `/${projectSlug}`) {
    return;
  }
  const params = new URLSearchParams(window.location.search);
  params.set('webhook', webhookId);
  window.history.replaceState(
    null,
    '',
    `${window.location.pathname}?${params.toString()}`,
  );
}
