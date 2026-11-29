// Waver — shared meadow colour field (GLSL). Used by the terrain shader AND the GPU grass blades,
// so far-away terrain tint and the grass rings blend seamlessly.
export const MEADOW_GLSL = /* glsl */`
float mdH(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float mdN(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(mdH(i), mdH(i+vec2(1.0,0.0)), u.x), mix(mdH(i+vec2(0.0,1.0)), mdH(i+vec2(1.0,1.0)), u.x), u.y); }
// linear albedo of the meadow (average blade colour) at world xz
vec3 meadowTint(vec2 xz) {
  float big = mdN(xz * 0.0065) * 0.6 + mdN(xz * 0.019 + 3.1) * 0.4;
  float mid = mdN(xz * 0.06 + 7.7) * 0.6 + mdN(xz * 0.21 + 1.3) * 0.4;
  vec3 lush = vec3(0.026, 0.060, 0.013), fresh = vec3(0.048, 0.098, 0.020), dry = vec3(0.095, 0.095, 0.040);
  vec3 c = mix(lush, fresh, smoothstep(0.2, 0.85, mid));
  c = mix(c, dry, smoothstep(0.62, 0.9, big) * 0.45);
  return c;
}
`;
