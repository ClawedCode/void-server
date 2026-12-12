# Risograph

Imitates a two-colour stencil print: each ink is laid down as a **halftone screen** (a grid of dots
whose size encodes how much ink falls there), the two screens are rotated against each other, and
the second is printed a little **out of register**. Inks multiply where they overlap, and the paper
shows through everywhere else.

## How it works

1. Paint the paper colour.
2. Switch to `globalCompositeOperation = 'multiply'`, so overlapping inks darken like real ink.
3. For each ink, walk a dot grid rotated by its screen angle (15 and 75 degrees here, 60 apart, which
   avoids moire). At each dot, sample a tone field and draw a dot whose **area** follows the tone
   (radius proportional to the square root).
4. Offset the second ink by a few pixels that drift slowly: the misregistration.
5. Sprinkle fixed grain: a few light and dark single pixels.

The tone field is a sum of soft round shapes (Gaussian falloff) orbiting slowly, so the print looks
like it is breathing rather than flickering.

## Params

| Param | Effect |
|-------|--------|
| `speed` | How fast the shapes drift and the register shifts |
| `cell` | Dot spacing in pixels. Small cells read as tone, large ones as pattern |
| `shapes` | Soft shapes per ink. More shapes cover more of the sheet |
| `misregister` | How far the second ink is shifted |
| `inkHue` | Rotates both ink hues together, keeping them apart |
| `grain` | Amount of paper speckle |

## Tips

- Build every dot into one path and call `fill()` once per ink; thousands of separate fills are slow.
- `info.random` and `createPrng(seed)` restart on every frame, which keeps the layout and the grain
  still while `t` moves the shapes.
- Two inks that are far apart in hue (warm against cool) give the clearest overlap colour.

## Checklist

- Two inks read as halftone dots on paper, not as flat fills or gradients.
- The two dot screens are at different angles and slightly out of register.
- Where the inks overlap, a third, darker colour appears.
- Paper grain is visible but does not hide the dots.
- The shapes move slowly; the dot screens and grain stay still.
