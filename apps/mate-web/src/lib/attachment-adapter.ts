import {
  type AttachmentAdapter,
  type CompleteAttachment,
  generateId,
} from '@assistant-ui/react';
import { ACCEPT, contentRefusal, mediaType, refusal } from './attachments.ts';
import type { Attachment } from './types.ts';

/**
 * Text files only, each read whole when it is added so a refusal shows before
 * the message is sent. The composer reports a thrown refusal as an
 * `attachmentAddError`.
 */
export const textAttachments: AttachmentAdapter = {
  accept: ACCEPT,
  async add({ file }) {
    const reason = refusal(file);
    if (reason) throw new Error(reason);
    const text = await file.text();
    const unreadable = contentRefusal(file.name, text);
    if (unreadable) throw new Error(unreadable);
    return {
      id: generateId(),
      type: 'document',
      name: file.name,
      contentType: mediaType(file),
      file,
      content: [{ type: 'text', text }],
      status: { type: 'requires-action', reason: 'composer-send' },
    };
  },
  async send(attachment): Promise<CompleteAttachment> {
    const content = attachment.content ?? [
      { type: 'text', text: await attachment.file.text() },
    ];
    return { ...attachment, content, status: { type: 'complete' } };
  },
  async remove() {},
};

/** The contract's attachment for each one the composer sent. */
export function toAttachments(
  sent: readonly CompleteAttachment[] | undefined,
): Attachment[] {
  return (sent ?? []).map((attachment) => ({
    name: attachment.name,
    type: attachment.contentType ?? 'text/plain',
    text: attachment.content
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join(''),
  }));
}
