export const MONACO_VERSION = '0.58.0';

export const MONACO_BASE = `/vendor/monaco/${MONACO_VERSION}/vs`;

export function monacoLoaderBase(origin: string): string {
  return new URL(MONACO_BASE, origin).href;
}
