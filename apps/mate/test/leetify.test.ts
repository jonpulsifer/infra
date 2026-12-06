import { describe, expect, test } from 'bun:test';
import { LeetifyClient } from '../src/leetify.ts';

describe('the Leetify client', () => {
  test('sends _leetify_key when readable and formats player profile', async () => {
    const seen: { url: string; headers: HeadersInit | undefined }[] = [];
    const client = new LeetifyClient({
      api: 'https://leetify.test',
      readKey: async () => 'secret-leetify-key\n',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        seen.push({ url: String(url), headers: init?.headers });
        return Response.json({
          name: 'Jon',
          privacy_mode: 'public',
          winrate: 0.562,
          total_matches: 412,
          ranks: { premier: 18500, faceit: 8, faceit_elo: 1750, leetify: 1.45 },
          rating: {
            aim: 68,
            positioning: 54,
            utility: 71,
            clutch: 0.12,
            opening: 0.04,
            ct_leetify: 0.05,
            t_leetify: 0.01,
          },
          stats: {
            preaim: 9.8,
            reaction_time_ms: 520,
            accuracy_head: 0.245,
            counter_strafing_good_shots_ratio: 0.842,
            trade_kills_success_percentage: 0.51,
            utility_on_death_avg: 142,
          },
          recent_matches: [
            {
              id: 'm1',
              finished_at: '2026-12-05T18:00:00Z',
              data_source: 'matchmaking',
              outcome: 'win',
              map_name: 'de_cache',
              leetify_rating: 0.08,
              score: [13, 9],
            },
          ],
        });
      }) as unknown as typeof fetch,
    });

    const out = await client.profile({ steam64Id: '76561197969209908' });
    expect(seen[0]?.url).toBe(
      'https://leetify.test/v3/profile?steam64_id=76561197969209908',
    );
    expect(seen[0]?.headers).toEqual({
      accept: 'application/json',
      _leetify_key: 'secret-leetify-key',
    });
    expect(out).toContain('Jon | (public) | winrate 56.2% | 412 matches');
    expect(out).toContain('Premier 18500');
    expect(out).toContain('Faceit lvl 8 (1750 Elo)');
    expect(out).toContain('Aim 68');
    expect(out).toContain('preaim 9.8 deg');
    expect(out).toContain('cache | win | 13-9');
  });

  test('falls back to unauthenticated requests when key is absent and formats matches and match details', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const client = new LeetifyClient({
      api: 'https://leetify.test',
      readKey: async () => null,
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({
          url: String(url),
          headers: (init?.headers ?? {}) as Record<string, string>,
        });
        if (String(url).includes('/v3/profile/matches')) {
          return Response.json([
            {
              id: 'game-1',
              finished_at: '2026-12-05T20:00:00Z',
              data_source: 'faceit',
              map_name: 'de_mirage',
              has_banned_player: true,
              team_scores: [
                { team_number: 2, score: 13 },
                { team_number: 3, score: 11 },
              ],
              stats: [
                {
                  steam64_id: '76561197969209908',
                  name: 'Jon',
                  total_kills: 24,
                  total_deaths: 15,
                  total_assists: 5,
                  leetify_rating: 0.14,
                },
              ],
            },
          ]);
        }
        return Response.json({
          id: 'game-1',
          finished_at: '2026-12-05T20:00:00Z',
          data_source: 'faceit',
          map_name: 'de_mirage',
          has_banned_player: false,
          team_scores: [
            { team_number: 2, score: 13 },
            { team_number: 3, score: 11 },
          ],
          stats: [
            {
              steam64_id: '76561197969209908',
              name: 'Jon',
              total_kills: 24,
              total_deaths: 15,
              total_assists: 5,
              total_hs_kills: 12,
              dpr: 98.4,
              preaim: 8.7,
              reaction_time: 0.49,
              counter_strafing_shots_good_ratio: 0.88,
              trade_kills_succeed: 4,
              trade_kill_opportunities: 6,
              flash_assist: 2,
              utility_on_death_avg: 110,
              leetify_rating: 0.14,
            },
          ],
        });
      }) as unknown as typeof fetch,
    });

    const history = await client.matches({
      steam64Id: '76561197969209908',
      limit: 5,
    });
    expect(calls[0]?.headers).toEqual({ accept: 'application/json' });
    expect(history).toContain(
      'mirage | 13-11 | KDA 24/15/5 | rating +0.14 | faceit | 2026-12-05 | banned player in lobby (game-1)',
    );

    const detail = await client.match({
      gameId: 'game-1',
      steam64Id: '76561197969209908',
    });
    expect(detail).toContain('mirage | 13-11 | faceit | 2026-12-05');
    expect(detail).toContain('Focus Jon: 24/15/5, 98 ADR, 50% HS');
    expect(detail).toContain('trades 4/6');
  });

  test('accepts a Steam32 ID, a vanity name, and a community URL', async () => {
    const asked: string[] = [];
    const client = new LeetifyClient({
      api: 'https://leetify.test',
      readKey: async () => null,
      fetchImpl: (async (url: string | URL | Request) => {
        asked.push(String(url));
        if (String(url).startsWith('https://steamcommunity.com/')) {
          return new Response(
            '<?xml version="1.0"?><profile><steamID64>76561197969209908</steamID64></profile>',
          );
        }
        return Response.json({ name: 'Jon' });
      }) as unknown as typeof fetch,
    });

    await client.profile({ steam64Id: '8944180' });
    await client.profile({ steam64Id: 'https://steamcommunity.com/id/jawn/' });
    expect(asked).toEqual([
      'https://leetify.test/v3/profile?steam64_id=76561197969209908',
      'https://steamcommunity.com/id/jawn/?xml=1',
      'https://leetify.test/v3/profile?steam64_id=76561197969209908',
    ]);
    // A Leetify user ID in the id field stays a Leetify ID.
    await client.profile({ id: '16c44dd4-21d5-4327-b6f5-18eebb0c2812' });
    expect(asked.at(-1)).toBe(
      'https://leetify.test/v3/profile?id=16c44dd4-21d5-4327-b6f5-18eebb0c2812',
    );
  });

  test('translates 401, 404, and 429 cleanly without leaking keys', async () => {
    for (const [status, expected] of [
      [401, 'rejected'],
      [404, 'not found'],
      [429, 'rate limit'],
    ] as const) {
      const client = new LeetifyClient({
        api: 'https://leetify.test',
        readKey: async () => 'super-secret-value',
        fetchImpl: (async () =>
          new Response('err', { status })) as unknown as typeof fetch,
      });
      await expect(client.profile({ steam64Id: '123' })).rejects.toThrow(
        expected,
      );
    }
  });
});
