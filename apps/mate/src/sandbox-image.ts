import { type Log, plain } from './log.ts';

export type SandboxImage = () => Promise<string>;

export function fileImage(path: string, log: Log): SandboxImage {
  let last: string | null = null;
  return async () => {
    try {
      const image = (await Bun.file(path).text()).trim();
      if (!image) throw new Error('the file is empty');
      if (image !== last) log.info('sandbox image', { image });
      last = image;
      return image;
    } catch (error) {
      if (last === null) {
        throw new Error(`no sandbox image in ${path}: ${plain(error)}`);
      }
      log.warn('could not read the sandbox image; keeping the last one', {
        file: path,
        image: last,
        error: plain(error),
      });
      return last;
    }
  };
}
