# Shader flow

A fragment shader that looks like slow-moving ink or smoke. Each pixel samples a fractal noise field,
but the coordinates it samples at are themselves pushed around by the same noise. That feedback is
called **domain warping**, and it turns plain cloudy noise into folded, flowing bands.

## How it works

1. `fbm(p)` (from `noise@1`) adds five octaves of gradient noise: large soft shapes plus finer detail.
2. `q = fbm(p + offset)` gives a 2D vector field. Sampling at `p + warp * q` bends the space.
3. Doing it twice (`r` built from `q`, then `fbm(p + warp * r)`) gives the characteristic folds.
4. Time enters as a small offset inside the warps, so the field drifts instead of flickering.
5. The final value picks a colour from a cosine palette (`palette@1`), shaded by the length of `q`.

## Params

| Param | Effect |
|-------|--------|
| `speed` | How fast the field drifts. Keep it low: fast drift reads as boiling rather than flowing |
| `scale` | Zoom. Higher values show more, smaller features |
| `warp` | How far the coordinates are pushed. Under 0.5 is almost plain noise; over 2 gets marbled |
| `hue` | Shifts where on the palette the field lands |
| `shade` | How much the warp strength darkens the colour |

`SEED` (a float const) moves the starting point of the field, so seeds give different layouts with the same feel.

## Tips

- Every extra `fbm` call costs five noise evaluations per pixel. Three levels of warping is a good limit
  for software rendering.
- Keep brightness changes slow and broad. Fast, high-contrast pulses fail the flash check.
- For a seamless loop, drive time with `sin` and `cos` of `2 pi t / duration` instead of a straight line.

## Checklist

- The field looks like flowing, domain-warped noise (marbled or smoky), not plain blotches.
- Colours come from one smooth palette, without banding or harsh jumps.
- Motion is slow and continuous; brightness changes are broad, never pulsing.
- Detail fills the whole frame; no flat or empty corners.
