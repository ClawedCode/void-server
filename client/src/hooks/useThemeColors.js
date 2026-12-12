import { useMemo, useSyncExternalStore } from 'react';
import { CSS_VARS } from '../theme/themes.js';

// ThemeContext sets the theme's CSS variables and then data-theme on <html> in one effect, so a
// data-theme change means the variables already hold the new theme's values.
const subscribe = onChange => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
};
const getThemeName = () => document.documentElement.dataset.theme ?? '';

/**
 * The active theme's colors as resolved strings (`{ primary: '#3dff8f', categoryVoid: ..., ... }`,
 * keyed like CSS_VARS), for canvas and three.js code that cannot use CSS classes or var().
 * Read once per theme change; the object is stable between changes, so it is safe in deps.
 */
export function useThemeColors() {
  const themeName = useSyncExternalStore(subscribe, getThemeName);
  return useMemo(() => {
    const style = getComputedStyle(document.documentElement);
    return Object.fromEntries(
      Object.entries(CSS_VARS).map(([key, cssVar]) => [key, style.getPropertyValue(cssVar).trim()])
    );
    // themeName is the trigger: the variables it names are read from the DOM
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeName]);
}
