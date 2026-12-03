export const PRODUCT_NAME = 'kthx';

export const WORDMARK = 'kthx';

export const WORDMARK_GLYPH = 'k';

export const MACHINE_NAME = 'kthx-engine';

export function pageTitle(page?: string): string {
  return page === undefined ? PRODUCT_NAME : `${page} · ${PRODUCT_NAME}`;
}
