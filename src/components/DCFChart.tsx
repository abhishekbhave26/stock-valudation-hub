import { useMemo } from 'react';
import {
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
} from 'recharts';
import { DCFInputs } from '../types';
import { getScenarioResults, formatCurrency } from '../utils/dcf';

// Live DCF visualization shared by the add form (StockInput) and the
// watchlist edit dialog (StockWatchlist). It reads the exact form state
// the inputs write to — no separate state — and computes every series
// through getScenarioResults, the same math behind the fair values, so
// the chart can never drift from the numbers: growth compounding,
// share-count adjustment (year-Y price divided by (1+r)^Y) and the
// desired-return discounting inside fair value all come from utils/dcf.
//
// Left axis: implied stock price per case (projected metric x multiple,
// share-count adjusted). Right axis: projected per-share metric (EPS,
// sales/share, ...) per case, dashed. Horizontal lines: current price
// and base-case fair value.

const CASE_COLORS = {
  bear: '#dc2626', // red-600, matches bear case box
  base: '#2563eb', // blue-600, matches base case box
  bull: '#16a34a', // green-600, matches bull case box
} as const;

interface DCFChartProps {
  inputs: DCFInputs;
  /** Calendar year of "Year 0" (the base metric year). Defaults to now. */
  baseYear?: number;
}

const metricLabel = (metric: DCFInputs['valuationMetric']): string => {
  switch (metric) {
    case 'P/E': return 'EPS';
    case 'P/S':
    case 'EV/Sales': return 'Sales/share';
    case 'P/FCF': return 'FCF/share';
    case 'P/OCF': return 'OCF/share';
    case 'P/B': return 'Book/share';
    case 'EV/EBITDA': return 'EBITDA/share';
    default: return 'Metric/share';
  }
};

const compactUsd = (value: number): string =>
  Math.abs(value) >= 1000
    ? `$${(value / 1000).toFixed(1)}k`
    : `$${value.toFixed(0)}`;

// Right-axis (per-share metric) ticks: precision scales with magnitude so
// adjacent ticks never round to the same label (e.g. EPS 2.4/2.9/3.4 all
// rendering as "$2"/"$3" duplicates at narrow widths).
const metricTick = (value: number): string => {
  const abs = Math.abs(value);
  if (abs >= 1000) return `$${(value / 1000).toFixed(1)}k`;
  if (abs >= 100) return `$${value.toFixed(0)}`;
  if (abs >= 10) return `$${value.toFixed(1)}`;
  return `$${value.toFixed(2)}`;
};

