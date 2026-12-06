import type { LeetifyConfig } from './config.ts';
import { isLeetifyId, resolveSteam64 } from './steamid.ts';

export const LEETIFY_API_DEFAULT = 'https://api-public.cs-prod.leetify.com';
export const LEETIFY_PROFILE_TOOL = 'leetify_profile';
export const LEETIFY_MATCHES_TOOL = 'leetify_matches';
export const LEETIFY_MATCH_TOOL = 'leetify_match';

const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_MATCH_LIMIT = 5;
const MAX_MATCH_LIMIT = 10;

export interface LeetifyClientOptions {
  readonly api?: string;
  readonly readKey: () => Promise<string | null>;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

interface ProfileResponse {
  privacy_mode?: string;
  winrate?: number;
  total_matches?: number;
  name?: string;
  steam64_id?: string;
  id?: string | null;
  bans?: {
    platform?: string;
    platform_nickname?: string;
    banned_since?: string;
  }[];
  ranks?: {
    leetify?: number | null;
    premier?: number | null;
    faceit?: number | null;
    faceit_elo?: number | null;
    wingman?: number | null;
    renown?: number | null;
    competitive?: { map_name?: string; rank?: number }[];
  };
  rating?: {
    aim?: number;
    positioning?: number;
    utility?: number;
    clutch?: number;
    opening?: number;
    ct_leetify?: number;
    t_leetify?: number;
  };
  stats?: {
    preaim?: number;
    reaction_time_ms?: number;
    accuracy_head?: number;
    accuracy_enemy_spotted?: number;
    counter_strafing_good_shots_ratio?: number;
    trade_kills_success_percentage?: number;
    traded_deaths_success_percentage?: number;
    flashbang_leading_to_kill?: number;
    utility_on_death_avg?: number;
    spray_accuracy?: number;
  };
  recent_matches?: RecentMatch[];
}

interface RecentMatch {
  id?: string;
  finished_at?: string;
  data_source?: string;
  outcome?: string;
  map_name?: string;
  leetify_rating?: number;
  score?: number[];
}

interface MatchPlayerStats {
  steam64_id?: string;
  name?: string;
  initial_team_number?: number;
  total_kills?: number;
  total_deaths?: number;
  total_assists?: number;
  kd_ratio?: number;
  dpr?: number;
  total_damage?: number;
  total_hs_kills?: number;
  preaim?: number;
  reaction_time?: number;
  accuracy_head?: number;
  counter_strafing_shots_good_ratio?: number;
  trade_kills_succeed?: number;
  trade_kill_opportunities?: number;
  flash_assist?: number;
  utility_on_death_avg?: number;
  leetify_rating?: number;
}

interface MatchDetails {
  id?: string;
  finished_at?: string;
  data_source?: string;
  map_name?: string;
  has_banned_player?: boolean;
  outcome?: string;
  score?: number[];
  leetify_rating?: number;
  team_scores?: { team_number?: number; score?: number }[];
  stats?: MatchPlayerStats[];
}

function pct(value: number | undefined | null): string | null {
  if (typeof value !== 'number' || Number.isNaN(value)) return null;
  const scaled = value <= 1 ? value * 100 : value;
  return `${scaled.toFixed(1)}%`;
}

function signed(value: number | undefined | null): string | null {
  if (typeof value !== 'number' || Number.isNaN(value)) return null;
  const fixed = value.toFixed(2);
  return value >= 0 ? `+${fixed}` : fixed;
}

function cleanMap(map: string | undefined): string {
  if (!map) return 'unknown map';
  return map.replace(/^de_/, '');
}

function shortDate(iso: string | undefined): string {
  if (!iso) return 'unknown date';
  return iso.slice(0, 10);
}

/** A resolved player: one Steam64 ID, or a Leetify user ID. */
export interface LeetifyPlayer {
  readonly steam64Id?: string;
  readonly id?: string;
}

function profileQuery(player: LeetifyPlayer): string {
  const params = new URLSearchParams();
  if (player.steam64Id) params.set('steam64_id', player.steam64Id);
  if (player.id) params.set('id', player.id);
  const query = params.toString();
  if (!query)
    throw new Error(
      'Provide a Steam ID, vanity name, profile URL, or Leetify ID.',
    );
  return query;
}

function formatRanks(ranks: ProfileResponse['ranks']): string | null {
  if (!ranks) return null;
  const bits = [
    ranks.premier != null ? `Premier ${ranks.premier}` : null,
    ranks.faceit != null
      ? `Faceit lvl ${ranks.faceit}${ranks.faceit_elo != null ? ` (${ranks.faceit_elo} Elo)` : ''}`
      : null,
    ranks.leetify != null ? `Leetify ${signed(ranks.leetify)}` : null,
    ranks.wingman != null ? `Wingman ${ranks.wingman}` : null,
    ranks.renown != null ? `Renown ${ranks.renown}` : null,
  ].filter(Boolean);
  return bits.length > 0 ? `Ranks: ${bits.join(', ')}` : null;
}

function formatRatings(rating: ProfileResponse['rating']): string | null {
  if (!rating) return null;
  const bits = [
    rating.aim != null ? `Aim ${rating.aim.toFixed(0)}` : null,
    rating.positioning != null
      ? `Positioning ${rating.positioning.toFixed(0)}`
      : null,
    rating.utility != null ? `Utility ${rating.utility.toFixed(0)}` : null,
    rating.clutch != null ? `Clutch ${signed(rating.clutch)}` : null,
    rating.opening != null ? `Opening ${signed(rating.opening)}` : null,
    rating.ct_leetify != null ? `CT ${signed(rating.ct_leetify)}` : null,
    rating.t_leetify != null ? `T ${signed(rating.t_leetify)}` : null,
  ].filter(Boolean);
  return bits.length > 0 ? `Ratings: ${bits.join(', ')}` : null;
}

function formatStats(stats: ProfileResponse['stats']): string | null {
  if (!stats) return null;
  const bits = [
    stats.preaim != null ? `preaim ${stats.preaim.toFixed(1)} deg` : null,
    stats.reaction_time_ms != null
      ? `TTD ${Math.round(stats.reaction_time_ms)} ms`
      : null,
    pct(stats.accuracy_head) ? `HS accuracy ${pct(stats.accuracy_head)}` : null,
    pct(stats.counter_strafing_good_shots_ratio)
      ? `counter-strafe ${pct(stats.counter_strafing_good_shots_ratio)}`
      : null,
    pct(stats.trade_kills_success_percentage)
      ? `trade kills ${pct(stats.trade_kills_success_percentage)}`
      : null,
    stats.utility_on_death_avg != null
      ? `util on death $${Math.round(stats.utility_on_death_avg)}`
      : null,
  ].filter(Boolean);
  return bits.length > 0 ? `Mechanics: ${bits.join(', ')}` : null;
}

function formatRecentMatch(match: RecentMatch): string {
  const score =
    Array.isArray(match.score) && match.score.length === 2
      ? `${match.score[0]}-${match.score[1]}`
      : null;
  const bits = [
    cleanMap(match.map_name),
    match.outcome ?? null,
    score,
    match.leetify_rating != null
      ? `rating ${signed(match.leetify_rating)}`
      : null,
    match.data_source ?? null,
    shortDate(match.finished_at),
  ].filter(Boolean);
  return `- ${bits.join(' | ')}${match.id ? ` (${match.id})` : ''}`;
}

function matchScoreLine(match: MatchDetails): string | null {
  if (Array.isArray(match.score) && match.score.length === 2) {
    return `${match.score[0]}-${match.score[1]}`;
  }
  if (Array.isArray(match.team_scores) && match.team_scores.length >= 2) {
    return match.team_scores.map((team) => `${team.score ?? '?'}`).join('-');
  }
  return null;
}

function playerSummary(player: MatchPlayerStats): string {
  const k = player.total_kills ?? 0;
  const d = player.total_deaths ?? 0;
  const a = player.total_assists ?? 0;
  const hs =
    k > 0 && player.total_hs_kills != null
      ? `${Math.round((player.total_hs_kills / k) * 100)}% HS`
      : pct(player.accuracy_head)
        ? `${pct(player.accuracy_head)} HS`
        : null;
  const bits = [
    `${player.name ?? player.steam64_id ?? 'player'}: ${k}/${d}/${a}`,
    player.dpr != null ? `${Math.round(player.dpr)} ADR` : null,
    hs,
    player.preaim != null ? `preaim ${player.preaim.toFixed(1)} deg` : null,
    player.reaction_time != null
      ? `TTD ${Math.round(player.reaction_time * 1_000)} ms`
      : null,
    player.leetify_rating != null
      ? `rating ${signed(player.leetify_rating)}`
      : null,
  ].filter(Boolean);
  return `- ${bits.join(', ')}`;
}

export class LeetifyClient {
  private readonly api: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: LeetifyClientOptions) {
    this.api = (options.api ?? LEETIFY_API_DEFAULT).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  async profile(input: { steam64Id?: string; id?: string }): Promise<string> {
    const query = profileQuery(await this.player(input));
    const data = await this.get<ProfileResponse>(`/v3/profile?${query}`);
    const head = [
      data.name || data.steam64_id || 'Player',
      data.privacy_mode ? `(${data.privacy_mode})` : null,
      pct(data.winrate) ? `winrate ${pct(data.winrate)}` : null,
      data.total_matches != null ? `${data.total_matches} matches` : null,
    ]
      .filter(Boolean)
      .join(' | ');
    const lines = [head];
    const ranks = formatRanks(data.ranks);
    if (ranks) lines.push(ranks);
    const ratings = formatRatings(data.rating);
    if (ratings) lines.push(ratings);
    const stats = formatStats(data.stats);
    if (stats) lines.push(stats);
    if (data.bans && data.bans.length > 0) {
      lines.push(
        `Bans: ${data.bans.map((b) => `${b.platform ?? 'ban'} (${shortDate(b.banned_since)})`).join(', ')}`,
      );
    }
    const recent = data.recent_matches?.slice(0, 3) ?? [];
    if (recent.length > 0) {
      lines.push('Recent matches:');
      for (const match of recent) lines.push(formatRecentMatch(match));
    }
    return lines.join('\n');
  }

  async matches(input: {
    steam64Id?: string;
    id?: string;
    limit?: number;
  }): Promise<string> {
    const player = await this.player(input);
    const query = profileQuery(player);
    const data = await this.get<MatchDetails[]>(`/v3/profile/matches?${query}`);
    if (!Array.isArray(data) || data.length === 0) {
      return 'No matches found on Leetify.';
    }
    const cap = Math.max(
      1,
      Math.min(MAX_MATCH_LIMIT, input.limit ?? DEFAULT_MATCH_LIMIT),
    );
    const target = player.steam64Id;
    return data
      .slice(0, cap)
      .map((match) => {
        const player = target
          ? match.stats?.find((s) => s.steam64_id === target)
          : undefined;
        const kda = player
          ? `${player.total_kills ?? 0}/${player.total_deaths ?? 0}/${player.total_assists ?? 0}`
          : null;
        const rating = player?.leetify_rating ?? match.leetify_rating;
        const bits = [
          cleanMap(match.map_name),
          match.outcome ?? null,
          matchScoreLine(match),
          kda ? `KDA ${kda}` : null,
          rating != null ? `rating ${signed(rating)}` : null,
          match.data_source ?? null,
          shortDate(match.finished_at),
          match.has_banned_player ? 'banned player in lobby' : null,
        ].filter(Boolean);
        return `- ${bits.join(' | ')}${match.id ? ` (${match.id})` : ''}`;
      })
      .join('\n');
  }

  async match(input: {
    gameId?: string;
    dataSource?: string;
    dataSourceId?: string;
    steam64Id?: string;
  }): Promise<string> {
    const steam64Id = input.steam64Id?.trim()
      ? await this.resolve(input.steam64Id)
      : undefined;
    let path: string;
    if (input.gameId?.trim()) {
      path = `/v2/matches/${encodeURIComponent(input.gameId.trim())}`;
    } else if (input.dataSource?.trim() && input.dataSourceId?.trim()) {
      path = `/v2/matches/${encodeURIComponent(input.dataSource.trim())}/${encodeURIComponent(input.dataSourceId.trim())}`;
    } else {
      throw new Error('Provide gameId, or both dataSource and dataSourceId.');
    }
    const data = await this.get<MatchDetails>(path);
    const head = [
      cleanMap(data.map_name),
      matchScoreLine(data),
      data.data_source ?? null,
      shortDate(data.finished_at),
      data.has_banned_player ? 'has banned player' : null,
    ]
      .filter(Boolean)
      .join(' | ');
    const lines = [head || 'Match details'];
    const stats = [...(data.stats ?? [])].sort(
      (a, b) => (b.leetify_rating ?? -99) - (a.leetify_rating ?? -99),
    );
    const target = steam64Id;
    const focused = target
      ? stats.find((s) => s.steam64_id === target)
      : undefined;
    if (focused) {
      lines.push(`Focus ${playerSummary(focused).slice(2)}`);
      const extra = [
        pct(focused.counter_strafing_shots_good_ratio)
          ? `counter-strafe ${pct(focused.counter_strafing_shots_good_ratio)}`
          : null,
        focused.trade_kill_opportunities
          ? `trades ${focused.trade_kills_succeed ?? 0}/${focused.trade_kill_opportunities}`
          : null,
        focused.flash_assist ? `flash assists ${focused.flash_assist}` : null,
        focused.utility_on_death_avg != null
          ? `util on death $${Math.round(focused.utility_on_death_avg)}`
          : null,
      ].filter(Boolean);
      if (extra.length > 0) lines.push(`Details: ${extra.join(', ')}`);
    }
    if (stats.length > 0) {
      lines.push('Scoreboard:');
      for (const player of stats.slice(0, 10)) {
        lines.push(playerSummary(player));
      }
    }
    return lines.join('\n');
  }

  /**
   * The player a request names, whatever shape it arrived in: a Steam64 or
   * Steam32 ID, an older STEAM_0:y:z or [U:1:n], a vanity name, a community
   * profile URL, or a Leetify user ID.
   */
  private async player(input: {
    steam64Id?: string;
    id?: string;
  }): Promise<LeetifyPlayer> {
    const raw = input.steam64Id?.trim();
    if (raw) return { steam64Id: await this.resolve(raw) };
    const id = input.id?.trim();
    if (!id)
      throw new Error(
        'Provide a Steam ID, vanity name, profile URL, or Leetify ID.',
      );
    if (isLeetifyId(id)) return { id };
    return { steam64Id: await this.resolve(id) };
  }

  private resolve(value: string): Promise<string> {
    return resolveSteam64(value, {
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
    });
  }

  private async get<T>(path: string): Promise<T> {
    const key = await this.options
      .readKey()
      .then((value) => value?.trim() || null)
      .catch(() => null);
    const headers: Record<string, string> = { accept: 'application/json' };
    if (key) headers._leetify_key = key;
    const response = await this.fetchImpl(`${this.api}${path}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (response.status === 404) {
      throw new Error(
        'Player or match not found (or profile is private on Leetify).',
      );
    }
    if (response.status === 401) {
      throw new Error('Leetify API key was rejected.');
    }
    if (response.status === 429) {
      throw new Error('Leetify rate limit reached; try again shortly.');
    }
    if (!response.ok) {
      throw new Error(`Leetify returned HTTP ${response.status}.`);
    }
    return (await response.json()) as T;
  }
}

export function createFileLeetifyClient(config: LeetifyConfig): LeetifyClient {
  return new LeetifyClient({
    api: config.api,
    readKey: async () =>
      (
        await Bun.file(config.keyFile)
          .text()
          .catch(() => '')
      ).trim() || null,
  });
}
