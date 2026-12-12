import React from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Settings,
  Check,
  Palette,
  Cpu,
  Clock,
  ToggleRight,
  ShieldCheck,
  Image,
  Braces,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useTheme } from '../contexts/ThemeContext';
import AiSettings from '../components/ai/AiSettings';
import OwnerAccessCard from '../components/settings/OwnerAccessCard';
import TailscaleCard from '../components/exposure/TailscaleCard';
import SecretsCard from '../components/settings/SecretsCard';
import JobsSettings from '../components/settings/JobsSettings';
import QueuesSettings from '../components/settings/QueuesSettings';
import McpCard from '../components/settings/McpCard';
import FeaturesSettings from '../components/settings/FeaturesSettings';
import PolicySettings from '../components/settings/PolicySettings';
import ImagegenSettings from '../components/settings/ImagegenSettings';
import ApiExplorer from '../components/settings/ApiExplorer';
import { PageHeader, Tabs } from '../components/ui';

const TABS = [
  { id: 'general', label: 'General', icon: Settings },
  { id: 'ai', label: 'AI', icon: Cpu },
  { id: 'jobs', label: 'Jobs', icon: Clock },
  { id: 'features', label: 'Features', icon: ToggleRight },
  { id: 'policy', label: 'Policy', icon: ShieldCheck },
  { id: 'imagegen', label: 'Images', icon: Image },
  { id: 'api', label: 'API', icon: Braces },
];

const SettingsPage = () => {
  const { tab } = useParams();
  const navigate = useNavigate();
  const { themeName, setTheme, themes } = useTheme();

  // Old tab paths (/settings/providers) redirect in the router (REDIRECTS in config/navManifest.js)
  const activeTab = TABS.some(t => t.id === tab) ? tab : 'general';

  const handleTabChange = newTab => {
    navigate(newTab === 'general' ? '/settings' : `/settings/${newTab}`);
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <PageHeader
        icon={Settings}
        title="Settings"
        description="Configure system preferences, AI, scheduled jobs, optional features, the output policy and image generation, and explore the server's API"
      />

      <Tabs tabs={TABS} value={activeTab} onChange={handleTabChange} label="Settings sections" />

      {/* General Settings Tab */}
      {activeTab === 'general' && (
        <div className="space-y-6">
          <OwnerAccessCard />
          <TailscaleCard />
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
                        className="w-6 h-6 rounded-sm border border-text-primary/20"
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

      {activeTab === 'jobs' && (
        <>
          <JobsSettings />
          <QueuesSettings />
        </>
      )}

      {activeTab === 'features' && <FeaturesSettings />}

      {activeTab === 'policy' && <PolicySettings />}

      {activeTab === 'imagegen' && <ImagegenSettings />}

      {activeTab === 'api' && <ApiExplorer />}
    </div>
  );
};

export default SettingsPage;
