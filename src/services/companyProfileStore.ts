import { supabase } from '../lib/supabase';
import type { CompanyProfile } from './stockPriceService';
import { parseStoredCompanyProfile } from '../utils/companyProfile';

/**
 * Supabase persistence for cached company profiles.
 *
 * Each saved_stocks row caches its Finnhub profile inside its
 * existing dcf_inputs JSONB as `companyProfile` — no new column or
 * table, so no DDL/migration is needed. The watchlist query already
 * selects dcf_inputs, so profiles arrive with the rows and market
 * caps (shares x stored price, ADR-corrected) paint on first
 * render on any device. Finnhub is only called in the background
 * for profiles that are missing or older than 7 days, and the
 * fresh copy is written back here (batched by the caller).
 *
 * Writes deliberately do NOT touch updated_at: refreshing a cache
 * is not a user edit and must not reset the "Last Updated" /
 * staleness display. A failed write is logged and swallowed — the
 * profile still shows from memory/localStorage and the next load
 * retries; it can never break the watchlist.
 */

export interface SavedStockProfileRow {
  id: string;
  ticker: string;
  /** Current dcf_inputs JSONB, spread through on write so no
   *  valuation input is ever clobbered by a cache refresh. */
  dcfInputs: Record<string, unknown> | null;
  profile: CompanyProfile | null;
}

/** Load stored profiles for tickers (Portfolio Analytics, which
 *  does not otherwise read saved_stocks). */
export async function loadStoredCompanyProfiles(
  userEmail: string,
  tickers: string[]
): Promise<SavedStockProfileRow[]> {
  if (!userEmail || tickers.length === 0) return [];
  const { data, error } = await supabase
    .from('saved_stocks')
    .select('id, ticker, dcf_inputs')
    .eq('user_email', userEmail)
    .in('ticker', tickers);
  if (error) {
    console.warn('Failed to load stored company profiles:', error);
    return [];
  }
  return (data ?? []).map(row => ({
    id: row.id,
    ticker: row.ticker,
    dcfInputs: (row.dcf_inputs ?? null) as Record<string, unknown> | null,
    profile: parseStoredCompanyProfile(row.dcf_inputs?.companyProfile, row.ticker),
  }));
}

/**
 * Write freshly fetched profiles back to their rows. One update per
 * row (dcf_inputs is per-row JSONB), issued in parallel; callers
 * batch/debounce so this runs at most once per refresh round, and
 * only for profiles newer than the stored copy.
 */
export async function persistCompanyProfiles(
  entries: { row: SavedStockProfileRow; profile: CompanyProfile }[]
): Promise<void> {
  if (entries.length === 0) return;
  const results = await Promise.allSettled(
    entries.map(async ({ row, profile }) => {
      const { error } = await supabase
        .from('saved_stocks')
        .update({ dcf_inputs: { ...(row.dcfInputs ?? {}), companyProfile: profile } })
        .eq('id', row.id);
      if (error) throw error;
    })
  );
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      console.warn(
        `Failed to persist company profile for ${entries[index].row.ticker}:`,
        result.reason
      );
    }
  });
}