export default function DCFChart({ inputs, baseYear }: DCFChartProps) {
  const year0 = baseYear ?? new Date().getFullYear();
  const label = metricLabel(inputs.valuationMetric);

  const { data, baseFairValue, sensitivity, ready } = useMemo(() => {
    const baseReady =
      Number.isFinite(inputs.baseMetricPerShare) && inputs.baseMetricPerShare !== 0 &&
      Number.isFinite(inputs.valuationMultiple) &&
      Array.isArray(inputs.growthRates) && inputs.growthRates.length === 5 &&
      inputs.growthRates.every(rate => Number.isFinite(rate));
    if (!baseReady) {
      return { data: [], baseFairValue: null, sensitivity: null, ready: false };
    }

    const base = getScenarioResults(inputs, 'base');
    const bear = getScenarioResults(inputs, 'bear');
    const bull = getScenarioResults(inputs, 'bull');
    if (!base) {
      return { data: [], baseFairValue: null, sensitivity: null, ready: false };
    }

    // Year 0: metric is the base metric; implied price is base metric x
    // each case's multiple (what the multiple says the stock is worth
    // on today's metric, before growth/share-count effects).
    const points = [
      {
        year: year0,
        basePrice: inputs.baseMetricPerShare * inputs.valuationMultiple,
        bearPrice: bear && inputs.bearCase
          ? inputs.baseMetricPerShare * inputs.bearCase.valuationMultiple
          : null,
        bullPrice: bull && inputs.bullCase
          ? inputs.baseMetricPerShare * inputs.bullCase.valuationMultiple
          : null,
        baseMetric: inputs.baseMetricPerShare,
        bearMetric: bear ? inputs.baseMetricPerShare : null,
        bullMetric: bull ? inputs.baseMetricPerShare : null,
      },
      ...base.projectedPrices.map((price, index) => ({
        year: year0 + index + 1,
        basePrice: price,
        bearPrice: bear ? bear.projectedPrices[index] : null,
        bullPrice: bull ? bull.projectedPrices[index] : null,
        baseMetric: base.projectedValues[index],
        bearMetric: bear ? bear.projectedValues[index] : null,
        bullMetric: bull ? bull.projectedValues[index] : null,
      })),
    ];

    // Sensitivity of base fair value to the two inputs people play with
    // most: multiple +/-2x and every growth rate +/-2pp. Same math,
    // perturbed inputs.
    const fvWith = (patch: Partial<DCFInputs>): number | null => {
      const result = getScenarioResults({ ...inputs, ...patch }, 'base');
      return result && Number.isFinite(result.fairValue) ? result.fairValue : null;
    };
    const sens = {
      multipleDown: fvWith({ valuationMultiple: inputs.valuationMultiple - 2 }),
      multipleUp: fvWith({ valuationMultiple: inputs.valuationMultiple + 2 }),
      growthDown: fvWith({ growthRates: inputs.growthRates.map(rate => rate - 2) }),
      growthUp: fvWith({ growthRates: inputs.growthRates.map(rate => rate + 2) }),
    };

    return { data: points, baseFairValue: base.fairValue, sensitivity: sens, ready: true };
  }, [inputs, year0]);

  if (!ready) {
    return (
      <div className="border border-gray-200 rounded-lg p-4 bg-white">
        <h5 className="font-medium text-gray-700 mb-1">DCF Projection</h5>
        <p className="text-xs text-gray-500">
          Enter a base metric, multiple and growth rates to see the projected {label} and
          implied price paths for the bear / base / bull cases.
        </p>
      </div>
    );
  }

  const sensCell = (value: number | null) =>
    value === null ? '—' : formatCurrency(value);

  return (
    <div className="border border-gray-200 rounded-lg p-3 sm:p-4 bg-white min-w-0 overflow-hidden">
      <h5 className="font-medium text-gray-700 mb-1">DCF Projection — play with the inputs</h5>
      <p className="text-xs text-gray-500 mb-2">
        Solid: implied price ({label} × multiple, share-count adjusted). Dashed: projected {label}.
        Updates live as you edit.
      </p>
      <div className="w-full min-w-0" style={{ height: 300 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 16, right: 4, bottom: 4, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis dataKey="year" type="category" interval={0} tick={{ fontSize: 11 }} tickMargin={4} />
            <YAxis
              yAxisId="price"
              orientation="left"
              tick={{ fontSize: 11 }}
              tickFormatter={compactUsd}
              tickCount={5}
              width={48}
              domain={['auto', 'auto']}
            />
            <YAxis
              yAxisId="metric"
              orientation="right"
              tick={{ fontSize: 11 }}
              tickFormatter={metricTick}
              tickCount={5}
              width={44}
              domain={['auto', 'auto']}
            />
            <Tooltip
              isAnimationActive={false}
              wrapperStyle={{ pointerEvents: 'none', zIndex: 10 }}
              formatter={(value: number | string, name: string) => [
                typeof value === 'number' ? formatCurrency(value) : value,
                name,
              ]}
              labelFormatter={(year: number) => `Year ${year}`}
            />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            {Number.isFinite(inputs.currentPrice) && inputs.currentPrice > 0 && (
              <ReferenceLine
                yAxisId="price"
                y={inputs.currentPrice}
                stroke="#111827"
                strokeDasharray="6 4"
                label={{ value: 'Current', fontSize: 11, fill: '#111827', position: 'insideTopRight', offset: 6 }}
              />
            )}
            {baseFairValue !== null && Number.isFinite(baseFairValue) && (
              <ReferenceLine
                yAxisId="price"
                y={baseFairValue}
                stroke={CASE_COLORS.base}
                strokeDasharray="2 4"
                label={{ value: 'Base FV', fontSize: 11, fill: CASE_COLORS.base, position: 'insideBottomRight', offset: 6 }}
              />
            )}
            <Line yAxisId="price" type="monotone" dataKey="bearPrice" name="Bear price" stroke={CASE_COLORS.bear} strokeWidth={2} dot={{ r: 3 }} connectNulls />
            <Line yAxisId="price" type="monotone" dataKey="basePrice" name="Base price" stroke={CASE_COLORS.base} strokeWidth={2.5} dot={{ r: 3 }} connectNulls />
            <Line yAxisId="price" type="monotone" dataKey="bullPrice" name="Bull price" stroke={CASE_COLORS.bull} strokeWidth={2} dot={{ r: 3 }} connectNulls />
            <Line yAxisId="metric" type="monotone" dataKey="bearMetric" name={`Bear ${label}`} stroke={CASE_COLORS.bear} strokeWidth={1.5} strokeDasharray="5 4" dot={false} connectNulls />
            <Line yAxisId="metric" type="monotone" dataKey="baseMetric" name={`Base ${label}`} stroke={CASE_COLORS.base} strokeWidth={1.5} strokeDasharray="5 4" dot={false} connectNulls />
            <Line yAxisId="metric" type="monotone" dataKey="bullMetric" name={`Bull ${label}`} stroke={CASE_COLORS.bull} strokeWidth={1.5} strokeDasharray="5 4" dot={false} connectNulls />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {sensitivity && baseFairValue !== null && (
        <div className="mt-3 overflow-x-auto min-w-0">
          <table className="w-full text-[11px] sm:text-sm border border-gray-200 rounded">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-1.5 sm:px-2 py-1 text-left font-medium text-gray-600 whitespace-nowrap">Base FV</th>
                <th className="px-1.5 sm:px-2 py-1 text-left font-medium text-gray-600 whitespace-nowrap">−2× mult</th>
                <th className="px-1.5 sm:px-2 py-1 text-left font-medium text-gray-600 whitespace-nowrap">+2× mult</th>
                <th className="px-1.5 sm:px-2 py-1 text-left font-medium text-gray-600 whitespace-nowrap">Growth −2pp</th>
                <th className="px-1.5 sm:px-2 py-1 text-left font-medium text-gray-600 whitespace-nowrap">Growth +2pp</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="px-1.5 sm:px-2 py-1 font-medium text-blue-600 whitespace-nowrap">{formatCurrency(baseFairValue)}</td>
                <td className="px-1.5 sm:px-2 py-1 whitespace-nowrap">{sensCell(sensitivity.multipleDown)}</td>
                <td className="px-1.5 sm:px-2 py-1 whitespace-nowrap">{sensCell(sensitivity.multipleUp)}</td>
                <td className="px-1.5 sm:px-2 py-1 whitespace-nowrap">{sensCell(sensitivity.growthDown)}</td>
                <td className="px-1.5 sm:px-2 py-1 whitespace-nowrap">{sensCell(sensitivity.growthUp)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
