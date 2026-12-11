import React, { createContext, useContext, useState, useEffect } from 'react';

// Modern monospace stack: first installed wins, every entry ships with an OS or
// is a common dev font, so it degrades to Menlo/Consolas offline.
const NEON_FONT =
  "'JetBrains Mono', 'Fira Code', 'IBM Plex Mono', ui-monospace, 'SF Mono', 'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', monospace";
const CLASSIC_FONT = "'Courier New', Courier, monospace";

// Theme key -> CSS custom property. Every theme declares every key, so a theme
// switch always overwrites the previous theme's values.
const CSS_VARS = {
  background: '--color-background',
  backgroundTranslucent: '--color-background-translucent',
  surface: '--color-surface',
  surfaceSolid: '--color-surface-solid',
  surfaceRaised: '--color-surface-raised',
  border: '--color-border',
  borderStrong: '--color-border-strong',
  primary: '--color-primary',
  primaryDark: '--color-primary-dark',
  primaryLight: '--color-primary-light',
  onPrimary: '--color-on-primary',
  secondary: '--color-secondary',
  secondaryDark: '--color-secondary-dark',
  secondaryLight: '--color-secondary-light',
  highlight: '--color-highlight',
  signal: '--color-signal',
  textPrimary: '--color-text-primary',
  textSecondary: '--color-text-secondary',
  textTertiary: '--color-text-tertiary',
  textDisabled: '--color-text-disabled',
  success: '--color-success',
  warning: '--color-warning',
  error: '--color-error',
  info: '--color-info',
  glowColor: '--glow-color',
  glowBlur: '--glow-blur',
  fontMono: '--font-mono',
  gradient: '--fx-gradient',
  backdrop: '--fx-backdrop',
  gridColor: '--fx-grid-color',
  scanlineOpacity: '--fx-scanline-opacity',
  bgImageFilter: '--fx-bg-image-filter',
};

