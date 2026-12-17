# Share-count audit (buybacks vs dilution)

Goal: for every watchlist stock, determine whether shares outstanding
have been shrinking (buybacks — good for per-share fair value) or
growing (dilution — bad), and at what annual rate, so the rate can be
entered in the DCF's **Share Count Change (%/yr)** input
(negative = buybacks, positive = dilution, default 0 = no effect).

## How to run

```sh
FINNHUB_API_KEY=... node scripts/share-count-audit.mjs --file tickers.txt > audit.csv
# or: FINNHUB_API_KEY=... node scripts/share-count-audit.mjs AAPL MSFT NVDA
```

- Data source: Finnhub `/stock/financials-reported?freq=annual`
  (as-reported XBRL from annual filings — same provider/key as the
  app's prices and profiles; free-plan endpoint).
- Share count per fiscal year, in preference order:
  `CommonStockSharesOutstanding`, then weighted-average basic, then
  diluted. The concept used is printed per ticker.
- Rate = CAGR of share count over up to the last 5 fiscal years
  (`--years N` to change), proposed rounded to 0.1%/yr.
- Requests pace at ~1.1s/ticker (Finnhub free plan: 60/min), so a
  72-ticker watchlist takes ~90 seconds.
- Output is CSV on stdout; progress/notes go to stderr.

## Review rules before entering any rate

1. **Double-counting caveat (the big one).** Base metrics here are
   per-share (EPS, FCF/share, sales/share) and the growth rates come
   from analyst estimates, which usually already assume some
   buyback/dilution path. Applying the full historical share-count
   CAGR on top can double-count. Treat the proposed rate as an upper
   bound / sanity check, and consider entering a haircut (or 0)
   where estimates already embed it.
2. **Splits.** A sustained |rate| above ~40%/yr is flagged
   `review-split-or-data` and gets no proposed rate — that is almost
   always a stock split or a concept switch in the filings, not real
   dilution. Check split history before using such a number.
3. **M&A / issuance events.** A single large acquisition paid in
   stock or a big secondary offering skews a 5-year CAGR. Look at the
   from/to share counts; if one jump dominates, the forward rate is
   probably much smaller.
4. **Insufficient data.** Foreign listings / ADRs and recent IPOs may
   return `insufficient-data` (fewer than 2 annual points). Those
   stay at 0 unless researched manually.
5. **Nothing is auto-applied.** The script never writes to Supabase
   or the app. Rates are entered by hand in the edit form, one stock
   at a time, after review — and only after this feature is merged.

## DCF math (for reference)

With annual share-count change `r` (%), the year-Y projected price is
divided by `(1 + r/100)^Y` — i.e. scaled by current shares / future
shares. Buybacks (r < 0) raise every projected price, terminal value,
fair value, CAGR and buy target; dilution (r > 0) lowers them. At
r = 0 results are identical to before the feature. The same rate
applies to base, bear and bull cases (like desired return).
