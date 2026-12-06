import { describe, expect, test } from 'bun:test';
import {
  accountIdForSteam64,
  isLeetifyId,
  resolveSteam64,
  resolveSteam64Locally,
  steam64ForAccount,
  vanityOf,
} from '../src/steamid.ts';

const JAWN = '76561197960382336';

describe('Steam IDs', () => {
  test('a Steam64 ID is kept as it is', () => {
    expect(resolveSteam64Locally(JAWN)).toBe(JAWN);
    expect(resolveSteam64Locally(` ${JAWN} `)).toBe(JAWN);
  });

  test('a Steam32 account ID becomes a Steam64 ID, and back', () => {
    expect(resolveSteam64Locally('116608')).toBe(JAWN);
    expect(steam64ForAccount(116608)).toBe(JAWN);
    expect(steam64ForAccount('116608')).toBe(JAWN);
    expect(accountIdForSteam64(JAWN)).toBe('116608');
  });

  test('the older STEAM_0:y:z and [U:1:n] forms become a Steam64 ID', () => {
    expect(resolveSteam64Locally('STEAM_0:0:58304')).toBe(JAWN);
    expect(resolveSteam64Locally('STEAM_0:1:58304')).toBe('76561197960382337');
    expect(resolveSteam64Locally('steam_0:0:58304')).toBe(JAWN);
    expect(resolveSteam64Locally('[U:1:116608]')).toBe(JAWN);
  });

  test('a profile URL gives the ID it names, whatever its shape', () => {
    expect(
      resolveSteam64Locally(`https://steamcommunity.com/profiles/${JAWN}`),
    ).toBe(JAWN);
    expect(
      resolveSteam64Locally(`https://steamcommunity.com/profiles/${JAWN}/`),
    ).toBe(JAWN);
    expect(
      resolveSteam64Locally(`steamcommunity.com/profiles/${JAWN}?xml=1`),
    ).toBe(JAWN);
  });

  test('a vanity name or profile URL names the vanity to look up', () => {
    expect(vanityOf('jawn')).toBe('jawn');
    expect(vanityOf('https://steamcommunity.com/id/jawn/')).toBe('jawn');
    expect(vanityOf('https://steamcommunity.com/id/jawn?xml=1')).toBe('jawn');
    expect(vanityOf('116608')).toBeNull();
    expect(vanityOf(`${JAWN}`)).toBeNull();
    expect(vanityOf('not a name')).toBeNull();
  });

  test('a vanity name is looked up at the Steam Community', async () => {
    const seen: string[] = [];
    const lookup = (body: string, status = 200) =>
      resolveSteam64('https://steamcommunity.com/id/jawn/', {
        fetchImpl: (async (url: string | URL | Request) => {
          seen.push(String(url));
          return new Response(body, { status });
        }) as unknown as typeof fetch,
      });
    const body = `<?xml version="1.0"?><profile><steamID64>${JAWN}</steamID64></profile>`;
    expect(await lookup(body)).toBe(JAWN);
    expect(seen).toEqual(['https://steamcommunity.com/id/jawn/?xml=1']);
    // A bare vanity name takes the same path.
    expect(
      await resolveSteam64('jawn', {
        fetchImpl: (async () => new Response(body)) as unknown as typeof fetch,
      }),
    ).toBe(JAWN);
  });

  test('a missing profile, a failed lookup, and rubbish all say so', async () => {
    const missing = `<?xml version="1.0"?><response><error><![CDATA[The specified profile could not be found.]]></error></response>`;
    const answer = (body: string, status = 200) =>
      resolveSteam64('nosuchplayer', {
        fetchImpl: (async () =>
          new Response(body, { status })) as unknown as typeof fetch,
      });
    await expect(answer(missing)).rejects.toThrow('No Steam profile found');
    await expect(answer('', 500)).rejects.toThrow('HTTP 500');
    await expect(resolveSteam64('')).rejects.toThrow('Provide a Steam ID');
    await expect(resolveSteam64('has spaces')).rejects.toThrow(
      'is not a Steam ID',
    );
    await expect(resolveSteam64('99999999999')).rejects.toThrow(
      'is not a Steam ID',
    );
  });

  test('a Leetify user ID is left to Leetify', () => {
    expect(isLeetifyId('16c44dd4-21d5-4327-b6f5-18eebb0c2812')).toBe(true);
    expect(isLeetifyId(JAWN)).toBe(false);
    expect(isLeetifyId('116608')).toBe(false);
  });
});
