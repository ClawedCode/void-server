// Shader flow: fbm warped by fbm, coloured with a cosine palette.
// Params arrive as consts: speed, scale, warp, hue, shade; SEED offsets the field.
// @use noise@1
// @use palette@1

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
  vec2 p = uv * scale + vec2(mod(SEED, 97.0) * 1.37, mod(SEED, 89.0) * 0.91);
  float t = iTime * speed;

  // Two levels of warping: q bends p, r bends p again through q
  vec2 q = vec2(fbm(p + vec2(0.0, t)), fbm(p + vec2(5.2, 1.3) - t));
  vec2 r = vec2(fbm(p + warp * q + vec2(1.7, 9.2) + 0.7 * t),
                fbm(p + warp * q + vec2(8.3, 2.8) - 0.5 * t));
  float f = fbm(p + warp * r);

  vec3 colour = palette(hue + 0.4 * f + 0.3 * length(r), vec3(0.5), vec3(0.4), vec3(1.0), vec3(0.0, 0.15, 0.3));
  // Darken where the first warp is strong, lift the crests of the final field
  colour = mix(colour, colour * vec3(0.25, 0.3, 0.45), clamp(length(q), 0.0, 1.0) * shade);
  colour *= 0.75 + 0.4 * smoothstep(-0.5, 0.7, f);
  fragColor = vec4(clamp(colour, 0.0, 1.0), 1.0);
}
