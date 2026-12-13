import { basename } from 'node:path';
import type { ToolRegistration } from '@earendil-works/pi-durable';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import { Type } from 'typebox';
import {
  IMAGE_MAX_BYTES,
  imageBytes,
  UploadImage,
  type WebImage,
} from './web-image.ts';

export function attachImageTool(
  env: () => Pick<ExecutionEnv, 'readBinaryFile'> | undefined,
  attach: (image: WebImage) => Promise<void>,
): ToolRegistration {
  return {
    name: 'attach_image',
    description:
      'Render a PNG from the current sandbox inline in this web thread, without publishing a site. Use for screenshots the user asks to see. Maximum 4 MiB.',
    parameters: Type.Object({
      path: Type.String({ minLength: 1, maxLength: 4096 }),
    }),
    replay: 'unsafe',
    execute: async (args, _api, context) => {
      const { path } = args as { path: string };
      const fail = (text: string) => ({
        output: [{ type: 'text' as const, text }],
        isError: true,
      });
      const worker = env();
      if (!worker) return fail('No active web turn.');
      const result = await worker.readBinaryFile(path, context);
      if (!result.ok) return fail('Could not read that file from the worker.');
      if (result.value.byteLength > IMAGE_MAX_BYTES) {
        return fail('Expected a PNG no larger than 4 MiB.');
      }
      const image = UploadImage.safeParse({
        name: basename(path).slice(0, 120),
        mimeType: 'image/png',
        data: Buffer.from(result.value).toString('base64'),
      });
      if (!image.success || !imageBytes(image.data)) {
        return fail('Expected a PNG no larger than 4 MiB.');
      }
      if (context.abortSignal?.aborted || env() !== worker)
        return fail('The web turn is no longer active.');
      await attach(image.data);
      return {
        output: [{ type: 'text', text: 'Image shown inline in this thread.' }],
      };
    },
  };
}
