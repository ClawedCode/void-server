import React, { createContext, useContext, useState, useEffect } from 'react';
import { CSS_VARS, themes, DEFAULT_THEME } from '../theme/themes.js';
import { local } from '../utils/storage';

const STORAGE_KEY = 'void-theme';
// Set once the stored theme has been checked against the neon redesign. `clawed`
// was the old default, so a stored `clawed` without this flag was never an
// explicit choice and moves to the new default; picking Clawed Classic again
// afterwards sticks.
const MIGRATION_KEY = 'void-theme-neon-migrated';

// Pure: StrictMode runs state initializers twice, so the migration flag is
// written in the effect below, not here.
const readInitialTheme = () => {
  const saved = local.raw.get(STORAGE_KEY);
  if (!saved || !themes[saved]) return DEFAULT_THEME;
  if (saved === 'clawed' && local.raw.get(MIGRATION_KEY) !== '1') return DEFAULT_THEME;
  return saved;
};

const ThemeContext = createContext();

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};

export const ThemeProvider = ({ children }) => {
  const [themeName, setThemeName] = useState(readInitialTheme);

  const theme = themes[themeName] || themes[DEFAULT_THEME];

  useEffect(() => {
    local.raw.set(STORAGE_KEY, themeName);
    local.raw.set(MIGRATION_KEY, '1');

    const root = document.documentElement;
    for (const [key, cssVar] of Object.entries(CSS_VARS)) {
      root.style.setProperty(cssVar, theme[key]);
    }
    root.dataset.theme = themeName;
    // Kept for plugins/tests that read the theme off <body>
    document.body.dataset.theme = themeName;
    // Browser and installed-app chrome follow the theme (index.html ships the default's colour)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.surfaceSolid);
  }, [themeName, theme]);

  const setTheme = name => {
    if (themes[name]) {
      setThemeName(name);
    }
  };

  const cycleTheme = () => {
    const themeNames = Object.keys(themes);
    const currentIndex = themeNames.indexOf(themeName);
    const nextIndex = (currentIndex + 1) % themeNames.length;
    setThemeName(themeNames[nextIndex]);
  };

  return (
    <ThemeContext.Provider value={{ theme, themeName, setTheme, cycleTheme, themes }}>
      {children}
    </ThemeContext.Provider>
  );
};

export default ThemeContext;
