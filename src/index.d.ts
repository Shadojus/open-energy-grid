export type Mode = 'greenest' | 'cheapest' | 'balanced';
export interface MixMw {
  solarMw: number; windOnshoreMw: number; windOffshoreMw: number; hydroMw: number;
  biomassMw: number; nuclearMw: number; gasMw: number; coalMw: number; oilMw: number; otherMw: number;
}
export interface GridMix extends MixMw {
  country: string; zone: string; source: 'energy-charts' | 'smard' | 'seed';
  live: boolean; isLive: boolean; fallback: boolean; liveError?: string;
  timestamp?: string; hour?: number; totalMw: number; renewableSharePct: number; co2IntensityGPerKwh: number;
  license: string; attribution?: string;
}
export interface PricePoint { hour?: number; timestamp?: string; priceEurMwh: number }
export interface SpotPrices {
  zone: string; country: string; unit: 'EUR/MWh'; source: string;
  live: boolean; isLive: boolean; fallback: boolean; liveError?: string;
  license: string; attribution?: string;
  hours: PricePoint[]; minEurMwh: number; maxEurMwh: number; avgEurMwh: number;
}
export interface HourlyEntry extends MixMw { hour: number; loadMw: number; renewableSharePct: number; co2IntensityGPerKwh: number; priceEurMwh: number }
export interface OptimalWindow {
  country: string; mode: Mode; durationHours: number; startHour: number; endHour: number; hoursUtc: number[];
  avgCo2GPerKwh: number; avgPriceEurMwh: number; co2SavingVsWorstPct: number; source: 'seed' | 'custom';
}
export interface Charger {
  id: string; name: string; operator: string; country: string | null; lat: number; lng: number;
  maxKw: number; connectors: string[]; stalls: number; openingHours?: string; distanceKm?: number;
}
export type FetchImpl = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;
export class EnergyGridError extends Error { code: string; status: number }

export function getGridMix(country: string, opts?: { live?: boolean; fetchImpl?: FetchImpl; hour?: number; timeoutMs?: number }): Promise<GridMix>;
export function getSpotPrices(zone: string, opts?: { live?: boolean; fetchImpl?: FetchImpl; timeoutMs?: number }): Promise<SpotPrices>;
export function optimalWindow(country: string, opts?: { durationHours?: number; mode?: Mode; curve?: HourlyEntry[] }): OptimalWindow;
export function chargersNear(lat: number | string, lng: number | string, opts?: { radiusKm?: number; minKw?: number; chargers?: Charger[] }): Charger[];
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number;
export function resolveZone(input: string): { country: string; zone: string };
export function resolveCountry(input: string): string;
export function clearLiveCache(): void;
export function summarize(mix: Partial<MixMw>): { totalMw: number; renewableSharePct: number; co2IntensityGPerKwh: number };
export function assertAllowed(url: string): URL;
export function safeFetchJson(url: string, opts?: { fetchImpl?: FetchImpl; timeoutMs?: number }): Promise<any>;
export function parseEnergyChartsPower(json: any): Array<{ ts: number } & MixMw>;
export function latestCompleteRow(json: any, rows?: Array<{ ts: number } & MixMw>): ({ ts: number } & MixMw) | undefined;
export function parseEnergyChartsPrice(json: any): Array<{ ts: number; priceEurMwh: number }>;
export function parseSmardSeries(json: any): Array<{ ts: number; value: number }>;
export function fetchSmardMix(region: string, opts?: { fetchImpl?: FetchImpl; timeoutMs?: number }): Promise<{ mix: MixMw; ts: number }>;
export function parseOpenChargeMap(arr: any[]): Charger[];
export function parseBnetzaCsv(text: string): Charger[];
export function alignSmardSeries(seriesList: Array<Array<{ ts: number; value: number }>>): { ts: number; values: number[] };
export function listSources(): any;
export function sources(): any;
export function listCountries(): Array<{ country: string; name: string; zone: string }>;
export function seed(): any;
/** Annual country profile from Our World in Data / Ember (CC BY 4.0). */
export interface WorldGrid {
  c: string; iso3?: string; de: string; en: string; cont: string; city?: string; lat: number; lon: number;
  year: number; genTwh: number | null; co2: number | null; renPct: number | null; lowCarbonPct: number | null;
  mix: { solar: number; wind: number; hydro: number; bio: number; nuclear: number; gas: number; coal: number; oil: number; other: number };
  /** [year, gCO2/kWh, renewable %, TWh] */
  hist: Array<[number, number | null, number | null, number | null]>;
}
export function loadWorldGrids(): { schema: string; source: string; sourceUrl: string; harvestedAt: string; count: number; countries: WorldGrid[] };
export function listWorldGrids(opts?: { continent?: string; q?: string }): WorldGrid[];
export function getWorldGrid(code: string): WorldGrid | null;
/** Bidding-zone codes known to Energy-Charts. Catalog only: live lookups support the countries in listCountries(). */
export const ENTSOE_ZONES: readonly string[];
export const UK_REGIONS: ReadonlyArray<{ zone: string; regionId: number; name: string }>;
export const VERSION: string;
export const SMARD_FILTERS: Record<number, keyof MixMw>;
export const SOURCE_KEYS: Array<keyof MixMw>;
export const EMISSION_FACTORS: Record<keyof MixMw, number>;
export const MODES: Mode[];
export const ALLOWED_HOSTS: Set<string>;
export const ZONE_ALIASES: Readonly<Record<string, string>>;
export const LIVE_CACHE_TTL_MS: number;
export const LIVE_ERROR_TTL_MS: number;
export const MAX_UPSTREAM_BYTES: number;
export function printable(value: unknown, max?: number): string;
