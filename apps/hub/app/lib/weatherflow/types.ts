import type { BurnRestriction } from '~/lib/burnsafe';

export type BarometricTrend = 'rising' | 'falling' | 'steady';

export type StationObservation = {
  timestamp?: number;
  temperature?: number;
  feelsLike?: number;
  humidity?: number;
  pressure?: number;
  barometricTrend?: BarometricTrend;
  windSpeed?: number;
  windLull?: number;
  windGust?: number;
  windDirection?: number;
  uvIndex?: number;
  solarRadiation?: number;
  illuminance?: number;
  rainTotal?: number;
};

export const HISTORY_FIELDS = [
  'temperature',
  'humidity',
  'pressure',
  'windSpeed',
  'windGust',
  'uvIndex',
  'solarRadiation',
  'illuminance',
] as const;

export type HistoryField = (typeof HISTORY_FIELDS)[number];

export type MetricExtremes = {
  min: number;
  minAt: number;
  max: number;
  maxAt: number;
};

export type StationHistory = {
  from: number;
  to: number;
  samples: number;
  extremes: Partial<Record<HistoryField, MetricExtremes>>;
  temperature: Array<[number, number]>;
  rainTotal?: number;
};

export type StationSnapshot = {
  stationId: number;
  name: string;
  observation: StationObservation | null;
  updatedAt: number | null;
  history?: StationHistory;
  error?: string;
  burn?: BurnRestriction;
};

export type WeatherSnapshot = {
  stations: StationSnapshot[];
  configError?: string;
  generatedAt: number;
  buildId: string;
};

export type WeatherDeviceType = 'ST' | 'AR' | 'SK';

export type StationsResponse = {
  stations?: Array<{
    station_id: number;
    name?: string;
    public_name?: string;
    devices?: Array<{
      device_id: number;
      device_type?: string;
    }>;
  }>;
};

export type DeviceObsResponse = {
  type?: string;
  obs?: Array<Array<number | null>>;
};

export type StationObsResponse = {
  obs?: Array<{
    timestamp?: number;
    air_temperature?: number;
    feels_like?: number;
    relative_humidity?: number;
    station_pressure?: number;
    barometric_pressure?: number;
    wind_avg?: number;
    wind_lull?: number;
    wind_gust?: number;
    wind_direction?: number;
    uv?: number;
    solar_radiation?: number;
    brightness?: number;
    precip_accum_local_day?: number;
  }>;
};
