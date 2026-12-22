import { ApiError } from './api.ts';
export function reconnectDelay(error: unknown, attempt: number) {
  if (
    !(error instanceof ApiError) ||
    ![0, 502, 503, 504].includes(error.status)
  )
    return null;
  return [1000, 2000, 4000, 8000][attempt] ?? null;
}
