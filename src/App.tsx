import React, { useEffect, useState } from 'react';
import { Calculator, Wallet, BarChart3, Eye, LogOut, User, Lock, MessageSquare, FlaskConical } from 'lucide-react';
import DCFCalculator from './components/DCFCalculator';
import PortfolioTracker from './components/PortfolioTracker';
import PortfolioAnalytics from './components/PortfolioAnalytics';
import StockWatchlist from './components/StockWatchlist';
import ScenarioSimulation from './components/ScenarioSimulation';
import AboutUs from './components/AboutUs';
import ContactUs from './components/ContactUs';
import AuthForm from './components/AuthForm';
import ChangePasswordForm from './components/ChangePasswordForm';
import { useAuth } from './hooks/useAuth';
import { supabase, isSupabaseConfigured } from './lib/supabase';

function App() {
  const { user, loading: authLoading, error: authError, signIn, signUp, signOut, resetPassword, updatePassword } = useAuth();
  const [activeTab, setActiveTab] = useState<'watchlist' | 'dcf' | 'portfolio' | 'analytics' | 'simulation' | 'about' | 'contact'>('watchlist');
  const [authFormLoading, setAuthFormLoading] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isDarkMode, setIsDarkMode] = useState(false);

  useEffect(() => {
    const savedPreference = localStorage.getItem('theme');
    if (savedPreference === 'dark') {
      setIsDarkMode(true);
      document.documentElement.classList.add('dark');
      return;
    }
    setIsDarkMode(false);
    document.documentElement.classList.remove('dark');
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
    localStorage.setItem('theme', isDarkMode ? 'dark' : 'light');
  }, [isDarkMode]);

  const handleLogin = async (email: string, password: string) => {
    setAuthFormLoading(true);
    try {
      await signIn(email, password);
    } catch (error) {
      // Error is handled by useAuth hook
    } finally {
      setAuthFormLoading(false);
    }
  };

  const handleSignUp = async (email: string, password: string, username: string) => {
    setAuthFormLoading(true);
    try {
      await signUp(email, password, username);
    } catch (error) {
      // Error is handled by useAuth hook
    } finally {
      setAuthFormLoading(false);
    }
  };

  const handleForgotPassword = async (email: string) => {
    setAuthFormLoading(true);
    try {
      await resetPassword(email);
    } catch (error) {
      // Error is handled by useAuth hook
    } finally {
      setAuthFormLoading(false);
    }
  };

  const handleChangePassword = async (newPassword: string) => {
    try {
      await updatePassword(newPassword);
      setShowChangePassword(false);
    } catch (error) {
      // Error is handled by useAuth hook
    }
  };

  const handleLogout = async () => {
    try {
      await signOut();
    } catch (error) {
      console.error('Logout error:', error);
    }
  };

  const tabs = [
    { id: 'watchlist', label: 'Stock Watchlist', icon: Eye },
    { id: 'dcf', label: 'DCF Valuation', icon: Calculator },
    { id: 'portfolio', label: 'Portfolio Tracker', icon: Wallet },
    { id: 'analytics', label: 'Portfolio Analytics', icon: BarChart3 },
    { id: 'simulation', label: 'Scenario Simulation', icon: FlaskConical },
    { id: 'about', label: 'About Us', icon: User },
    { id: 'contact', label: 'Contact', icon: MessageSquare }
  ];

  const handleSaveStock = async (stockData: any) => {
    setSaveError(null);
    if (!user?.email) {
      setSaveError('Your session has expired. Please sign in again, then re-save the stock.');
      return;
    }
    try {
      // Check if stock already exists in watchlist
      const { data: existingStock, error: checkError } = await supabase
        .from('saved_stocks')
        .select('id, ticker')
        .ilike('ticker', stockData.ticker.trim())
        .eq('user_email', user?.email)
        .limit(1);

      if (checkError) throw checkError;

      if (existingStock && existingStock.length > 0) {
        setSaveError(`${stockData.ticker} already exists in your watchlist (a saved row with this ticker was found for your account, even if search/filter does not show it). Please edit it from the Stock Watchlist tab instead of adding a duplicate.`);
        return;
      }

      // Check watchlist limit before saving
      const { data: existingStocks, error: countError } = await supabase
        .from('saved_stocks')
        .select('id', { count: 'exact' })
        .eq('user_email', user?.email);

      if (countError) throw countError;

      const currentCount = existingStocks?.length || 0;
      const WATCHLIST_LIMIT = 500;

      // Check if adding new stock would exceed limit
      if (currentCount >= WATCHLIST_LIMIT) {
        setSaveError(`You've reached the maximum limit of ${WATCHLIST_LIMIT} stocks in your watchlist. Please remove some stocks before adding new ones.`);
        return;
      }

      // Insert new stock
      const { error } = await supabase
        .from('saved_stocks')
        .insert([{
          ticker: stockData.ticker.trim().toUpperCase(),
          current_price: stockData.currentPrice,
          fair_value: stockData.fairValue,
          expected_return: stockData.expectedReturn,
          cagr: stockData.cagr,
          buy_target: stockData.buyTarget,
          dcf_inputs: stockData.dcfInputs,
          notes: stockData.notes,
          user_email: user?.email,
          is_favorite: false
        }]);

      if (error) throw error;
      
      // Switch to watchlist tab to show the saved stock
      setActiveTab('watchlist');
    } catch (error) {
      // Surface the failure — a silent console-only error made Save
      // look like a no-op (Dec 17, 2026 AAPL add). Include the
      // Supabase message so the cause (RLS/session/constraint) is
      // visible without opening devtools.
      console.error('Error saving stock:', error);
      const message = error instanceof Error ? error.message : JSON.stringify(error);
      setSaveError(`Could not save ${stockData.ticker} to your watchlist: ${message}`);
    }
  };

  // Show a clear error page when Supabase env vars are not set in the deployment
  if (!isSupabaseConfigured) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white rounded-xl shadow-lg p-8 text-center">
          <div className="w-16 h-16 bg-amber-100 rounded-full flex items-center justify-center mx-auto mb-4">
            <svg className="w-8 h-8 text-amber-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
          </div>
          <h1 className="text-xl font-bold text-gray-900 mb-2">App Not Configured</h1>
          <p className="text-gray-600 mb-6">
            The Supabase environment variables are missing from this deployment.
            The app cannot connect to the database without them.
          </p>
          <div className="bg-gray-50 rounded-lg p-4 text-left mb-6">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">Required environment variables</p>
            <div className="space-y-2">
              {(['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY'] as const).map(key => (
                <div key={key} className="flex items-center gap-2">
                  <span className="inline-block w-2.5 h-2.5 rounded-full bg-red-400 flex-shrink-0" />
                  <code className="text-sm font-mono text-gray-800">{key}</code>
                </div>
              ))}
            </div>
          </div>
          <p className="text-sm text-gray-500">
            In Netlify: go to <strong>Site settings → Environment variables</strong>, add these
            two variables with your Supabase project values, then <strong>trigger a new deploy</strong>.
          </p>
        </div>
      </div>
    );
  }

  // Show loading spinner while checking auth
  if (authLoading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  // Show auth form if not logged in
  if (!user) {
    return (
      <AuthForm
        onLogin={handleLogin}
        onSignUp={handleSignUp}
        onForgotPassword={handleForgotPassword}
        loading={authFormLoading}
        error={authError}
      />
    );
  }

  // Show change password form if requested
  if (showChangePassword) {
    return (
      <ChangePasswordForm
        onChangePassword={handleChangePassword}
        onCancel={() => setShowChangePassword(false)}
        loading={authLoading}
        error={authError}
      />
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-slate-800 overflow-x-hidden">
      {/* Header */}
      <header className="bg-white shadow-sm border-b border-gray-200 dark:bg-slate-800 dark:border-slate-600">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
              <div className="p-2 bg-blue-600 rounded-lg">
                <BarChart3 className="w-6 h-6 text-white" />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-bold text-gray-900 dark:text-white truncate">StockValuation Pro</h1>
                <p className="text-xs sm:text-sm text-gray-500 dark:text-slate-400 hidden sm:block">DCF Analysis & Portfolio Tracking</p>
              </div>
            </div>
            <div className="flex items-center gap-2 sm:gap-4 flex-shrink-0">
              <div className="relative group">
                <button
                  type="button"
                  className="flex items-center gap-2 px-3 py-2 text-sm text-gray-600 hover:text-gray-800 hover:bg-gray-100 dark:text-slate-200 dark:hover:text-white dark:hover:bg-slate-700 rounded-lg transition-colors"
                >
                  <User className="w-4 h-4" />
                  <span className="truncate max-w-32">{user.user_metadata?.username || user.email}</span>
                </button>
                <div className="absolute right-0 mt-2 w-56 rounded-lg border border-gray-200 bg-white shadow-lg opacity-0 invisible translate-y-1 transition-all duration-150 group-hover:opacity-100 group-hover:visible group-hover:translate-y-0 group-focus-within:opacity-100 group-focus-within:visible group-focus-within:translate-y-0 dark:border-slate-600 dark:bg-slate-800">
                  <div className="py-2">
                    <button
                      type="button"
                      onClick={() => setShowChangePassword(true)}
                      className="flex w-full items-center gap-2 px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      <Lock className="w-4 h-4" />
                      Change Password
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsDarkMode((prev) => !prev)}
                      className="flex w-full items-center justify-between gap-2 px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 dark:text-slate-200 dark:hover:bg-slate-700"
                      role="switch"
                      aria-checked={isDarkMode}
                    >
                      <span className="flex items-center gap-2">
                        <span className="h-2.5 w-2.5 rounded-full bg-blue-500"></span>
                        Toggle Mode
                      </span>
                      <span className="text-xs text-gray-500 dark:text-slate-400">
                        {isDarkMode ? 'Dark' : 'Light'}
                      </span>
                    </button>
                    <div className="my-1 border-t border-gray-100 dark:border-slate-700"></div>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="flex w-full items-center gap-2 px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      <LogOut className="w-4 h-4" />
                      Logout
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Navigation Tabs */}
      <nav className="bg-white border-b border-gray-200 dark:bg-slate-800 dark:border-slate-600">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex space-x-2 sm:space-x-4 overflow-x-auto scrollbar-hide">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id as typeof activeTab)}
                  className={`flex items-center gap-1 sm:gap-2 py-4 px-2 sm:px-3 lg:px-4 border-b-2 font-medium text-xs sm:text-sm transition-colors whitespace-nowrap ${
                    activeTab === tab.id
                      ? 'border-blue-500 text-blue-600 dark:text-blue-300'
                      : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:border-slate-500'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span className="hidden sm:inline lg:inline">{tab.label}</span>
                  <span className="sm:hidden">
                    {tab.id === 'watchlist' ? 'Watch' : 
                     tab.id === 'dcf' ? 'DCF' : 
                     tab.id === 'portfolio' ? 'Portfolio' : 
                     tab.id === 'analytics' ? 'Analytics' :
                     tab.id === 'simulation' ? 'Simulate' :
                     tab.id === 'about' ? 'About' : 'Contact'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </nav>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {saveError && (
          <div role="alert" className="mb-6 flex items-start justify-between gap-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
            <span>{saveError}</span>
            <button onClick={() => setSaveError(null)} className="font-semibold hover:underline">Dismiss</button>
          </div>
        )}
        {activeTab === 'watchlist' && <StockWatchlist />}
        {activeTab === 'dcf' && <DCFCalculator onSaveStock={handleSaveStock} />}
        {activeTab === 'portfolio' && <PortfolioTracker isDarkMode={isDarkMode} />}
        {activeTab === 'analytics' && <PortfolioAnalytics isDarkMode={isDarkMode} />}
        {activeTab === 'simulation' && <ScenarioSimulation />}
        {activeTab === 'about' && <AboutUs />}
        {activeTab === 'contact' && <ContactUs />}
      </main>

      {/* Footer */}
      <footer className="bg-white border-t border-gray-200 mt-16 dark:bg-slate-800 dark:border-slate-600">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="text-center text-sm text-gray-500 dark:text-slate-400">
            <p>Professional DCF valuation calculator with portfolio tracking</p>
            <p className="mt-1">Built with React, TypeScript, Tailwind CSS, and Supabase</p>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default App;
