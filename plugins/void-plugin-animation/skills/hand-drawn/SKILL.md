# Hand-drawn

Clean geometry made to look drawn by hand: every edge is a **jittered polyline**, each outline is
traced twice, and the shapes are washed with colour and loosely **hatched**. The jitter is re-rolled a few times a second,
which gives the "boil" of hand-drawn animation, where each frame was traced again.

## How it works

1. A layout PRNG seeded with `info.seed` places each shape (circle, square or triangle), its ink and
   its drift phase. It restarts every frame, so the layout never changes.
2. A second, jitter PRNG is seeded with `seed` and `floor(t × boil)`: it stays the same within a boil
   step and changes at the next, so lines move in small hops rather than shimmering every frame.
3. `sketchLine` walks each segment in steps of about 8 px and offsets every point by Gaussian noise
   (`wobble`). Round caps and joins keep it pencil-like.
4. Each shape gets a translucent wash of its ink, then hatching (parallel strokes inside its bounding
   circle), then its outline twice: a heavier pass and a lighter, wobblier one.
5. Shapes drift and rotate slowly with `t`, and breathe with `easing.pingPong`.

## Params

| Param | Effect |
|-------|--------|
| `speed` | How fast shapes drift and turn |
| `shapes` | Number of shapes |
| `size` | Shape radius relative to the shorter side |
| `wobble` | Jitter in pixels. Under 1 looks inked, over 3 looks scribbled |
| `boil` | How many times a second the jitter changes. 6-8 feels like traditional animation on twos or threes |
| `hatch` | Hatching density (0 turns it off) |

## Tips

- Keep `boil` well under the frame rate; a new jitter every frame reads as noise.
- Small jitter on thin lines is safe for the flash check: each frame changes only a few pixels.
- Use a mid-tone paper so both dark and light marks read.

## Checklist

- Lines look drawn by hand: slightly wobbly and doubled, not perfectly smooth vectors.
- The jitter "boils" a few times a second, never every frame (no buzzing noise).
- Hatching follows the shapes and stays inside them.
- Shapes drift or turn slowly; something moves in every part of the clip.
- Paper is a mid tone, so both dark and light marks read.
