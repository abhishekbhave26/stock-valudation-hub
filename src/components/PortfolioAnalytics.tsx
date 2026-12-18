import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, TrendingUp, Wallet, TrendingDown, Activity, Calendar } from 'lucide-react';
import { PortfolioStock } from '../types';
import { supabase } from '../lib/supabase';
import { formatCurrency, formatPercentage, MIN_CAGR_YEARS } from '../utils/dcf';
import { format } from 'date-fns';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, LineChart, Line, AreaChart, Area, PieChart, Pie, Cell } from 'recharts';
import { useAuth } from '../hooks/useAuth';
import { stockPriceService } from '../services/stockPriceService';
import type { CompanyProfile } from '../services/stockPriceService';
import { buildAllocationSlices, mergeCompanyProfiles } from '../utils/companyProfile';
import { loadStoredCompanyProfiles, persistCompanyProfiles } from '../services/companyProfileStore';
import { ConfirmDialog } from './ConfirmDialog';

type PortfolioAnalyticsProps = {
  isDarkMode?: boolean;
};

type Snapshot = {
  id: string;
  snapshot_at: string;
  total_value: number;
  total_cost: number;
  total_return: number;
};

type SnapshotHolding = {
  id: string;
  snapshot_id: string;
  ticker: string;
  quantity: number;
  buy_price: number;
  current_price: number;
  total_value: number;
  total_cost: number;
  total_return: number;
  weight_percent: number;
};

type ComparisonRow = {
  ticker: string;
  status: string;
  startQty: number;
  endQty: number;
  qtyChange: number;
  qtyChangePercent: number | null;
  startPrice: number;
  endPrice: number;
  priceChange: number;
  priceChangePercent: number | null;
  priceImpactOnly: number;
  valueChange: number;
  weightChange: number;
};

/** Per-ticker comparison between two snapshots' holdings, keyed by ticker.
 *  Shared by the Snapshot Comparison section and the Month-End Summary so
 *  both classify buys / adds / trims / sells the same way. */
function buildComparisonRows(
  startByTicker: Record<string, SnapshotHolding>,
  endByTicker: Record<string, SnapshotHolding>
): ComparisonRow[] {
  const tickers = Array.from(new Set([
    ...Object.keys(startByTicker),
    ...Object.keys(endByTicker)
  ])).sort();

  return tickers.map(ticker => {
    const startHolding = startByTicker[ticker];
    const endHolding = endByTicker[ticker];
    const startQty = startHolding?.quantity ?? 0;
    const endQty = endHolding?.quantity ?? 0;
    const startPrice = startHolding?.current_price ?? 0;
    const endPrice = endHolding?.current_price ?? 0;
    const qtyChange = endQty - startQty;
    const qtyChangePercent = startQty > 0 ? qtyChange / startQty : null;
    const priceChange = endPrice - startPrice;
    const priceChangePercent = startPrice > 0 ? priceChange / startPrice : null;
    const priceImpactOnly = priceChange * startQty;
    const valueChange = (endHolding?.total_value ?? 0) - (startHolding?.total_value ?? 0);
    const weightChange = (endHolding?.weight_percent ?? 0) - (startHolding?.weight_percent ?? 0);

    let status = 'Unchanged';
    if (!startHolding && endHolding) {
      status = 'New Position';
    } else if (startHolding && !endHolding) {
      status = 'Sold Out';
    } else if (qtyChange > 0) {
      status = 'Added';
    } else if (qtyChange < 0) {
      status = 'Trimmed';
    } else if (priceChange !== 0) {
      status = priceChange > 0 ? 'Price Up' : 'Price Down';
    }

    return {
      ticker,
      status,
      startQty,
      endQty,
      qtyChange,
      qtyChangePercent,
      startPrice,
      endPrice,
      priceChange,
      priceChangePercent,
      priceImpactOnly,
      valueChange,
      weightChange
    };
  });
}

type MonthEndRow = {
  ticker: string;
  /** Weight at month-end; null for positions sold during the month. */
  weightPercent: number | null;
  shares: number;
  activity: 'Buy' | 'Add' | 'Reduce' | 'Sold' | '—';
  /** Share-count change vs the prior month-end, for Add / Reduce. */
  activityPercent: number | null;
};

/**
 * Collapse a snapshot's holdings to one row per ticker, summing shares,
 * value, cost and weight. The naive `acc[holding.ticker] = holding`
 * keeps only the last lot: two equal 10-share lots would show as
 * 10 shares / 50% instead of 20 shares / 100%, and the Add / Reduce /
 * Sold classification in buildComparisonRows would be wrong. The stored
 * total_return is a ratio, so it is recomputed from the summed totals
 * rather than added; buy price and current price become the
 * quantity-weighted averages implied by those totals.
 */
function aggregateHoldingsByTicker(
  holdings: SnapshotHolding[]
): Record<string, SnapshotHolding> {
  return holdings.reduce<Record<string, SnapshotHolding>>((acc, holding) => {
    const existing = acc[holding.ticker];
    if (!existing) {
      acc[holding.ticker] = { ...holding };
      return acc;
    }
    const quantity = existing.quantity + holding.quantity;
    const totalValue = existing.total_value + holding.total_value;
    const totalCost = existing.total_cost + holding.total_cost;
    acc[holding.ticker] = {
      ...existing,
      quantity,
      buy_price: quantity > 0 ? totalCost / quantity : existing.buy_price,
      current_price: quantity > 0 ? totalValue / quantity : existing.current_price,
      total_value: totalValue,
      total_cost: totalCost,
      total_return: totalCost > 0 ? (totalValue - totalCost) / totalCost : 0,
      weight_percent: existing.weight_percent + holding.weight_percent
    };
    return acc;
  }, {});
}

type MonthEndSummary = {
  key: string;
  label: string;
  monthEndSnapshot: Snapshot;
  priorSnapshot: Snapshot | null;
  returnVsPrior: number | null;
  rows: MonthEndRow[];
};

