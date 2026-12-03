const CONNECTION_CODES = new Set([
  'ERR_POSTGRES_CONNECTION_CLOSED',
  'ERR_POSTGRES_CONNECTION_REFUSED',
  'ERR_POSTGRES_CONNECTION_TIMEOUT',
  'ERR_POSTGRES_EXPECTED_REQUEST',
  'ERR_POSTGRES_IDLE_TIMEOUT',
  'ERR_POSTGRES_LIFETIME_TIMEOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
]);

const RETRYABLE_STATES = new Set([
  '40001',
  '40P01',
  '53300',
  '57P01',
  '57P02',
  '57P03',
]);

const ATTEMPTS = 4;
const BACKOFF_MS = [100, 300, 900];
export const RETRY_WINDOW_MS = 2_000;

export function isTransient(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, errno } = error as { code?: unknown; errno?: unknown };
  if (typeof code === 'string' && CONNECTION_CODES.has(code)) return true;
  if (typeof errno !== 'string') return false;
  return errno.startsWith('08') || RETRYABLE_STATES.has(errno);
}

export async function retrying<T>(operation: () => Promise<T>): Promise<T> {
  const deadline = performance.now() + RETRY_WINDOW_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const pause = BACKOFF_MS[attempt - 1] ?? BACKOFF_MS.at(-1)!;
      if (
        attempt >= ATTEMPTS ||
        !isTransient(error) ||
        performance.now() + pause > deadline
      ) {
        throw error;
      }
      await Bun.sleep(pause);
    }
  }
}
