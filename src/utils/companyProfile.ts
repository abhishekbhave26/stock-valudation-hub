import type { CompanyProfile } from '../services/stockPriceService';

/**
 * Market cap in USD for a profile at a given current price.
 * Finnhub's profile2 reports shareOutstanding and
 * marketCapitalization in MILLIONS. Prefer shares x current price so
 * the figure moves with the live price the watchlist already shows;
 * fall back to Finnhub's own marketCapitalization (as of whenever
 * they last computed it) when shares or price are unusable. Null
 * when neither is available — never an invented number.
 */
export function getMarketCap(
  profile: CompanyProfile | undefined | null,
  currentPrice: number
): number | null {
  if (!profile) return null;
  if (profile.sharesOutstandingMillions && profile.sharesOutstandingMillions > 0 && currentPrice > 0) {
    return profile.sharesOutstandingMillions * 1_000_000 * currentPrice;
  }
  if (profile.marketCapMillions && profile.marketCapMillions > 0) {
    return profile.marketCapMillions * 1_000_000;
  }
  return null;
}

/** Compact USD for market caps: $3.42T, $812.5B, $45.2M, $900K. */
export function formatCompactUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value <= 0) return '—';
  const units: [number, string][] = [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ];
  for (const [divisor, suffix] of units) {
    if (value >= divisor) {
      const scaled = value / divisor;
      const text = scaled >= 100 ? scaled.toFixed(0) : scaled >= 10 ? scaled.toFixed(1) : scaled.toFixed(2);
      return `$${text}${suffix}`;
    }
  }
  return `$${value.toFixed(0)}`;
}

/** Compact share count from Finnhub's millions figure: 15.2B, 812M. */
export function formatSharesOutstanding(sharesMillions: number | null | undefined): string {
  if (!sharesMillions || !Number.isFinite(sharesMillions) || sharesMillions <= 0) return '—';
  if (sharesMillions >= 1000) return `${(sharesMillions / 1000).toFixed(2)}B shares`;
  if (sharesMillions >= 1) return `${sharesMillions.toFixed(sharesMillions >= 100 ? 0 : 1)}M shares`;
  return `${Math.round(sharesMillions * 1000)}K shares`;
}

export interface AllocationSlice {
  name: string;
  value: number;
  weightPercent: number;
}

/**
 * Group position values by a profile field (country or industry),
 * weighted by current position value. Holdings whose profile is
 * missing or has no value for the field land in "Unknown" rather
 * than being dropped, so slice weights always sum to 100% of the
 * portfolio value passed in. Sorted largest first.
 */
export function buildAllocationSlices(
  positions: { ticker: string; value: number }[],
  profiles: Record<string, CompanyProfile>,
  field: 'country' | 'industry'
): AllocationSlice[] {
  const totals = new Map<string, number>();
  let totalValue = 0;
  for (const position of positions) {
    if (!Number.isFinite(position.value) || position.value <= 0) continue;
    const profile = profiles[position.ticker.toUpperCase()];
    const raw = profile?.[field]?.trim();
    const name = raw ? raw : 'Unknown';
    totals.set(name, (totals.get(name) ?? 0) + position.value);
    totalValue += position.value;
  }
  if (totalValue <= 0) return [];
  return [...totals.entries()]
    .map(([name, value]) => ({ name, value, weightPercent: (value / totalValue) * 100 }))
    .sort((a, b) => b.value - a.value);
}
