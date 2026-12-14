import { CSS_VARS, MEMORY_CATEGORIES, categoryKey } from '../../theme/themes.js';

export { MEMORY_CATEGORIES };

// Theme key of a category's color; unknown categories use categoryOther
export const categoryColorKey = category =>
  MEMORY_CATEGORIES.includes(category) ? categoryKey(category) : 'categoryOther';
const keyOf = categoryColorKey;

// CSS color of a memory category, for style props
export const categoryColor = category => `var(${CSS_VARS[keyOf(category)]})`;

// Translucent wash of a category color (chip backgrounds)
export const categoryTint = (category, percent = 12.5) =>
  `color-mix(in srgb, ${categoryColor(category)} ${percent}%, transparent)`;

// Resolved category color from useThemeColors(), for three.js materials
export const resolvedCategoryColor = (colors, category) => colors[keyOf(category)];
