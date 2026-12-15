import { isIP } from 'node:net';

export function publicEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      value.startsWith('https://') &&
      !/[?#@\\\s]/.test(value) &&
      !url.username &&
      !url.password &&
      !url.port &&
      !isIP(url.hostname) &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
        url.hostname,
      ) &&
      !/\.(local|internal|localhost|arpa|svc|lan|home|onion)$/.test(
        url.hostname,
      )
    );
  } catch {
    return false;
  }
}
