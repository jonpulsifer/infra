---
name: leetify
requires: [leetify_profile, leetify_matches, leetify_match]
description: >-
  Query Counter-Strike 2 player profiles, Premier and Faceit ranks, Aim/Positioning/Utility
  ratings, mechanics, and recent match details through the Leetify Public CS API.
  Use when asked about CS2 stats, recent matches, performance trends, coaching
  feedback, or banned players in a lobby.
---

# Leetify

Pull Counter-Strike 2 player stats and match breakdowns from the Leetify Public CS API.

## Reach it

- When `leetify_profile`, `leetify_matches`, and `leetify_match` are listed as tools, call them directly.
- From a shell or workstation with 1Password access, read the key from the `homelab` vault (item `i6fdgb3c7mjxvxpgq3gftlysdu`, field `credential`) and pass it in `_leetify_key`. Never echo, print, or log the key:

  ```bash
  curl -sS --max-time 15 \
    -H "_leetify_key: $(op read 'op://homelab/leetify/credential')" \
    "https://api-public.cs-prod.leetify.com/v3/profile?steam64_id=76561197969209908"
  ```

- Unauthenticated requests to `https://api-public.cs-prod.leetify.com` also work, subject to tighter rate limits.
- Inside mate, `MATE_LEETIFY_KEY_FILE` reads the key from Secret `mate-leetify` on each request, and `clusters/offsite/apps/mate/network-policy.yaml` admits egress to `api-public.cs-prod.leetify.com` on 443.

## Name a player

Every player lookup takes any of these and resolves it to a Steam64 ID:

| Given | Example |
| --- | --- |
| Steam64 ID | `76561197969209908` |
| Steam32 account ID | `8944180` |
| Older forms | `STEAM_0:0:4472090`, `[U:1:8944180]` |
| Vanity name | `jawn` |
| Community profile URL | `https://steamcommunity.com/profiles/76561197969209908`, `https://steamcommunity.com/id/jawn/` |

`apps/mate/src/steamid.ts` converts the numeric forms with no network call. A
vanity name or an `/id/` URL is read from
`https://steamcommunity.com/id/<name>/?xml=1`, which the mate network policy
admits on 443. A Leetify user ID is a UUID and goes to Leetify as `id`.

## Endpoints

| Question | Endpoint | Parameters |
| --- | --- | --- |
| Overall ranks, ratings, mechanics, recent matches | `GET /v3/profile` | `steam64_id` or `id` |
| Match history list | `GET /v3/profile/matches` | `steam64_id` or `id` |
| Single match scoreboard and per-player stats | `GET /v2/matches/{gameId}` | `gameId` |
| Match by platform ID (e.g. `faceit`, `matchmaking`) | `GET /v2/matches/{dataSource}/{dataSourceId}` | `dataSource`, `dataSourceId` |
| Validate API key | `GET /api-key/validate` | `_leetify_key` or `Authorization: Bearer <key>` |

## Coaching notes

- Lead with the takeaway, then back it with exact numbers (`rating.aim`, `rating.positioning`, `rating.utility`, `preaim` in degrees, time-to-damage in ms, `counter_strafing_good_shots_ratio`, `trade_kills_success_percentage`, `utility_on_death_avg`).
- A `404` means the player or match is missing or the player's Leetify privacy setting hides public data. Say so plainly.
- In `v2/matches`, `reaction_time` is in seconds (multiply by `1000` for ms) and ratios such as `accuracy_head` and `counter_strafing_shots_good_ratio` are `0..1` decimals, whereas `v3/profile` returns `reaction_time_ms` in milliseconds and percentages on a `0..100` scale.