const themes = {
  'neon-void': {
    name: 'Neon Void',
    description: 'Ultraviolet night — phosphor green, hot pink, violet and amber signals',
    background: '#07050e',
    backgroundTranslucent: 'rgba(7, 5, 14, 0.85)',
    surface: 'rgba(19, 13, 36, 0.78)',
    surfaceSolid: '#0f0a1d',
    surfaceRaised: '#1b1333',
    border: 'rgba(165, 107, 255, 0.3)',
    borderStrong: 'rgba(255, 46, 151, 0.6)',
    primary: '#3dff8f',
    primaryDark: '#1fcc6b',
    primaryLight: '#8dffbf',
    onPrimary: '#03140a',
    secondary: '#ff2e97',
    secondaryDark: '#d01b78',
    secondaryLight: '#ff7ab9',
    highlight: '#a56bff',
    signal: '#ffc23d',
    textPrimary: '#efe9ff',
    textSecondary: '#a99fd0',
    textTertiary: '#7c73a6',
    textDisabled: '#4d4670',
    success: '#45ffa6',
    warning: '#ffb13d',
    error: '#ff4d6d',
    info: '#3dd8ff',
    glowColor: 'rgba(61, 255, 143, 0.35)',
    glowBlur: '8px',
    fontMono: NEON_FONT,
    gradient: '#3dff8f, #3dd8ff 35%, #a56bff 65%, #ff2e97',
    backdrop:
      'radial-gradient(ellipse 70% 55% at 0% 0%, rgba(255, 46, 151, 0.16), transparent 70%), radial-gradient(ellipse 65% 60% at 100% 100%, rgba(165, 107, 255, 0.2), transparent 70%), radial-gradient(ellipse 50% 35% at 75% 0%, rgba(61, 216, 255, 0.08), transparent 70%)',
    gridColor: 'rgba(165, 107, 255, 0.06)',
    scanlineOpacity: '0.07',
    // The clawed cat keeps its own green — it's the brand mark, not a tint target
    bgImageFilter: 'sepia(0.2) hue-rotate(90deg) brightness(0.75) saturate(1.3)',
  },
  'chrome-sunset': {
    name: 'Chrome Sunset',
    description: 'Synthwave dusk — molten orange, magenta and violet over a cyan horizon',
    background: '#0c0610',
    backgroundTranslucent: 'rgba(12, 6, 16, 0.85)',
    surface: 'rgba(30, 12, 34, 0.78)',
    surfaceSolid: '#160a1b',
    surfaceRaised: '#25112c',
    border: 'rgba(255, 122, 61, 0.3)',
    borderStrong: 'rgba(255, 61, 139, 0.6)',
    primary: '#ff8a3d',
    primaryDark: '#e0641a',
    primaryLight: '#ffb47f',
    onPrimary: '#1f0a00',
    secondary: '#ff3d8b',
    secondaryDark: '#d0226b',
    secondaryLight: '#ff80b3',
    highlight: '#b84dff',
    signal: '#3de8ff',
    textPrimary: '#ffeef5',
    textSecondary: '#c9a3b8',
    textTertiary: '#94708a',
    textDisabled: '#5c4256',
    success: '#5cffa1',
    warning: '#ffd23d',
    error: '#ff4d5e',
    info: '#3de8ff',
    glowColor: 'rgba(255, 138, 61, 0.35)',
    glowBlur: '8px',
    fontMono: NEON_FONT,
    gradient: '#ffc23d, #ff8a3d 30%, #ff3d8b 65%, #b84dff',
    backdrop:
      'radial-gradient(ellipse 80% 50% at 50% 100%, rgba(255, 122, 61, 0.18), transparent 70%), radial-gradient(ellipse 60% 55% at 100% 0%, rgba(255, 61, 139, 0.16), transparent 70%), radial-gradient(ellipse 50% 50% at 0% 30%, rgba(184, 77, 255, 0.14), transparent 70%)',
    gridColor: 'rgba(255, 61, 139, 0.06)',
    scanlineOpacity: '0.07',
    bgImageFilter: 'hue-rotate(200deg) saturate(1.6) brightness(0.85)',
  },
  'acid-rain': {
    name: 'Acid Rain',
    description: 'Toxic downpour — acid lime and teal with ultraviolet and rust flares',
    background: '#040a08',
    backgroundTranslucent: 'rgba(4, 10, 8, 0.85)',
    surface: 'rgba(10, 26, 22, 0.78)',
    surfaceSolid: '#07140f',
    surfaceRaised: '#0f221a',
    border: 'rgba(0, 229, 199, 0.28)',
    borderStrong: 'rgba(198, 255, 46, 0.55)',
    primary: '#c6ff2e',
    primaryDark: '#9ad100',
    primaryLight: '#ddff7a',
    onPrimary: '#0f1400',
    secondary: '#00e5c7',
    secondaryDark: '#00b39b',
    secondaryLight: '#66f2df',
    highlight: '#ff4fd8',
    signal: '#ff7a2e',
    textPrimary: '#e6fff6',
    textSecondary: '#8fbfb0',
    textTertiary: '#668f82',
    textDisabled: '#3c574e',
    success: '#4dff88',
    warning: '#ffd23d',
    error: '#ff4d6d',
    info: '#38c9ff',
    glowColor: 'rgba(198, 255, 46, 0.3)',
    glowBlur: '8px',
    fontMono: NEON_FONT,
    gradient: '#c6ff2e, #00e5c7 45%, #38c9ff 70%, #ff4fd8',
    backdrop:
      'radial-gradient(ellipse 70% 55% at 100% 0%, rgba(0, 229, 199, 0.14), transparent 70%), radial-gradient(ellipse 60% 55% at 0% 100%, rgba(198, 255, 46, 0.1), transparent 70%), radial-gradient(ellipse 45% 35% at 30% 0%, rgba(255, 79, 216, 0.08), transparent 70%)',
    gridColor: 'rgba(0, 229, 199, 0.06)',
    scanlineOpacity: '0.08',
    bgImageFilter: 'hue-rotate(-40deg) saturate(1.5) brightness(0.85)',
  },
  clawed: {
    name: 'Clawed Classic',
    description: 'The original — neon green on black with magenta accents',
    background: '#0a0a0a',
    backgroundTranslucent: 'rgba(10, 10, 10, 0.85)',
    surface: 'rgba(26, 26, 26, 0.7)',
    surfaceSolid: '#1a1a1a',
    surfaceRaised: '#242424',
    border: 'rgba(0, 219, 56, 0.3)',
    borderStrong: 'rgba(0, 219, 56, 0.6)',
    primary: '#00db38',
    primaryDark: '#00a02a',
    primaryLight: '#00ff41',
    onPrimary: '#000000',
    secondary: '#ff0080',
    secondaryDark: '#cc0066',
    secondaryLight: '#ff33a0',
    highlight: '#ff33a0',
    signal: '#ff9800',
    textPrimary: '#ffffff',
    textSecondary: '#a0a0a0',
    textTertiary: '#808080',
    textDisabled: '#666666',
    success: '#4caf50',
    warning: '#ff9800',
    error: '#f44336',
    info: '#2196f3',
    glowColor: '#00db38',
    glowBlur: '10px',
    fontMono: CLASSIC_FONT,
    gradient: '#00ff41, #00db38',
    backdrop: 'none',
    gridColor: 'transparent',
    scanlineOpacity: '0',
    bgImageFilter: 'sepia(0.2) hue-rotate(90deg) brightness(0.7) saturate(1.2)',
  },
  green: {
    name: 'Phosphor',
    description: 'Classic monochrome green terminal',
    background: '#001100',
    backgroundTranslucent: 'rgba(0, 17, 0, 0.85)',
    surface: 'rgba(0, 17, 0, 0.7)',
    surfaceSolid: '#001a00',
    surfaceRaised: '#002400',
    border: 'rgba(51, 255, 51, 0.3)',
    borderStrong: 'rgba(51, 255, 51, 0.6)',
    primary: '#33ff33',
    primaryDark: '#00cc00',
    primaryLight: '#66ff66',
    onPrimary: '#001100',
    secondary: '#66ffcc',
    secondaryDark: '#33cc99',
    secondaryLight: '#99ffdd',
    highlight: '#99ffdd',
    signal: '#ccff66',
    textPrimary: '#33ff33',
    textSecondary: '#66cc66',
    textTertiary: '#4d994d',
    textDisabled: '#336633',
    success: '#4caf50',
    warning: '#ff9800',
    error: '#f44336',
    info: '#2196f3',
    glowColor: '#33ff33',
    glowBlur: '10px',
    fontMono: CLASSIC_FONT,
    gradient: '#66ff66, #33ff33',
    backdrop: 'none',
    gridColor: 'transparent',
    scanlineOpacity: '0.1',
    bgImageFilter: 'sepia(0.3) hue-rotate(60deg) brightness(0.8)',
  },
  gray: {
    name: 'Monochrome',
    description: 'Muted grayscale, no color',
    background: '#0a0a0a',
    backgroundTranslucent: 'rgba(10, 10, 10, 0.85)',
    surface: 'rgba(20, 20, 20, 0.7)',
    surfaceSolid: '#141414',
    surfaceRaised: '#1e1e1e',
    border: 'rgba(160, 160, 160, 0.3)',
    borderStrong: 'rgba(160, 160, 160, 0.6)',
    primary: '#a0a0a0',
    primaryDark: '#808080',
    primaryLight: '#c0c0c0',
    onPrimary: '#0a0a0a',
    secondary: '#b0b0b0',
    secondaryDark: '#909090',
    secondaryLight: '#d0d0d0',
    highlight: '#d0d0d0',
    signal: '#c0c0c0',
    textPrimary: '#c0c0c0',
    textSecondary: '#909090',
    textTertiary: '#707070',
    textDisabled: '#505050',
    success: '#4caf50',
    warning: '#ff9800',
    error: '#f44336',
    info: '#2196f3',
    glowColor: '#a0a0a0',
    glowBlur: '10px',
    fontMono: CLASSIC_FONT,
    gradient: '#d0d0d0, #a0a0a0',
    backdrop: 'none',
    gridColor: 'transparent',
    scanlineOpacity: '0',
    bgImageFilter: 'grayscale(1) brightness(0.6)',
  },
};

const DEFAULT_THEME = 'neon-void';
const STORAGE_KEY = 'void-theme';
// Set once the stored theme has been checked against the neon redesign. `clawed`
// was the old default, so a stored `clawed` without this flag was never an
// explicit choice and moves to the new default; picking Clawed Classic again
// afterwards sticks.
const MIGRATION_KEY = 'void-theme-neon-migrated';

// Pure: StrictMode runs state initializers twice, so the migration flag is
// written in the effect below, not here.
const readInitialTheme = () => {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (!saved || !themes[saved]) return DEFAULT_THEME;
  if (saved === 'clawed' && localStorage.getItem(MIGRATION_KEY) !== '1') return DEFAULT_THEME;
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
    localStorage.setItem(STORAGE_KEY, themeName);
    localStorage.setItem(MIGRATION_KEY, '1');

    const root = document.documentElement;
    for (const [key, cssVar] of Object.entries(CSS_VARS)) {
      root.style.setProperty(cssVar, theme[key]);
    }
    root.dataset.theme = themeName;
    // Kept for plugins/tests that read the theme off <body>
    document.body.dataset.theme = themeName;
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
