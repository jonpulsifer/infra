import {
  type AttachmentAdapter,
  type CompleteAttachment,
  generateId,
} from '@assistant-ui/react';
import {
  ACCEPT,
  contentRefusal,
  looksLikeImage,
  mediaType,
  refusal,
} from './attachments.ts';
import type { Attachment, UploadImage } from './types.ts';

function imageUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The image could not be read.'));
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('The image could not be read.'));
    reader.readAsDataURL(file);
  });
}

export const chatAttachments: AttachmentAdapter = {
  accept: ACCEPT,
  async add({ file }) {
    const reason = refusal(file);
    if (reason) throw new Error(reason);
    if (looksLikeImage(file.type))
      return {
        id: generateId(),
        type: 'image',
        name: file.name,
        contentType: file.type,
        file,
        content: [{ type: 'image', image: await imageUrl(file) }],
        status: { type: 'requires-action', reason: 'composer-send' },
      };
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

export function toAttachments(
  sent: readonly CompleteAttachment[] | undefined,
): { attachments: Attachment[]; image?: UploadImage } {
  const attachments: Attachment[] = [];
  let image: UploadImage | undefined;
  for (const attachment of sent ?? []) {
    const part = attachment.content.find((part) => part.type === 'image');
    if (part?.type === 'image') {
      if (image) throw new Error('Attach one image per message.');
      const mimeType = attachment.contentType ?? '';
      const prefix = `data:${mimeType};base64,`;
      if (!looksLikeImage(mimeType) || !part.image.startsWith(prefix))
        throw new Error('The image could not be read.');
      image = {
        name: attachment.name,
        mimeType,
        data: part.image.slice(prefix.length),
      };
    } else {
      attachments.push({
        name: attachment.name,
        type: attachment.contentType ?? 'text/plain',
        text: attachment.content
          .map((part) => (part.type === 'text' ? part.text : ''))
          .join(''),
      });
    }
  }
  return { attachments, image };
}
