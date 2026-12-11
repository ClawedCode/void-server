// @asset palette@1
// Cosine colour palettes: colour = a + b * cos(2 pi (c t + d)), plus two ready-made ramps.

vec3 palette(float t, vec3 a, vec3 b, vec3 c, vec3 d) {
  return a + b * cos(6.2831853 * (c * t + d));
}

// Soft blue, teal and sand
vec3 paletteSea(float t) {
  return palette(t, vec3(0.5, 0.55, 0.6), vec3(0.35, 0.3, 0.3), vec3(1.0, 1.0, 1.0), vec3(0.0, 0.12, 0.25));
}

// Warm orange, rose and violet
vec3 paletteDusk(float t) {
  return palette(t, vec3(0.6, 0.45, 0.5), vec3(0.35, 0.3, 0.25), vec3(1.0, 1.0, 0.8), vec3(0.0, 0.2, 0.45));
}
