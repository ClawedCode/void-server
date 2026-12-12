# Watercolour

Translucent washes with ragged, darker edges, the way watercolour pigment pools where a wet patch
dries. Nothing here simulates fluid: the look comes from **stacking many low-opacity copies** of a
shape, each deformed a little differently.

## How it works

1. Paint warm paper and a faint fibre texture (short, light strokes).
2. For each wash, start from a polygon around a centre and **deform** it by recursive midpoint
   displacement: split every edge and push the midpoint out or in by a Gaussian amount scaled by the
   edge length. Each vertex carries a variance `v`, so some stretches of edge are rougher than others.
3. Draw the wash `layers` times at opacity `0.9 / layers`, deforming the base shape again each time.
   Where the copies agree the wash is even; where they disagree (the edges) it is lighter and soft,
   and the overlaps make the darker rim.
4. Use `multiply` so washes that overlap mix like glazes.
5. Each wash swells and shrinks on its own slow loop (`easing.pingPong`), drifts, and its edge pushes
   breathe in and out with time (`crawl`), which reads as bleeding.

## Params

| Param | Effect |
|-------|--------|
| `speed` | How fast washes swell and drift |
| `blobs` | Number of washes |
| `size` | Wash radius relative to the shorter side of the frame |
| `wetness` | How ragged the edges are |
| `layers` | Copies per wash: more is smoother and slower |
| `hue` | Centre of the colour range (each wash varies around it) |

## Tips

- Cost grows with `blobs × layers × vertices`; 3 deformation levels on a 10-sided polygon give 80
  vertices, plenty for a soft edge.
- Keep opacity per layer low (0.9 / layers) so the total stays translucent and the paper shows.
- Because the PRNG restarts each frame, every wash keeps its shape and only `t` moves it. Feeding `t`
  into the deformation (as `crawl` does) keeps the edges alive; without it a slow wash reads as a
  still image.

## Checklist

- Washes are translucent, with the paper showing through, and darker at their ragged edges.
- Overlapping washes mix like glazes (darker where they overlap), not like opaque paint.
- Edges keep moving gently (bleeding), so the clip never reads as a still image.
- The paper has a faint texture and a warm tone.
- Colours stay around one hue range rather than a rainbow.
