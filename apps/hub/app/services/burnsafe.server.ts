import {
  BURNSAFE_URL,
  type BurnRestriction,
  parseBurnSafe,
  parseCountyMap,
} from '~/lib/burnsafe';

const POLL_INTERVAL = 10 * 60_000;
const TIMEOUT = 10_000;

class BurnSafePoller {
  private stationCounties = parseCountyMap(process.env.BURNSAFE_COUNTIES ?? '');
  private counties = new Map<string, BurnRestriction>();
  private firstTick: Promise<void> | null = null;

  async byStation(): Promise<Map<number, BurnRestriction>> {
    if (this.stationCounties.size === 0) return new Map();
    if (!this.firstTick) {
      this.firstTick = this.tick();
      setInterval(() => {
        this.tick();
      }, POLL_INTERVAL);
    }
    await this.firstTick;
    const byStation = new Map<number, BurnRestriction>();
    for (const [station, county] of this.stationCounties) {
      const restriction = this.counties.get(county);
      if (restriction) byStation.set(station, restriction);
    }
    return byStation;
  }

  private async tick(): Promise<void> {
    try {
      const res = await fetch(BURNSAFE_URL, {
        signal: AbortSignal.timeout(TIMEOUT),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const counties = parseBurnSafe(await res.text());
      if (counties.size === 0) throw new Error('no county rows on the page');
      this.counties = counties;
    } catch (error) {
      console.error('Failed to fetch BurnSafe restrictions:', error);
    }
  }
}

declare global {
  var __burnSafePoller: BurnSafePoller | undefined;
}

export function getBurnRestrictions(): Promise<Map<number, BurnRestriction>> {
  globalThis.__burnSafePoller ??= new BurnSafePoller();
  return globalThis.__burnSafePoller.byStation();
}
