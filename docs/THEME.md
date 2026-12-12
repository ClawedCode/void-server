# Theme System

void-server uses a theme system with CSS variables that plugins must follow for visual consistency.

## Available Themes

| Theme | Description | Primary / Accent |
|-------|-------------|------------------|
| `neon-void` | **Default.** Ultraviolet night: phosphor green, hot pink, violet and amber over a scanlined grid | `#3dff8f` / `#ff2e97` |
| `chrome-sunset` | Synthwave dusk: molten orange, magenta and violet | `#ff8a3d` / `#ff3d8b` |
| `acid-rain` | Toxic downpour: acid lime and teal with ultraviolet flares | `#c6ff2e` / `#00e5c7` |
| `clawed` | Clawed Classic: the original neon green on black with magenta accents | `#00db38` / `#ff0080` |
| `green` | Phosphor: classic monochrome green terminal | `#33ff33` |
| `gray` | Monochrome grayscale | `#a0a0a0` |

The classic themes (`clawed`, `green`, `gray`) keep a single-color sidebar and no scanline/grid effects. Every theme keeps the clawed cat (`/me.webp`) in the bottom-right corner, tinted by `--fx-bg-image-filter`.

## CSS Variables

`ThemeContext.jsx` sets every one of these on `<html>` (and `data-theme` on `<html>` and `<body>`). All UI components should use them, never hardcoded colors:

```css
/* Backgrounds */
var(--color-background)             /* Page background */
var(--color-background-translucent) /* Semi-transparent bg */
var(--color-surface)                /* Card/panel background (translucent) */
var(--color-surface-solid)          /* Solid surface (sidebar, footer) */
var(--color-surface-raised)         /* Nested panels, hover rows */

/* Borders */
var(--color-border)                 /* Standard borders */
var(--color-border-strong)          /* Emphasized borders */

/* Accent palette */
var(--color-primary)                /* Main accent (+ -dark, -light) */
var(--color-on-primary)             /* Text on a primary fill */
var(--color-secondary)              /* Second neon, "accent" (+ -dark, -light) */
var(--color-highlight)              /* Third neon (violet in Neon Void) */
var(--color-signal)                 /* Fourth neon (amber in Neon Void) */

/* Text */
var(--color-text-primary)           /* Main text color */
var(--color-text-secondary)         /* Muted text */
var(--color-text-tertiary)          /* More muted (hints, ids) */
var(--color-text-disabled)          /* Disabled state */

/* Semantic colors (neon-tuned per theme) */
var(--color-success)
var(--color-warning)
var(--color-error)
var(--color-info)

/* Effects */
var(--glow-color), var(--glow-blur) /* Phosphor text glow */
var(--font-mono)                    /* Theme font stack */
var(--fx-gradient)                  /* Brand gradient stops: linear-gradient(90deg, var(--fx-gradient)) */
var(--fx-backdrop)                  /* Page color washes */
var(--fx-grid-color)                /* Background grid lines */
var(--fx-scanline-opacity)          /* CRT scanline strength (0 = off) */
```

For tints, mix a token rather than hardcoding an rgba value:

```css
background-color: color-mix(in srgb, var(--color-error) 12%, transparent);
```

### Visualization tokens

Data visualizations have their own tokens, set per theme in `client/src/theme/themes.js` like every other token:

```css
/* Memory categories (MEMORY_CATEGORIES in themes.js) */
var(--color-category-emergence)     /* one per category: emergence, liminal, quantum, glitch, void,
                                       economic, social, linguistic, technical, philosophy,
                                       creativity, discovery, creative */
var(--color-category-other)         /* any category not in the list */

/* Chat branch tree node fills (labels on them use --color-text-primary) */
var(--color-chat-node-user)
var(--color-chat-node-assistant)
```

The colorful themes share one vivid category palette; Phosphor uses greens, ambers and cyans, and Monochrome a desaturated version of the vivid hues, so categories stay distinguishable in every theme. Use the helpers in `client/src/components/memories/categoryColors.js` rather than building the variable name: `categoryColor(category)` and `categoryTint(category, percent)` return CSS values for style props, with the `other` fallback built in.

Other visualizations reuse the general tokens: the federation trust graph colors peers like the trust badges (`highlight` trusted, `info` verified, `warning` seen, `text-tertiary` unknown, `error` blocked), and graph edges and labels use the text tokens.

