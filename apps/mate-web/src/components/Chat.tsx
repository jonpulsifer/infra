import {
  type AppendMessage,
  AssistantRuntimeProvider,
  MessageNotSentError,
  ThreadPrimitive,
  useExternalStoreRuntime,
} from '@assistant-ui/react';
import { useCallback, useMemo } from 'react';
import { ApiError, api } from '../lib/api.ts';
import { chatAttachments, toAttachments } from '../lib/attachment-adapter.ts';
import { countRefusal } from '../lib/attachments.ts';
import { type Item, items, toThreadMessage } from '../lib/convert.ts';
import { isRunning } from '../lib/events.ts';
import type { Thread } from '../lib/types.ts';
import { useThreadView } from '../lib/useThreadView.ts';
import { Composer } from './Composer.tsx';
import { AssistantMessage, SystemMessage, UserMessage } from './Messages.tsx';

type Props = {
  personName: string;
  thread: Thread | null;
  profile: string | undefined;
  model: string | undefined;
  onCreated: (thread: Thread) => void;
  onTurnEnd: () => void;
  onError: (message: string) => void;
};

const textOf = (message: AppendMessage): string =>
  message.content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n')
    .trim();

const reason = (error: unknown): string =>
  error instanceof ApiError || error instanceof Error
    ? error.message
    : 'The message was not sent.';

export function Chat({
  personName,
  thread,
  profile,
  model,
  onCreated,
  onTurnEnd,
  onError,
}: Props) {
  const slack = thread?.source === 'slack';
  const readOnly = Boolean(thread?.source) && !slack;
  const busy =
    !thread?.source &&
    (thread?.state === 'running' || thread?.state === 'queued');
  const { view, hasEarlier, loadEarlier, awaiting, add } = useThreadView(
    thread?.id ?? null,
    busy,
    onTurnEnd,
    thread?.source,
  );
  const list = useMemo(() => items(view, thread?.id), [view, thread?.id]);

  const onNew = useCallback(
    async (message: AppendMessage) => {
      const text = textOf(message);
      const refused = countRefusal(message.attachments?.length ?? 0);
      if (refused) {
        onError(refused);
        throw new MessageNotSentError(refused);
      }
      if (readOnly) throw new MessageNotSentError('This history is read-only.');
      try {
        const { attachments, image } = toAttachments(message.attachments);
        if (image && slack)
          throw new Error('Images can only be sent to web chats.');
        if (!text && attachments.length === 0 && !image) return;
        const body = {
          text,
          ...(attachments.length ? { attachments } : {}),
          ...(image ? { image } : {}),
        };
        if (!thread) {
          onCreated(
            await api.createThread({
              ...body,
              ...(profile ? { profile } : {}),
              ...(model ? { model } : {}),
            }),
          );
          return;
        }
        if (!slack) awaiting(true);
        const sent = await api.send(thread.id, body);
        if (sent) add(sent);
      } catch (error) {
        awaiting(false);
        onError(reason(error));
        throw new MessageNotSentError(reason(error));
      }
    },
    [
      thread,
      profile,
      model,
      onCreated,
      onError,
      awaiting,
      add,
      slack,
      readOnly,
    ],
  );

  const onCancel = useCallback(async () => {
    if (!thread || thread.source) return;
    try {
      await api.stop(thread.id);
    } catch (error) {
      onError(reason(error));
    }
  }, [thread, onError]);

  const runtime = useExternalStoreRuntime<Item>({
    messages: list,
    convertMessage: toThreadMessage,
    isRunning: isRunning(view),
    isDisabled: readOnly,
    hasEarlier,
    onLoadEarlier: loadEarlier,
    onNew,
    onCancel,
    adapters: { attachments: chatAttachments },
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className="thread">
        <ThreadPrimitive.Viewport className="viewport">
          {hasEarlier && (
            <ThreadPrimitive.LoadEarlier className="load-earlier">
              Load earlier messages
            </ThreadPrimitive.LoadEarlier>
          )}
          <ThreadPrimitive.Empty>
            <div className="empty">
              <span className="mate-mark hero-mark" aria-hidden="true" />
              <h2 className="empty-title">
                Hello{personName && `, ${personName.split(' ')[0]}`}.
              </h2>
              <p className="empty-hint">What would you like to work on?</p>
            </div>
          </ThreadPrimitive.Empty>
          <ThreadPrimitive.Messages
            components={{ UserMessage, AssistantMessage, SystemMessage }}
          />
          <ThreadPrimitive.ViewportFooter className="footer">
            {view.notice && (
              <p className="notice-line" role="status">
                {view.notice}
              </p>
            )}
            {readOnly ? (
              <p className="notice-line">
                This {thread?.source} history is read-only.
              </p>
            ) : (
              <>
                {slack && (
                  <p className="notice-line">
                    Replies are posted to Slack as sent from web chat.
                  </p>
                )}
                {!slack && thread?.state === 'closed' && (
                  <p className="notice-line">
                    Send a message to reopen this thread.
                  </p>
                )}
                <Composer onRefuse={onError} />
              </>
            )}
          </ThreadPrimitive.ViewportFooter>
        </ThreadPrimitive.Viewport>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
