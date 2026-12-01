export const MAX_ATTACHMENTS = 4;
export const MAX_ATTACHMENT_BYTES = 256 * 1024;

const TEXT_TYPES = new Set([
  'application/json',
  'application/ld+json',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'application/x-toml',
  'application/javascript',
  'application/typescript',
  'application/x-sh',
  'application/x-shellscript',
  'application/sql',
  'application/graphql',
  'image/svg+xml',
]);

const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'log',
  'json',
  'jsonl',
  'yaml',
  'yml',
  'toml',
  'ini',
  'conf',
  'cfg',
  'env',
  'xml',
  'html',
  'css',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'py',
  'go',
  'rs',
  'rb',
  'java',
  'kt',
  'c',
  'h',
  'cpp',
  'hpp',
  'cs',
  'swift',
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
  'sql',
  'nix',
  'tf',
  'hcl',
  'lua',
  'diff',
  'patch',
  'svg',
  'dockerfile',
]);

/** The `accept` attribute for the file picker. */
export const ACCEPT = [
  'text/*',
  ...TEXT_TYPES,
  ...[...TEXT_EXTENSIONS].map((ext) => `.${ext}`),
].join(',');

const extension = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? name.toLowerCase() : name.slice(dot + 1).toLowerCase();
};

export function looksLikeText(file: { name: string; type: string }): boolean {
  const type = file.type.toLowerCase().split(';')[0]?.trim() ?? '';
  if (type.startsWith('text/') || TEXT_TYPES.has(type)) return true;
  if (type && type !== 'application/octet-stream') return false;
  return TEXT_EXTENSIONS.has(extension(file.name));
}

/** Why a file cannot be attached, or null when it can. */
export function refusal(file: {
  name: string;
  type: string;
  size: number;
}): string | null {
  if (!looksLikeText(file)) {
    return `${file.name} is not a text file; only text files can be attached.`;
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return `${file.name} is larger than 256 KiB.`;
  }
  return null;
}

/** Why the contents read from a file are not text, or null when they are. */
export function contentRefusal(name: string, text: string): string | null {
  if (text.includes('\u0000') || text.includes('�')) {
    return `${name} does not read as UTF-8 text.`;
  }
  return null;
}

export function countRefusal(count: number): string | null {
  return count > MAX_ATTACHMENTS
    ? `Attach at most ${MAX_ATTACHMENTS} files to one message.`
    : null;
}

/** The media type sent with an attachment: the browser's, else text/plain. */
export const mediaType = (file: { type: string }): string =>
  file.type && file.type !== 'application/octet-stream'
    ? file.type
    : 'text/plain';
