// @asset noise@1
// 2D hash, value noise, gradient noise and five-octave fbm for GLSL ES 1.00 and 3.00.

// Pseudo-random float in [0, 1) for a 2D cell
float noiseHash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}

// Quintic fade curve: smooth first and second derivatives at cell edges
vec2 noiseFade(vec2 f) {
  return f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
}

// Value noise in [0, 1]
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 u = noiseFade(fract(p));
  float a = noiseHash(i);
  float b = noiseHash(i + vec2(1.0, 0.0));
  float c = noiseHash(i + vec2(0.0, 1.0));
  float d = noiseHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

vec2 noiseGradient(vec2 cell) {
  float angle = 6.2831853 * noiseHash(cell);
  return vec2(cos(angle), sin(angle));
}

// Gradient noise, roughly in [-0.7, 0.7]
float gnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = noiseFade(f);
  float a = dot(noiseGradient(i), f);
  float b = dot(noiseGradient(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
  float c = dot(noiseGradient(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
  float d = dot(noiseGradient(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Fractal Brownian motion: five octaves of gradient noise, roughly in [-1, 1]
float fbm(vec2 p) {
  float sum = 0.0;
  float amplitude = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += amplitude * gnoise(p);
    p = p * 2.03 + vec2(17.0, 9.0);
    amplitude *= 0.5;
  }
  return sum * 1.6;
}
