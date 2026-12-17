import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_FILE_BYTES = 128 * 1024;
export const MAX_SKILL_FILES = 64;
const MAX_BUNDLE_BYTES = 1024 * 1024;

export interface SkillFile {
  readonly path: string;
  readonly content: string; // base64; preserves binary resources for sandbox copies
  readonly mode: 0o600 | 0o700;
}

export function validResourcePath(path: string): boolean {
  return (
    path.length <= 240 &&
    path
      .split('/')
      .every(
        (part) =>
          /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(part) && part !== 'node_modules',
      )
  );
}

export async function readSkillFile(root: string, path: string) {
  if (!validResourcePath(path)) throw new Error('invalid skill resource path');
  const file = join(root, path);
  if ((await realpath(file)) !== file || !(await lstat(file)).isFile())
    throw new Error(`not a regular skill file: ${path}`);
  // Nonblocking prevents a replaced FIFO from hanging startup. Never follow a final symlink.
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    const current = await lstat(file);
    if (
      !info.isFile() ||
      !current.isFile() ||
      info.nlink !== 1 ||
      info.dev !== current.dev ||
      info.ino !== current.ino ||
      info.size > MAX_FILE_BYTES ||
      (await realpath(file)) !== file
    )
      throw new Error(`invalid or oversized skill file: ${path}`);
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        size,
        buffer.length - size,
        size,
      );
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > MAX_FILE_BYTES) throw new Error(`oversized skill file: ${path}`);
    return {
      bytes: buffer.subarray(0, size),
      mode: info.mode & 0o111 ? (0o700 as const) : (0o600 as const),
    };
  } finally {
    await handle.close();
  }
}

export async function legacyResourcePaths(
  root: string,
  prefix = '',
  paths: string[] = [],
): Promise<string[]> {
  for (const entry of (
    await readdir(join(root, prefix), { withFileTypes: true })
  ).sort((a, b) => compare(a.name, b.name))) {
    const path = `${prefix}${entry.name}`;
    if (path === 'SKILL.md' || !validResourcePath(path)) continue;
    if (entry.isDirectory()) await legacyResourcePaths(root, `${path}/`, paths);
    else if (entry.isFile()) paths.push(path);
    if (paths.length >= MAX_SKILL_FILES)
      throw new Error('too many skill resources');
  }
  return paths;
}

export async function snapshotResources(
  root: string,
  paths: readonly string[],
  skillBytes: number,
): Promise<SkillFile[]> {
  if (paths.length >= MAX_SKILL_FILES)
    throw new Error('too many skill resources');
  let total = skillBytes;
  const files: SkillFile[] = [];
  for (const path of [...paths].sort(compare)) {
    const { bytes, mode } = await readSkillFile(root, path);
    total += bytes.length;
    if (total > MAX_BUNDLE_BYTES) throw new Error('oversized skill bundle');
    files.push(
      Object.freeze({ path, content: bytes.toString('base64'), mode }),
    );
  }
  return files;
}

export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function decodeSkillText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