export default function PortfolioAnalytics({ isDarkMode = false }: PortfolioAnalyticsProps) {
  const { user } = useAuth();
  const [portfolioStocks, setPortfolioStocks] = useState<PortfolioStock[]>([]);
  // Finnhub company profiles by uppercase ticker, for the country /
  // industry allocation pies. Seeded from Supabase
  // (saved_stocks.dcf_inputs.companyProfile, shared with the
  // watchlist) so the pies are correct on first paint; only
  // missing/stale (>7d) profiles hit Finnhub, in the background.
  // Holdings without a profile group as Unknown.
  const [companyProfiles, setCompanyProfiles] = useState<Record<string, CompanyProfile>>({});
  const [loadingPortfolio, setLoadingPortfolio] = useState(false);
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [loadingSnapshots, setLoadingSnapshots] = useState(false);
  const [deletingSnapshotId, setDeletingSnapshotId] = useState<string | null>(null);
  // Snapshot awaiting in-page delete confirmation (native confirm is
  // auto-dismissed by browser automation; see ConfirmDialog.tsx).
  const [pendingDeleteSnapshotId, setPendingDeleteSnapshotId] = useState<string | null>(null);
  const [snapshotHoldings, setSnapshotHoldings] = useState<SnapshotHolding[]>([]);
  const [loadingHoldings, setLoadingHoldings] = useState(false);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string>('');
  const [baseSnapshotId, setBaseSnapshotId] = useState<string>('');
  const [compareSnapshotId, setCompareSnapshotId] = useState<string>('');
  const [comparisonSort, setComparisonSort] = useState<{ key: 'ticker' | 'valueChange' | 'weightChange'; direction: 'asc' | 'desc' }>({
    key: 'valueChange',
    direction: 'desc'
  });
  // Month-End Summary: null means "default" — the most recent month is
  // expanded; '' means every month is collapsed.
  const [expandedMonthKey, setExpandedMonthKey] = useState<string | null>(null);

  useEffect(() => {
    loadPortfolio();
    loadSnapshots();
  }, [user]);

  // Profiles for the country/industry pies: seed from Supabase +
  // localStorage first (instant, correct pies), then refresh only
  // missing/stale profiles in the background and write fresh copies
  // back to their saved_stocks rows.
  const profileTickerKey = portfolioStocks.map(stock => stock.ticker.toUpperCase()).sort().join(',');
  useEffect(() => {
    if (!profileTickerKey || !user?.email) return;
    const tickers = profileTickerKey.split(',');
    setCompanyProfiles(prev => mergeCompanyProfiles(stockPriceService.getCachedCompanyProfiles(tickers), prev));
    let cancelled = false;
    (async () => {
      const rows = await loadStoredCompanyProfiles(user.email, tickers);
      if (cancelled) return;
      const stored: Record<string, CompanyProfile> = {};
      rows.forEach(row => { if (row.profile) stored[row.ticker.toUpperCase()] = row.profile; });
      stockPriceService.seedCompanyProfiles(Object.values(stored));
      setCompanyProfiles(prev => mergeCompanyProfiles(stored, prev));
      const profiles = await stockPriceService.fetchCompanyProfiles(tickers, updated => {
        if (!cancelled) setCompanyProfiles(prev => mergeCompanyProfiles(prev, updated));
      });
      if (cancelled) return;
      const entries = rows
        .map(row => {
          const profile = profiles[row.ticker.toUpperCase()];
          return profile && profile.timestamp > (row.profile?.timestamp ?? 0)
            ? { row, profile }
            : null;
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
      void persistCompanyProfiles(entries);
    })();
    return () => { cancelled = true; };
  }, [profileTickerKey, user]);

  useEffect(() => {
    if (snapshots.length === 0) {
      setSnapshotHoldings([]);
      setSelectedSnapshotId('');
      setBaseSnapshotId('');
      setCompareSnapshotId('');
      return;
    }

    if (!selectedSnapshotId) {
      setSelectedSnapshotId(snapshots[0]?.id ?? '');
    }

    if (!baseSnapshotId || !compareSnapshotId) {
      setCompareSnapshotId(snapshots[0]?.id ?? '');
      setBaseSnapshotId(snapshots[1]?.id ?? snapshots[0]?.id ?? '');
    }

    const snapshotIds = snapshots.map(snapshot => snapshot.id);
    loadSnapshotHoldings(snapshotIds);
  }, [snapshots]);

  const loadPortfolio = async () => {
    if (!user?.email) {
      setPortfolioStocks([]);
      return;
    }

    setLoadingPortfolio(true);
    try {
      const { data, error } = await supabase
        .from('portfolio_stocks')
        .select('*')
        .eq('user_email', user.email)
        .order('created_at', { ascending: false });

      if (error) throw error;

      if (data && data.length > 0) {
        const enrichedStocks: PortfolioStock[] = data.map(stock => {
          const currentPrice = stock.current_price || stock.buy_price;
          const totalValue = currentPrice * stock.quantity;
          const totalCost = stock.buy_price * stock.quantity;
          const totalReturn = totalCost > 0 ? (totalValue - totalCost) / totalCost : 0;

          const purchaseDate = new Date(stock.purchase_date);
          const yearsDiff = (Date.now() - purchaseDate.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
          // Same 30-day minimum as the Portfolio Tracker: annualizing a
          // few days of return produces absurd figures (CLS showed
          // 52,659,478% one day after purchase), so holdings younger
          // than that carry no CAGR. (This per-holding value is not
          // rendered in this tab today, but it must never be an
          // absurd number if a consumer reads it.)
          const cagr = yearsDiff >= MIN_CAGR_YEARS
            ? Math.pow(currentPrice / stock.buy_price, 1 / yearsDiff) - 1
            : undefined;

          return {
            ...stock,
            purchaseDate,
            currentPrice,
            totalValue,
            totalReturn,
            cagr
          };
        });

        setPortfolioStocks(enrichedStocks);
      } else {
        setPortfolioStocks([]);
      }
    } catch (error) {
      console.error('Error loading portfolio:', error);
      setPortfolioStocks([]);
    } finally {
      setLoadingPortfolio(false);
    }
  };

  const loadSnapshots = async () => {
    if (!user?.email) {
      setSnapshots([]);
      return;
    }

    setLoadingSnapshots(true);
    try {
      const { data, error } = await supabase
        .from('portfolio_snapshots')
        .select('*')
        .eq('user_email', user.email)
        .order('snapshot_at', { ascending: false });

      if (error) throw error;

      setSnapshots(data || []);
    } catch (error) {
      console.error('Error loading portfolio snapshots:', error);
      setSnapshots([]);
    } finally {
      setLoadingSnapshots(false);
    }
  };

  const loadSnapshotHoldings = async (snapshotIds: string[]) => {
    if (!user?.email || snapshotIds.length === 0) {
      setSnapshotHoldings([]);
      return;
    }

    setLoadingHoldings(true);
    try {
      const { data, error } = await supabase
        .from('portfolio_snapshot_holdings')
        .select('*')
        .in('snapshot_id', snapshotIds);

      if (error) throw error;

      setSnapshotHoldings(data || []);
    } catch (error) {
      console.error('Error loading snapshot holdings:', error);
      setSnapshotHoldings([]);
    } finally {
      setLoadingHoldings(false);
    }
  };

  // Delete button: open the in-page confirmation (no native confirm).
  const deleteSnapshot = (snapshotId: string) => {
    setPendingDeleteSnapshotId(snapshotId);
  };

  const confirmDeleteSnapshot = async () => {
    if (!pendingDeleteSnapshotId) return;
    const snapshotId = pendingDeleteSnapshotId;

    setDeletingSnapshotId(snapshotId);
    try {
      const { error: holdingsError } = await supabase
        .from('portfolio_snapshot_holdings')
        .delete()
        .eq('snapshot_id', snapshotId);

      if (holdingsError) throw holdingsError;

      const { error: snapshotError } = await supabase
        .from('portfolio_snapshots')
        .delete()
        .eq('id', snapshotId);

      if (snapshotError) throw snapshotError;

      setSnapshotHoldings(prevHoldings => prevHoldings.filter(holding => holding.snapshot_id !== snapshotId));
      setSnapshots(prevSnapshots => {
        const updated = prevSnapshots.filter(snapshot => snapshot.id !== snapshotId);
        if (selectedSnapshotId === snapshotId) {
          setSelectedSnapshotId(updated[0]?.id ?? '');
        }
        return updated;
      });
    } catch (error) {
      console.error('Error deleting snapshot:', error);
    } finally {
      setDeletingSnapshotId(null);
      setPendingDeleteSnapshotId(null);
    }
  };

  const totalCost = portfolioStocks.reduce((sum, stock) => sum + (stock.buy_price * stock.quantity), 0);

  const barChartData = portfolioStocks.map(stock => {
    const profitValue = (stock.totalValue || 0) - (stock.buy_price * stock.quantity);
    const rawContribution = totalCost > 0 ? (profitValue / totalCost) * 100 : 0;
    const contributionPercent = Math.round(rawContribution * 100) / 100;

    return {
      ticker: stock.ticker,
      profitValue,
      contributionPercent
    };
  });

  const chartGridColor = isDarkMode ? '#334155' : '#e5e7eb';
  const chartTextColor = isDarkMode ? '#cbd5f5' : '#64748b';
  const tooltipStyles = {
    backgroundColor: isDarkMode ? '#0f172a' : '#ffffff',
    borderColor: isDarkMode ? '#334155' : '#e5e7eb',
    color: isDarkMode ? '#e2e8f0' : '#111827'
  };
  const selectedSnapshot = snapshots.find(snapshot => snapshot.id === selectedSnapshotId);
  const selectedSnapshotHoldings = snapshotHoldings.filter(holding => holding.snapshot_id === selectedSnapshotId);
  const snapshotsById = useMemo(
    () => snapshots.reduce<Record<string, Snapshot>>((acc, snapshot) => {
      acc[snapshot.id] = snapshot;
      return acc;
    }, {}),
    [snapshots]
  );
  const holdingsBySnapshotId = useMemo(() => {
    return snapshotHoldings.reduce<Record<string, SnapshotHolding[]>>((acc, holding) => {
      if (!acc[holding.snapshot_id]) {
        acc[holding.snapshot_id] = [];
      }
      acc[holding.snapshot_id].push(holding);
      return acc;
    }, {});
  }, [snapshotHoldings]);
  const sortedHoldings = [...selectedSnapshotHoldings].sort((a, b) => b.weight_percent - a.weight_percent);
  const topTickers = sortedHoldings.slice(0, 5).map(holding => holding.ticker);
  const allocationTrendData = snapshots
    .slice()
    .reverse()
    .map(snapshot => {
      const snapshotRow: Record<string, string | number> = {
        snapshotDate: format(new Date(snapshot.snapshot_at), 'MMM dd')
      };
      topTickers.forEach(ticker => {
        const holding = snapshotHoldings.find(item => item.snapshot_id === snapshot.id && item.ticker === ticker);
        snapshotRow[ticker] = holding ? Math.round(holding.weight_percent * 100) / 100 : 0;
      });
      return snapshotRow;
    });
  const allocationColors = ['#2563eb', '#16a34a', '#f97316', '#7c3aed', '#0ea5e9'];
  const profilePieColors = ['#2563eb', '#16a34a', '#f97316', '#7c3aed', '#0ea5e9', '#db2777', '#65a30d', '#0891b2', '#9333ea', '#ea580c', '#0d9488', '#b45309'];
  // Country / industry allocation, weighted by current position value
  // (same basis as the allocation chart). Holdings whose Finnhub
  // profile has not loaded or lacks the field group as Unknown.
  const countryAllocation = buildAllocationSlices(
    portfolioStocks.map(stock => ({ ticker: stock.ticker, value: stock.totalValue || 0 })),
    companyProfiles,
    'country'
  );
  const industryAllocation = buildAllocationSlices(
    portfolioStocks.map(stock => ({ ticker: stock.ticker, value: stock.totalValue || 0 })),
    companyProfiles,
    'industry'
  );
  const baseSnapshot = snapshotsById[baseSnapshotId];
  const compareSnapshot = snapshotsById[compareSnapshotId];
  const baseHoldings = holdingsBySnapshotId[baseSnapshotId] ?? [];
  const compareHoldings = holdingsBySnapshotId[compareSnapshotId] ?? [];
  const baseHoldingsByTicker = useMemo(() => {
    return aggregateHoldingsByTicker(baseHoldings);
  }, [baseHoldings]);
  const compareHoldingsByTicker = useMemo(() => {
    return aggregateHoldingsByTicker(compareHoldings);
  }, [compareHoldings]);
  const snapshotComparisonRows = useMemo(() => {
    if (!baseSnapshot || !compareSnapshot) {
      return [];
    }
    return buildComparisonRows(baseHoldingsByTicker, compareHoldingsByTicker);
  }, [baseHoldingsByTicker, compareHoldingsByTicker, baseSnapshot, compareSnapshot]);
  const sortedSnapshotComparisonRows = useMemo(() => {
    const rows = [...snapshotComparisonRows];
    rows.sort((a, b) => {
      switch (comparisonSort.key) {
        case 'ticker':
          return comparisonSort.direction === 'asc'
            ? a.ticker.localeCompare(b.ticker)
            : b.ticker.localeCompare(a.ticker);
        case 'weightChange':
          return comparisonSort.direction === 'asc'
            ? a.weightChange - b.weightChange
            : b.weightChange - a.weightChange;
        case 'valueChange':
        default:
          return comparisonSort.direction === 'asc'
            ? a.valueChange - b.valueChange
            : b.valueChange - a.valueChange;
      }
    });
    return rows;
  }, [snapshotComparisonRows, comparisonSort]);
  const snapshotComparisonSummary = useMemo(() => {
    const summary = {
      newPositions: 0,
      addedPositions: 0,
      trimmedPositions: 0,
      soldPositions: 0,
      unchangedPositions: 0,
      priceOnlyMoves: 0
    };

    snapshotComparisonRows.forEach(row => {
      switch (row.status) {
        case 'New Position':
          summary.newPositions += 1;
          break;
        case 'Added':
          summary.addedPositions += 1;
          break;
        case 'Trimmed':
          summary.trimmedPositions += 1;
          break;
        case 'Sold Out':
          summary.soldPositions += 1;
          break;
        case 'Price Up':
        case 'Price Down':
          summary.priceOnlyMoves += 1;
          break;
        default:
          summary.unchangedPositions += 1;
      }
    });
    return summary;
  }, [snapshotComparisonRows]);
  /** One summary per month that has snapshot data, newest first.
   *  Month-end is the LAST snapshot taken that month (snapshots load
   *  newest-first, so it is the first snapshot in the month's group);
   *  the prior month-end is the last snapshot of the previous calendar
   *  month. Months with no snapshot are skipped entirely — a month
   *  whose previous calendar month has no snapshot is the first month
   *  and shows no activity / return (nothing is invented). Activity is
   *  the share-count change vs the prior month-end, in 13F style:
   *  Buy (new position), Add x% / Reduce x%, Sold (gone at month-end). */
  const monthEndSummaries = useMemo<MonthEndSummary[]>(() => {
    if (snapshots.length === 0) {
      return [];
    }
    const byMonth = new Map<string, Snapshot[]>();
    snapshots.forEach(snapshot => {
      const key = format(new Date(snapshot.snapshot_at), 'yyyy-MM');
      const group = byMonth.get(key);
      if (group) {
        group.push(snapshot);
      } else {
        byMonth.set(key, [snapshot]);
      }
    });
    const monthKeys = [...byMonth.keys()].sort().reverse();
    return monthKeys.map(key => {
      const group = byMonth.get(key)!;
      const monthEndSnapshot = group[0];
      const [year, month] = key.split('-').map(Number);
      // Previous calendar month (Date months are 0-based, so the prior
      // month's index is month - 2).
      const priorKey = format(new Date(year, month - 2, 1), 'yyyy-MM');
      const priorGroup = byMonth.get(priorKey);
      const priorSnapshot = priorGroup ? priorGroup[0] : null;

      const byTicker = (snapshotId: string) =>
        aggregateHoldingsByTicker(holdingsBySnapshotId[snapshotId] ?? []);
      const endByTicker = byTicker(monthEndSnapshot.id);
      const startByTicker = priorSnapshot ? byTicker(priorSnapshot.id) : {};

      const rows: MonthEndRow[] = buildComparisonRows(startByTicker, endByTicker).map(row => {
        let activity: MonthEndRow['activity'];
        let activityPercent: number | null = null;
        if (!priorSnapshot) {
          activity = '—';
        } else if (row.status === 'New Position') {
          activity = 'Buy';
        } else if (row.status === 'Sold Out') {
          activity = 'Sold';
        } else if (row.status === 'Added') {
          activity = 'Add';
          activityPercent = row.qtyChangePercent;
        } else if (row.status === 'Trimmed') {
          activity = 'Reduce';
          activityPercent = row.qtyChangePercent;
        } else {
          activity = '—';
        }
        const endHolding = endByTicker[row.ticker];
        return {
          ticker: row.ticker,
          weightPercent: endHolding ? endHolding.weight_percent : null,
          shares: row.endQty,
          activity,
          activityPercent
        };
      });

      // Current holdings first by weight, sold positions last.
      rows.sort((a, b) => (b.weightPercent ?? -1) - (a.weightPercent ?? -1));

      const returnVsPrior = priorSnapshot && priorSnapshot.total_value > 0
        ? (monthEndSnapshot.total_value - priorSnapshot.total_value) / priorSnapshot.total_value
        : null;

      return {
        key,
        label: format(new Date(monthEndSnapshot.snapshot_at), 'MMMM yyyy'),
        monthEndSnapshot,
        priorSnapshot,
        returnVsPrior,
        rows
      };
    });
  }, [snapshots, holdingsBySnapshotId]);
  const resolvedExpandedMonthKey = expandedMonthKey ?? monthEndSummaries[0]?.key ?? null;
  const toggleMonthExpanded = (key: string) => {
    setExpandedMonthKey(prev => {
      const current = prev ?? monthEndSummaries[0]?.key ?? null;
      return current === key ? '' : key;
    });
  };
  const snapshotPeriodMetrics = useMemo(() => {
    if (!baseSnapshot || !compareSnapshot) {
      return {
        totalValueChange: 0,
        totalReturn: 0,
        cagr: 0,
        yearsDiff: 0,
        cagrAvailable: false
      };
    }
    const startValue = baseSnapshot.total_value;
    const endValue = compareSnapshot.total_value;
    const totalValueChange = endValue - startValue;
    const totalReturn = startValue > 0 ? totalValueChange / startValue : 0;
    const startDate = new Date(baseSnapshot.snapshot_at);
    const endDate = new Date(compareSnapshot.snapshot_at);
    const yearsDiff = (endDate.getTime() - startDate.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
    // Same 30-day minimum as every other CAGR: annualizing a return
    // earned over days produces meaningless figures (the preview showed
    // 1.18e+25% over a 7-day snapshot span), so shorter spans get no CAGR.
    const cagrAvailable = yearsDiff >= MIN_CAGR_YEARS && startValue > 0;
    const cagr = cagrAvailable ? Math.pow(endValue / startValue, 1 / yearsDiff) - 1 : 0;
    return {
      totalValueChange,
      totalReturn,
      cagr,
      yearsDiff,
      cagrAvailable
    };
  }, [baseSnapshot, compareSnapshot]);

  const handleComparisonSort = (key: 'ticker' | 'valueChange' | 'weightChange') => {
    setComparisonSort(prev => ({
      key,
      direction: prev.key === key && prev.direction === 'desc' ? 'asc' : 'desc'
    }));
  };
  const sortIcon = (key: 'ticker' | 'valueChange' | 'weightChange') => {
    if (comparisonSort.key !== key) {
      return '↕';
    }
    return comparisonSort.direction === 'asc' ? '↑' : '↓';
  };

  const portfolioGrowthData = useMemo(() => {
    return snapshots
      .slice()
      .reverse()
      .map(snapshot => ({
        date: format(new Date(snapshot.snapshot_at), 'MMM dd'),
        value: snapshot.total_value,
        cost: snapshot.total_cost,
        gain: snapshot.total_value - snapshot.total_cost
      }));
  }, [snapshots]);

  const bestPerformers = useMemo(() => {
    return snapshotComparisonRows
      .filter(row => row.priceImpactOnly > 0)
      .sort((a, b) => b.priceImpactOnly - a.priceImpactOnly)
      .slice(0, 5);
  }, [snapshotComparisonRows]);

  const worstPerformers = useMemo(() => {
    return snapshotComparisonRows
      .filter(row => row.priceImpactOnly < 0)
      .sort((a, b) => a.priceImpactOnly - b.priceImpactOnly)
      .slice(0, 5);
  }, [snapshotComparisonRows]);

  const portfolioConcentration = useMemo(() => {
    if (selectedSnapshotHoldings.length === 0) return { hhi: 0, top3: 0, top5: 0, diversification: 0 };

    const weights = selectedSnapshotHoldings.map(h => h.weight_percent / 100);
    const hhi = weights.reduce((sum, w) => sum + (w * w), 0) * 10000;

    const sortedByWeight = [...selectedSnapshotHoldings].sort((a, b) => b.weight_percent - a.weight_percent);
    const top3 = sortedByWeight.slice(0, 3).reduce((sum, h) => sum + h.weight_percent, 0);
    const top5 = sortedByWeight.slice(0, 5).reduce((sum, h) => sum + h.weight_percent, 0);
    const diversification = selectedSnapshotHoldings.length;

    return { hhi, top3, top5, diversification };
  }, [selectedSnapshotHoldings]);

  const positionValueTrendData = useMemo(() => {
    if (topTickers.length === 0) return [];

    return snapshots
      .slice()
      .reverse()
      .map(snapshot => {
        const row: Record<string, string | number> = {
          date: format(new Date(snapshot.snapshot_at), 'MMM dd')
        };
        topTickers.forEach(ticker => {
          const holding = snapshotHoldings.find(
            item => item.snapshot_id === snapshot.id && item.ticker === ticker
          );
          row[ticker] = holding ? holding.total_value : 0;
        });
        return row;
      });
  }, [snapshots, topTickers, snapshotHoldings]);

  const valueAttributionData = useMemo(() => {
    if (!baseSnapshot || !compareSnapshot) return [];

    const tickers = Array.from(new Set([
      ...Object.keys(baseHoldingsByTicker),
      ...Object.keys(compareHoldingsByTicker)
    ])).sort();

    return tickers
      .map(ticker => {
        const startHolding = baseHoldingsByTicker[ticker];
        const endHolding = compareHoldingsByTicker[ticker];

        const qtyImpact = ((endHolding?.quantity ?? 0) - (startHolding?.quantity ?? 0)) * (startHolding?.current_price ?? 0);
        const priceImpact = (endHolding?.current_price ?? 0) - (startHolding?.current_price ?? 0);
        const quantityAtEnd = (endHolding?.quantity ?? startHolding?.quantity ?? 0);
        const priceImpactTotal = priceImpact * quantityAtEnd;

        return {
          ticker,
          qtyImpact,
          priceImpactTotal,
          totalChange: (endHolding?.total_value ?? 0) - (startHolding?.total_value ?? 0)
        };
      })
      .filter(row => row.totalChange !== 0)
      .sort((a, b) => Math.abs(b.totalChange) - Math.abs(a.totalChange))
      .slice(0, 8);
  }, [baseHoldingsByTicker, compareHoldingsByTicker, baseSnapshot, compareSnapshot]);

  const cumulativeReturnMetrics = useMemo(() => {
    if (snapshots.length < 2) {
      return {
        overallReturn: 0,
        overallCagr: 0,
        yearsElapsed: 0,
        daysElapsed: 0,
        startDate: null as Date | null,
        endDate: null as Date | null,
        cagrAvailable: false
      };
    }

    const firstSnapshot = snapshots[snapshots.length - 1];
    const lastSnapshot = snapshots[0];
    const startValue = firstSnapshot.total_value;
    const endValue = lastSnapshot.total_value;
    const totalReturn = startValue > 0 ? (endValue - startValue) / startValue : 0;

    const startDate = new Date(firstSnapshot.snapshot_at);
    const endDate = new Date(lastSnapshot.snapshot_at);
    const daysElapsed = Math.max(0, (endDate.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000));
    const yearsElapsed = daysElapsed / 365.25;
    const cagrAvailable = yearsElapsed >= MIN_CAGR_YEARS && startValue > 0;
    const cagr = cagrAvailable ? Math.pow(endValue / startValue, 1 / yearsElapsed) - 1 : 0;

    return {
      overallReturn: totalReturn,
      overallCagr: cagr,
      yearsElapsed,
      daysElapsed,
      startDate,
      endDate,
      cagrAvailable
    };
  }, [snapshots]);

  return (
    <div className="space-y-6">
      <ConfirmDialog
        message={pendingDeleteSnapshotId ? 'Do you intend to delete this snapshot and all holdings captured for it?' : null}
        busy={deletingSnapshotId != null}
        onConfirm={confirmDeleteSnapshot}
        onCancel={() => setPendingDeleteSnapshotId(null)}
      />
      <div className="bg-white rounded-xl shadow-lg p-4 sm:p-6">
        <div className="flex items-center gap-3">
          <BarChart3 className="w-6 h-6 text-blue-600" />
          <div>
            <h2 className="text-xl font-semibold text-gray-800">Portfolio Analytics</h2>
            <p className="text-sm text-gray-500">Review portfolio snapshots, performance trends, concentration metrics, and historical analysis.</p>
          </div>
        </div>
      </div>

      {snapshots.length >= 2 && (
        <div className="bg-white rounded-xl shadow-lg p-6">
          <div className="flex items-center gap-3 mb-4">
            <TrendingUp className="w-5 h-5 text-green-600" />
            <h3 className="text-lg font-semibold text-gray-800">Portfolio Performance Overview</h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="bg-gradient-to-br from-blue-50 to-blue-100 rounded-lg p-4 text-center">
              <p className="text-xs text-gray-600">Total Return</p>
              <p className={`text-2xl font-bold mt-1 ${cumulativeReturnMetrics.overallReturn >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                {formatPercentage(cumulativeReturnMetrics.overallReturn)}
              </p>
              <p className="text-xs text-gray-600 mt-1">
                {cumulativeReturnMetrics.startDate && cumulativeReturnMetrics.endDate
                  ? `${format(cumulativeReturnMetrics.startDate, 'MMM dd, yyyy')} → ${format(cumulativeReturnMetrics.endDate, 'MMM dd, yyyy')}`
                  : ' '}
              </p>
              <p className="text-xs text-gray-500 mt-1">
                {cumulativeReturnMetrics.yearsElapsed.toFixed(2)} years ({Math.round(cumulativeReturnMetrics.daysElapsed)} days)
              </p>
            </div>
            <div className="bg-gradient-to-br from-green-50 to-green-100 rounded-lg p-4 text-center">
              <p className="text-xs text-gray-600">CAGR</p>
              <p
                className={`text-2xl font-bold mt-1 ${
                  cumulativeReturnMetrics.cagrAvailable
                    ? cumulativeReturnMetrics.overallCagr >= 0
                      ? 'text-green-600'
                      : 'text-red-600'
                    : 'text-gray-500'
                }`}
              >
                {cumulativeReturnMetrics.cagrAvailable ? formatPercentage(cumulativeReturnMetrics.overallCagr) : '—'}
              </p>
              <p className="text-xs text-gray-600 mt-1">
                {cumulativeReturnMetrics.cagrAvailable ? 'Annualized return' : 'Requires at least 30 days of data'}
              </p>
            </div>
            <div className="bg-gradient-to-br from-purple-50 to-purple-100 rounded-lg p-4 text-center">
              <p className="text-xs text-gray-600">Concentration (HHI)</p>
              <p className="text-2xl font-bold mt-1 text-purple-600">{portfolioConcentration.hhi.toFixed(0)}</p>
              <p className="text-xs text-gray-600 mt-1">{portfolioConcentration.hhi > 2500 ? 'Concentrated' : portfolioConcentration.hhi > 1500 ? 'Moderate' : 'Diversified'}</p>
            </div>
            <div className="bg-gradient-to-br from-amber-50 to-amber-100 rounded-lg p-4 text-center">
              <p className="text-xs text-gray-600">Positions</p>
              <p className="text-2xl font-bold mt-1 text-amber-600">{portfolioConcentration.diversification}</p>
              <p className="text-xs text-gray-600 mt-1">Unique holdings</p>
            </div>
          </div>
          <p className="text-xs text-gray-500 mt-3">
            Total return and CAGR are calculated using the earliest and latest portfolio snapshots shown above.
          </p>
        </div>
      )}

      {portfolioGrowthData.length >= 2 && (
        <div className="bg-white rounded-xl shadow-lg p-6">
          <div className="flex items-center gap-3 mb-4">
            <Activity className="w-5 h-5 text-blue-600" />
            <h3 className="text-lg font-semibold text-gray-800">Portfolio Value Progression</h3>
          </div>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={portfolioGrowthData}>
                <defs>
                  <linearGradient id="colorValue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={chartGridColor} />
                <XAxis dataKey="date" tick={{ fill: chartTextColor }} />
                <YAxis tick={{ fill: chartTextColor }} />
                <Tooltip
                  contentStyle={tooltipStyles}
                  formatter={(value) => formatCurrency(value as number)}
                />
                <Area
                  type="monotone"
                  dataKey="value"
                  stroke="#3b82f6"
                  fill="url(#colorValue)"
                  name="Portfolio Value"
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <p className="text-xs text-gray-500 mt-2">Tracks total portfolio market value across all snapshots.</p>
        </div>
      )}

      {topTickers.length > 0 && positionValueTrendData.length >= 2 && (
        <div className="bg-white rounded-xl shadow-lg p-6">
          <div className="flex items-center gap-3 mb-4">
            <TrendingUp className="w-5 h-5 text-emerald-600" />
            <h3 className="text-lg font-semibold text-gray-800">Top Holdings Value Trends</h3>
          </div>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={positionValueTrendData}>
                <CartesianGrid strokeDasharray="3 3" stroke={chartGridColor} />
                <XAxis dataKey="date" tick={{ fill: chartTextColor }} />
                <YAxis tick={{ fill: chartTextColor }} />
                <Tooltip
                  contentStyle={tooltipStyles}
                  formatter={(value) => formatCurrency(value as number)}
                />
                <Legend />
                {topTickers.map((ticker, index) => (
                  <Area
                    key={ticker}
                    type="monotone"
                    dataKey={ticker}
                    stackId="1"
                    fill={allocationColors[index % allocationColors.length]}
                    name={ticker}
                    stroke={allocationColors[index % allocationColors.length]}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <p className="text-xs text-gray-500 mt-2">Shows how top holdings' absolute values evolved over time (stacked).</p>
        </div>
      )}

      {baseSnapshot && compareSnapshot && valueAttributionData.length > 0 && (
        <div className="bg-white rounded-xl shadow-lg p-6">
          <div className="flex items-center gap-3 mb-4">
            <Activity className="w-5 h-5 text-indigo-600" />
            <h3 className="text-lg font-semibold text-gray-800">Value Attribution Analysis</h3>
          </div>
          <p className="text-xs text-gray-500 mb-4">
            Breakdown of what drove value changes: buying/selling vs price appreciation.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left">
                <tr>
                  <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Ticker</th>
                  <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Qty Impact</th>
                  <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Price Impact</th>
                  <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Total Change</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {valueAttributionData.map(row => (
                  <tr key={row.ticker}>
                    <td className="px-4 py-2 text-gray-900 font-medium">{row.ticker}</td>
                    <td className={`px-4 py-2 font-medium ${row.qtyImpact >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                      {formatCurrency(row.qtyImpact)}
                    </td>
                    <td className={`px-4 py-2 font-medium ${row.priceImpactTotal >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                      {formatCurrency(row.priceImpactTotal)}
                    </td>
                    <td className={`px-4 py-2 font-bold ${row.totalChange >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                      {formatCurrency(row.totalChange)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-gray-500 mt-2">
            <span className="font-medium">Qty Impact:</span> impact from changing share counts (buys/sells) at prior prices •{' '}
            <span className="font-medium">Price Impact:</span> impact from price moves on held shares
          </p>
        </div>
      )}

      {bestPerformers.length > 0 && worstPerformers.length > 0 && (
        <div className="bg-white rounded-xl shadow-lg p-6">
          <h3 className="text-lg font-semibold text-gray-800 mb-4">Best & Worst Performers</h3>
          <p className="text-xs text-gray-500 mb-4">Ranked by price impact only (quantity changes excluded).</p>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div>
              <h4 className="text-sm font-semibold text-green-600 mb-3">Top Gainers</h4>
              <div className="space-y-2">
                {bestPerformers.map((performer, idx) => (
                  <div key={performer.ticker} className="flex items-center justify-between p-3 bg-green-50 rounded-lg">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-green-600">{idx + 1}</span>
                      <span className="font-medium text-gray-900">{performer.ticker}</span>
                    </div>
                    <div className="text-right">
                      <div className="text-sm font-bold text-green-600">{formatCurrency(performer.priceImpactOnly)}</div>
                      <div className="text-xs text-gray-500">{performer.weightChange > 0 ? '+' : ''}{performer.weightChange.toFixed(2)}% weight</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-red-600 mb-3">Top Losers</h4>
              <div className="space-y-2">
                {worstPerformers.map((performer, idx) => (
                  <div key={performer.ticker} className="flex items-center justify-between p-3 bg-red-50 rounded-lg">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-red-600">{idx + 1}</span>
                      <span className="font-medium text-gray-900">{performer.ticker}</span>
                    </div>
                    <div className="text-right">
                      <div className="text-sm font-bold text-red-600">{formatCurrency(performer.priceImpactOnly)}</div>
                      <div className="text-xs text-gray-500">{performer.weightChange > 0 ? '+' : ''}{performer.weightChange.toFixed(2)}% weight</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {selectedSnapshotHoldings.length > 0 && (
        <div className="bg-white rounded-xl shadow-lg p-6">
          <div className="flex items-center gap-3 mb-4">
            <BarChart3 className="w-5 h-5 text-purple-600" />
            <h3 className="text-lg font-semibold text-gray-800">Portfolio Concentration Details</h3>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div>
              <div className="space-y-4">
                <div className="p-4 bg-gradient-to-br from-purple-50 to-purple-100 rounded-lg">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-xs text-gray-600 font-medium">Concentration Index (HHI)</p>
                      <p className="text-3xl font-bold text-purple-600 mt-1">{portfolioConcentration.hhi.toFixed(0)}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-xs font-semibold px-2 py-1 bg-white rounded text-purple-600">
                        {portfolioConcentration.hhi > 2500 ? 'Concentrated' : portfolioConcentration.hhi > 1500 ? 'Moderate' : 'Diversified'}
                      </p>
                    </div>
                  </div>
                  <p className="text-xs text-gray-600 mt-2">Scale: 0-10,000 (higher = more concentrated)</p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="p-3 bg-blue-50 rounded-lg text-center">
                    <p className="text-xs text-gray-600">Top 3 Holdings</p>
                    <p className="text-xl font-bold text-blue-600 mt-1">{portfolioConcentration.top3.toFixed(1)}%</p>
                  </div>
                  <div className="p-3 bg-blue-50 rounded-lg text-center">
                    <p className="text-xs text-gray-600">Top 5 Holdings</p>
                    <p className="text-xl font-bold text-blue-600 mt-1">{portfolioConcentration.top5.toFixed(1)}%</p>
                  </div>
                </div>

                <div className="p-3 bg-gray-50 rounded-lg">
                  <p className="text-xs text-gray-600 mb-2">Concentration Analysis</p>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-gray-700">Diversification Score:</span>
                      <span className="font-medium text-gray-900">{Math.round((portfolioConcentration.diversification / 20) * 100)}%</span>
                    </div>
                    <div className="w-full bg-gray-200 rounded-full h-2">
                      <div
                        className="bg-gradient-to-r from-blue-400 to-blue-600 h-2 rounded-full"
                        style={{ width: `${Math.min((portfolioConcentration.diversification / 20) * 100, 100)}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div>
              <p className="text-sm font-medium text-gray-700 mb-3">Top 7 Holdings by Weight</p>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={selectedSnapshotHoldings.sort((a, b) => b.weight_percent - a.weight_percent).slice(0, 7)}
                      dataKey="weight_percent"
                      nameKey="ticker"
                      cx="50%"
                      cy="50%"
                      outerRadius={80}
                      label={({ ticker, weight_percent }) => `${ticker} ${weight_percent.toFixed(1)}%`}
                    >
                      {allocationColors.map((color, idx) => (
                        <Cell key={`cell-${idx}`} fill={color} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(value) => `${(value as number).toFixed(2)}%`} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        </div>
      )}

      {portfolioStocks.length > 0 && (
        <div className="bg-white rounded-xl shadow-lg p-6">
          <div className="flex items-center gap-3 mb-4">
            <BarChart3 className="w-5 h-5 text-purple-600" />
            <h3 className="text-lg font-semibold text-gray-800">Allocation by Country &amp; Industry</h3>
          </div>
          <p className="text-xs text-gray-500 mb-4">
            Weighted by current position value. Country and industry come from Finnhub company
            profiles; holdings without profile data group as Unknown.
          </p>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {[
              { title: 'By Country', data: countryAllocation },
              { title: 'By Industry', data: industryAllocation }
            ].map(({ title, data }) => (
              <div key={title}>
                <p className="text-sm font-medium text-gray-700 mb-3">{title}</p>
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={data}
                        dataKey="weightPercent"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        outerRadius={80}
                        label={({ name, weightPercent }) => `${name} ${weightPercent.toFixed(1)}%`}
                      >
                        {data.map((slice, idx) => (
                          <Cell key={`cell-${slice.name}`} fill={profilePieColors[idx % profilePieColors.length]} />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(value, name, item) => [
                          `${(value as number).toFixed(2)}% (${formatCurrency((item?.payload?.value ?? 0) as number)})`,
                          name
                        ]}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-2 space-y-1">
                  {data.map((slice, idx) => (
                    <div key={slice.name} className="flex justify-between text-sm">
                      <span className="flex items-center gap-2 text-gray-700">
                        <span
                          className="inline-block w-3 h-3 rounded-sm"
                          style={{ backgroundColor: profilePieColors[idx % profilePieColors.length] }}
                        />
                        {slice.name}
                      </span>
                      <span className="font-medium text-gray-900">
                        {slice.weightPercent.toFixed(1)}% · {formatCurrency(slice.value)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-white rounded-xl shadow-lg p-6">
        <div className="flex items-center gap-3 mb-4">
          <TrendingUp className="w-5 h-5 text-green-600" />
          <h3 className="text-lg font-semibold text-gray-800">Return Contribution</h3>
        </div>
        {loadingPortfolio ? (
          <div className="text-center py-8">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
            <p className="text-gray-500 mt-2">Loading portfolio data...</p>
          </div>
        ) : portfolioStocks.length === 0 ? (
          <p className="text-sm text-gray-500">Add holdings to view return contribution analytics.</p>
        ) : (
          <>
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={barChartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chartGridColor} />
                  <XAxis dataKey="ticker" tick={{ fill: chartTextColor }} />
                  <YAxis tick={{ fill: chartTextColor }} />
                  <Tooltip
                    contentStyle={tooltipStyles}
                    formatter={(value, name, item) => {
                      if (name === 'contributionPercent') {
                        const profitValue = (item?.payload?.profitValue ?? 0) as number;
                        return [
                          `${(value as number).toFixed(2)}% (${formatCurrency(profitValue)})`,
                          'Contribution'
                        ];
                      }
                      return value;
                    }}
                  />
                  <Legend />
                  <Bar dataKey="contributionPercent" fill="#8884d8" name="Value-Weighted Return %" />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="text-xs text-gray-500 mt-2">Based on each holding’s profit relative to total invested cost.</p>
          </>
        )}
      </div>

      <div className="bg-white rounded-xl shadow-lg p-6">
        <div className="flex items-center gap-3 mb-4">
          <Wallet className="w-5 h-5 text-blue-600" />
          <h3 className="text-lg font-semibold text-gray-800">Portfolio Snapshots</h3>
        </div>
        {loadingSnapshots ? (
          <div className="text-center py-8">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
            <p className="text-gray-500 mt-2">Loading snapshots...</p>
          </div>
        ) : snapshots.length === 0 ? (
          <p className="text-sm text-gray-500">No snapshots yet. Create one from the Portfolio Tracker to capture your holdings.</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left">
                  <tr>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Snapshot Date</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Total Value</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Total Cost</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Total Return</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {snapshots.map(snapshot => (
                    <tr key={snapshot.id}>
                      <td className="px-4 py-2 text-gray-900">
                        {format(new Date(snapshot.snapshot_at), 'MMM dd, yyyy HH:mm')}
                      </td>
                      <td className="px-4 py-2 text-gray-900">
                        {formatCurrency(snapshot.total_value)}
                      </td>
                      <td className="px-4 py-2 text-gray-700">
                        {formatCurrency(snapshot.total_cost)}
                      </td>
                      <td className={`px-4 py-2 font-medium ${snapshot.total_return >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                        {formatPercentage(snapshot.total_return)}
                      </td>
                      <td className="px-4 py-2">
                        <button
                          type="button"
                          onClick={() => deleteSnapshot(snapshot.id)}
                          disabled={deletingSnapshotId === snapshot.id}
                          className="text-xs font-semibold text-red-600 hover:text-red-700 disabled:text-gray-400"
                        >
                          {deletingSnapshotId === snapshot.id ? 'Deleting...' : 'Delete'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {allocationTrendData.length > 1 && topTickers.length > 0 && (
              <div className="mt-6">
                <h4 className="text-sm font-semibold text-gray-700">Allocation Trend (Top Holdings)</h4>
                <p className="text-xs text-gray-500 mb-3">Shows how your largest holdings’ portfolio weights changed across snapshots.</p>
                <div className="h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={allocationTrendData}>
                      <CartesianGrid strokeDasharray="3 3" stroke={chartGridColor} />
                      <XAxis dataKey="snapshotDate" tick={{ fill: chartTextColor }} />
                      <YAxis tick={{ fill: chartTextColor }} />
                      <Tooltip
                        contentStyle={tooltipStyles}
                        formatter={(value, name) => [`${value}%`, name]}
                      />
                      <Legend />
                      {topTickers.map((ticker, index) => (
                        <Line
                          key={ticker}
                          type="monotone"
                          dataKey={ticker}
                          stroke={allocationColors[index % allocationColors.length]}
                          strokeWidth={2}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="bg-white rounded-xl shadow-lg p-6">
        <div className="flex items-center justify-between gap-4 mb-4 flex-wrap">
          <div>
            <h3 className="text-lg font-semibold text-gray-800">Snapshot Comparison (13F-Style)</h3>
            <p className="text-xs text-gray-500">Compare two snapshots to identify new buys, trims, sells, and price-driven changes.</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={baseSnapshotId}
              onChange={(event) => setBaseSnapshotId(event.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500"
              disabled={snapshots.length < 2}
            >
              {snapshots.map(snapshot => (
                <option key={snapshot.id} value={snapshot.id}>
                  From {format(new Date(snapshot.snapshot_at), 'MMM dd, yyyy HH:mm')}
                </option>
              ))}
            </select>
            <select
              value={compareSnapshotId}
              onChange={(event) => setCompareSnapshotId(event.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500"
              disabled={snapshots.length < 2}
            >
              {snapshots.map(snapshot => (
                <option key={snapshot.id} value={snapshot.id}>
                  To {format(new Date(snapshot.snapshot_at), 'MMM dd, yyyy HH:mm')}
                </option>
              ))}
            </select>
          </div>
        </div>
        {snapshots.length < 2 ? (
          <p className="text-sm text-gray-500">Create at least two snapshots to compare changes over time.</p>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
              <div className="bg-gray-50 rounded-lg p-4 text-center">
                <p className="text-xs text-gray-500">Value Change</p>
                <p className={`text-lg font-semibold ${snapshotPeriodMetrics.totalValueChange >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                  {formatCurrency(snapshotPeriodMetrics.totalValueChange)}
                </p>
                <p className="text-xs text-gray-500 mt-1">Return {formatPercentage(snapshotPeriodMetrics.totalReturn)}</p>
              </div>
              <div className="bg-gray-50 rounded-lg p-4 text-center">
                <p className="text-xs text-gray-500">Period CAGR</p>
                <p
                  className={`text-lg font-semibold ${
                    snapshotPeriodMetrics.cagrAvailable
                      ? snapshotPeriodMetrics.cagr >= 0
                        ? 'text-green-600'
                        : 'text-red-600'
                      : 'text-gray-500'
                  }`}
                  title={snapshotPeriodMetrics.cagrAvailable ? undefined : 'CAGR shows once snapshots are at least 30 days apart'}
                >
                  {snapshotPeriodMetrics.cagrAvailable ? formatPercentage(snapshotPeriodMetrics.cagr) : '—'}
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  {snapshotPeriodMetrics.yearsDiff > 0 ? `${snapshotPeriodMetrics.yearsDiff.toFixed(2)} yrs` : 'N/A'}
                </p>
              </div>
              <div className="bg-gray-50 rounded-lg p-4 text-center">
                <p className="text-xs text-gray-500">Adds / Trims</p>
                <p className="text-lg font-semibold text-gray-800">
                  {snapshotComparisonSummary.addedPositions} / {snapshotComparisonSummary.trimmedPositions}
                </p>
                <p className="text-xs text-gray-500 mt-1">New {snapshotComparisonSummary.newPositions} · Sold {snapshotComparisonSummary.soldPositions}</p>
              </div>
              <div className="bg-gray-50 rounded-lg p-4 text-center">
                <p className="text-xs text-gray-500">Price-Only Moves</p>
                <p className="text-lg font-semibold text-gray-800">{snapshotComparisonSummary.priceOnlyMoves}</p>
                <p className="text-xs text-gray-500 mt-1">Unchanged {snapshotComparisonSummary.unchangedPositions}</p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left">
                  <tr>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">
                      <button
                        type="button"
                        onClick={() => handleComparisonSort('ticker')}
                        className="inline-flex items-center gap-1 text-gray-600 hover:text-gray-900"
                      >
                        Ticker <span className="text-[10px]">{sortIcon('ticker')}</span>
                      </button>
                    </th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Qty (From → To)</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Price (From → To)</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">
                      <button
                        type="button"
                        onClick={() => handleComparisonSort('valueChange')}
                        className="inline-flex items-center gap-1 text-gray-600 hover:text-gray-900"
                      >
                        Value Change <span className="text-[10px]">{sortIcon('valueChange')}</span>
                      </button>
                    </th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">
                      <button
                        type="button"
                        onClick={() => handleComparisonSort('weightChange')}
                        className="inline-flex items-center gap-1 text-gray-600 hover:text-gray-900"
                      >
                        Weight Δ <span className="text-[10px]">{sortIcon('weightChange')}</span>
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {sortedSnapshotComparisonRows.map(row => (
                    <tr key={row.ticker}>
                      <td className="px-4 py-2 text-gray-900 font-medium">{row.ticker}</td>
                      <td className="px-4 py-2 text-gray-700">{row.status}</td>
                      <td className="px-4 py-2 text-gray-700">
                        {row.startQty} → {row.endQty}{' '}
                        {row.qtyChange !== 0 && (
                          <span className={row.qtyChange > 0 ? 'text-green-600' : 'text-red-600'}>
                            ({row.qtyChange > 0 ? '+' : ''}{row.qtyChange}
                            {row.qtyChangePercent !== null ? `, ${formatPercentage(row.qtyChangePercent)}` : ''})
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2 text-gray-700">
                        {formatCurrency(row.startPrice)} → {formatCurrency(row.endPrice)}{' '}
                        {row.priceChange !== 0 && row.priceChangePercent !== null && (
                          <span className={row.priceChange > 0 ? 'text-green-600' : 'text-red-600'}>
                            ({row.priceChange > 0 ? '+' : ''}{formatPercentage(row.priceChangePercent)})
                          </span>
                        )}
                      </td>
                      <td className={`px-4 py-2 font-medium ${row.valueChange >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                        {formatCurrency(row.valueChange)}
                      </td>
                      <td className={`px-4 py-2 font-medium ${row.weightChange >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                        {row.weightChange >= 0 ? '+' : ''}{row.weightChange.toFixed(2)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-gray-500 mt-2">
              Returns and CAGR are based on total value changes between snapshots and do not adjust for external cash flows.
            </p>
          </>
        )}
      </div>

      {/* Month-End Summary */}
      <div className="bg-white rounded-xl shadow-lg p-6">
        <div className="flex items-center gap-3 mb-2">
          <Calendar className="w-5 h-5 text-blue-600" />
          <div>
            <h3 className="text-lg font-semibold text-gray-800">Month-End Summary</h3>
            <p className="text-xs text-gray-500">One row per month, from the last snapshot of each month — holdings, weights and activity vs the prior month-end.</p>
          </div>
        </div>
        {snapshots.length === 0 ? (
          <p className="text-sm text-gray-500 mt-2">No snapshots yet. Create one from the Portfolio Tracker to capture your holdings.</p>
        ) : (
          <div className="mt-4 space-y-3">
            {monthEndSummaries.map(summary => {
              const isExpanded = resolvedExpandedMonthKey === summary.key;
              const holdingCount = summary.rows.filter(row => row.activity !== 'Sold').length;
              return (
                <div key={summary.key} className="border border-gray-200 rounded-lg overflow-hidden">
                  <button
                    type="button"
                    onClick={() => toggleMonthExpanded(summary.key)}
                    className="w-full flex items-center justify-between gap-4 px-4 py-3 bg-gray-50 hover:bg-gray-100 text-left"
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <span className="text-gray-500 text-sm">{isExpanded ? '▾' : '▸'}</span>
                      <span className="font-semibold text-gray-800">{summary.label}</span>
                      <span className="text-xs text-gray-500">as of {format(new Date(summary.monthEndSnapshot.snapshot_at), 'MMM dd, yyyy HH:mm')}</span>
                    </span>
                    <span className="flex items-center gap-5 text-sm shrink-0">
                      <span className="text-gray-700 font-medium">{formatCurrency(summary.monthEndSnapshot.total_value)}</span>
                      <span className="text-gray-500">{holdingCount} stocks</span>
                      <span className="flex items-center gap-1">
                        <span className="text-xs text-gray-400">Return</span>
                        <span className={`font-medium ${summary.returnVsPrior === null ? 'text-gray-500' : summary.returnVsPrior >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                          {summary.returnVsPrior === null ? '—' : formatPercentage(summary.returnVsPrior)}
                        </span>
                      </span>
                    </span>
                  </button>
                  {isExpanded && (
                    summary.rows.length === 0 ? (
                      <p className="text-sm text-gray-500 px-4 py-3">No holdings captured for this snapshot.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead className="bg-gray-50 text-left">
                            <tr>
                              <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Stock</th>
                              <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">% of Portfolio</th>
                              <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Recent Activity</th>
                              <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Shares</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {summary.rows.map(row => (
                              <tr key={row.ticker}>
                                <td className="px-4 py-2 text-gray-900 font-medium">{row.ticker}</td>
                                <td className="px-4 py-2 text-blue-600 font-medium">
                                  {row.weightPercent === null ? '—' : `${row.weightPercent.toFixed(2)}%`}
                                </td>
                                <td className={`px-4 py-2 font-medium ${row.activity === 'Buy' || row.activity === 'Add' ? 'text-green-600' : row.activity === 'Reduce' || row.activity === 'Sold' ? 'text-red-600' : 'text-gray-500'}`}>
                                  {row.activity === 'Add' && row.activityPercent !== null
                                    ? `Add ${formatPercentage(row.activityPercent)}`
                                    : row.activity === 'Reduce' && row.activityPercent !== null
                                      ? `Reduce ${formatPercentage(Math.abs(row.activityPercent))}`
                                      : row.activity}
                                </td>
                                <td className="px-4 py-2 text-gray-700">{row.shares}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )
                  )}
                </div>
              );
            })}
          </div>
        )}
        <p className="text-xs text-gray-500 mt-3">
          Month-end is the last snapshot taken that month — months with no snapshot are skipped. Activity compares share counts with the last snapshot of the prior month; the first month with snapshots has no prior month to compare against. Returns do not adjust for external cash flows.
        </p>
      </div>

      <div className="bg-white rounded-xl shadow-lg p-6">
        <div className="flex items-center justify-between gap-4 mb-4 flex-wrap">
          <div>
            <h3 className="text-lg font-semibold text-gray-800">Snapshot Holdings Breakdown</h3>
            <p className="text-xs text-gray-500">Inspect stock-level weights, value, and return for a specific snapshot.</p>
          </div>
          <select
            value={selectedSnapshotId}
            onChange={(event) => setSelectedSnapshotId(event.target.value)}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500"
            disabled={snapshots.length === 0}
          >
            {snapshots.map(snapshot => (
              <option key={snapshot.id} value={snapshot.id}>
                {format(new Date(snapshot.snapshot_at), 'MMM dd, yyyy HH:mm')}
              </option>
            ))}
          </select>
        </div>
        {loadingHoldings ? (
          <div className="text-center py-8">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
            <p className="text-gray-500 mt-2">Loading snapshot holdings...</p>
          </div>
        ) : selectedSnapshotHoldings.length === 0 ? (
          <p className="text-sm text-gray-500">No holdings captured for this snapshot yet.</p>
        ) : (
          <>
            {selectedSnapshot && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                <div className="bg-gray-50 rounded-lg p-4 text-center">
                  <p className="text-xs text-gray-500">Snapshot Value</p>
                  <p className="text-lg font-semibold text-gray-800">{formatCurrency(selectedSnapshot.total_value)}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-4 text-center">
                  <p className="text-xs text-gray-500">Snapshot Cost</p>
                  <p className="text-lg font-semibold text-gray-800">{formatCurrency(selectedSnapshot.total_cost)}</p>
                </div>
                <div className="bg-gray-50 rounded-lg p-4 text-center">
                  <p className="text-xs text-gray-500">Snapshot Return</p>
                  <p className={`text-lg font-semibold ${selectedSnapshot.total_return >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                    {formatPercentage(selectedSnapshot.total_return)}
                  </p>
                </div>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left">
                  <tr>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Ticker</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Weight %</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Total Value</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Total Cost</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Total Return</th>
                    <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase tracking-wider">Price (Buy → Current)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {sortedHoldings.map(holding => (
                    <tr key={holding.id}>
                      <td className="px-4 py-2 text-gray-900 font-medium">{holding.ticker}</td>
                      <td className="px-4 py-2 text-blue-600 font-medium">{holding.weight_percent.toFixed(2)}%</td>
                      <td className="px-4 py-2 text-gray-900">{formatCurrency(holding.total_value)}</td>
                      <td className="px-4 py-2 text-gray-700">{formatCurrency(holding.total_cost)}</td>
                      <td className={`px-4 py-2 font-medium ${holding.total_return >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                        {formatPercentage(holding.total_return)}
                      </td>
                      <td className="px-4 py-2 text-gray-700">
                        {formatCurrency(holding.buy_price)} → {formatCurrency(holding.current_price)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
