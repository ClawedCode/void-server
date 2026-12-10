import { useState } from 'react';
import { Plus, Sparkles } from 'lucide-react';

// Title, create button and optional AI generate controls
export default function LibraryHeader({
  icon: Icon,
  title,
  subtitle,
  createLabel,
  onCreate,
  onGenerate,
  generating = false,
  themes = [],
  defaultTheme = 'any'
}) {
  const [count, setCount] = useState(3);
  const [themeId, setThemeId] = useState(defaultTheme);

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-[var(--color-text-primary)] flex items-center gap-3">
          {Icon && <Icon className="w-7 h-7 text-[var(--color-primary)]" />}
          {title}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onCreate} className="btn btn-primary flex items-center gap-1" data-testid="library-create">
            <Plus className="w-4 h-4" /> {createLabel}
          </button>
          {onGenerate && (
            <div className="flex items-center gap-2" data-testid="library-generate">
              <select
                aria-label="Generate theme"
                value={themeId}
                onChange={e => setThemeId(e.target.value)}
                className="form-input w-auto"
              >
                <option value="any">Any theme</option>
                {themes.map(theme => <option key={theme} value={theme}>{theme}</option>)}
              </select>
              <input
                aria-label="Generate count"
                type="number"
                min="1"
                max="10"
                value={count}
                onChange={e => setCount(e.target.value)}
                className="form-input w-16"
              />
              <button
                type="button"
                disabled={generating}
                onClick={() => onGenerate({ count, themeId })}
                className="btn btn-secondary flex items-center gap-1"
              >
                <Sparkles className="w-4 h-4" /> {generating ? 'Generating...' : 'Generate'}
              </button>
            </div>
          )}
        </div>
      </div>
      {subtitle && <p className="text-sm text-[var(--color-text-secondary)]">{subtitle}</p>}
    </div>
  );
}