### Canvas, SVG and three.js

SVG accepts `var()` in a `style` prop (`style={{ fill: 'var(--color-primary)' }}`), so SVG charts need nothing special. Canvas 2D and three.js materials need real color strings: call `useThemeColors()` (`client/src/hooks/useThemeColors.js`) once in the component that owns the canvas and pass the colors down. It returns every token keyed like `CSS_VARS` (`colors.primary`, `colors.background`, `colors.categoryVoid`), read from the resolved CSS variables once per theme change, so a theme switch re-renders the scene with new colors without remounting it. `resolvedCategoryColor(colors, category)` picks a category's color from that object.

## Tailwind Theme Classes

`index.css` declares a `@theme reference inline` block, so these utilities (with any opacity modifier or variant) read the runtime variables:

```jsx
// Text
className="text-text-primary"   // var(--color-text-primary)
className="text-text-secondary" // muted text; `text-secondary` is the same color
className="text-text-tertiary"  // more muted; `text-tertiary` is the same color
className="text-primary"        // var(--color-primary)
className="text-accent"         // var(--color-secondary) — the second neon
className="text-highlight"      // var(--color-highlight)
className="text-signal"         // var(--color-signal)
className="text-success"        // also warning / error / info

// Backgrounds and borders
className="bg-background bg-surface bg-surface-solid bg-surface-raised"
className="bg-primary/10 hover:bg-accent/20 bg-error/10"
className="border-border border-primary border-highlight/50"
className="font-mono"            // var(--font-mono)
```

Note that `secondary` and `tertiary` in utility names mean muted **text** colors (as they always have in this codebase); the second accent color is `accent`.

## Utility Classes

Pre-built utility classes in `client/src/index.css`:

```jsx
// Buttons
className="btn btn-primary"     // Primary action (filled)
className="btn btn-secondary"   // Secondary action (outline)
className="btn btn-danger"      // Destructive action
className="btn btn-warning"     // Warning action
className="btn btn-success-outline" // Success outline

// Badges
className="badge badge-success" // Green status
className="badge badge-warning" // Yellow status
className="badge badge-danger"  // Red status
className="badge badge-info"    // Blue status

// Cards
className="card"                // Panel with accent top wash and HUD corner ticks

// Effects
className="text-neon-gradient"  // Brand gradient text (text-only elements: icons inside turn invisible)

// Forms
className="form-input"          // Input fields
className="form-label"          // Form labels
```

## Theme Compliance Rules

**NEVER hardcode colors.** Always use CSS variables or Tailwind theme classes. Client lint reports any color literal outside `client/src/theme/themes.js` as an error. Text on a solid accent fill (`bg-primary`, `bg-error`, `bg-highlight`) uses `text-on-primary`, not `text-white`.

```jsx
// BAD - hardcoded colors
style={{ backgroundColor: 'rgba(0, 50, 30, 0.3)' }}
style={{ color: '#33ff33' }}
className="text-green-400"      // use text-success or text-primary

// GOOD - theme-aware
style={{ backgroundColor: 'var(--color-surface)' }}
style={{ color: 'var(--color-primary)' }}
className="text-primary"
```

**For semantic states, use semantic colors:**

```jsx
// Success/error states
className={result === 'valid' ? 'text-success' : 'text-error'}
className="bg-success/15"   // success tint
className="bg-error/15"     // error tint
```

## Implementation

Theme variables are defined in:
- `client/src/index.css` - CSS variables and utility classes
- `client/src/contexts/ThemeContext.jsx` - React context for theme switching

## App Manifest and Icons

`client/public/manifest.webmanifest` makes the app installable (standalone display, start URL `/`). Its `background_color` and `theme_color` are the default theme's `background` and `surfaceSolid`, as is the `theme-color` meta tag in `client/index.html`; a unit test keeps them in step with `themes.js`, and `ThemeContext` updates the meta tag when the theme changes. There is no service worker.

The icons in `client/public/icons/` are rendered from `icon.svg` (rounded tile) and `icon-maskable.svg` (full bleed, glyph inside the central 80% safe zone). After editing either SVG, run `node scripts/render-pwa-icons.js` and commit the PNGs.
