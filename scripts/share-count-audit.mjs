#!/usr/bin/env node
/**
 * Share-count audit: for each ticker, compute the historical annual
 * change in shares outstanding (CAGR) from Finnhub's
 * /stock/financials-reported annual filings, and propose the
 * "Share Count Change (%/yr)" to enter in the DCF.
 *
 *   negative = buybacks (share count shrinking, good for per-share FV)
 *   positive = dilution (share count growing, bad for per-share FV)
 *
 * REVIEW ONLY. This script never writes to Supabase and never edits
 * valuation inputs. Proposed rates are for a human to review before
 * entering, because per-share base metrics (EPS, FCF/share) may
 * already embed expected dilution/buybacks — applying the full
 * historical rate on top can double-count. See
 * docs/share-count-audit.md.
 *
 * Usage:
 *   FINNHUB_API_KEY=... node scripts/share-count-audit.mjs AAPL MSFT NVDA
 *   FINNHUB_API_KEY=... node scripts/share-count-audit.mjs --file tickers.txt
 *   FINNHUB_API_KEY=... node scripts/share-count-audit.mjs --file tickers.txt --years 5 > audit.csv
 *
 * The key is read from the environment only (FINNHUB_API_KEY or
 * VITE_FINNHUB_API_KEY); it is never hardcoded or printed.
 * Requests are paced ~1.1s apart to stay under Finnhub's free-plan
 * 60-calls/minute limit, so a 72-ticker watchlist takes ~90 seconds.
 */
import { readFileSync } from 'node:fs';

const API_KEY = process.env.FINNHUB_API_KEY || process.env.VITE_FINNHUB_API_KEY;
if (!API_KEY) {
  console.error('Set FINNHUB_API_KEY (or VITE_FINNHUB_API_KEY) in the environment.');
  process.exit(1);
}

const args = process.argv.slice(2);
let years = 5;
let tickers = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--years') years = Math.max(1, parseInt(args[++i], 10) || 5);
  else if (args[i] === '--file') {
    tickers.push(...readFileSync(args[++i], 'utf8').split(/[\s,]+/).filter(Boolean));
  } else tickers.push(args[i]);
}
tickers = [...new Set(tickers.map(t => t.toUpperCase()))];
if (tickers.length === 0) {
  console.error('Pass tickers as arguments or --file tickers.txt');
  process.exit(1);
}

// XBRL concepts that carry share counts in as-reported filings, in
// preference order. Balance-sheet shares outstanding is the cleanest
// point-in-time count; weighted-average basic shares is the fallback
// most filers report on the income statement.
const CONCEPTS = [
  'CommonStockSharesOutstanding',
  'WeightedAverageNumberOfSharesOutstandingBasic',
  'WeightedAverageNumberOfDilutedSharesOutstanding',
  'EntityCommonStockSharesOutstanding',
];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function extractShareSeries(payload) {
  const filings = Array.isArray(payload?.data) ? payload.data : [];
  const byYear = new Map();
  for (const filing of filings) {
    const year = filing.year;
    const endDate = filing.endDate || '';
    if (!year) continue;
    const sections = [filing.report?.bs, filing.report?.ic, filing.report?.cf].filter(Array.isArray);
    let found = null;
    for (const concept of CONCEPTS) {
      for (const section of sections) {
        const item = section.find(entry => entry.concept === concept && Number(entry.value) > 0);
        if (item) { found = { shares: Number(item.value), concept }; break; }
      }
      if (found) break;
    }
    if (!found) continue;
    // Keep the latest filing for a fiscal year (amendments supersede).
    const existing = byYear.get(year);
    if (!existing || endDate > existing.endDate) {
      byYear.set(year, { year, endDate, ...found });
    }
  }
  return [...byYear.values()].sort((a, b) => a.year - b.year);
}

async function auditTicker(ticker) {
  const url = `https://finnhub.io/api/v1/stock/financials-reported?symbol=${encodeURIComponent(ticker)}&freq=annual&token=${API_KEY}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const series = extractShareSeries(await response.json());
  if (series.length < 2) {
    return { ticker, status: 'insufficient-data', points: series.length };
  }
  const latest = series[series.length - 1];
  // Oldest point within the lookback window (at least 2 points).
  const windowStart = series.filter(point => latest.year - point.year <= years);
  const earliest = windowStart.length >= 2 ? windowStart[0] : series[series.length - 2];
  const spanYears = latest.year - earliest.year;
  if (spanYears <= 0) return { ticker, status: 'insufficient-data', points: series.length };
  const cagr = Math.pow(latest.shares / earliest.shares, 1 / spanYears) - 1;
  // Split guard: a >40%/yr sustained change is almost always a stock
  // split (or a data/concept switch), not buybacks/dilution. Flag it
  // instead of proposing a nonsense rate.
  const suspect = Math.abs(cagr) > 0.4;
  return {
    ticker,
    status: suspect ? 'review-split-or-data' : 'ok',
    concept: latest.concept,
    fromYear: earliest.year,
    toYear: latest.year,
    fromShares: earliest.shares,
    toShares: latest.shares,
    annualChangePercent: cagr * 100,
    proposedRatePercent: suspect ? '' : Math.round(cagr * 1000) / 10,
    direction: cagr < -0.001 ? 'buybacks' : cagr > 0.001 ? 'dilution' : 'flat',
  };
}

const rows = [];
for (const ticker of tickers) {
  try {
    rows.push(await auditTicker(ticker));
  } catch (error) {
    rows.push({ ticker, status: `error: ${error.message}` });
  }
  await sleep(1100); // stay under 60 calls/minute
}

const header = 'ticker,status,direction,from_year,to_year,from_shares,to_shares,annual_change_percent,proposed_dcf_rate_percent,concept';
console.log(header);
for (const row of rows) {
  console.log([
    row.ticker,
    row.status,
    row.direction ?? '',
    row.fromYear ?? '',
    row.toYear ?? '',
    row.fromShares ?? '',
    row.toShares ?? '',
    row.annualChangePercent !== undefined ? row.annualChangePercent.toFixed(2) : '',
    row.proposedRatePercent ?? '',
    row.concept ?? '',
  ].join(','));
}
console.error(
  `\n${rows.length} tickers audited. Proposed rates are for review only — ` +
  'per-share base metrics may already embed dilution/buybacks (double-counting risk). ' +
  'Nothing was written to the app or Supabase.'
);
