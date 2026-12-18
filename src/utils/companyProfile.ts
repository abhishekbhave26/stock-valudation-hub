import type { CompanyProfile } from '../services/stockPriceService';

/**
 * ADR ratio implied by a Finnhub profile, or null when it cannot be
 * determined. Finnhub's shareOutstanding is the TOTAL share count
 * (ordinary shares for foreign issuers), while the watchlist price
 * is the US-listed ADR/ADS price. When one ADR represents several
 * ordinary shares, shares x ADR price overstates market cap by
 * exactly that ratio — e.g. TSM: 25.93B ordinary shares x ~$353 ADR
 * price = $9.17T, but each ADR is 5 ordinary shares, so the true
 * cap is ~$1.83T.
 *
 * Finnhub's own marketCapitalization cannot be trusted to reveal
 * the ratio: for TSM it is the TWD market cap mislabeled as USD
 * (~NT$53T), so (shares x ADR price) / Finnhub cap came out ~0.17
 * and an earlier version of this code matched it to the reciprocal
 * candidate 1/5 — dividing by 1/5 multiplied the cap by 5 and
 * displayed $45.9T. So: known ADR ratios (ordinary shares per ADR)
 * are tabled explicitly and checked first; the implied/Finnhub
 * ratio is only used when it exceeds 1 (shares x price overstates
 * vs a plausible USD cap) and lands near an integer >= 2.
 * Reciprocal candidates are never accepted. A ratio well below 1
 * means Finnhub's cap is in local currency or otherwise not USD —
 * it is ignored and shares x price is used uncorrected (ratio 1),
 * which is no worse than the pre-ADR-fix display.
 * Returns null only when shares x price overstates Finnhub's cap
 * by a non-integer factor, in which case Finnhub's cap is trusted.
 */
const KNOWN_ADR_RATIOS: Record<string, number> = {
  // 1 ADR = 5 ordinary shares; Finnhub shareOutstanding is the
  // 25.93B ordinary count and its marketCapitalization is in TWD.
  TSM: 5,
};

export function getAdrRatio(
  profile: CompanyProfile | undefined | null,
  currentPrice: number
): number | null {
  const known = profile?.symbol ? KNOWN_ADR_RATIOS[profile.symbol.toUpperCase()] : undefined;
  if (known) return known;
  if (!profile?.sharesOutstandingMillions || !profile.marketCapMillions || currentPrice <= 0) {
    return null;
  }
  const impliedCapMillions = profile.sharesOutstandingMillions * currentPrice;
  const ratio = impliedCapMillions / profile.marketCapMillions;
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  // Price drift since Finnhub computed its cap easily explains
  // +/-25%; anything inside that band needs no correction. Well
  // below 1, Finnhub's cap is not a USD figure (see above) — ignore
  // it rather than "correcting" in the wrong direction.
  if (ratio <= 1.33) return 1;
  const candidates = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20];
  for (const candidate of candidates) {
    if (Math.abs(ratio - candidate) / candidate <= 0.15) return candidate;
  }
  return null;
}

/**
 * Market cap in USD for a profile at a given current price.
 * Finnhub's profile2 reports shareOutstanding and
 * marketCapitalization in MILLIONS. Prefer shares x current price
 * (corrected for any ADR ratio, see getAdrRatio) so the figure
 * moves with the live price the watchlist already shows; fall back
 * to Finnhub's own marketCapitalization when shares/price are
 * unusable or overstate Finnhub's cap in a non-ADR way (but never
 * when Finnhub's cap is implausibly large vs shares x price —
 * that is a local-currency figure, see getAdrRatio). Null
 * when neither is available — never an invented number.
 */
export function getMarketCap(
  profile: CompanyProfile | undefined | null,
  currentPrice: number
): number | null {
  if (!profile) return null;
  if (profile.sharesOutstandingMillions && profile.sharesOutstandingMillions > 0 && currentPrice > 0) {
    const ratio = getAdrRatio(profile, currentPrice);
    if (ratio !== null) {
      return (profile.sharesOutstandingMillions * 1_000_000 * currentPrice) / ratio;
    }
    if (!profile.marketCapMillions) {
      return profile.sharesOutstandingMillions * 1_000_000 * currentPrice;
    }
  }
  if (profile.marketCapMillions && profile.marketCapMillions > 0) {
    return profile.marketCapMillions * 1_000_000;
  }
  return null;
}

/**
 * Shares-outstanding label consistent with the price shown: for an
 * ADR representing several ordinary shares, show the ADR-equivalent
 * count (so shares x price = the market cap above it) and put the
 * total ordinary count in the tooltip.
 */
export function getSharesOutstandingLabel(
  profile: CompanyProfile | undefined | null,
  currentPrice: number
): { text: string; title: string | undefined } {
  const shares = profile?.sharesOutstandingMillions;
  const ratio = getAdrRatio(profile, currentPrice);
  if (shares && ratio !== null && ratio > 1) {
    return {
      text: `${formatSharesOutstanding(shares / ratio).replace(' shares', ' ADR shares')}`,
      title: `${formatSharesOutstanding(shares)} total; 1 ADR = ${ratio} ordinary shares`,
    };
  }
  return { text: formatSharesOutstanding(shares), title: undefined };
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

/**
 * Validate a profile read back from dcf_inputs.companyProfile JSONB.
 * Anything malformed (older rows have no profile at all) returns
 * null — the row then simply refetches in the background.
 */
export function parseStoredCompanyProfile(value: unknown, ticker: string): CompanyProfile | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const timestamp = typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp) ? raw.timestamp : null;
  if (timestamp === null) return null;
  const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
  const posOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
  return {
    symbol: ticker.toUpperCase(),
    name: strOrNull(raw.name),
    country: strOrNull(raw.country),
    industry: strOrNull(raw.industry),
    currency: strOrNull(raw.currency),
    sharesOutstandingMillions: posOrNull(raw.sharesOutstandingMillions),
    marketCapMillions: posOrNull(raw.marketCapMillions),
    timestamp,
  };
}

/** Merge profile maps, newest timestamp wins per ticker. */
export function mergeCompanyProfiles(
  ...maps: Record<string, CompanyProfile>[]
): Record<string, CompanyProfile> {
  const merged: Record<string, CompanyProfile> = {};
  for (const map of maps) {
    for (const [ticker, profile] of Object.entries(map)) {
      const key = ticker.toUpperCase();
      if (!merged[key] || profile.timestamp > merged[key].timestamp) merged[key] = profile;
    }
  }
  return merged;
}
