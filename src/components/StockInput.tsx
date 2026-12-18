import React, { useState } from 'react';
import { Search, TrendingUp, RefreshCw } from 'lucide-react';
import { DCFInputs, DCFScenarioInputs } from '../types';
import { useTaxonomy } from '../hooks/useTaxonomy';
import TaxonomyMultiSelect from './TaxonomyMultiSelect';
import NumericInput from './NumericInput';
import DCFChart from './DCFChart';
import { stockPriceService } from '../services/stockPriceService';

interface StockInputProps {
  onCalculate: (data: DCFInputs) => void;
  loading: boolean;
}

// Empty scenario inputs show as blank, never pre-filled from the base
// case: a bear/bull case stays unset until all of its numbers are typed.
const EMPTY_SCENARIO: DCFScenarioInputs = {
  growthRates: [NaN, NaN, NaN, NaN, NaN],
  valuationMultiple: NaN
};

const scenarioNumber = (value: number | undefined): number | '' =>
  value !== undefined && Number.isFinite(value) ? value : '';

export default function StockInput({ onCalculate, loading }: StockInputProps) {
  const [formData, setFormData] = useState<DCFInputs>({
    ticker: '',
    currentPrice: 0,
    valuationMetric: 'P/S' as const,
    valuationMultiple: 25,
    baseMetricPerShare: 0,
    desiredReturn: 15,
    growthRates: [15, 12, 10, 8, 6],
    // Default 0 = no dilution/buyback adjustment; fair values are
    // unchanged until a non-zero rate is entered deliberately.
    shareCountChangeRate: 0,
    category: [],
    region: []
  });
  const [fetchingPrice, setFetchingPrice] = useState(false);
  // Dropdown options come from the taxonomy registry (seed list while the
  // registry table does not exist yet). The add form loads no rows, so no
  // in-use names are passed in — a custom name typed here is saved on the
  // stock and joins the options from the watchlist onward.
  const { options: categoryOptions } = useTaxonomy('category', []);
  const { options: regionOptions } = useTaxonomy('region', []);

  const handleInputChange = (field: keyof DCFInputs, value: any) => {
    setFormData(prev => ({
      ...prev,
      [field]: value
    }));
  };

  const handleGrowthRateChange = (year: number, value: number) => {
    setFormData(prev => ({
      ...prev,
      growthRates: prev.growthRates.map((rate, index) => 
        index === year ? value : rate
      )
    }));
  };

  const handleScenarioMultipleChange = (scenario: 'bearCase' | 'bullCase', value: number) => {
    setFormData(prev => ({
      ...prev,
      [scenario]: {
        growthRates: prev[scenario]?.growthRates ?? [...EMPTY_SCENARIO.growthRates],
        valuationMultiple: value
      }
    }));
  };

  const handleScenarioGrowthRateChange = (scenario: 'bearCase' | 'bullCase', year: number, value: number) => {
    setFormData(prev => {
      const current = prev[scenario] ?? EMPTY_SCENARIO;
      return {
        ...prev,
        [scenario]: {
          growthRates: current.growthRates.map((rate, index) =>
            index === year ? value : rate
          ),
          valuationMultiple: current.valuationMultiple
        }
      };
    });
  };

  const handleClearScenario = (scenario: 'bearCase' | 'bullCase') => {
    setFormData(prev => {
      const next = { ...prev };
      delete next[scenario];
      return next;
    });
  };

  const renderScenarioSection = (
    scenario: 'bearCase' | 'bullCase',
    title: string,
    accent: string
  ) => {
    const data = formData[scenario];
    const isSet = !!data && (
      data.growthRates.some(rate => Number.isFinite(rate)) ||
      Number.isFinite(data.valuationMultiple)
    );
    return (
      <div className={`border rounded-lg p-4 ${accent}`}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold text-gray-800">{title} (optional)</h3>
          {isSet && (
            <button
              type="button"
              onClick={() => handleClearScenario(scenario)}
              className="text-xs text-gray-500 hover:text-red-600 underline"
            >
              Clear
            </button>
          )}
        </div>
        <p className="text-xs text-gray-500 mb-4">
          Same inputs as the base case — per-year growth rates and a valuation multiple.
          Leave blank and the {title.toLowerCase()} stays unset.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Valuation Multiple
            </label>
            <NumericInput
              value={scenarioNumber(data?.valuationMultiple)}
              onChange={(value) => handleScenarioMultipleChange(scenario, value)}
              className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              placeholder="e.g., 18"
              step="0.1"
            />
          </div>
        </div>
        <div className="grid grid-cols-5 gap-4">
          {(data?.growthRates ?? EMPTY_SCENARIO.growthRates).map((rate, index) => (
            <div key={index}>
              <label className="block text-sm text-gray-600 mb-1 text-center">
                Year {index + 1}
              </label>
              <NumericInput
                value={scenarioNumber(rate)}
                onChange={(value) => handleScenarioGrowthRateChange(scenario, index, value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-center"
                step="0.1"
              />
            </div>
          ))}
        </div>
      </div>
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onCalculate(formData);
  };

  const handleFetchCurrentPrice = async () => {
    if (!formData.ticker) return;
    
    setFetchingPrice(true);
    try {
      const priceData = await stockPriceService.getStockPrice(formData.ticker);
      if (priceData) {
        setFormData(prev => ({
          ...prev,
          currentPrice: priceData.price
        }));
      } else {
        console.error('No price data received for', formData.ticker);
      }
    } catch (error) {
      console.error('Failed to fetch current price:', error);
    } finally {
      setFetchingPrice(false);
    }
  };
  // Short display labels keep the full metric name readable in the
  // select (the long "Price-to-..." labels clipped in the edit form).
  // `value` is unchanged; `fullLabel` keeps the complete name
  // discoverable via the select's title tooltip. Same list as the
  // StockWatchlist edit form.
  const valuationMetrics = [
    { value: 'P/S', label: 'Sales (P/S)', fullLabel: 'Price-to-Sales (P/S)' },
    { value: 'P/E', label: 'Earnings (P/E)', fullLabel: 'Price-to-Earnings (P/E)' },
    { value: 'P/FCF', label: 'Free Cash Flow (P/FCF)', fullLabel: 'Price-to-Free Cash Flow (P/FCF)' },
    { value: 'P/B', label: 'Book Value (P/B)', fullLabel: 'Price-to-Book (P/B)' },
    { value: 'P/OCF', label: 'Operating Cash Flow (P/OCF)', fullLabel: 'Price-to-Operating Cash Flow (P/OCF)' },
    { value: 'EV/Sales', label: 'EV/Sales', fullLabel: 'EV/Sales' },
    { value: 'EV/EBITDA', label: 'EV/EBITDA', fullLabel: 'EV/EBITDA' }
  ];

  return (
    <div className="bg-white rounded-xl shadow-lg p-6">
      <div className="flex items-center gap-3 mb-6">
        <div className="p-2 bg-blue-100 rounded-lg">
          <TrendingUp className="w-6 h-6 text-blue-600" />
        </div>
        <h2 className="text-2xl font-bold text-gray-800">Stock Valuation Input</h2>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Basic Information */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Ticker Symbol
            </label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400" />
              <input
                type="text"
                value={formData.ticker}
                onChange={(e) => handleInputChange('ticker', e.target.value.toUpperCase())}
                className="w-full pl-10 pr-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="e.g., AAPL"
                required
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Current Price ($)
            </label>
            <div className="relative">
              <NumericInput
                value={formData.currentPrice || ''}
                onChange={(value) => handleInputChange('currentPrice', value)}
                className="w-full px-4 py-3 pr-12 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="e.g., 150.00"
                step="0.01"
                required
              />
              <button
                type="button"
                onClick={handleFetchCurrentPrice}
                disabled={!formData.ticker || fetchingPrice}
                className="absolute right-2 top-1/2 transform -translate-y-1/2 p-2 text-gray-400 hover:text-blue-600 disabled:opacity-50 disabled:cursor-not-allowed"
                title="Fetch current price"
              >
                <RefreshCw className={`w-4 h-4 ${fetchingPrice ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Desired Annual Return (%)
            </label>
            <NumericInput
              value={formData.desiredReturn}
              onChange={(value) => handleInputChange('desiredReturn', value)}
              className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              placeholder="e.g., 15"
              step="0.1"
              required
            />
          </div>

          <TaxonomyMultiSelect
            label="Category"
            options={categoryOptions}
            selected={formData.category ?? []}
            onChange={value => handleInputChange('category', value)}
            createPlaceholder="New category name"
          />

          <TaxonomyMultiSelect
            label="Region"
            options={regionOptions}
            selected={formData.region ?? []}
            onChange={value => handleInputChange('region', value)}
            createPlaceholder="New region name"
            exclusiveValue="Global"
          />
        </div>

        {/* Shared Inputs — Common to All Cases */}
        {/* The valuation metric and its base value are the same for the
            base, bear and bull cases, so they sit here once, above the
            three case boxes, instead of inside any one of them. */}
        <div className="border border-gray-200 bg-gray-50 rounded-lg p-4">
          <h3 className="text-lg font-semibold text-gray-800 mb-1">Common to All Cases</h3>
          <p className="text-xs text-gray-500 mb-4">
            The valuation metric and its base value are the same for the base, bear and bull cases.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="min-w-0">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Valuation Metric
              </label>
              <select
                value={formData.valuationMetric}
                onChange={(e) => handleInputChange('valuationMetric', e.target.value)}
                title={valuationMetrics.find(metric => metric.value === formData.valuationMetric)?.fullLabel ?? ''}
                className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                {valuationMetrics.map(metric => (
                  <option key={metric.value} value={metric.value}>
                    {metric.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Base Metric Per Share ({new Date().getFullYear()})
              </label>
              <NumericInput
                value={formData.baseMetricPerShare || ''}
                onChange={(value) => handleInputChange('baseMetricPerShare', value)}
                className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="e.g., 24.50"
                step="0.01"
                required
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Share Count Change (%/yr)
              </label>
              <NumericInput
                value={formData.shareCountChangeRate ?? 0}
                onChange={(value) => handleInputChange('shareCountChangeRate', value)}
                className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="e.g., -2 for buybacks, 3 for dilution"
                step="0.1"
              />
              <p className="text-xs text-gray-500 mt-1">
                Positive = dilution (lowers per-share fair value); negative = buybacks (raises it).
                0 = no effect. Caution: per-share metrics (EPS, FCF/share) may already embed
                expected dilution/buybacks — a non-zero rate can double-count.
              </p>
            </div>
          </div>
        </div>

        {/* Base Case */}
        <div className="border rounded-lg p-4 border-blue-200 bg-blue-50">
          <h3 className="text-lg font-semibold text-gray-800 mb-4">Base Case</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Valuation Multiple
              </label>
              <NumericInput
                value={formData.valuationMultiple}
                onChange={(value) => handleInputChange('valuationMultiple', value)}
                className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="e.g., 25"
                step="0.1"
                required
              />
            </div>
          </div>
          <div className="grid grid-cols-5 gap-4">
            {formData.growthRates.map((rate, index) => (
              <div key={index}>
                <label className="block text-sm text-gray-600 mb-1 text-center">
                  Year {index + 1}
                </label>
                <NumericInput
                  value={rate}
                  onChange={(value) => handleGrowthRateChange(index, value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-center"
                  step="0.1"
                />
              </div>
            ))}
          </div>
        </div>

        {/* Bear / Bull Case Projections */}
        {renderScenarioSection('bearCase', 'Bear Case', 'border-red-200 bg-red-50')}
        {renderScenarioSection('bullCase', 'Bull Case', 'border-green-200 bg-green-50')}

        {/* Live visualization of the same form state — editing any
            multiple/growth/base metric/share-count/desired return above
            moves the paths and fair value immediately. */}
        <DCFChart inputs={formData} />

        <button
          type="submit"
          disabled={loading}
          className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-semibold py-3 px-6 rounded-lg transition-colors duration-200 flex items-center justify-center gap-2"
        >
          {loading ? (
            <>
              <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white"></div>
              Calculating...
            </>
          ) : (
            <>
              <TrendingUp className="w-5 h-5" />
              Calculate Fair Value
            </>
          )}
        </button>
      </form>
    </div>
  );
}
