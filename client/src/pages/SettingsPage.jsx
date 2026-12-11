import React, { useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Settings, Check, Palette, Cpu, Clock } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTheme } from '../contexts/ThemeContext';
import AiSettings from '../components/ai/AiSettings';
import OwnerAccessCard from '../components/OwnerAccessCard';
import SecretsCard from '../components/SecretsCard';
import JobsSettings from '../components/JobsSettings';
import McpCard from '../components/McpCard';

const SettingsPage = () => {
  const { tab } = useParams();
  const navigate = useNavigate();
  const { themeName, setTheme, themes } = useTheme();

  // The old Providers tab now lives under AI
  useEffect(() => {
    if (tab === 'providers') navigate('/settings/ai', { replace: true });
  }, [tab, navigate]);

  const activeTab =
    tab === 'ai' || tab === 'providers' ? 'ai' : tab === 'jobs' ? 'jobs' : 'general';

  const handleTabChange = newTab => {
    navigate(newTab === 'general' ? '/settings' : `/settings/${newTab}`);
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3 mb-6">
        <Settings className="w-8 h-8 text-[var(--color-primary)]" />
        <div>
          <h1 className="text-2xl font-bold text-[var(--color-text-primary)]">Settings</h1>
          <p className="text-sm text-[var(--color-text-secondary)]">
            Configure system preferences, AI and scheduled jobs
          </p>
        </div>
      </div>

      {/* Tab Navigation */}
      <div className="flex border-b border-[var(--color-border)] mb-4">
        <button
          onClick={() => handleTabChange('general')}
          className={`px-4 py-2 font-medium transition-colors flex items-center gap-2 ${
            activeTab === 'general'
              ? 'text-[var(--color-primary)] border-b-2 border-[var(--color-primary)]'
              : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
          }`}
        >
          <Settings className="w-4 h-4" />
          General
        </button>
        <button
          onClick={() => handleTabChange('ai')}
          className={`px-4 py-2 font-medium transition-colors flex items-center gap-2 ${
            activeTab === 'ai'
              ? 'text-[var(--color-primary)] border-b-2 border-[var(--color-primary)]'
              : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
          }`}
        >
          <Cpu className="w-4 h-4" />
          AI
        </button>
        <button
          data-testid="tab-jobs"
          onClick={() => handleTabChange('jobs')}
          className={`px-4 py-2 font-medium transition-colors flex items-center gap-2 ${
            activeTab === 'jobs'
              ? 'text-[var(--color-primary)] border-b-2 border-[var(--color-primary)]'
              : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
          }`}
        >
          <Clock className="w-4 h-4" />
          Jobs
        </button>
      </div>

      {/* General Settings Tab */}
      {activeTab === 'general' && (
        <div className="space-y-6">
          <OwnerAccessCard />
          <SecretsCard />
          <McpCard />

          {/* Theme Selection */}
          <div className="card">
            <h3 className="text-lg font-medium text-[var(--color-text-primary)] mb-4 flex items-center gap-2">
              <Palette className="w-5 h-5" />
              Theme
            </h3>
            <p className="text-sm text-[var(--color-text-secondary)] mb-4">
              Choose a color theme for the interface.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {Object.entries(themes).map(([key, themeConfig]) => (
                <button
                  key={key}
                  data-testid={`theme-${key}`}
                  data-theme={key}
                  onClick={() => {
                    setTheme(key);
                    toast.success(`Theme: ${themeConfig.name}`);
                  }}
                  className={`relative flex flex-col p-4 rounded-lg border transition-all ${
                    themeName === key
                      ? 'border-[var(--color-primary)] ring-1 ring-[var(--color-primary)]'
                      : 'border-[var(--color-border)] hover:border-[var(--color-primary)]/50'
                  }`}
                  style={{
                    backgroundColor: themeConfig.background,
                    backgroundImage: themeConfig.backdrop,
                    fontFamily: themeConfig.fontMono,
                  }}
                >
                  {/* Color preview swatches */}
                  <div className="flex gap-1.5 mb-3">
                    {[
                      ['Primary', themeConfig.primary],
                      ['Accent', themeConfig.secondary],
                      ['Highlight', themeConfig.highlight],
                      ['Signal', themeConfig.signal],
                    ].map(([label, color]) => (
                      <div
                        key={label}
                        className="w-6 h-6 rounded-sm border border-white/20"
                        style={{ backgroundColor: color, boxShadow: `0 0 8px ${color}` }}
                        title={label}
                      />
                    ))}
                  </div>

                  {/* Theme name */}
                  <div className="flex items-center justify-between">
                    <span
                      className="font-medium"
                      style={{
                        color: themeConfig.textPrimary,
                        textShadow: `0 0 8px ${themeConfig.glowColor}`,
                      }}
                    >
                      {themeConfig.name}
                    </span>
                    {themeName === key && (
                      <Check className="w-4 h-4" style={{ color: themeConfig.primary }} />
                    )}
                  </div>

                  {/* Description */}
                  <span
                    className="text-xs mt-1 text-left"
                    style={{ color: themeConfig.textSecondary, textShadow: 'none' }}
                  >
                    {themeConfig.description}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'ai' && <AiSettings />}

      {activeTab === 'jobs' && <JobsSettings />}
    </div>
  );
};

export default SettingsPage;
